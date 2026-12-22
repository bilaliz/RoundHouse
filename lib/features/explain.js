// "Explain what went wrong": a run that ended by itself or never became ready is explained, first by RoundHouse alone
// (the lines that look like the trouble, and what was different from the last time the model worked), then, when the
// person asks, by a chat model on this computer that reads a compact case file built from the run's logs.
// The model is one already running, or one that last ran fine and fits in the memory free now, started only when the
// request says so ("start": true, sent by the "Start it and explain" button). A model started here is stopped again when
// the person says so, or after 5 minutes without use through RoundHouse. Nothing here stops a model it did not start,
// makes room for one, or sends log text anywhere but a model on this computer. The case file goes straight to the
// chosen instance (a process engine at its own port, a service at its recorded loopback address), never through the
// shared /v1 address, so nothing there (load on demand, its plan B, "the only model running") can send it elsewhere or
// start anything; when that instance is gone, the explanation fails and says so.
//   GET  /api/explain/run/<id>                 what RoundHouse can tell, the model choice, the saved explanation, the job
//   POST /api/explain/run/<id>                 { pick, start?, question? } asks for an explanation (or a follow-up)
//   GET  /api/explain/run/<id>/job             the explanation as it arrives
//   POST /api/explain/run/<id>/cancel          stops it
//   POST /api/explain/started/<instance>/stop  stops a model started for an explanation;  .../keep  keeps it running
// Saved explanations: data/explain/runs/<run id>.json (removed with the run). Models started here: data/explain/started.json.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const C = require('./explain/core');
const { ctxSetting } = require('./perf');

const IDLE_MS = +process.env.ROUNDHOUSE_EXPLAIN_IDLE_MS || C.IDLE_MS;     // a test sets a short one
const JOB_KEEP_MS = 30 * 60000;    // an ended explanation's job is kept this long in memory (it is saved with the run)
const FIRST_BYTE_MS = 180000, QUIET_MS = 90000, TOTAL_MS = 8 * 60000, TURNS = 4, QUESTION_MAX = 1000;
const MK = require('../../public/features/media-kinds.js');
// Turning thinking off: the fields a plug-in names for it ("answers": { "thinking": { "off": {…} } }, lib/answers.js),
// else, for the engines whose chat templates read it, chat_template_kwargs.enable_thinking, the field RoundHouse's own
// Ollama and Anthropic addresses already send them (lib/features/compat.js). Any other engine gets nothing extra.
const THINK_KWARGS = /^(llama-cpp|ik-llama-cpp|vllm[\w-]*|sglang[\w-]*)$/;
const LOOPBACK = h => /^(127\.\d+\.\d+\.\d+|localhost|::1|\[::1\])$/i.test(String(h || ''));
const SEND_PATH = '/v1/chat/completions';
const BY = { sheet: 'by the person, from the start sheet', 'one-click': 'by the person, with one click', home: 'by the person, from Home', again: 'by the person, again from its run history',
  default: "as the engine's default model", ondemand: 'by an app that asked for it by name', tools: 'by the person, from a coding tool', assist: 'for Chat helpers', autostart: 'automatically when RoundHouse started',
  compare: 'for a comparison', tests: 'for a model test', explain: 'to explain another run', 'found-running': 'it was already running when RoundHouse started', user: 'by the person' };
const HOW = { 'ended-by-itself': 'It became ready, then ended by itself.', 'never-ready': 'It ended before it became ready.', 'found-gone': 'It ended while RoundHouse was not running.',
  'stopped-by-you': 'The person stopped it.', 'stopped-by-roundhouse': 'RoundHouse stopped it.', stopped: 'It was stopped.', running: 'It is still running.' };
