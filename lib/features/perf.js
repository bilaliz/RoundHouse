// Performance history: every time a model runs (a "run": one engine, one model, one set of settings, from start to stop)
// is recorded with how long it took to load, how fast it answered, and what it used of the graphics card, memory and
// processor while it ran. A run in progress is sampled every few seconds; each one is kept as data/metrics/runs/<id>.json
// (the latest 50 of each engine and of each model), so it can be looked at again and compared with others: another
// engine on the same model, other settings, or another model altogether.
//
// The same record is the run history (lib/features/history.js, public/features/history.js): it is written when the run
// is asked for, when it is ready and when it ends (lib/runner.js tells, through runner.events), so it survives a restart
// of RoundHouse. It holds how the run was started (startedBy), the settings and command, how it ended (end: one of
// running, stopped-by-you, stopped-by-roundhouse with why, never-ready, ended-by-itself, found-gone), and which logs
// belong to it (logs: RoundHouse's own log for the start, and the engine's own "logFiles" with the bytes written during
// the run). Prompts and answers are never kept: only counts and timings.
//
// What is measured, and how (the same for every engine, so engines can be compared fairly):
//   speed         tokens per second while the answer arrived (from the token counts the engine reports)
//   first word    time from the request to the first piece of a streamed answer
//   prompt speed  prompt tokens divided by the time to the first word (how fast it read the prompt)
//   load time     from Start until the engine answered that it was ready
//   graphics memory  what the card had in use, less what it had in use just before the run began. When another
//                 model was running at the same time the figure includes it, and the run says so ("shared").
//   memory        the engine's processes (the program and everything it started). For engines inside WSL or Docker
//                 that is only the part on Windows, so the system's own memory use is kept too.
//
//   GET    /api/perf/summary        { models: { <model id>: { runs, tps, firstMs, vramMb, live } }, sig }
//   GET    /api/perf/model/<id>     { runs: [summaries, newest first], live: [full runs in progress] }
//   GET    /api/perf/runs           { runs: [every summary, newest first] }
//   GET    /api/perf/run/<id>       one run in full: samples and requests
//   DELETE /api/perf/run/<id>       forget one run
'use strict';
const { maskRun } = require('../secrets');
const { elsewhere } = require('../ranwith');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const EVERY = 3000;          // a sample while something is loaded
const POINTS = 600;          // samples kept per run; past that, neighbours are merged (so a long run keeps its shape)
const REQS = 500;            // requests kept per run (the counts go on past it)
const KEEP = 50;             // runs kept per engine and per model: a run goes once it is older than both their 50 newest
const SAVE_EVERY = 30000;    // a run in progress is written this often, so a restart loses little

