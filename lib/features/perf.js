// Performance history: every time a model runs (a "run": one engine, one model, one set of settings, from start to stop)
// is recorded with how long it took to load, how fast it answered, and what it used of the graphics card, memory and
// processor while it ran. A run in progress is sampled every few seconds; each one is kept as data/metrics/runs/<id>.json
// (the latest 500), so it can be looked at again and compared with others: another engine on the same model, other
// settings, or another model altogether.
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
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const EVERY = 3000;          // a sample while something is loaded
const POINTS = 600;          // samples kept per run; past that, neighbours are merged (so a long run keeps its shape)
const REQS = 500;            // requests kept per run
const KEEP = 500;            // runs kept
const SAVE_EVERY = 30000;    // a run in progress is written this often, so a restart loses little

const median = a => { const v = a.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const mean = a => { const v = a.filter(x => x != null && Number.isFinite(x)); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; };
const max = a => { const v = a.filter(x => x != null && Number.isFinite(x)); return v.length ? Math.max(...v) : null; };
// what kind of work a request was, from its address and its shape (never from its words)
function kindOf(p, shape) {
  const k = /\/embeddings$/.test(p) ? 'embeddings' : /\/audio\/transcriptions|\/audio\/translations/.test(p) ? 'transcription' : /\/audio\/speech/.test(p) ? 'speech'
    : /\/images\//.test(p) ? 'image' : /\/(rerank|score|classify)$/.test(p) ? 'rerank' : /\/completions$/.test(p) && !/chat/.test(p) ? 'completion' : 'chat';
  if (k !== 'chat' || !shape) return k;
  return shape.tools ? 'tools' : shape.images ? 'vision' : shape.json ? 'json' : shape.messages > 2 ? 'conversation' : 'chat';
}
// why a start failed, as a category (the message itself can hold paths and names, so it stays here)
const FAILS = [[/ran out of memory|out of memory/i, 'out-of-memory'], [/port/i, 'port-in-use'], [/could not read this model|format or version/i, 'model-not-readable'],
  [/did not accept one of the options/i, 'bad-option'], [/was not found|not have it/i, 'missing-file'], [/Hugging Face|API key|token/i, 'needs-sign-in'],
  [/DLL|runtime/i, 'missing-runtime'], [/processor instructions/i, 'cpu-unsupported'], [/C compiler|missing a package/i, 'incomplete-install'],
  [/ended from outside|closed or restarted|stopped answering|unloaded/i, 'ended-outside'], [/timed? ?out|did not answer|took too long/i, 'timeout']];
const failKind = why => { for (const [re, k] of FAILS) if (re.test(String(why || ''))) return k; return 'other'; };
const r1 = x => (x == null ? null : Math.round(x * 10) / 10);

// processor use of the whole computer since the last call, 0-100
let lastCpu = null;
function cpuNow() {
  const t = os.cpus().reduce((a, c) => { const tot = Object.values(c.times).reduce((x, y) => x + y, 0); return { idle: a.idle + c.times.idle, total: a.total + tot }; }, { idle: 0, total: 0 });
  const prev = lastCpu; lastCpu = t;
  if (!prev || t.total <= prev.total) return null;
  return Math.round(100 * (1 - (t.idle - prev.idle) / (t.total - prev.total)));
}

// memory in use per process (MB): Windows from tasklist, Linux from /proc
function memTable(WIN) {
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
  let index = [];                // summaries of finished runs, newest first
  let sig = 0;                   // changes whenever something a page shows has changed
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

  function summaryOf(r) {
    const { samples, requests, ...s } = r;   // eslint-disable-line no-unused-vars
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
    r.tps = r1(median(ok.map(q => q.tps))); r.bestTps = r1(max(ok.map(q => q.tps)));
    r.firstMs = median(ok.map(q => q.firstMs)); r.promptTps = r1(median(ok.map(q => q.promptTps)));
    for (const k of ['vramMb', 'peakVramMb', 'ramMb', 'peakRamMb', 'sysRamMb', 'gpuUtil', 'watts', 'firstMs']) if (r[k] != null) r[k] = Math.round(r[k]);
    return r;
  }

  function begin(inst) {
    const model = modelOf(inst.model);
    const gpus = lastGpus || [];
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
      samples: [], requests: [],
    };
    for (const o of others) o.shared = true;
    // the engine's version, read in the background (some engines take a moment to answer --version)
    try { const m = ctx.manifestOf && ctx.manifestOf(inst.engine); if (m && inst.exe && ctx.engines.version) Promise.race([ctx.engines.version(m, inst.exe), new Promise(res => setTimeout(() => res(null), 20000))]).then(v => { if (v) { r.engineVersion = String(v).slice(0, 80); sig++; } }).catch(() => {}); } catch { /* unknown */ }
    open.set(inst.id, r); sig++;
    return r;
  }

  function failed(r, i) {
    r.failure = { phase: r.readyAt || i.readyAt ? 'running' : 'loading', kind: failKind(i.reason), exitCode: Number.isFinite(i.exitCode) ? i.exitCode : null, afterMs: (i.endedAt || Date.now()) - (r.startedAt || Date.now()) };
    r.reason = i.reason ? String(i.reason).slice(0, 500) : null;     // kept here for the page; never sent
  }
  function finish(r, how) {
    r.endedAt = r.samples.length ? r.samples[r.samples.length - 1].t : Date.now(); r.ended = how;
    tally(r); write(r); open.delete(r.id);
    try { bus().emit('run-finished', r); } catch { /* a listener must not break recording */ }
    index = [summaryOf(r), ...index.filter(x => x.id !== r.id)];
    if (index.length > KEEP) { for (const old of index.slice(KEEP)) { try { fs.rmSync(path.join(DIR, `${old.id}.json`), { force: true }); } catch { /* in use */ } } index = index.slice(0, KEEP); }
    sig++;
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
      const list = ctx.runner.list().filter(i => i.status === 'ready' || i.status === 'starting');
      const ids = new Set(list.map(i => i.id));
      lastGpus = await ctx.gpus().catch(() => null) || lastGpus;
      const all = ctx.runner.list(); const byId = new Map(all.map(i => [i.id, i]));
      for (const [id, r] of open) if (!ids.has(id)) { const i = byId.get(id); if (i && i.status === 'failed') failed(r, i); finish(r, i && i.status === 'failed' ? 'failed' : 'stopped'); }
      // a start that failed before a sample saw it: recorded too, once
      for (const i of all) if (i.status === 'failed' && (i.startedAt || 0) >= BOOT && !open.has(i.id) && !index.some(x => x.id === i.id)) { const r = begin(i); failed(r, i); finish(r, 'failed'); }
      { const g0 = lastGpus || []; const ram0 = ctx.ram();
        snaps.push({ t: Date.now(), cpu: cpuNow(), ramUsedMb: ram0 ? ram0.totalMb - ram0.freeMb : null, ramTotalMb: ram0 ? ram0.totalMb : null,
          gpuUtil: g0.length ? Math.round(g0.reduce((a, x) => a + (x.util || 0), 0) / g0.length) : null, vramUsedMb: g0.length ? g0.reduce((a, x) => a + (x.usedMb || 0), 0) : null,
          models: open.size });
        if (snaps.length > 5) snaps.shift(); }
      if (!list.length) return;
      for (const i of list) if (!open.has(i.id)) begin(i);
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
        const r = open.get(i.id);
        if (i.readyAt && !r.readyAt) { r.readyAt = i.readyAt; r.loadMs = i.readyAt - r.startedAt; sig++; }
        let pram = null;
        if (i.pid && table) {
          const tree = ctx.platform.descendants(i.pid, table, i.created || i.startedAt);
          pram = Math.round([...tree].reduce((a, p) => a + (WIN ? (mem && mem.get(p)) || 0 : linuxRss(p)), 0));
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
        if (live.has(r.id)) { open.set(r.id, r); continue; }     // still running: carry on with it
        r.endedAt = r.samples.length ? r.samples[r.samples.length - 1].t : r.startedAt; r.ended = 'unknown'; tally(r); write(r);
      }
      all.push(summaryOf(r));
    }
    index = all.sort((a, b) => b.startedAt - a.startedAt);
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
    ready: async () => { load(); timer = setInterval(sample, EVERY); timer.unref && timer.unref(); sample(); },
    quit: async () => { for (const r of open.values()) write(r); },
    afterRequest: x => {
      const r = open.get(x.instance); if (!r) return;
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
    api: async ({ p, M, res }) => {
      if (p[0] !== 'perf') return false;
      if (p[1] === 'summary' && M === 'GET') return ctx.send(res, 200, { models: summary(), sig }), true;
      if (p[1] === 'runs' && M === 'GET') return ctx.send(res, 200, { runs: [...[...open.values()].map(summaryOf), ...index].sort((a, b) => b.startedAt - a.startedAt), sig }), true;
      if (p[1] === 'model' && p[2] && M === 'GET') {
        const live = [...open.values()].filter(r => r.model === p[2]);
        return ctx.send(res, 200, { runs: [...live.map(summaryOf), ...index.filter(r => r.model === p[2])], live, sig }), true;
      }
      if (p[1] === 'run' && p[2]) {
        if (M === 'GET') { const r = open.get(p[2]) || read(p[2]); return r ? ctx.send(res, 200, r) : ctx.fail(res, 404, 'That run is no longer kept.'), true; }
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