const err = (message, status = 409) => Object.assign(new Error(message), { status });
const secs = ms => (ms == null ? null : ms < 60000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60000)} min`);
const gbs = mbv => (mbv == null ? null : `${(mbv / 1024).toFixed(1)} GB`);

module.exports = ctx => {
  const DIR = path.join(ctx.DATA, 'explain'), RUNS = path.join(DIR, 'runs'), STARTED = path.join(DIR, 'started.json');
  const store = () => { const f = (ctx.features() || []).find(x => x.name === 'perf'); return f && f.store; };
  const jobs = new Map();            // run id -> the explanation being asked for (one at a time per run)
  const mine = new Map();            // instance id -> { lastUse, run, keep }   models started for an explanation
  const lastUse = new Map();         // instance id -> last request through RoundHouse, for "most recently used"
  const inflight = new Map();        // instance id -> requests going now (from any app)
  const using = new Set();           // instances an explanation is talking to now
  const cache = new Map();           // run id -> the lines read from its logs (a finished run's logs no longer change)
  const CACHE_RUNS = 3, CACHE_LINES = 60000;   // a few runs, and none whose logs make too many lines to keep in memory
  let sweptAt = 0;                   // when the last sweep ran (the tests wait for it instead of a fixed time)
  // written whole or not at all: a file cut by a crash would forget which models to stop
  const saveMine = () => { try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(`${STARTED}.tmp`, JSON.stringify(Object.fromEntries([...mine].filter(([, m]) => !m.keep)), null, 1)); fs.renameSync(`${STARTED}.tmp`, STARTED);
  } catch (e) { console.error(`Explain: ${e.message}`); } };
  const touch = id => { const m = mine.get(id); if (m) m.lastUse = Date.now(); };

  // ---- the run and its logs ----
  const runOf = id => { const s = store(); if (!s) throw err('The run history is not available.', 503); const r = s.read(id); if (!r) throw err('That run is no longer kept.', 404); return r; };
  const failedRun = r => /^(ended-by-itself|never-ready)$/.test(C.howOf(r));
  function logsOf(r) {
    const s = store(); const list = (!r.endedAt && s.logsNow(r.id)) || r.logs || [];
    return list.map((l, index) => ({ ...l, index, title: l.kind === 'roundhouse' ? "RoundHouse's log for this start" : `${r.engineName}'s own log (${path.basename(l.path)})` }));
  }
  function linesOf(r) {
    const logs = logsOf(r); const key = JSON.stringify(logs.map(l => [l.path, l.from, l.to]));
    const hit = cache.get(r.id); if (hit && hit.key === key && r.endedAt) return hit.read;
    const read = logs.map(l => ({ index: l.index, kind: l.kind, title: l.title, ...C.readLines(l) }));
    cache.delete(r.id);
    if (read.reduce((a, x) => a + x.lines.length, 0) <= CACHE_LINES) { cache.set(r.id, { key, read }); while (cache.size > CACHE_RUNS) cache.delete(cache.keys().next().value); }
    return read;
  }

  // ---- what RoundHouse can tell by itself ----
  function exitOf(r) {
    const code = r.end && Number.isFinite(r.end.exitCode) ? r.end.exitCode : null;
    return { code, hex: code != null && (code >>> 0) > 255 ? `0x${(code >>> 0).toString(16).toUpperCase()}` : null, words: code != null ? (ctx.runner.exitWhy && ctx.runner.exitWhy(code)) || null : null, reason: (r.end && r.end.reason) || r.reason || null };
  }
  // what is missing from the engine's install, when that is why the run ended (lib/installcheck.js reads it the same way
  // for a check and for a start)
  function incompleteOf(r) {
    if (!r || !failedRun(r)) return null;
    const text = C.troubleLines(linesOf(r).map(x => x.lines)).lines.map(l => l.text).join('\n');
    const gone = require('../installcheck').missingIn(text, r.end && Number.isFinite(r.end.exitCode) ? r.end.exitCode : null); return gone ? C.maskText(gone.say) : null;
  }
  function goodOf(r) { const s = store(); const g = C.lastGood(r, s.list()); return g ? s.read(g.id) || g : null; }
  function facts(r) {
    // a setting or argument that looks like a key, token, secret or password keeps its name, never its value
    const ex = exitOf(r), b = r.before || {}, values = Object.entries(C.maskValues(r.values)).filter(([, v]) => v !== '' && v != null && v !== false).map(([k, v]) => (v === true ? k : `${k} ${v}`));
    const ran = r.endedAt && r.startedAt ? r.endedAt - r.startedAt : null;
    return [
      ['Engine', `${r.engineName}${r.engineVersion ? ` (version ${r.engineVersion})` : ''}`], ['Engine program', r.engineExe],
      ['Model', [r.modelName, r.format ? `${String(r.format).toUpperCase()} file` : null, r.quant, r.sizeBytes ? `${(r.sizeBytes / 1e9).toFixed(1)} GB` : null].filter(Boolean).join(', ')],
      ['Settings', values.length ? values.join(' ') : "the engine's own defaults"], ['Extra arguments', r.extra ? C.maskText(r.extra) : null],
      ['Command', r.command ? C.maskArgs(r.command).map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ') : null],
      ['How it was started', (r.startedBy && (BY[r.startedBy.from] || BY[r.startedBy.by] || r.startedBy.by)) || null],
      ['How it ended', `${HOW[C.howOf(r)] || C.howOf(r)}${ran != null ? ` It ran for ${secs(ran)}.` : ''}`],
      ['Exit code', ex.code != null ? `${ex.code}${ex.hex ? ` (${ex.hex})` : ''}${ex.words ? `: ${ex.words}` : ''}` : null],
      ["RoundHouse's reason", ex.reason], ['Ready after', r.loadMs != null ? secs(r.loadMs) : 'it never became ready'],
      ['Requests answered while it ran', String(r.requestCount || 0)],
      ['Graphics card', r.gpu ? `${r.gpu}${r.vramTotalMb ? `, ${gbs(r.vramTotalMb)}` : ''}` : 'none recorded'],
      ['Graphics memory', b.vramUsedMb != null || r.peakVramMb != null ? [b.vramUsedMb != null ? `${gbs(b.vramUsedMb)} in use just before the start` : null, r.peakVramMb != null ? `this run added at most ${gbs(r.peakVramMb)}${r.shared ? ' (another model was loaded too)' : ''}` : null].filter(Boolean).join('; ') : null],
      ['Memory', [b.ramUsedMb != null && b.ramTotalMb ? `${gbs(b.ramUsedMb)} of ${gbs(b.ramTotalMb)} in use before the start` : null, r.peakRamMb != null ? `the engine used at most ${gbs(r.peakRamMb)}` : null].filter(Boolean).join('; ') || null],
      ['Other models loaded at the start', Number.isFinite(b.models) ? String(b.models) : null],
      ['Computer', r.host ? [r.host.os, r.host.cpu, r.host.ramMb ? `${gbs(r.host.ramMb)} memory` : null].filter(Boolean).join(', ') : null],
    ];
  }

  // ---- which model reads it ----
  // the same rule as the Chat page (public/features/media-kinds.js), with a model it must know
  const chatty = (i, model) => !!model && MK.canChat(i, model, ctx.manifestOf(i.engine));
  // Where an instance answers, reached straight: a process engine at its own port on this computer, a service at the
  // address RoundHouse recorded for it when that is a loopback address. Null for anything else (never sent to).
  function directOf(i) {
    if (!i) return null;
    if (i.kind === 'service') {
      const up = i.upstream; if (!up || !LOOPBACK(up.host) || !up.port) return null;
      const m = ctx.manifestOf(i.engine); const base = (m && m.service && m.service.openai) || '/v1';
      return { host: String(up.host).replace(/^\[|\]$/g, ''), port: up.port, path: `${up.prefix || ''}${base}${SEND_PATH.replace(/^\/v1/, '')}`, model: i.serviceModel || i.alias };
    }
    const host = ctx.runner.HOST || '127.0.0.1';
    if (!i.port || !LOOPBACK(host)) return null;
    return { host, port: i.port, path: SEND_PATH, model: i.servedAs && i.servedAs !== 'auto' ? i.servedAs : i.alias };
  }
  async function choice(r) {
    const s = store(); const runs = s.list(); const lib = ctx.lib().models; const modelBy = new Map(lib.map(m => [m.id, m]));
    const instances = ctx.runner.list().map(i => ({ id: i.id, status: i.status, model: i.model, engine: i.engine, modelName: i.modelName, engineName: i.engineName, alias: i.alias,
      local: !!directOf(ctx.runner.get(i.id)), chat: chatty(i, modelBy.get(i.model)), lastUse: lastUse.get(i.id) || i.readyAt || 0, busy: (inflight.get(i.id) || 0) > 0,
      ctx: ctxSetting(i.values) || ((s.read(i.id) || {}).ctxSet) || null }));
    const engines = []; const pairs = new Map();
    for (const x of runs) if (!pairs.has(x.engine)) pairs.set(x.engine, new Set()); for (const x of runs) pairs.get(x.engine).add(x.model);
    for (const [id, ms] of pairs) {
      const m = ctx.manifestOf(id); if (!m) { engines.push({ id, installed: false }); continue; }
      const ins = await ctx.installed(m, 1500).catch(() => ({ found: false }));
      const holds = {}; if (ins.found) for (const mid of ms) { const model = modelBy.get(mid); const why = model && ctx.autoHold ? ctx.autoHold(m, ins.exe, model) : null; if (why) holds[mid] = why; }
      engines.push({ id, name: m.name, kind: m.kind || 'process', installed: !!ins.found, holds, chat: MK.chatEngine(m) });
    }
    const gpus = await ctx.gpus().catch(() => []); const ram = ctx.ram();
    const free = { vramMb: gpus && gpus.length ? gpus.reduce((a, g) => a + Math.max(0, g.freeMb ?? g.totalMb - g.usedMb), 0) : null, ramMb: ram ? ram.freeMb : null };
    return C.choose({ failed: r && failedRun(r) ? { id: r.id, engine: r.engine, model: r.model } : null, instances, runs,
      models: lib.map(m => ({ id: m.id, name: m.name, size: m.size, label: m.meta && m.meta.params, chat: m.category === 'chat' && MK.chatModel(m), layers: m.meta && m.meta.layers })), engines, free });
  }
  const candView = c => ({ key: c.kind === 'running' ? `run:${c.instance}` : `start:${c.engine}:${c.model}`, kind: c.kind, instance: c.instance || null, model: c.model, engine: c.engine, modelName: c.modelName, engineName: c.engineName,
    tps: c.tps ?? null, loadMs: c.loadMs ?? null, at: c.at || null, fits: c.fits ?? null, params: c.params ? c.params.b : null, paramsText: C.paramsText(c.params), ctxUnknown: c.kind === 'running' && !c.ctx, sameEngine: !!c.sameEngine, failedPair: !!c.failedPair, busy: c.instance ? (inflight.get(c.instance) || 0) > 0 : false });
  const choiceView = ch => ({ running: ch.running.map(candView), start: ch.start.map(candView), slow: ch.slow.map(candView), best: ch.best ? candView(ch.best) : null, note: ch.note, decent: C.DECENT_TPS, small: C.SMALL_B });

  // ---- saved explanations ----
  const savedFile = id => path.join(RUNS, `${String(id).replace(/[^\w.-]/g, '')}.json`);
  const readSaved = id => { try { return JSON.parse(fs.readFileSync(savedFile(id), 'utf8')); } catch { return null; } };
  const writeSaved = (id, x) => { fs.mkdirSync(RUNS, { recursive: true }); fs.writeFileSync(`${savedFile(id)}.tmp`, JSON.stringify(x)); fs.renameSync(`${savedFile(id)}.tmp`, savedFile(id)); };
  // the actions for the steps, worked out when shown: which models run now decides "free graphics memory"
  function withActions(saved, r) {
    if (!saved || !saved.explanation || !saved.explanation.parsed) return saved;
    const running = ctx.runner.list().filter(i => i.status === 'ready' && !(saved.explanation.model && i.id === saved.explanation.model.instance && mine.has(i.id))).map(i => ({ id: i.id, modelName: i.modelName }));
    const setupNeeded = !!(r && ctx.autoHold && (() => { try { const m = ctx.manifestOf(r.engine); const model = ctx.lib().models.find(x => x.id === r.model); return m && model && /setup/i.test(ctx.autoHold(m, ctx.engines.resolveExe(m, (ctx.config.engines || {})[m.id]), model) || ''); } catch { return false; } })());
    const canStart = !!(r && ctx.lib().models.some(x => x.id === r.model));
    const e = saved.explanation;
    return { ...saved, explanation: { ...e, actions: (e.parsed.steps || []).map(st => C.actionFor(st, { running, canStart, setupNeeded, incomplete: !!incompleteOf(r) })) } };
  }

  // ---- talking to the model: straight to the chosen instance ----
  // The instance is looked up again just before sending: the same id, ready, and reachable on this computer. When it is
  // not, nothing is sent and nothing is started. The request is told to the other features as the gateway tells them
  // (the run history counts it, load on demand and this feature see the model is busy), without passing through it.
  function thinkingOff(i) {
    const m = ctx.manifestOf(i.engine); const off = m && m.answers && m.answers.thinking && m.answers.thinking.off;
    if (off && typeof off === 'object' && !Array.isArray(off)) return JSON.parse(JSON.stringify(off));
    return THINK_KWARGS.test(i.engine) ? { chat_template_kwargs: { enable_thinking: false } } : {};
  }
  // Streams the answer into job.text. Resolves once it has ended; rejects with a plain reason.
  function ask(chosenId, messages, job) {
    return new Promise((resolve, reject) => {
      const inst = ctx.runner.get(chosenId);
      const name = (job.model && job.model.modelName) || (inst && inst.modelName) || 'The model';
      if (!inst || inst.id !== chosenId || inst.status !== 'ready') return reject(err(`${name} is no longer running. Press Explain again.`));
      const to = directOf(inst);
      if (!to) return reject(err(`${name} is not on this computer, so RoundHouse does not send it the log. Choose another model.`));
      job.model = { instance: inst.id, model: inst.model, engine: inst.engine, modelName: inst.modelName, engineName: inst.engineName };
      const body = JSON.stringify({ ...thinkingOff(inst), model: to.model, messages, stream: true, stream_options: { include_usage: true }, temperature: 0.2, top_p: 0.9, max_tokens: C.ANSWER_TOKENS });
      // what the other features learn about the request, as the gateway would tell them (its shape, never its words)
      const seen = { shape: { messages: messages.length, tools: false, images: false, audio: false, json: false, maxTokens: C.ANSWER_TOKENS }, instance: inst.id, engine: inst.engine, model: inst.modelName, alias: inst.alias,
        path: SEND_PATH, method: 'POST', via: 'explain', stream: true, startedAt: Date.now(), firstAt: null, endedAt: null, status: 0, usage: null, client: 'RoundHouse (explain a run)', origin: '', retried: null };
      const others = () => (ctx.features() || []).filter(f => f.name !== 'explain');
      for (const f of others()) if (f.requestStarted) { try { f.requestStarted(seen); } catch { /* a feature must not break this */ } }
      const told = () => { if (seen.endedAt) return; seen.endedAt = Date.now(); for (const f of others()) if (f.afterRequest) { try { f.afterRequest(seen); } catch { /* same */ } } };
      let settled = false, quiet = null, sawEnd = false, buf = '';
      const finish = (e, v) => { if (settled) return; settled = true; clearTimeout(quiet); clearTimeout(first); clearTimeout(total); job.abort = null; told(); e ? reject(e) : resolve(v); };
      const req = http.request({ host: to.host, port: to.port, path: to.path, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Host: `${to.host}:${to.port}`, 'User-Agent': 'RoundHouse (explain a run)', Accept: 'text/event-stream' } }, res => {
        seen.status = res.statusCode;
        if (res.statusCode !== 200) {
          let t = ''; res.setEncoding('utf8'); res.on('data', d => { if (t.length < 20000) t += d; });
          res.on('end', () => { let m = ''; try { const j = JSON.parse(t); m = (j.error && (j.error.message || j.error)) || j.message || ''; } catch { m = t.slice(0, 300); } finish(err(`${inst.modelName} answered with an error (${res.statusCode})${m ? `: ${String(m).slice(0, 400)}` : ''}.`, 502)); });
          return;
        }
        res.setEncoding('utf8');
        // the quiet time counts from the first piece of the answer: until then the model may still be reading a long prompt
        const kick = () => { clearTimeout(quiet); quiet = setTimeout(() => { req.destroy(); finish(err(`${inst.modelName} stopped sending its answer for ${Math.round(QUIET_MS / 1000)} seconds.`, 504)); }, QUIET_MS); };
        res.on('data', d => {
          if (!seen.firstAt) { seen.firstAt = Date.now(); clearTimeout(first); }
          kick(); buf += d; const lines = buf.split(/\r?\n/); buf = lines.pop();
          for (const l of lines) {
            const m = l.match(/^data:\s*(.*)$/); if (!m) continue;
            if (m[1].trim() === '[DONE]') { sawEnd = true; continue; }
            let j; try { j = JSON.parse(m[1]); } catch { continue; }
            if (j.usage) seen.usage = j.usage;
            const c = j.choices && j.choices[0];
            if (j.error) { finish(err(`${inst.modelName} reported an error: ${String(j.error.message || j.error).slice(0, 300)}`, 502)); req.destroy(); return; }
            const piece = c && c.delta && typeof c.delta.content === 'string' ? c.delta.content : c && typeof c.text === 'string' ? c.text : '';
            if (piece) { if (job.state !== 'answering') job.state = 'answering'; job.text += piece; }
            if (c && c.finish_reason) sawEnd = true;
          }
        });
        res.on('aborted', () => finish(err(`${inst.modelName} stopped answering partway through. Its engine may have ended.`, 502)));
        res.on('error', () => finish(err(`${inst.modelName} stopped answering partway through. Its engine may have ended.`, 502)));
        res.on('close', () => { if (!res.complete) finish(err(`${inst.modelName} stopped answering partway through. Its engine may have ended.`, 502)); });
        res.on('end', () => (sawEnd || job.text ? finish(null, { complete: sawEnd }) : finish(err(`${inst.modelName} ended its answer without any text.`, 502))));
      });
      const total = setTimeout(() => { req.destroy(); finish(err(`${inst.modelName} took longer than ${Math.round(TOTAL_MS / 60000)} minutes, so RoundHouse stopped waiting.`, 504)); }, TOTAL_MS);
      const first = setTimeout(() => { req.destroy(); finish(err(`${inst.modelName} did not begin to answer within ${Math.round(FIRST_BYTE_MS / 60000)} minutes.`, 504)); }, FIRST_BYTE_MS);
      req.on('error', e => finish(err(`RoundHouse could not reach ${inst.modelName}: ${e.message}`, 502)));
      job.abort = () => { req.destroy(); finish(err('Cancelled.', 499)); };
      req.end(body);
    });
  }

  // ---- one explanation (or one follow-up question) ----
  const jobView = (j, since = 0) => (j ? { id: j.id, kind: j.kind, state: j.state, text: j.text.slice(since), length: j.text.length, error: j.error, model: j.model, startedModel: j.startedModel, busy: j.busy,
    at: j.at, ms: j.done ? j.done - j.at : Date.now() - j.at, loadMs: j.loadMs, question: j.question, cut: j.cut } : null);
  async function waitReady(id, ms, job) {
    for (const until = Date.now() + ms; Date.now() < until;) {
      if (job.cancelled) return false;
      const i = ctx.runner.get(id); if (!i || i.status === 'failed' || i.status === 'stopped') return false; if (i.status === 'ready') return true;
      await new Promise(r => setTimeout(r, 300));
    }
    return false;
  }
  async function run(r, job, pick, question) {
    let inst = null;
    try {
      if (pick.kind === 'running') {
        inst = ctx.runner.get(pick.instance);
        if (!inst || inst.status !== 'ready') throw err(`${pick.modelName} is no longer running. Press Explain again.`);
      } else {
        const s = store(); const from = s.read(pick.run) || {};
        job.state = 'starting';
        try { inst = await ctx.startModel({ engine: pick.engine, model: pick.model, values: from.values || {}, extra: from.extra || '', by: 'explain' }); }
        catch (e) { throw err(`RoundHouse could not start ${pick.modelName} on ${pick.engineName}: ${e.message}`, 503); }
        mine.set(inst.id, { lastUse: Date.now(), run: r.id, keep: false, modelName: inst.modelName, engineName: inst.engineName }); saveMine();
        job.startedModel = inst.id; job.state = 'loading';
        const m = ctx.manifestOf(pick.engine); const t0 = Date.now();
        const ok = await waitReady(inst.id, Math.min(((m && m.ready && +m.ready.timeoutSec) || 600) * 1000, 3600000), job);
        job.loadMs = Date.now() - t0;
        const now = ctx.runner.get(inst.id);
        if (!ok) {
          if (now && now.status === 'starting') { await ctx.stopModel(inst.id, { by: 'roundhouse', why: job.cancelled ? 'explain-done' : 'not-ready-in-time' }).catch(() => {}); mine.delete(inst.id); saveMine(); }
          if (job.cancelled) throw err('Cancelled.', 499);
          throw err(`${pick.modelName} did not become ready on ${pick.engineName}.${now && now.reason ? ` ${now.reason}` : ''}`, 503);
        }
        inst = now;
      }
      using.add(inst.id); touch(inst.id);
      job.model = { instance: inst.id, model: inst.model, engine: inst.engine, modelName: inst.modelName, engineName: inst.engineName };
      job.busy = (inflight.get(inst.id) || 0) > 0;
      // the case file, sized to the model's context; one not known is taken as the smallest usual one, and said
      const s = store(); const known = ctxSetting(inst.values) || ((s.read(inst.id) || {}).ctxSet) || null;
      const window = known || C.UNKNOWN_CTX;
      const saved = readSaved(r.id) || {};
      const turns = (saved.turns || []).slice(-TURNS);
      const prior = question ? [...(saved.explanation && saved.explanation.text ? [saved.explanation.text] : []), ...turns.flatMap(t => [t.q, t.a || ''])].join('\n') : '';
      const budget = Math.min(C.CASE_MAX_TOKENS, window - C.ANSWER_TOKENS - C.PROMPT_TOKENS - C.tokensOf(prior) - C.tokensOf(question || ''));
      if (budget < 600) throw err(known ? `${inst.modelName} runs with a context of ${window.toLocaleString('en-US')} tokens, too small to read the log${question ? ' and this conversation' : ''}. Choose another model, or start it with a longer context.`
        : `RoundHouse does not know how much text ${inst.modelName} can read at once, and the smallest usual length (${window.toLocaleString('en-US')} tokens) is too small for the log${question ? ' and this conversation' : ''}. Choose another model, or start this one with its context length set.`);
      const read = linesOf(r); const failed = failedRun(r);
      const good = failed ? goodOf(r) : null;
      const cf = C.buildCase({ facts: facts(r), diffs: good ? C.differences(r, good) : [], good: good ? { when: (d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)(new Date(good.endedAt || good.startedAt)), engineName: good.engineName } : null,
        trouble: C.troubleLines(read.map(x => x.lines)).lines, logs: read, budget });
      job.cut = cf.cut && !known ? `RoundHouse does not know how much text ${inst.modelName} can read at once, so it took the smallest usual length (${window.toLocaleString('en-US')} tokens). ${cf.note}` : cf.note;
      const caseText = `CASE FILE\n\n${cf.text}`;
      let messages;
      if (!question) messages = [{ role: 'system', content: C.PROMPT }, { role: 'user', content: `${caseText}\n\n${C.QUESTION}` }];
      else {
        messages = [{ role: 'system', content: `${C.PROMPT.split('\n').slice(0, 2).join('\n')}\n${C.FOLLOW_UP}` }, { role: 'user', content: `${caseText}\n\n${saved.explanation ? C.QUESTION : 'The person has a question about this run.'}` }];
        if (saved.explanation && saved.explanation.text) messages.push({ role: 'assistant', content: saved.explanation.text });
        else messages.push({ role: 'assistant', content: 'I have read the case file. What would you like to know?' });
        for (const t of turns) if (t.a) messages.push({ role: 'user', content: t.q }, { role: 'assistant', content: t.a });
        messages.push({ role: 'user', content: question });
      }
      job.state = 'reading';
      const got = await ask(inst.id, messages, job);
      // what was read and kept: no thinking, and no value that looks like a secret
      const answerText = C.maskText(C.stripThinking(job.text));
      if (!answerText.trim()) throw err(`${job.model.modelName} spent its whole answer thinking and wrote no ${question ? 'answer' : 'explanation'}. Ask again, or choose another model.`, 502);
      job.done = Date.now(); job.state = 'done'; job.complete = got.complete;
      const evid = (quotes) => quotes.map(q => { const c = C.checkQuote(q, read.map(x => x.lines)); return { quote: C.maskText(q), found: c.found, exact: !!c.exact, log: c.found ? c.log : null, offset: c.found ? c.offset : null, line: c.found ? c.text : null }; });
      const model = { ...job.model, startedHere: !!job.startedModel };
      if (!question) {
        const parsed = C.parseAnswer(answerText);
        const quotes = parsed.parsed ? parsed.evidence : answerText.split(/\r?\n/).filter(l => /^\s*>\s?\S/.test(l)).map(C.unquote).filter(Boolean).slice(0, 6);
        writeSaved(r.id, { explanation: { at: job.at, ms: job.done - job.at, model, text: answerText, parsed: parsed.parsed ? { cause: parsed.cause, steps: parsed.steps, sure: parsed.sure, level: parsed.level } : null,
          evidence: evid(quotes), cut: job.cut, complete: got.complete }, turns: [] });
      } else {
        const a = answerText;
        const quotes = a.split(/\r?\n/).filter(l => /^\s*>\s?\S/.test(l)).map(C.unquote).filter(Boolean).slice(0, 6);
        writeSaved(r.id, { ...saved, turns: [...(saved.turns || []), { q: question, a, at: job.at, ms: job.done - job.at, model, evidence: evid(quotes) }].slice(-12) });
      }
    } catch (e) {
      job.done = Date.now(); job.state = job.cancelled ? 'cancelled' : 'failed'; job.error = job.cancelled ? null : e.message;
      if (question && !job.cancelled) { const saved = readSaved(r.id) || {}; try { writeSaved(r.id, { ...saved, turns: [...(saved.turns || []), { q: question, a: '', error: e.message, at: job.at }].slice(-12) }); } catch { /* shown anyway */ } }
    } finally {
      if (inst) { using.delete(inst.id); touch(inst.id); }
    }
  }

  async function view(r) {
    const failed = failedRun(r);
    const read = linesOf(r);
    const t = failed ? C.troubleLines(read.map(x => x.lines)) : { lines: [], total: 0 };
    const good = failed ? goodOf(r) : null;
    const diffs = good ? C.differences(r, good) : [];
    let saved = readSaved(r.id);
    return { run: r.id, failed, exit: exitOf(r), incomplete: failed ? incompleteOf(r) : null,
      trouble: t.lines.map(l => ({ log: l.log, kind: l.kind, offset: l.offset, text: C.maskText(l.text), count: l.count })), troubleTotal: t.total, logs: read.map(x => ({ index: x.index, kind: x.kind, title: x.title, skipped: x.skipped, gone: !!x.gone })),
      lastGood: good ? { id: good.id, at: good.endedAt || good.startedAt, engine: good.engine, engineName: good.engineName, sameEngine: good.engine === r.engine } : null,
      diffs: diffs.map(d => ({ what: d.what, now: d.now, then: d.then, flag: d.flag || null, text: C.diffText(d) })),
      choice: choiceView(await choice(r)), saved: (saved = withActions(saved, r)), job: jobView(jobs.get(r.id)),
      started: [...mine].filter(([, m]) => !m.keep).map(([id, m]) => ({ id, run: m.run, modelName: m.modelName, engineName: m.engineName, lastUse: m.lastUse, idleMs: IDLE_MS })) };
  }

  // ---- models started here: stopped after a while without use ----
  function sweep() {
    let changed = false;
    for (const [id] of mine) { const i = ctx.runner.get(id); if (!i || (i.status !== 'ready' && i.status !== 'starting')) { mine.delete(id); changed = true; } }
    for (const id of C.dueToStop(mine, Date.now(), IDLE_MS, x => (inflight.get(x) || 0) > 0 || using.has(x) || ctx.runner.get(x).status !== 'ready')) {
      const m = mine.get(id); mine.delete(id); changed = true;
      console.log(`Explain: stopping ${m.modelName}: started to explain a run, not used for ${Math.round(IDLE_MS / 60000) || '<1'} min`);
      ctx.stopModel(id, { by: 'roundhouse', why: 'explain-done' }).catch(e => console.error(`Explain: ${e.message}`));
    }
    if (changed) saveMine();
    // saved explanations of runs that are no longer kept go with them
    // (one list of the runs kept, not one run read per file)
    try {
      const s = store(); if (s) { const kept = new Set(s.list().map(x => x.id)); for (const [r, j] of jobs) if (!j.done) kept.add(r);   // (one being written now stays)
        for (const f of fs.readdirSync(RUNS)) { const id = f.replace(/\.json$/, ''); if (/\.json$/.test(f) && !kept.has(id)) { fs.rmSync(path.join(RUNS, f), { force: true }); cache.delete(id); } }
        for (const [id, j] of jobs) if (j.done && !kept.has(id)) jobs.delete(id); }
    } catch { /* none yet */ }
    // explanations that ended a while ago are only kept on disk; the jobs of runs no longer kept go too
    const now = Date.now(); for (const [id, j] of jobs) if (j.done && now - j.done > JOB_KEEP_MS) jobs.delete(id);
    sweptAt = now;
  }
  let timer = null;

  return {
    ready: async () => {
      try { for (const [id, m] of Object.entries(JSON.parse(fs.readFileSync(STARTED, 'utf8')))) { const i = ctx.runner.get(id); if (i && (i.status === 'ready' || i.status === 'starting')) mine.set(id, { ...m, lastUse: Date.now() }); } } catch { /* none yet */ }
      saveMine();
      timer = setInterval(sweep, Math.max(250, Math.min(10000, IDLE_MS / 4))); timer.unref();
    },
    quit: async () => { clearInterval(timer); },
    requestStarted: x => { lastUse.set(x.instance, Date.now()); inflight.set(x.instance, (inflight.get(x.instance) || 0) + 1); touch(x.instance); },
    afterRequest: x => { lastUse.set(x.instance, Date.now()); inflight.set(x.instance, Math.max(0, (inflight.get(x.instance) || 1) - 1)); touch(x.instance); },
    // for Add an engine's helper (lib/features/addengine.js): the same choice of a model on this computer, with no failed run
    choose: () => choice(null),
    status: () => ({ sweptAt, started: [...mine].filter(([, m]) => !m.keep).map(([id, m]) => ({ id, run: m.run, modelName: m.modelName, lastUse: m.lastUse })), idleMs: IDLE_MS, going: [...jobs].filter(([, j]) => !j.done).map(([id]) => id) }),
    api: async ({ p, M, body, url, res }) => {
      if (p[0] !== 'explain') return false;
      try {
        if (p[1] === 'started' && p[2] && (p[3] === 'stop' || p[3] === 'keep') && M === 'POST') {
          const m = mine.get(p[2]); if (!m) throw err('RoundHouse did not start that model for an explanation, or it has stopped already.', 404);
          if (p[3] === 'keep') { mine.delete(p[2]); saveMine(); ctx.send(res, 200, { kept: true }); return true; }
          mine.delete(p[2]); saveMine(); await ctx.stopModel(p[2], { by: 'roundhouse', why: 'explain-done' });
          ctx.send(res, 200, { stopped: true }); return true;
        }
        if (p[1] !== 'run' || !p[2]) throw err('Not found.', 404);
        const r = runOf(p[2]);
        if (!p[3] && M === 'GET') { ctx.send(res, 200, await view(r)); return true; }
        if (p[3] === 'job' && M === 'GET') { const since = +url.searchParams.get('since') || 0; ctx.send(res, 200, { job: jobView(jobs.get(r.id), since) }); return true; }
        if (p[3] === 'cancel' && M === 'POST') {
          const j = jobs.get(r.id); if (j && !j.done) { j.cancelled = true; if (j.abort) j.abort(); }
          ctx.send(res, 200, { job: jobView(j) }); return true;
        }
        if (!p[3] && M === 'POST') {
          const going = jobs.get(r.id); if (going && !going.done) throw err('This run is being explained already. Wait for it, or cancel it.');
          const question = body.question != null ? String(body.question).trim().slice(0, QUESTION_MAX) : null;
          if (body.question != null && !question) throw err('Type a question first.', 400);
          if (!question && !failedRun(r)) throw err('Only a run that ended by itself or never became ready is explained. Ask a question about this one instead.', 400);
          // the job is taken before anything is awaited, so a second request at the same moment (a double click) is refused
          const job = { id: `${Date.now().toString(36)}`, kind: question ? 'followup' : 'explain', state: 'starting', text: '', error: null, at: Date.now(), done: null, model: null, startedModel: null, busy: false, question, abort: null, cancelled: false };
          jobs.set(r.id, job);
          let pick;
          try {
          // the model is checked against RoundHouse's own choice now, never taken from the page as it is
          const ch = await choice(r); const want = body.pick || {};
          const all = [...ch.running, ...ch.start, ...ch.slow];
          pick = want.kind === 'running' ? ch.running.find(c => c.instance === want.instance) : want.kind === 'start' ? [...ch.start, ...ch.slow].find(c => c.engine === want.engine && c.model === want.model) : null;
          // a follow-up with no model named keeps talking to the model that gave the explanation, while it runs; never
          // to another one the page did not name
          if (!pick && !want.kind && question) { const sv = readSaved(r.id); const inst = sv && sv.explanation && sv.explanation.model && sv.explanation.model.instance; pick = ch.running.find(c => c.instance === inst) || null;
            if (!pick) throw err(ch.best && ch.best.kind === 'start' ? `RoundHouse would have to start ${ch.best.modelName} for this. Press "Start it and ask" to let it.` : all.length ? 'Choose which model answers.' : 'There is no model RoundHouse can use for this yet. Start any chat model, then try again.'); }
          if (!pick) throw err(all.length ? 'That model cannot be used for this now. Choose another.' : 'There is no model RoundHouse can use for this yet. Start any chat model, then try again.');
          if (pick.kind === 'start' && body.start !== true) throw err(`RoundHouse would have to start ${pick.modelName} for this. Press "Start it and explain" to let it.`);
          if (job.cancelled) throw err('Cancelled.', 499);
          } catch (e) { if (jobs.get(r.id) === job) { if (going) jobs.set(r.id, going); else jobs.delete(r.id); } throw e; }
          run(r, job, pick, question).catch(() => {});
          ctx.send(res, 200, { job: jobView(job) }); return true;
        }
        throw err('Not found.', 404);
      } catch (e) { if (!res.headersSent) ctx.send(res, e.status || 500, { error: e.message }); return true; }
    },
  };
};