const median = a => { const v = a.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const mean = a => { const v = a.filter(x => x != null && Number.isFinite(x)); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; };
const max = a => { const v = a.filter(x => x != null && Number.isFinite(x)); return v.length ? Math.max(...v) : null; };
// what kind of work a request was, from its address and its shape (never from its words)
function kindOf(p, shape) {
  const k = /\/embeddings$/.test(p) ? 'embeddings' : /\/audio\/transcriptions|\/audio\/translations/.test(p) ? 'transcription' : /\/audio\/speech/.test(p) ? 'speech'
    : /\/images\//.test(p) ? 'image' : /\/videos$/.test(p) ? 'video' : /\/(rerank|score|classify)$/.test(p) ? 'rerank' : /\/completions$/.test(p) && !/chat/.test(p) ? 'completion' : 'chat';
  if (k !== 'chat' || !shape) return k;
  return shape.tools ? 'tools' : shape.images ? 'vision' : shape.json ? 'json' : shape.messages > 2 ? 'conversation' : 'chat';
}
// why a start failed, as a category (the message itself can hold paths and names, so it stays here)
const FAILS = [[/install is incomplete/i, 'incomplete-install'], [/ran out of memory|out of memory/i, 'out-of-memory'], [/port/i, 'port-in-use'], [/could not read this model|format or version/i, 'model-not-readable'],
  [/did not accept one of the options/i, 'bad-option'], [/was not found|not have it/i, 'missing-file'], [/Hugging Face|API key|token/i, 'needs-sign-in'],
  [/DLL|runtime/i, 'missing-runtime'], [/processor instructions/i, 'cpu-unsupported'], [/C compiler|missing a package/i, 'incomplete-install'],
  [/ended from outside|closed or restarted|stopped answering|unloaded/i, 'ended-outside'], [/timed? ?out|did not answer|took too long/i, 'timeout']];
const failKind = why => { for (const [re, k] of FAILS) if (re.test(String(why || ''))) return k; return 'other'; };
const r1 = x => (x == null ? null : Math.round(x * 10) / 10);
// the context length a run was started with, from its settings (the flag names the shipped engines use for it)
const CTX_FLAG = /^(-c|--ctx-size|--n-ctx|--context|--context-?size|--context-length|--contextsize|--max-model-len|--max-seq-len|--max_seq_len|num_ctx|n_ctx|context_length)$/i;
const ctxSetting = values => { for (const [k, v] of Object.entries(values || {})) if (CTX_FLAG.test(k) && /^\d+$/.test(String(v).trim())) return +v; return null; };
// How an instance ended, from what the runner knows. RoundHouse's own intent (stopWhy, written before it stops anything)
// decides first, so its stop is never reported as a crash; then whether RoundHouse was away; then whether it was ready.
function howEnded(i) {
  const code = Number.isFinite(i.exitCode) ? { exitCode: i.exitCode } : {};
  const words = { ...(i.reason ? { reason: String(i.reason).slice(0, 600) } : {}), ...(i.detail ? { detail: String(i.detail).slice(0, 1500) } : {}), ...code };
  if (i.stopWhy) return i.stopWhy.by === 'user' ? { how: 'stopped-by-you', ...code } : { how: 'stopped-by-roundhouse', why: i.stopWhy.why || 'other', ...code };
  if (i.whileAway) return { how: 'found-gone', ...words };
  return { how: i.readyAt ? 'ended-by-itself' : 'never-ready', ...words };
}

// processor use of the whole computer since the last call, 0-100
let lastCpu = null;
function cpuNow() {
  const t = os.cpus().reduce((a, c) => { const tot = Object.values(c.times).reduce((x, y) => x + y, 0); return { idle: a.idle + c.times.idle, total: a.total + tot }; }, { idle: 0, total: 0 });
  const prev = lastCpu; lastCpu = t;
  if (!prev || t.total <= prev.total) return null;
  return Math.round(100 * (1 - (t.idle - prev.idle) / (t.total - prev.total)));
}

// memory in use per process (MB): Windows from tasklist, macOS from ps, Linux from /proc
function memTable(WIN) {
  if (process.platform === 'darwin') return Promise.resolve(require('../mac').rss());
  if (!WIN) return Promise.resolve(null);
  return new Promise(resolve => execFile('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, timeout: 8000, maxBuffer: 16 << 20 }, (err, out) => {
    if (err) return resolve(null);
    const map = new Map();
    for (const l of String(out).split(/\r?\n/)) { const c = l.match(/"([^"]*)"/g); if (!c || c.length < 5) continue; const pid = +c[1].slice(1, -1); const kb = +c[4].slice(1, -1).replace(/[^\d]/g, ''); if (pid) map.set(pid, kb / 1024); }
    resolve(map);
  }));
}
function linuxRss(pid) { try { const m = fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+)/m); return m ? +m[1] / 1024 : 0; } catch { return 0; } }

