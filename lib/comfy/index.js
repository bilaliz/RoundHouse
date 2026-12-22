// The ComfyUI driver (engine spec section 30). ComfyUI has no "model + prompt" call and no OpenAI-style address: it runs
// workflows. This is the part of RoundHouse that speaks its own interface, for a plug-in that says
// "service": { "driver": "comfyui" }:
//   - models: the files ComfyUI lists in its model folders (GET /models, /models/<folder>), each matched to a workflow
//     template by its folder, its name and what GET /object_info/<node> says this ComfyUI can run;
//   - load: there is nothing to load (ComfyUI loads a model's files when a workflow first uses them), so a start only
//     checks that ComfyUI still lists the file and a template still fits;
//   - unload (Stop): POST /free, only when the person pressed Stop, a RoundHouse job ran, ComfyUI's queue is empty and the
//     newest job in its history is RoundHouse's own (ComfyUI cannot unload one model: /free drops all it holds);
//   - answer: POST /v1/images/generations at the shared address fills the template, posts it to /prompt with RoundHouse's
//     client id and its own prompt id, follows /ws for progress, polls /history/<id> for the result, fetches each picture
//     with /view and answers in OpenAI's shape.
// Only loopback addresses are ever used. Every GET it sends changes nothing in ComfyUI; the only POSTs are /prompt (a
// workflow built from a template), /upload/image (a picture the person or an app gave to start from), /interrupt and /queue {delete} for RoundHouse's own job, and /free as above.
'use strict';
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const T = require('./templates');
const SV = require('../../public/features/media-videos.js');
const Own = require('./own');
const W = require('./workflows');
const { Readable } = require('stream');

const CLIENT = `roundhouse-${crypto.randomBytes(6).toString('hex')}`;   // this hub's client id in ComfyUI
const FOLDERS = ['checkpoints', 'diffusion_models', 'unet', 'unet_gguf'];
const GROUP = { unet: 'diffusion_models', unet_gguf: 'diffusion_models' };   // ComfyUI lists the same files under these
const MAX_JOBS = 8, JOB_MS = +process.env.ROUNDHOUSE_COMFY_JOB_MS || 30 * 60000, POLL_MS = +process.env.ROUNDHOUSE_COMFY_POLL_MS || 500;

let DATA = null;                                           // set by the feature: where a person's own workflows live
const setData = d => { DATA = d; Own.setData(d); };
const ownDir = () => (DATA ? path.join(DATA, 'comfyui', 'workflows') : null);
function templates() { const dirs = [T.SHIPPED]; if (ownDir()) dirs.push(ownDir()); return T.load(dirs); }

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
function loopback(url) { try { const u = new URL(url); return /^https?:$/.test(u.protocol) && LOOPBACK.has(u.hostname); } catch { return false; } }