module.exports = ctx => {
  const bus = () => (ctx.bus = ctx.bus || new (require('events'))());
  const DIR = path.join(ctx.DATA, 'metrics', 'runs');
  const WIN = ctx.platform.WIN;
  const open = new Map();        // instance id -> run in progress
  const closed = new Set();      // instances whose run has ended here: never begun again (not even once cleared away)
  let index = [];                // summaries of finished runs, newest first
  let sig = 0;                   // changes whenever something a page shows has changed
  let hsig = 0;                  // changes when a run begins, is ready or ends (the run history asks again then)
  let timer = null, busy = false, lastSave = 0;

  const modelOf = id => ((ctx.lib && ctx.lib()) || { models: [] }).models.find(m => m.id === id) || null;
  const engineName = id => (ctx.engines.load().find(m => m.id === id) || {}).name || id;

  // The settings a run was started with: its command line without the parts that change every time (the model's own
  // path, the port), so two runs with the same settings match.
  function settingsOf(inst, model) {
    const args = (inst.args || []).map(a => String(a));
    const file = model && model.file ? String(model.file) : null;
    return args.map(a => {
      let x = a;
      if (file && x.includes(file)) x = x.split(file).join('{model}');
      if (inst.port && (x === String(inst.port) || x.endsWith(`:${inst.port}`))) x = x.replace(String(inst.port), '{port}');
      return x;
    });
  }

  // the small form kept in memory and listed: no samples, requests, command, settings, logs or the engine's last words
  function summaryOf(r) {
    const { samples, requests, command, values, extra, logs, ...s } = r;   // eslint-disable-line no-unused-vars
    if (s.end && s.end.detail) { const { detail, ...e } = s.end; s.end = e; }   // eslint-disable-line no-unused-vars
    return s;
  }

  // the figures of a run, worked out again from its samples and requests
  function tally(r) {
    const ready = r.samples.filter(x => !r.readyAt || x.t >= r.readyAt);
    r.vramMb = r.vramBaseMb == null ? null : median(ready.map(x => (x.vram == null ? null : Math.max(0, x.vram - r.vramBaseMb))));
    r.peakVramMb = r.vramBaseMb == null ? null : max(r.samples.map(x => (x.vram == null ? null : Math.max(0, x.vram - r.vramBaseMb))));
    r.ramMb = median(ready.map(x => x.ram)); r.peakRamMb = max(r.samples.map(x => x.ram));
    r.sysRamMb = median(ready.map(x => x.sysRam));
    r.gpuUtil = mean(ready.map(x => x.util)); r.peakTemp = max(r.samples.map(x => x.temp)); r.watts = mean(ready.map(x => x.watts)); r.peakWatts = max(r.samples.map(x => x.watts));
    const ok = r.requests.filter(q => q.status >= 200 && q.status < 300);
    r.requestCount = r.requests.length; r.failedCount = r.requests.length - ok.length;
    r.tokensOut = ok.reduce((a, q) => a + (q.completion || 0), 0); r.tokensIn = ok.reduce((a, q) => a + (q.prompt || 0), 0);
    // the counts kept since the start (past the last 500 requests kept one by one)
    if (r.count) Object.assign(r, { requestCount: r.count.req, failedCount: r.count.fail, tokensIn: r.count.tin, tokensOut: r.count.tout, ctxUsed: r.count.ctx || null });
    r.tps = r1(median(ok.map(q => q.tps))); r.avgTps = r1(mean(ok.map(q => q.tps))); r.bestTps = r1(max(ok.map(q => q.tps)));
    r.firstMs = median(ok.map(q => q.firstMs)); r.promptTps = r1(median(ok.map(q => q.promptTps)));
    for (const k of ['vramMb', 'peakVramMb', 'ramMb', 'peakRamMb', 'sysRamMb', 'gpuUtil', 'watts', 'firstMs']) if (r[k] != null) r[k] = Math.round(r[k]);
    return r;
  }

  function begin(inst) {
    const model = modelOf(inst.model);
    const seen = ctx.gpusSeen && ctx.gpusSeen(); const gpus = (seen && seen.length ? seen : lastGpus) || [];   // the newest reading: another program may have taken memory since the last sample
    const others = [...open.values()].filter(r => !r.endedAt);
    const r = {
      id: inst.id, engine: inst.engine, engineName: inst.engineName || engineName(inst.engine), model: inst.model, modelName: inst.modelName || (model && model.name) || inst.model,
      kind: inst.kind, format: model ? model.format : inst.format || null, quant: model ? model.quant : null, sizeBytes: model ? model.size : null,
      program: inst.exe ? path.basename(String(inst.exe)) : null, settings: settingsOf(inst, model),
      viaVm: /^(wsl|docker)(\.exe)?$/i.test(path.basename(String(inst.exe || ''))) || inst.kind === 'service',
      gpu: gpus.length ? gpus.map(g => g.name).join(' + ') : null, vramTotalMb: gpus.length ? gpus.reduce((a, g) => a + g.totalMb, 0) : null,
      // the card's use just before this run: only meaningful when it began here (not found already running at a restart)
      vramBaseMb: inst.adopted || !gpus.length ? null : gpus.reduce((a, g) => a + (g.usedMb || 0), 0),
      startedAt: inst.startedAt || Date.now(), readyAt: inst.readyAt || null, loadMs: inst.readyAt ? inst.readyAt - inst.startedAt : null,
      endedAt: null, ended: null, shared: others.length > 0, engineVersion: null, failure: null,
      // how busy the computer already was just before the start: processor, memory, graphics card, other models loaded
      before: before(inst.startedAt || Date.now()),
      // the computer it ran on (kept with the run, so a run can be compared fairly with runs on other computers)
      host: { cpu: (os.cpus()[0] || {}).model || null, threads: os.cpus().length, ramMb: Math.round(os.totalmem() / 1048576), os: process.platform },
      // for the run history: the copy of the engine, the model's file, the settings and command it was started with,
      // how it was started (filled in by "started", or "found running" for one RoundHouse took back after a restart)
      engineExe: inst.engineExe || inst.exe || null, modelFile: model ? model.file || null : null, port: inst.port || null,
      values: inst.values || null, extra: inst.extra || '', command: inst.kind === 'service' ? null : [inst.exe, ...(inst.args || [])].filter(x => x != null).map(String),
      startedBy: inst.adopted ? { by: 'found-running' } : null, ctxSet: (inst.asked && inst.asked.context) || ctxSetting(inst.values), end: { how: 'running' },
      // spec section 28: what was asked of the engine for how the model loads, and what the engine said it uses
      asked: inst.asked || null, reported: inst.reported || null,
      logs: inst.log ? [{ kind: 'roundhouse', path: inst.log, from: 0 }] : [],
      count: { req: 0, fail: 0, tin: 0, tout: 0, ctx: 0 },
      samples: [], requests: [],
    };
    for (const o of others) o.shared = true;
    // the engine's version, read in the background (some engines take a moment to answer --version)
    try { const m = ctx.manifestOf && ctx.manifestOf(inst.engine); if (m && inst.exe && ctx.engines.version) Promise.race([ctx.engines.version(m, inst.exe), new Promise(res => setTimeout(() => res(null), 20000))]).then(v => { if (v) { r.engineVersion = String(v).slice(0, 80); sig++; } }).catch(() => {}); } catch { /* unknown */ }
    open.set(inst.id, r); sig++; hsig++;
    write(r);                                               // on disk from the start, so a restart never loses it
    return r;
  }

  // The logs that belong to a run: RoundHouse's own log for the start (all of it), and each of the engine's own log
  // files (the plug-in's "logFiles", filled with this start's values) that grew during the run, from the size it had at
  // the start. "to" is the size at the end; a run still going reads up to wherever the file is now.
  function logsOf(inst, endNow) {
    const size = f => { try { return fs.statSync(f).size; } catch { return null; } };
    const out = inst.log ? [{ kind: 'roundhouse', path: inst.log, from: 0, ...(endNow ? { to: size(inst.log) } : {}) }] : [];
    for (const pattern of inst.logPatterns || []) {
      let files = []; try { files = ctx.engines.glob(pattern, 50); } catch { /* unreadable folder */ }
      for (const f of files) {
        let st; try { st = fs.statSync(f); } catch { continue; }
        const from = (inst.logSizes && inst.logSizes[f]) || 0;
        if (!st.isFile() || st.size <= from || st.mtimeMs < (inst.startedAt || 0) - 2000 || out.length > 10) continue;
        out.push({ kind: 'engine', path: f, from, ...(endNow ? { to: st.size } : {}) });
      }
    }
    return out;
  }
  // The end of a run, as the runner tells it: how it ended, its logs, then the usual figures and the file.
  function close(inst) {
    const r = open.get(inst.id) || begin(inst); if (elsewhere(inst)) r.elsewhere = true;
    r.end = howEnded(inst); r.logs = logsOf(inst, true);
    if (inst.readyAt && !r.readyAt) { r.readyAt = inst.readyAt; r.loadMs = inst.readyAt - r.startedAt; }
    if (inst.status === 'failed') failed(r, inst);
    finish(r, inst.status === 'failed' ? 'failed' : 'stopped', inst.endedAt);
  }

  function failed(r, i) {
    r.failure = { phase: r.readyAt || i.readyAt ? 'running' : 'loading', kind: failKind(i.reason), exitCode: Number.isFinite(i.exitCode) ? i.exitCode : null, afterMs: (i.endedAt || Date.now()) - (r.startedAt || Date.now()) };
    r.reason = i.reason ? String(i.reason).slice(0, 500) : null;     // kept here for the page; never sent
  }
  function finish(r, how, at) {
    r.endedAt = at || (r.samples.length ? r.samples[r.samples.length - 1].t : Date.now()); r.ended = how;
    if (!r.end || r.end.how === 'running') r.end = { how: how === 'failed' ? (r.readyAt ? 'ended-by-itself' : 'never-ready') : 'stopped', ...(r.reason ? { reason: r.reason } : {}) };
    tally(r); write(r); open.delete(r.id); closed.add(r.id);
    try { bus().emit('run-finished', r); } catch { /* a listener must not break recording */ }
    index = [summaryOf(r), ...index.filter(x => x.id !== r.id)].sort((a, b) => b.startedAt - a.startedAt);
    prune();
    sig++; hsig++;
  }
  // Keeps the newest 50 runs of every engine and of every model: a run goes once it is older than both.
  function prune() {
    const n = new Map(), keep = new Set();
    for (const x of index) for (const k of [`e:${x.engine}`, `m:${x.model}`]) { const c = (n.get(k) || 0) + 1; n.set(k, c); if (c <= KEEP) keep.add(x.id); }
    const drop = index.filter(x => !keep.has(x.id)); if (!drop.length) return;
    forget(drop.map(x => x.id));
  }
  function forget(ids) {
    const gone = new Set(ids.filter(id => !open.has(id)));
    for (const id of gone) { try { fs.rmSync(path.join(DIR, `${String(id).replace(/[^\w.-]/g, '')}.json`), { force: true }); } catch { /* in use */ } }
    index = index.filter(x => !gone.has(x.id)); sig++; hsig++;
    return gone.size;
  }

  function write(r) {
    try {
      fs.mkdirSync(DIR, { recursive: true });
      const f = path.join(DIR, `${r.id}.json`);
      fs.writeFileSync(`${f}.tmp`, JSON.stringify(r)); fs.renameSync(`${f}.tmp`, f);
    } catch (e) { console.error('A run could not be saved:', e.message); }
  }
  const read = id => { if (!/^[\w.-]+$/.test(id)) return null; try { return JSON.parse(fs.readFileSync(path.join(DIR, `${id}.json`), 'utf8')); } catch { return null; } };

  // halves the samples by merging neighbours: a long run keeps its whole shape in a fixed number of points
  function thin(a) {
    const out = [];
    for (let i = 0; i < a.length; i += 2) {
      const x = a[i], y = a[i + 1]; if (!y) { out.push(x); continue; }
      const m = { t: x.t };
      for (const k of Object.keys(x)) if (k !== 't') m[k] = x[k] == null || y[k] == null ? (x[k] ?? y[k]) : (k === 'vram' || k === 'ram' || k === 'temp' ? Math.max(x[k], y[k]) : Math.round((x[k] + y[k]) / 2));
      out.push(m);
    }
    return out;
  }

  let lastGpus = null;
  const snaps = [];               // the computer's state at the last few samples (taken even when nothing runs)
  const BOOT = Date.now();
  const before = startedAt => { const s = [...snaps].reverse().find(x => x.t <= startedAt) || snaps[snaps.length - 1]; return s ? { ...s, t: undefined } : null; };
  // tasklist takes most of a second on Windows: the engines' memory is read every 12 seconds, the rest every 3
  let memCache = null, memAt = 0;
  async function memNow() { if (!memCache || Date.now() - memAt > 12000) { memAt = Date.now(); memCache = await memTable(WIN); } return memCache; }
  async function sample() {
    if (busy) return; busy = true;
    try {
      lastGpus = await ctx.gpus().catch(() => null) || lastGpus;
      // The runner's list is read after the wait for the graphics card (nvidia-smi can take seconds on a busy computer):
      // a run that began meanwhile must be in it, or it would be taken for one that has ended.
      const all = ctx.runner.list(); const byId = new Map(all.map(i => [i.id, i]));
      const list = all.filter(i => i.status === 'ready' || i.status === 'starting');
      const ids = new Set(list.map(i => i.id));
      // (the runner's "end" closes a run as it happens; this is for one it did not tell about)
      for (const [id, r] of [...open]) if (!ids.has(id)) { const i = byId.get(id); if (i) close(i); else finish(r, 'stopped'); }
      // a start that failed before a sample saw it: recorded too, once
      for (const i of all) if (i.status === 'failed' && (i.startedAt || 0) >= BOOT && !open.has(i.id) && !closed.has(i.id) && !index.some(x => x.id === i.id)) close(i);
      { const g0 = lastGpus || []; const ram0 = ctx.ram();
        snaps.push({ t: Date.now(), cpu: cpuNow(), ramUsedMb: ram0 ? ram0.totalMb - ram0.freeMb : null, ramTotalMb: ram0 ? ram0.totalMb : null,
          gpuUtil: g0.length ? Math.round(g0.reduce((a, x) => a + (x.util || 0), 0) / g0.length) : null, vramUsedMb: g0.length ? g0.reduce((a, x) => a + (x.usedMb || 0), 0) : null,
          models: open.size });
        if (snaps.length > 5) snaps.shift(); }
      if (!list.length) return;
      for (const i of list) if (!open.has(i.id) && !closed.has(i.id)) begin(i);
      const cpu = snaps[snaps.length - 1].cpu;
      const ram = ctx.ram(); const sysRam = ram ? ram.totalMb - ram.freeMb : null;
      const g = lastGpus || [];
      const vram = g.length ? g.reduce((a, x) => a + (x.usedMb || 0), 0) : null;
      const util = g.length ? Math.round(g.reduce((a, x) => a + (x.util || 0), 0) / g.length) : null;
      const temp = g.length ? Math.max(...g.map(x => x.temp || 0)) : null;
      const watts = g.some(x => x.watts != null) ? g.reduce((a, x) => a + (x.watts || 0), 0) : null;
      // the engine's processes, with everything they started
      let table = null, mem = null;
      try { [table, mem] = await Promise.all([ctx.platform.procs ? ctx.platform.procs() : null, memNow()]); } catch { /* none this time */ }
      const now = Date.now();
      for (const i of list) {
        const r = open.get(i.id); if (!r) continue;           // ended while the processes were read: its "end" closed it
        if (i.readyAt && !r.readyAt) { r.readyAt = i.readyAt; r.loadMs = i.readyAt - r.startedAt; sig++; hsig++; }
        let pram = null;
        if (i.pid && table) {
          const tree = ctx.platform.descendants(i.pid, table, i.created || i.startedAt);
          pram = Math.round([...tree].reduce((a, p) => a + (WIN || process.platform === 'darwin' ? (mem && mem.get(p)) || 0 : linuxRss(p)), 0));
        }
        r.samples.push({ t: now, vram, util, temp, watts, ram: pram || null, sysRam, cpu });
        if (r.samples.length > POINTS) r.samples = thin(r.samples);
        tally(r);
      }
      sig++;
      if (now - lastSave > SAVE_EVERY) { lastSave = now; for (const r of open.values()) write(r); }
    } catch (e) { console.error('Performance sample:', e.message); }
    finally { busy = false; }
  }

  function load() {
    let files = []; try { files = fs.readdirSync(DIR).filter(f => /^[\w.-]+\.json$/.test(f)); } catch { /* none yet */ }
    const live = new Map(ctx.runner.list().map(i => [i.id, i]));
    const all = [];
    for (const f of files) {
      const r = read(f.slice(0, -5)); if (!r) continue;
      if (!r.endedAt) {
        const i = live.get(r.id);
        if (i && (i.status === 'starting' || i.status === 'ready')) { open.set(r.id, r); continue; }     // still running: carry on with it
        if (i) { open.set(r.id, r); close(i); continue; }      // ended while RoundHouse was not running: the runner says how
        // not in the runner's list at all: its last sign of life is the last time the run was written
        r.endedAt = r.samples.length ? r.samples[r.samples.length - 1].t : r.startedAt; r.ended = 'unknown';
        r.end = { how: 'found-gone', reason: 'It ended while RoundHouse was not running, and RoundHouse has no word of how. Its log may say.' };
        r.logs = (r.logs || []).map(l => ({ ...l, to: l.to ?? (() => { try { return fs.statSync(l.path).size; } catch { return null; } })() }));
        tally(r); write(r);
      }
      all.push(summaryOf(r));
    }
    index = [...index.filter(x => !all.some(y => y.id === x.id)), ...all].sort((a, b) => b.startedAt - a.startedAt);
    prune();
  }

  // the small figures on each model card: its most recent run that answered something
  function summary() {
    const out = {};
    const add = r => {
      const o = out[r.model] || (out[r.model] = { runs: 0, tps: null, firstMs: null, vramMb: null, engineName: null, live: false, at: 0 });
      o.runs++;
      if (!r.endedAt) o.live = true;
      if (r.tps != null && r.startedAt > o.at) Object.assign(o, { tps: r.tps, firstMs: r.firstMs, vramMb: r.vramMb, engineName: r.engineName, at: r.startedAt });
      // per engine: its best measured speed for this model, and which engine ran it last (Start picks an engine with these)
      if (r.engine) {
        const e = (o.engines || (o.engines = {}))[r.engine] || (o.engines[r.engine] = { tps: null, runs: 0, at: 0 });
        e.runs++; if (r.tps != null && (e.tps == null || r.tps > e.tps)) e.tps = r.tps; if (r.startedAt > e.at) e.at = r.startedAt;
        if (r.startedAt > (o.lastAt || 0)) { o.lastAt = r.startedAt; o.lastEngine = r.engine; }
      }
      else if (o.vramMb == null && r.vramMb != null) o.vramMb = r.vramMb;
    };
    for (const r of index) add(r);
    for (const r of open.values()) add(summaryOf(r));
    return out;
  }

  return {
    ready: async () => {
      // the runner tells each start, readiness, stop and end as it happens, so the record is written as the run goes
      const ev = ctx.runner.events;
      if (ev) {
        ev.on('start', inst => { if (!open.has(inst.id)) begin(inst); });
        ev.on('ready', inst => { const r = open.get(inst.id); if (r && elsewhere(inst)) r.elsewhere = true;      // a service on another computer: this one's graphics card did not hold it
          if (r && !r.readyAt) { r.readyAt = inst.readyAt; r.loadMs = inst.readyAt - r.startedAt; sig++; hsig++; write(r); } });
        ev.on('reported', inst => { const r = open.get(inst.id); if (r) { r.reported = inst.reported; sig++; hsig++; write(r); } });
        // a setting changed while it ran, or the restart that changed it (engine spec section 29, lib/features/live.js)
        ev.on('changed', inst => { const r = open.get(inst.id); if (r) { r.changes = inst.changes || []; r.asked = inst.asked || r.asked; r.reported = inst.reported || r.reported; sig++; hsig++; write(r); } });
        ev.on('stopping', inst => { const r = open.get(inst.id); if (r) { r.stopWhy = inst.stopWhy; write(r); } });
        ev.on('end', inst => { if (!closed.has(inst.id)) close(inst); });
      }
      load(); timer = setInterval(sample, EVERY); timer.unref && timer.unref(); sample();
    },
    // how a run was started: from the start sheet, one click, Home, by an app asking for it by name, a test…
    started: (inst, { by, from } = {}) => { const r = open.get(inst.id); if (!r) return; r.startedBy = { by: String(by || 'feature'), ...(from ? { from: String(from) } : {}) }; hsig++; write(r); },
    quit: async () => { for (const r of open.values()) write(r); },
    afterRequest: x => {
      const r = open.get(x.instance); if (!r) return;
      { const u = x.usage || {}; const c = r.count || (r.count = { req: 0, fail: 0, tin: 0, tout: 0, ctx: 0 }); const ok = x.status >= 200 && x.status < 300;
        const pin = Number.isFinite(+u.prompt_tokens) ? +u.prompt_tokens : 0, pout = Number.isFinite(+u.completion_tokens) ? +u.completion_tokens : 0;
        c.req++; if (!ok) c.fail++; else { c.tin += pin; c.tout += pout; c.ctx = Math.max(c.ctx || 0, pin + pout); } }
      const ended = x.endedAt || Date.now(); const u = x.usage || {};
      const prompt = Number.isFinite(+u.prompt_tokens) ? +u.prompt_tokens : null;
      const completion = Number.isFinite(+u.completion_tokens) ? +u.completion_tokens : null;
      const genMs = x.stream && x.firstAt ? ended - x.firstAt : ended - x.startedAt;
      const firstMs = x.stream && x.firstAt ? x.firstAt - x.startedAt : null;
      r.requests.push({ t: x.startedAt, status: x.status || 0, stream: !!x.stream, path: x.path, kind: kindOf(String(x.path || ''), x.shape), turns: x.shape ? x.shape.messages : null, prompt, completion, totalMs: ended - x.startedAt, firstMs,
        tps: completion && genMs >= 30 ? r1(completion / (genMs / 1000)) : null,
        promptTps: prompt && firstMs && firstMs >= 5 ? r1(prompt / (firstMs / 1000)) : null });
      if (r.requests.length > REQS) r.requests = r.requests.slice(-REQS);
      tally(r); sig++;
    },
    status: () => ({ sig }),
    // for the run history (lib/features/history.js), which keeps no store of its own
    store: {
      list: () => [...[...open.values()].map(summaryOf), ...index].sort((a, b) => b.startedAt - a.startedAt),
      read: id => open.get(id) || read(id),
      live: id => open.has(id),
      logsNow: id => { const r = open.get(id); const i = r && ctx.runner.get(id); return i ? logsOf(i, false) : null; },
      forget: ids => forget(ids),
      sig: () => hsig,
      summary: () => summary(),
    },
    api: async ({ p, M, res }) => {
      if (p[0] !== 'perf') return false;
      if (p[1] === 'summary' && M === 'GET') return ctx.send(res, 200, { models: summary(), sig }), true;
      // (settings, values, extra arguments and command go to a page masked: lib/secrets.js)
      if (p[1] === 'runs' && M === 'GET') return ctx.send(res, 200, { runs: [...[...open.values()].map(summaryOf), ...index].sort((a, b) => b.startedAt - a.startedAt).map(maskRun), sig }), true;
      if (p[1] === 'model' && p[2] && M === 'GET') {
        const live = [...open.values()].filter(r => r.model === p[2]);
        return ctx.send(res, 200, { runs: [...live.map(summaryOf), ...index.filter(r => r.model === p[2])].map(maskRun), live: live.map(maskRun), sig }), true;
      }
      if (p[1] === 'run' && p[2]) {
        if (M === 'GET') { const r = open.get(p[2]) || read(p[2]); return r ? ctx.send(res, 200, maskRun(r)) : ctx.fail(res, 404, 'That run is no longer kept.'), true; }
        if (M === 'DELETE') {
          if (open.has(p[2])) return ctx.fail(res, 409, 'That model is still running. Stop it first.'), true;
          try { fs.rmSync(path.join(DIR, `${p[2].replace(/[^\w.-]/g, '')}.json`), { force: true }); } catch { /* gone */ }
          index = index.filter(r => r.id !== p[2]); sig++;
          return ctx.send(res, 200, { ok: true }), true;
        }
      }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
  };
};
module.exports.howEnded = howEnded;          // for the tests
module.exports.ctxSetting = ctxSetting;      // for "Explain what went wrong" (lib/features/explain.js)