// One request to ComfyUI: JSON or bytes, with a time limit. Never sends an Origin or anything of the person's.
async function call(base, method, p, body, { ms = 10000, raw = false, limit = 64 << 20 } = {}) {
  if (!loopback(base)) throw new Error('RoundHouse talks to ComfyUI on this computer only (127.0.0.1).');
  let r;
  try { r = await fetch(`${base.replace(/\/+$/, '')}${p}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(ms), redirect: 'manual' }); }
  catch (e) { throw Object.assign(new Error(`ComfyUI at ${base} did not answer: ${e.cause ? e.cause.code || e.cause.message : e.message}`), { down: true }); }
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > limit) throw new Error('ComfyUI sent more than RoundHouse takes in one answer.');
  if (raw) return { status: r.status, buf, type: r.headers.get('content-type') || '' };
  let json; try { json = JSON.parse(buf.toString('utf8')); } catch { json = undefined; }
  return { status: r.status, json, text: buf.toString('utf8').slice(0, 2000) };
}

// ---- what ComfyUI can run: /object_info for the template nodes, kept a minute ----
const infoCache = new Map();                               // base and the node classes -> { at, info }
async function objectInfo(base, list, fresh = false) {
  const need = T.classes(list); const key = need.join(',');
  const c = infoCache.get(`${base} ${key}`);
  if (!fresh && c && Date.now() - c.at < 60000) return c.info;
  const info = {};
  const ask = async cls => {
    const r = await call(base, 'GET', `/object_info/${encodeURIComponent(cls)}`);
    if (r.status === 200 && T.own(r.json, cls)) Object.defineProperty(info, cls, { value: r.json[cls], enumerable: true, configurable: true });
  };
  for (let k = 0; k < need.length; k += 16) await Promise.all(need.slice(k, k + 16).map(ask));
  infoCache.set(`${base} ${key}`, { at: Date.now(), info }); if (infoCache.size > 100) infoCache.delete(infoCache.keys().next().value);
  return info;
}

// ---- the models ----
const shortName = f => String(f).split(/[\\/]/).pop().replace(/\.(safetensors|sft|ckpt|pt|pth|bin|gguf)$/i, '');
const modelsCache = new Map();                             // base -> { at, entries }
// Which of the Try page's picture settings a template takes, and their limits (spec section 31, "slots": true): the
// slots a request can fill, by the page's names. A template without a count slot still makes up to 4 (one run each).
// What each setting is when a request leaves it out: the template's own value, by the model file's name where that says
// more ("byName"), else what its workflow has in that place.
function usualOf(t, file, start = false) {
  const own = T.usual(t, file, start); const u = {};
  if (own.width > 0 && own.height > 0) u.size = `${own.width}x${own.height}`;
  for (const k of ['seconds', 'fps', 'steps', 'guidance']) if (own[k] != null) u[k] = own[k];
  return u;
}
function picturesOf(t, file) {
  const has = ['negative', 'seed', 'steps', 'guidance'].filter(k => t.slots[k]);
  const lim = k => (t.slots[k] && Number.isFinite(t.slots[k].min) && Number.isFinite(t.slots[k].max) ? [t.slots[k].min, t.slots[k].max] : null);
  const limits = {}; for (const k of ['seed', 'steps', 'guidance']) if (lim(k)) limits[k] = lim(k);
  limits.count = lim('count') || [1, 4]; const usual = usualOf(t, file);
  return { has, limits, usual, workflow: T.whose(t), ...(t.slots.width && t.slots.height ? {} : { noSize: true }), ...(t.slots.image ? { image: 'required' } : t.withPicture ? { image: 'optional' } : {}) };
}
// The model files ComfyUI lists, as service entries (lib/services.js list()): id "<folder>/<file>", with the template
// that runs it ("note") or why none does ("cannot").
async function models(base, fresh = false) {
  const c = modelsCache.get(base);
  if (!fresh && c && Date.now() - c.at < 10000) return c.entries;
  const r = await call(base, 'GET', '/models');
  if (r.status !== 200 || !Array.isArray(r.json)) throw new Error('ComfyUI did not list its model folders (GET /models).');
  const folders = FOLDERS.filter(f => r.json.includes(f));
  const files = new Map();                                 // id -> { folder, file }
  for (const f of folders) {
    const x = await call(base, 'GET', `/models/${f}`);
    if (x.status !== 200 || !Array.isArray(x.json)) continue;
    for (const file of x.json) if (typeof file === 'string' && file) { const g = GROUP[f] || f; const id = `${g}/${file}`; if (!files.has(id)) files.set(id, { folder: g, file }); }
  }
  const { list } = templates();
  const info = await objectInfo(base, list, fresh);
  const entries = [...files.entries()].map(([id, { folder, file }]) => {
    const m = T.match(list, folder, file, info);
    return { id, name: shortName(file), model: id, path: file, size: 0, category: m.template && m.template.makes === 'videos' ? 'video' : 'media',
      cannot: m.template ? null : m.partner ? m.why : `Runs in ComfyUI itself; ${m.why}`,
      note: m.template ? T.whose(m.template).replace(/^Your /, 'your ') : null,
      pictures: m.template && m.template.makes === 'pictures' ? picturesOf(m.template, file) : null,
      entry: { folder, file, template: m.template ? m.template.id : null, why: m.why } };
  });
  modelsCache.set(base, { at: Date.now(), entries });
  return entries;
}

async function healthy(base) { const r = await call(base, 'GET', '/system_stats', null, { ms: 3000 }); return r.status === 200 && r.json && r.json.system ? r.json : null; }

// lib/services.js list(): "models" and "loaded". ComfyUI keeps no list of what it has in memory that RoundHouse could
// use, so "loaded" is the models it lists while it answers; the runner then shows a model as stopped once ComfyUI has
// not answered for a while.
async function list(m, base, which) {
  if (which === 'models') return models(base);
  if (which === 'loaded') { if (!await healthy(base)) throw new Error('ComfyUI is not answering.'); return models(base); }
  return null;
}

// ---- load and unload ----
// Start: ComfyUI loads nothing until a workflow runs, so this only checks the model can be run now.
async function load({ base, serviceId }) {
  const all = await models(base, true);
  const e = all.find(x => x.id === serviceId);
  if (!e) throw new Error(`ComfyUI no longer lists ${serviceId}.`);
  if (e.cannot) throw new Error(e.cannot);
  return { ok: true, text: `ComfyUI lists ${e.entry.file}; RoundHouse runs it with ${e.note.replace(/^RoundHouse's /, 'its ')}. ComfyUI loads the model's files when the first picture or video is asked for.` };
}
const describe = (which, base, serviceId) => (which === 'load' ? ['GET', `${base}/models/…`, `(check that ComfyUI lists ${serviceId} and a workflow fits)`] : ['POST', `${base}/free`, '(only after a RoundHouse job, when ComfyUI is idle)']);

// Stop. ComfyUI cannot unload one model, and /free drops everything it holds, so it is asked only when this was a
// stop by the person, RoundHouse ran a picture with this model, nothing is running or waiting in ComfyUI, and the newest
// job in its history is RoundHouse's own. Gives what was done, for the log.
async function unload(inst) {
  const ran = ranBy.get(inst.id);
  if (!inst.stopWhy || inst.stopWhy.by !== 'user') return { ok: true, text: 'Left ComfyUI\'s memory as it is (RoundHouse itself stopped this, not you).' };
  if (!ran || !ran.size) return { ok: true, text: 'Left ComfyUI\'s memory as it is: RoundHouse made no picture with this model, so it loaded nothing.' };
  try {
    const q = await call(inst.base, 'GET', '/queue');
    const busy = q.json ? (q.json.queue_running || []).length + (q.json.queue_pending || []).length : 1;
    if (busy) return { ok: true, text: 'Left ComfyUI\'s memory as it is: ComfyUI has other work running or waiting.' };
    const h = await call(inst.base, 'GET', '/history?max_items=1');
    const last = h.json && typeof h.json === 'object' ? Object.keys(h.json).pop() : null;
    if (!last || !allOurs.has(last)) return { ok: true, text: 'Left ComfyUI\'s memory as it is: the last job ComfyUI ran was not RoundHouse\'s.' };
    const r = await call(inst.base, 'POST', '/free', { unload_models: true, free_memory: true });
    if (r.status !== 200) return { ok: true, text: `ComfyUI did not free its memory (it answered ${r.status}).` };
    return { ok: true, text: 'Asked ComfyUI to free its memory (POST /free), since the last job it ran was RoundHouse\'s and nothing else was waiting.' };
  } catch (e) { return { ok: true, text: `Left ComfyUI's memory as it is: ${e.message}` }; }
}

// ---- jobs ----
const jobs = new Map();                                    // prompt id -> job, RoundHouse's own only
const allOurs = new Set();                                 // every prompt id RoundHouse sent (this run)
const ranBy = new Map();                                   // instance id -> Set of prompt ids that ran
const shown = j => ({ id: j.id, instance: j.instance, model: j.model, state: j.state, ahead: j.ahead, step: j.step, steps: j.steps, node: j.node, of: j.of, startedAt: j.startedAt, endedAt: j.endedAt || null, error: j.error || null });
const listJobs = () => [...jobs.values()].filter(j => !j.endedAt || Date.now() - j.endedAt < 60000).map(shown);

// Progress from ComfyUI's /ws, for the jobs sent with RoundHouse's client id. Optional: without it, pictures still
// come (from /history); only the step count is missing.
const sockets = new Map();                                 // base -> { ws, last }
function follow(base) {
  const s = sockets.get(base); if (s) { s.last = Date.now(); return; }
  if (typeof WebSocket !== 'function') return;
  let ws; try { ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?clientId=${CLIENT}`); } catch { return; }
  const entry = { ws, last: Date.now() }; sockets.set(base, entry);
  ws.addEventListener('message', ev => {
    let m; try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : ''); } catch { return; }
    const d = m && m.data; const j = d && d.prompt_id && jobs.get(d.prompt_id); if (!j || j.endedAt) return;
    if (m.type === 'execution_start' || m.type === 'executing') { j.state = 'running'; j.ahead = 0; if (d.node) j.node = d.node; markRan(j); }
    if (m.type === 'progress') { j.state = 'running'; j.step = +d.value || 0; j.steps = +d.max || 0; if (j.passes && j.passes.includes(d.node) && !j.seen.includes(d.node)) j.seen.push(d.node); if (j.passes && j.passes.includes(d.node) && d.max > 0) j.percent = Math.round(100 * (j.seen.length - 1 + Math.min(1, d.value / d.max)) / j.passes.length); markRan(j); }
    if (m.type === 'executing' && d.node == null) j.kick && j.kick();
    if (m.type === 'execution_success' || m.type === 'execution_error' || m.type === 'execution_interrupted') j.kick && j.kick();
  });
  const drop = () => { if (sockets.get(base) === entry) sockets.delete(base); };
  ws.addEventListener('close', drop); ws.addEventListener('error', drop);
  const idle = setInterval(() => { if (![...jobs.values()].some(j => !j.endedAt && j.base === base) && Date.now() - entry.last > 30000) { clearInterval(idle); try { ws.close(); } catch { /* closed */ } drop(); } }, 5000);
  idle.unref();
}
function markRan(j) { if (!ranBy.has(j.instance)) ranBy.set(j.instance, new Set()); ranBy.get(j.instance).add(j.id); }

// ComfyUI's own words about a refused workflow, in plain sentences with the node's name.
function refusal(json, wf) {
  const e = json && json.error; const ne = (json && json.node_errors) || {};
  const nameOf = id => { const n = wf[id]; return n ? `${n.class_type} (node ${id})` : `node ${id}`; };
  if (e && e.type === 'missing_node_type') {
    const cls = e.extra_info && e.extra_info.class_type;
    return `ComfyUI does not have the node ${cls || e.extra_info && e.extra_info.node_title || ''}, which this workflow needs. A custom node may not be installed.`.replace(/\s+,/, ',');
  }
  const parts = [];
  for (const [id, x] of Object.entries(ne)) for (const er of (x && x.errors) || []) {
    const inp = er.extra_info && er.extra_info.input_name;
    if (er.type === 'value_not_in_list') parts.push(`${nameOf(id)} does not have ${JSON.stringify(er.extra_info && er.extra_info.received_value)} in its list for ${inp}: ComfyUI does not have that file or choice.`);
    else parts.push(`${nameOf(id)}: ${er.message}${er.details ? ` (${String(er.details).slice(0, 200)})` : ''}`);
  }
  if (parts.length) return `ComfyUI refused the workflow. ${parts.join(' ')}`;
  if (e) return `ComfyUI refused the workflow: ${e.message || e.type}${e.details ? ` (${String(e.details).slice(0, 300)})` : ''}`;
  return 'ComfyUI refused the workflow and did not say why.';
}
// Why a job that ran did not finish, from its history entry.
function failure(entry, wf, what = 'picture') {
  const msgs = (entry && entry.status && entry.status.messages) || [];
  const err = msgs.find(m => Array.isArray(m) && m[0] === 'execution_error');
  if (err) { const d = err[1] || {}; return `ComfyUI stopped at ${d.node_type || 'a node'} (node ${d.node_id}): ${String(d.exception_message || d.exception_type || 'an error').trim().slice(0, 400)}`; }
  if (msgs.some(m => Array.isArray(m) && m[0] === 'execution_interrupted')) return `The ${what} was cancelled in ComfyUI.`;
  return 'ComfyUI did not finish the workflow and did not say why.';
}

// Cancels RoundHouse's own job, and only that: /interrupt with its prompt id while ComfyUI says it is the one running,
// or /queue {delete: [its id]} while it waits. Nothing else in the person's queue is touched or moved.
async function cancel(id) {
  const j = jobs.get(id); if (!j || j.endedAt) return { cancelled: false };
  j.cancelling = true;
  const q = await call(j.base, 'GET', '/queue').catch(() => null);
  const has = (arr, x) => Array.isArray(arr) && arr.some(it => Array.isArray(it) && it[1] === x);
  if (q && q.json && has(q.json.queue_running, id)) await call(j.base, 'POST', '/interrupt', { prompt_id: id }).catch(() => null);
  else if (q && q.json && has(q.json.queue_pending, id)) await call(j.base, 'POST', '/queue', { delete: [id] }).catch(() => null);
  j.kick && j.kick();
  return { cancelled: true };
}
const cancelFor = instance => Promise.all([...jobs.values()].filter(j => j.instance === instance && !j.endedAt).map(j => cancel(j.id)));

// Sends one filled workflow to ComfyUI's queue. Gives its job, under the id ComfyUI knows it by.
async function submit(base, wf, { instance, model }) {
  if ([...jobs.values()].filter(j => !j.endedAt).length >= MAX_JOBS) throw Object.assign(new Error(`RoundHouse already has ${MAX_JOBS} pictures or videos waiting in ComfyUI. Try again when they are done.`), { status: 429 });
  const id = crypto.randomUUID();
  const j = { id, base, instance, model, state: 'sending', ahead: null, step: 0, steps: 0, node: null, of: Object.keys(wf).length, startedAt: Date.now() };
  jobs.set(id, j); allOurs.add(id); follow(base);
  try {
    const r = await call(base, 'POST', '/prompt', { prompt: wf, client_id: CLIENT, prompt_id: id }, { ms: 30000 });
    if (r.status !== 200 || !r.json || typeof r.json.prompt_id !== 'string') throw Object.assign(new Error(r.json ? refusal(r.json, wf) : `ComfyUI answered ${r.status} to the workflow.`), { status: 502, comfy: true });
    if (r.json.prompt_id !== id) {                            // an older ComfyUI makes its own id: that one is RoundHouse's job
      jobs.delete(id); j.id = r.json.prompt_id; jobs.set(j.id, j); allOurs.add(j.id);
    }
    j.state = 'queued'; return j;
  } catch (e) { j.state = 'failed'; j.error = e.message; j.endedAt = Date.now(); throw e; }
}
const isOver = entry => !!(entry && entry.status && (entry.status.completed || entry.status.status_str === 'error' || entry.status.status_str === 'success'));
// One file a finished workflow saved, as the query of ComfyUI's /view; null for a name that is not a plain one.
function viewOf(im) {
  if (!im || typeof im.filename !== 'string' || /[\\/]|\.\./.test(im.filename) || (im.subfolder && /\.\./.test(String(im.subfolder)))) return null;
  return new URLSearchParams({ filename: im.filename, subfolder: String(im.subfolder || ''), type: ['output', 'temp'].includes(im.type) ? im.type : 'output' });
}

// Runs one filled workflow; gives the pictures as [{ buf, type }]. Throws with plain words.
async function run({ base, wf, output, instance, model, signal }) {
  const j = await submit(base, wf, { instance, model }); const id = j.id;
  try {
    const until = Date.now() + JOB_MS; let tick = 0;
    for (;;) {
      if (signal && signal.aborted && !j.cancelling) await cancel(id);
      const h = await call(base, 'GET', `/history/${id}`);
      const entry = h.json && h.json[id];
      if (isOver(entry)) {
        markRan(j);
        if (entry.status.status_str !== 'success') throw Object.assign(new Error(j.cancelling ? 'The picture was cancelled.' : failure(entry, wf)), { status: j.cancelling ? 499 : 502, comfy: true });
        const outs = entry.outputs || {};
        const imgs = (output && outs[output] ? [outs[output]] : Object.values(outs)).flatMap(o => (o && Array.isArray(o.images) ? o.images : []));
        if (!imgs.length) throw Object.assign(new Error('ComfyUI finished but gave no picture.'), { status: 502 });
        const pics = [];
        for (const im of imgs) {
          const qs = viewOf(im); if (!qs) continue;
          const v = await call(base, 'GET', `/view?${qs}`, null, { raw: true, ms: 60000 });
          if (v.status !== 200 || !v.buf.length) throw Object.assign(new Error(`ComfyUI made the picture but did not send it (/view answered ${v.status}).`), { status: 502 });
          pics.push({ buf: v.buf, type: /^image\//.test(v.type) ? v.type.split(';')[0] : 'image/png' });
        }
        j.state = 'done'; return pics;
      }
      if (Date.now() > until) { await cancel(id); throw Object.assign(new Error(`ComfyUI did not finish the picture within ${Math.round(JOB_MS / 60000)} minutes, so RoundHouse cancelled it.`), { status: 504 }); }
      if (tick++ % 2 === 0) {                                // where it is in ComfyUI's queue (others' jobs are only counted)
        const q = await call(base, 'GET', '/queue').catch(() => null);
        if (q && q.json) {
          const run_ = q.json.queue_running || [], pend = q.json.queue_pending || [];
          const mine = it => Array.isArray(it) && it[1] === id;
          if (run_.some(mine)) { j.state = 'running'; j.ahead = 0; markRan(j); }
          else if (pend.some(mine)) { const me = pend.find(mine); j.state = 'queued'; j.ahead = run_.length + pend.filter(it => Array.isArray(it) && it[0] < me[0]).length; }
          else if (!entry && j.state !== 'sending' && tick > 4) {
            const again = await call(base, 'GET', `/history/${id}`);
            if (!(again.json && again.json[id])) throw Object.assign(new Error(j.cancelling ? 'The picture was cancelled.' : 'ComfyUI dropped the picture from its queue before it ran.'), { status: j.cancelling ? 499 : 502 });
          }
        }
      }
      await new Promise(res => { j.kick = res; setTimeout(res, POLL_MS); });
    }
  } catch (e) { j.state = j.cancelling ? 'cancelled' : 'failed'; j.error = e.message; throw e; }
  finally { j.endedAt = Date.now(); j.kick = null; }
}

// ---- pictures kept for "url" answers: in memory, an hour, at most 100 and 256 MB ----
const pictures = new Map();
function keep(buf, type) {
  const id = crypto.randomBytes(16).toString('hex'); const ext = type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : 'png';
  pictures.set(id, { buf, type, at: Date.now(), ext });
  let bytes = 0; for (const p of pictures.values()) bytes += p.buf.length;
  for (const [k, p] of pictures) { if (pictures.size <= 100 && bytes <= 256 << 20 && Date.now() - p.at < 3600000) break; pictures.delete(k); bytes -= p.buf.length; }
  return `${id}.${ext}`;
}
function picture(name) { const m = String(name).match(/^([0-9a-f]{32})\.(png|jpg|webp)$/); const p = m && pictures.get(m[1]); return p && Date.now() - p.at < 3600000 ? p : null; }

// ---- the shared address ----
const oai = (res, code, message, type = 'roundhouse_comfyui', extra = {}) => {
  const s = JSON.stringify({ error: { message, type, ...extra } });
  if (!res.headersSent) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) }); res.end(s); }
  return code;
};
const SIZE = /^\s*(\d{2,5})\s*x\s*(\d{2,5})\s*$/i;
const MAX_PICTURE = 32 << 20;
// The request's values, by OpenAI's names and the common extra ones; anything else is not read. Throws a refusal (400).
const refuse = (msg, status = 400) => Object.assign(new Error(msg), { status });
function valuesOf(b, t) {
  const values = {};
  if (t.slots.prompt && (typeof b.prompt !== 'string' || !b.prompt.trim())) throw refuse('Say what the picture should show (prompt).');
  if (b.prompt != null && t.slots.prompt) values.prompt = b.prompt;
  const neg = b.negative_prompt ?? b.negative;
  if (neg != null && neg !== '') values.negative = neg;
  if (b.seed != null) values.seed = b.seed;
  if (b.steps != null) values.steps = b.steps;
  const g = b.cfg_scale ?? b.guidance_scale ?? b.guidance; if (g != null) values.guidance = g;
  if (b.size != null && b.size !== 'auto') {
    const m = String(b.size).match(SIZE); if (!m) throw refuse(`Give the size as width x height, such as 1024x1024 (it was ${JSON.stringify(String(b.size).slice(0, 20))}).`);
    values.width = +m[1]; values.height = +m[2];
  }
  return values;
}
// Sends a picture to ComfyUI's own upload address (its input folder, under "roundhouse", which is where its LoadImage node
// reads). The name comes from the picture's bytes, so the same picture is there once. Gives the name LoadImage takes.
async function upload(base, buf) {
  if (!loopback(base)) throw new Error('RoundHouse talks to ComfyUI on this computer only (127.0.0.1).');
  const type = W.pictureType(buf); if (!type) throw refuse('Send the picture as PNG, JPEG or WebP.');
  if (buf.length > MAX_PICTURE) throw refuse('The picture is larger than 32 MB.');
  const name = `${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24)}.${type}`;
  const form = new FormData(); form.append('image', new Blob([buf], { type: type === 'jpg' ? 'image/jpeg' : `image/${type}` }), name); form.append('type', 'input'); form.append('subfolder', 'roundhouse'); form.append('overwrite', 'true');
  let r, j; try { r = await fetch(`${base.replace(/\/+$/, '')}/upload/image`, { method: 'POST', body: form, signal: AbortSignal.timeout(60000), redirect: 'manual' }); j = await r.json(); } catch (e) { throw refuse(`ComfyUI did not take the picture: ${e.message}`, 502); }
  if (r.status !== 200 || !j || typeof j.name !== 'string' || j.name !== name) throw refuse(`ComfyUI did not take the picture (it answered ${r.status}).`, 502);
  return `roundhouse/${name}`;
}
// The body of a picture request: JSON, or for /v1/images/edits the form OpenAI's apps send. { b, picture: Buffer | null }
function bodyOf(req, url, parsed) {
  if (url.pathname === '/v1/images/edits') {
    const f = req.sbBody && W.multipart(req.sbBody, req.headers['content-type']);
    if (!f) throw refuse('Send the picture as a form (multipart/form-data) with "image", "prompt" and "model".');
    if (f.files.some(x => x.name === 'mask')) throw refuse('RoundHouse\'s ComfyUI workflows take no mask.');
    const imgs = f.files.filter(x => /^image(\[\d*\])?$/.test(x.name)); if (imgs.length !== 1) throw refuse(imgs.length ? 'Send one picture.' : 'Send the picture to start from as "image".');
    const b = { ...f.fields }; for (const k of ['n', 'seed', 'steps', 'cfg_scale', 'guidance_scale', 'guidance']) if (b[k] === '') delete b[k]; else if (b[k] != null) b[k] = Number(b[k]);
    return { b, picture: imgs[0].buf };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw refuse('Send the request as a JSON object.');
  return { b: parsed, picture: null };
}
// Runs one template for a picture request and sends the answer. file: the model file (null: the one in the workflow).
async function pictures_({ req, res, url, parsed, t, file, base, instance, modelName, origin }) {
  if (t.makes === 'videos') return oai(res, 400, `${modelName} makes videos: send it to /v1/videos.`, 'roundhouse_wrong_route');
  const runs = []; let fmt;
  // checked and filled before anything is sent: a refusal here sends nothing to ComfyUI
  try {
    const { b, picture: pic } = bodyOf(req, url, parsed); const values = valuesOf(b, t);
    fmt = b.response_format == null ? 'b64_json' : b.response_format;
    if (fmt !== 'b64_json' && fmt !== 'url') throw refuse('response_format must be b64_json or url.');
    const n = b.n == null ? 1 : b.n; const most = t.slots.count ? t.slots.count.max : 4;
    if (!Number.isInteger(n) || n < 1 || n > most) throw refuse(`n must be a whole number from 1 to ${most} for ${t.name}.`);
    const info = await infoFor(base, t);
    const go = async picture => { runs.length = 0;
      if (t.slots.count) runs.push(T.fill(t, { file, values: { ...values, count: n }, picture }, info));
      else for (let k = 0; k < n; k++) runs.push(T.fill(t, { file, values: { ...values, ...(values.seed != null ? { seed: Number(values.seed) + k } : {}) }, picture }, info)); };
    await go(pic ? 'roundhouse/picture' : null);
    if (pic) await go(await upload(base, pic));
  } catch (err) { return oai(res, err.status || 503, err.message, err.type); }
  const ac = new AbortController(); res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const data = [];
  try {
    for (const r of runs) {
      const pics = await run({ base, wf: r.prompt, output: t.output, instance, model: modelName, signal: ac.signal });
      for (const p of pics) data.push({ ...(fmt === 'url' ? { url: `${origin}/v1/images/files/${keep(p.buf, p.type)}` } : { b64_json: p.buf.toString('base64') }), ...(r.used.seed != null ? { seed: r.used.seed } : {}) });
    }
  } catch (err) { return oai(res, err.status === 499 ? 499 : err.status || 502, err.message, err.comfy ? 'comfyui_error' : 'roundhouse_comfyui'); }
  const s = JSON.stringify({ created: Math.floor(Date.now() / 1000), data, output_format: 'png' });
  if (!res.headersSent) { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s) }); res.end(s); }
  return 200;
}
const ROUTES = new Set(['/v1/images/generations', '/v1/images/edits']);
// Answers a request the gateway routed to a ComfyUI model. Gives the HTTP status sent.
async function answer({ req, res, url, parsed, target, origin }) {
  if (!ROUTES.has(url.pathname) || req.method !== 'POST') return oai(res, 400, `${target.modelName} runs in ComfyUI, which makes pictures: send it to /v1/images/generations.`, 'roundhouse_wrong_route');
  const base = at(target); const all = await models(base).catch(() => null);
  const e = all && all.find(x => x.id === nameOf(target));
  if (!e) return oai(res, 503, `ComfyUI at ${base} does not list ${nameOf(target)} now.`);
  const t = templates().list.find(x => x.id === e.entry.template);
  if (!t) return oai(res, 409, e.cannot || 'RoundHouse has no ready-made workflow for this model.');
  return pictures_({ req, res, url, parsed, t, file: e.entry.file, base, instance: target.id, modelName: target.modelName, origin });
}

// ---- videos (engine spec sections 34 and 35.6): the provider lib/videos.js asks ----
// target: the running instance ({ base or port, serviceModel or driverModel, modelName, id }), or videoTarget() of one of the
// person's own workflows. ComfyUI's prompt id is the job's id, and its queue and history say how it goes, so a video is
// followed to its end after RoundHouse restarts too.
// Where a target's ComfyUI answers and what it calls the model: a service has both; RoundHouse's own copy (section 35) has
// the port it was started on and the model it was started for.
const at = target => target.base || `http://127.0.0.1:${target.port}`;
const nameOf = target => target.serviceModel || target.driverModel;
const VIDEO = /\.(mp4|webm|mov|mkv)$/i;
const gone = msg => Object.assign(new Error(msg), { gone: true });
async function videoOf(target) {
  const base = at(target), name = nameOf(target);
  let t = byName(name), file = null;
  if (!t) {
    const e = (await models(base)).find(x => x.id === name); if (!e) throw refuse(`ComfyUI does not list ${name} now.`, 503);
    file = e.entry.file; t = templates().list.find(x => x.id === e.entry.template); if (!t) throw refuse(e.cannot || 'RoundHouse has no ready-made workflow for this model.', 409);
  }
  if (t.makes !== 'videos') throw refuse(`${target.modelName} makes pictures: send it to /v1/images/generations.`);
  return { base, t, file };
}
const videos = {
  async limits(target) {
    const { t, file } = await videoOf(target); const s = t.slots; const range = k => (s[k] ? { [k]: k === 'guidance' ? [s[k].min, s[k].max] : [Math.ceil(s[k].min), Math.floor(s[k].max)] } : {});
    return SV.withUsual({ image: s.image ? 'required' : t.withPicture ? 'optional' : 'no', ...(s.width && s.height ? (t.sizes ? { sizes: t.sizes } : {}) : { sizes: [] }), ...range('seconds'), ...range('fps'), ...range('steps'), ...range('guidance'), seed: !!s.seed, negative: !!s.negative }, { usual: usualOf(t, file, !!s.image) });
  },
  async create(target, job) {
    const { base, t, file } = await videoOf(target); const values = {};
    for (const k of ['prompt', 'negative', 'seconds', 'fps', 'seed', 'steps', 'guidance']) if (job[k] != null && !(k === 'prompt' && !t.slots.prompt)) values[k] = job[k];
    if (job.size != null) { const m = SIZE.exec(job.size); if (!m) throw refuse('Give the size as width x height, such as 1280x704.'); values.width = +m[1]; values.height = +m[2]; }
    const info = await infoFor(base, t); const pic = job.image && job.image.buf;
    let r = T.fill(t, { file, values, picture: pic ? 'roundhouse/picture' : null }, info);   // checked before anything is sent
    if (pic) r = T.fill(t, { file, values: { ...values, ...(r.used.seed != null ? { seed: r.used.seed } : {}) }, picture: await upload(base, pic) }, info);
    const j = await submit(base, r.prompt, { instance: target.id, model: target.modelName });
    j.passes = Object.keys(r.prompt).filter(k => /^(KSampler(Advanced)?|SamplerCustom(Advanced)?)$/.test(r.prompt[k].class_type)); j.seen = []; j.percent = 0;
    return { id: j.id };
  },
  async status(target, id) {
    const base = at(target), j = jobs.get(id); if (j) follow(base);
    const past = async () => { const h = await call(base, 'GET', `/history/${encodeURIComponent(id)}`); return T.own(h.json, id) ? h.json[id] : null; };
    const over = entry => {
      const ok = entry.status.status_str === 'success'; const wf = (Array.isArray(entry.prompt) && entry.prompt[2]) || {};
      if (j && !j.endedAt) { markRan(j); j.endedAt = Date.now(); j.state = ok ? 'done' : j.cancelling ? 'cancelled' : 'failed'; }
      return ok ? { status: 'completed', progress: 100 } : { status: 'failed', error: j && j.cancelling ? 'The video was cancelled.' : failure(entry, wf, 'video') };
    };
    let e = await past(); if (isOver(e)) return over(e);
    const q = await call(base, 'GET', '/queue'); if (!q.json) throw new Error('ComfyUI did not say what is in its queue.');
    const has = l => (l || []).some(it => Array.isArray(it) && it[1] === id);
    if (has(q.json.queue_running)) { if (j) { j.state = 'running'; j.ahead = 0; markRan(j); } return { status: 'in_progress', progress: j && j.percent ? Math.min(99, j.percent) : 0 }; }
    if (has(q.json.queue_pending)) return { status: 'queued', progress: 0 };
    e = await past(); if (isOver(e)) return over(e);          // it ended between the two questions
    if (j && Date.now() - j.startedAt < 5000) return { status: 'queued', progress: 0 };
    if (j && !j.endedAt) { j.endedAt = Date.now(); j.state = 'failed'; }
    throw gone('ComfyUI no longer knows this video: it was taken out of its queue, or ComfyUI was closed and opened again.');
  },
  async content(target, id) {
    const base = at(target); const h = await call(base, 'GET', `/history/${encodeURIComponent(id)}`); const entry = T.own(h.json, id) ? h.json[id] : null;
    if (!entry) throw gone('ComfyUI no longer knows this video.');
    // SaveVideo gives its file under "images"; other nodes that save a video use "gifs" or "videos"
    const files = Object.values(entry.outputs || {}).flatMap(o => ['images', 'videos', 'gifs'].flatMap(k => (o && Array.isArray(o[k]) ? o[k] : [])));
    const im = files.find(f => f && f.type !== 'temp' && VIDEO.test(f.filename) && viewOf(f)) || files.find(f => f && VIDEO.test(f.filename) && viewOf(f)); if (!im) throw Object.assign(new Error('ComfyUI finished but gave no video'), { final: true });
    if (!loopback(base)) throw new Error('RoundHouse talks to ComfyUI on this computer only (127.0.0.1).');
    const r = await fetch(`${base.replace(/\/+$/, '')}/view?${viewOf(im)}`, { redirect: 'manual' });
    if (r.status !== 200 || !r.body) { if (r.body) await r.body.cancel(); throw new Error(`ComfyUI made the video but did not send it (/view answered ${r.status})`); }
    const type = (r.headers.get('content-type') || '').split(';')[0]; return { type: /^video\//.test(type) ? type : 'video/mp4', stream: Readable.fromWeb(r.body) };
  },
  // Only a job RoundHouse sent: one of this run, or one whose entry in ComfyUI's queue carries a RoundHouse client id.
  async cancel(target, id) {
    const base = at(target); const q = await call(base, 'GET', '/queue').catch(() => null); if (!q || !q.json) return false;
    const mineIn = l => (l || []).some(it => Array.isArray(it) && it[1] === id && (allOurs.has(id) || /^roundhouse-[0-9a-f]{12}$/.test((it[3] && it[3].client_id) || '')));
    const j = jobs.get(id); let r = null;
    if (mineIn(q.json.queue_running)) { if (j) j.cancelling = true; r = await call(base, 'POST', '/interrupt', { prompt_id: id }).catch(() => null); }
    else if (mineIn(q.json.queue_pending)) { if (j) j.cancelling = true; r = await call(base, 'POST', '/queue', { delete: [id] }).catch(() => null); }
    if (!r || r.status !== 200) return false;
    if (j && !j.endedAt) { j.endedAt = Date.now(); j.state = 'cancelled'; }
    return true;
  },
};
// One of the person's own video workflows as a target for the provider above: where it runs now. Throws why it cannot.
// "at" is what finds that ComfyUI again (lib/videos.js keeps it with the job); "on" the running copy that works for it.
const workflowTarget = (name, p) => ({ id: name, alias: name, modelName: name, serviceModel: name, base: p.base, status: 'ready', engine: p.engine || 'comfyui', engineName: p.engineName || 'ComfyUI', kind: p.instance ? 'process' : 'service',
  at: p.instance ? { instance: p.instance.id } : { base: p.base }, on: p.instance ? p.instance.id : null });
async function videoTarget(name) {
  const t = byName(name); if (!t) throw refuse(`RoundHouse has no workflow named ${JSON.stringify(String(name).slice(0, 80))}.`, 404);
  if (t.makes !== 'videos') throw refuse(`${name} is a ComfyUI workflow that makes pictures: send it to ${t.slots.image ? '/v1/images/edits' : '/v1/images/generations'}.`);
  const p = await placeFor(t); if (!p) throw refuse('ComfyUI is not running. Open it, or start a model on RoundHouse\'s copy, then try again.', 503);
  if (p.lacks.length) throw refuse(`ComfyUI lacks something this workflow needs. ${p.lacks.slice(0, 5).map(x => x.text).join(' ')}`, 409);
  return { ...workflowTarget(name, p.place), modelName: t.name };
}

// ---- a person's own workflows (engine spec section 35.5) ----
// Which nodes that are not ComfyUI's own the person allowed, by workflow, for the workflow exactly as it was then.
const approvedFile = () => path.join(DATA, 'comfyui', 'approved.json');
const approvals = () => { try { const j = JSON.parse(fs.readFileSync(approvedFile(), 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } };
const stamp = t => crypto.createHash('sha256').update(JSON.stringify([t.workflow, t.withPicture || null, t.swap || []])).digest('hex');
function allowed(t, others) { const a = T.own(approvals(), t.id) && approvals()[t.id]; return !others.length || (!!a && a.workflow === stamp(t) && Array.isArray(a.nodes) && others.every(o => a.nodes.includes(`${o.class}|${o.from || ''}`))); }
function approve(t, others) { const a = approvals(); Object.defineProperty(a, t.id, { value: { workflow: stamp(t), nodes: others.map(o => `${o.class}|${o.from || ''}`), at: Date.now() }, enumerable: true, configurable: true, writable: true }); fs.mkdirSync(path.dirname(approvedFile()), { recursive: true }); fs.writeFileSync(approvedFile(), JSON.stringify(a, null, 1)); }
// What this ComfyUI says about one template's nodes, asked anew. A person's own workflow with nodes that are not
// ComfyUI's own is refused until they allowed them.
async function infoFor(base, t) {
  const info = await objectInfo(base, [t], true);
  if (t.source === 'yours') { const others = W.foreign(t, info); if (!allowed(t, others)) throw Object.assign(refuse(`${T.whose(t)} uses ${others.length > 1 ? 'nodes that are' : 'a node that is'} not ComfyUI's own (${others.map(o => o.class).slice(0, 6).join(', ')}). On the computer RoundHouse runs on, open Your workflows and allow ${others.length > 1 ? 'them' : 'it'} once before it runs.`, 409), { type: 'roundhouse_workflow_approval' }); }
  return info;
}
// The ComfyUIs a workflow may run in, set by the feature: [{ base, name, instance }], the person's own first.
let places = async () => [];
const setPlaces = fn => { places = fn; };
const isUp = new Map();                                    // base -> { at, up }
async function answering() {
  const out = [];
  for (const p of await places()) {
    let c = isUp.get(p.base); if (!c || Date.now() - c.at > 5000) { c = { at: Date.now(), up: !!await healthy(p.base).catch(() => null) }; isUp.set(p.base, c); }
    if (c.up) out.push(p);
  }
  return out;
}
const mine = () => templates().list.filter(t => t.source === 'yours');
// The one to use for a workflow: the first that has everything it needs, else the first. { place, info, lacks }
async function placeFor(t) {
  let first = null;
  for (const place of await answering()) { const info = await objectInfo(place.base, [t]); const lacks = W.missing(t, info); if (!lacks.length) return { place, info, lacks }; if (!first) first = { place, info, lacks }; }
  return first;
}
const NAME = /^workflow\/([a-z0-9][a-z0-9-]{0,60})$/;
const byName = name => { const m = NAME.exec(String(name || '')); return m ? mine().find(t => t.id === m[1]) || null : null; };
// Answers a request that names "workflow/<id>".
async function answerWorkflow({ req, res, url, parsed, name, origin, using = () => {} }) {
  const t = byName(name); if (!t) return oai(res, 404, `RoundHouse has no workflow named ${JSON.stringify(String(name).slice(0, 80))}.`, 'invalid_request_error', { code: 'model_not_found' });
  if (!ROUTES.has(url.pathname) || req.method !== 'POST') return oai(res, 400, `${name} is a ComfyUI workflow: send it to ${t.makes === 'videos' ? '/v1/videos' : t.slots.image ? '/v1/images/edits' : '/v1/images/generations'}.`, 'roundhouse_wrong_route');
  const at = await placeFor(t); if (!at) return oai(res, 503, 'ComfyUI is not running. Open it, or start a model on RoundHouse\'s copy, then try again.');
  if (at.lacks.length) return oai(res, 409, `ComfyUI lacks something this workflow needs. ${at.lacks.slice(0, 5).map(x => x.text).join(' ')}`);
  const done = using(at.place); try { return await pictures_({ req, res, url, parsed, t, file: null, base: at.place.base, instance: name, modelName: t.name, origin }); } finally { if (done) done(); }
}
// Compares a workflow with the ComfyUI that would run it. GETs only.
async function checkWorkflow(t) {
  const at = await placeFor(t); if (!at) return { up: false, missing: [], others: [], approved: false };
  const info = await objectInfo(at.place.base, [t], true); const others = W.foreign(t, info);
  return { up: true, where: at.place.name, missing: W.missing(t, info), others, approved: allowed(t, others) };
}

// Where a person's own workflows go, made on first use, and whether any of them could not be read.
function own() { const d = ownDir(); const { list, problems } = templates(); return { dir: d, exists: !!d && fs.existsSync(d), templates: list.map(t => ({ id: t.id, name: t.name, source: t.source })), problems }; }

// The files on disk that RoundHouse's own copy would list (section 35), and what the ComfyUI the person runs says about
// where its models are. A GET, on this computer only; an older ComfyUI without that address teaches nothing.
const onDisk = roots => Own.entries(roots, templates().list, (t, file) => ({ note: T.whose(t).replace(/^Your /, 'your '), pictures: t.makes === 'pictures' ? picturesOf(t, file) : null }));
async function learn(base) { try { const r = await call(base, 'GET', '/internal/folder_paths', null, { ms: 5000 }); return r.status === 200 && Own.learn(r.json); } catch { return false; } }

const version = async base => { const j = await healthy(base); return (j && j.system && j.system.comfyui_version) || null; };

module.exports = { videos, videoTarget, workflowTarget, setPlaces, answering, mine, byName, answerWorkflow, checkWorkflow, approve, allowed, placeFor, forgetUp: () => isUp.clear(), prepare: Own.prepare, onDisk, learn, forgetDisk: Own.forget, setRoots: Own.setRoots, picturesDir: Own.picturesDir, picturesOf, CLIENT, version, list, load, unload, describe, answer, models, healthy, cancel, cancelFor, listJobs, picture, loopback, setData, own, templates, objectInfo, refusal, failure,
  _reset: () => { infoCache.clear(); modelsCache.clear(); } };
