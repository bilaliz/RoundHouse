// A plug-in's own "videos" block (spec section 34) as a provider: how an engine with its own video addresses is asked
// for one, followed, read and cancelled. An engine that answers in one long call instead of a job ("answer") is handled
// here too: the call runs in the background, its answer goes to a file as it arrives, and the rest of RoundHouse sees a
// job like any other.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const H = require('./http');
const V = require('../../public/features/media-videos.js');
const Usual = require('../mediausual');

const LONG_MS = +process.env.ROUNDHOUSE_VIDEO_MAX_MS || 6 * 3600000, MAX_BYTES = 2 * 1024 ** 3;
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const at = t => (t.upstream ? t.upstream : { host: t.host || '127.0.0.1', port: t.port, prefix: '' });
const nameOf = t => (t.kind === 'service' ? t.serviceModel : t.servedAs && t.servedAs !== 'auto' ? t.servedAs : t.alias);
const fill = (http, vars) => { const [method, p] = http.split(' '); return [method, p.replace(/\{(\w+)\}/g, (m, k) => encodeURIComponent(vars[k] ?? ''))]; };

// tmp: the folder a long call's answer is kept in until it is read
function make(m, { tmp }) {
  const b = m.videos; const who = m.name; const asked = new Map(); const calls = new Map();   // calls: our id -> { state, error, file, ac }

  // What the running model can do, asked once per run where the engine tells ("ask").
  async function limits(t) {
    const own = V.limitsOf(b); const full = said => V.withUsual(own, { ours: b.defaults, said, ...Usual.pick(b.usual, t) }); if (!b.ask) return full();
    let a = asked.get(t.id);
    if (!a) {
      try {
        const [method, p] = fill(b.ask.http, { model: nameOf(t) }); const r = await H.call(at(t), method, p, { ms: 5000 });
        const v = r.status === 200 && r.json ? H.get(r.json, b.ask.value) : undefined;
        if (v !== undefined) { a = { kinds: [].concat(v).map(String), said: Usual.read(r.json, b.ask.usual) }; asked.set(t.id, a); if (asked.size > 100) asked.delete(asked.keys().next().value); }
      } catch { /* it does not say: the block's own word stands */ }
    }
    if (!a) return full();
    const modes = new Set(a.kinds.map(k => (Object.hasOwn(b.ask.picture, k) ? b.ask.picture[k] : null)).filter(Boolean));
    if (!modes.size) throw bad(`${t.modelName || 'This model'} does not make videos. Start a video model on ${who} to make one.`);
    own.image = modes.has('optional') || (modes.has('no') && modes.has('required')) ? 'optional' : modes.has('required') ? 'required' : 'no';
    return full(a.said);
  }

  // The request for one job: { method, path, headers, body }.
  function request(t, job) {
    const c = job.image && b.withPicture ? b.withPicture : b.create; const n = b.names; const out = {}; const files = {};
    for (const k of c.without || []) if (job[k] != null) throw bad(`${who} does not take ${V.LABELS[k].toLowerCase()} together with a start picture. Leave it out.`);
    const add = (field, v) => { if (field && v != null) H.put(out, field, v); };
    add(n.prompt, job.prompt); add(n.model, nameOf(t)); add(n.negative, job.negative); add(n.seed, job.seed ?? (b.seed === 'random' ? crypto.randomInt(2 ** 31) : null)); add(n.steps, job.steps); add(n.guidance, job.guidance);
    if (job.size) { const [w, h] = job.size.split('x').map(Number); add(n.size, job.size); add(n.width, w); add(n.height, h); }
    const d = b.defaults || {}; const seconds = job.seconds ?? d.seconds, fps = job.fps ?? d.fps;
    add(n.fps, fps); add(n.seconds, seconds);
    // n intervals between n + 1 pictures: also the counts video models are made for (4n + 1, 8n + 1)
    if (n.frames) add(n.frames, seconds * fps + 1);
    if (job.image && n.image) {
      const p = b.picture;
      if (p.maxMb && job.image.buf.length > p.maxMb * 1048576) throw bad(`${who} takes start pictures up to ${p.maxMb} MB. Use a smaller one.`);
      if (p.as === 'file') files[n.image] = { buf: job.image.buf, type: job.image.type, filename: `start.${job.image.type.split('/')[1]}` };
      else add(n.image, `${p.as === 'dataUrl' ? `data:${job.image.type};base64,` : ''}${job.image.buf.toString('base64')}`);
    }
    for (const [k, v] of Object.entries(c.add || {})) add(k, v);
    for (const k of c.pack || []) if (out[k] && typeof out[k] === 'object') out[k] = JSON.stringify(out[k]);   // Xinference reads its settings from a JSON string
    const [method, p] = c.http.split(' ');
    if (c.as === 'json') return { method, path: p, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(out)) };
    const f = H.buildForm(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v && typeof v === 'object' ? JSON.stringify(v) : String(v)])), files);
    return { method, path: p, headers: { 'content-type': f.type }, body: f.body };
  }
  const refused = r => Object.assign(new Error(`${who} did not take the request${H.reason(r) ? `: ${H.reason(r)}` : ` (it answered ${r.status}).`}`), { status: r.status >= 400 && r.status < 500 ? r.status : 502, answered: r.status });

  // ---- an engine with jobs of its own ----
  async function create(t, job) {
    const q = request(t, job); if (b.answer) return whole(t, q);
    let r; try { r = await H.call(at(t), q.method, q.path, { headers: q.headers, body: q.body, ms: 120000 }); }
    catch (e) { throw Object.assign(new Error(`${who} did not answer: ${e.message}`), { status: 502, down: true }); }
    if (r.status < 200 || r.status > 299) throw refused(r);
    const id = r.json && H.get(r.json, b.create.id || 'id');
    if ((typeof id !== 'string' && typeof id !== 'number') || !String(id) || String(id).length > 200) throw Object.assign(new Error(`${who} took the request but gave no job id.`), { status: 502 });
    return { id: String(id) };
  }
  async function status(t, id) {
    if (b.answer) return wholeStatus(id);
    const [method, p] = fill(b.status.http, { id }); const r = await H.call(at(t), method, p, { ms: 30000 }); const s = b.status;
    // read before the HTTP status: vLLM-Omni answers a failed job's record with an error status
    const word = r.json && H.get(r.json, s.status); const state = typeof word === 'string' ? V.STATES.find(k => (s.states[k] || []).includes(word)) : null;
    if (!word && (r.status === 404 || r.status === 410)) throw Object.assign(new Error(`${who} no longer knows this video. It may have been restarted.`), { status: 404 });
    if (!word) throw new Error(H.reason(r) || `it answered ${r.status}`);
    const out = { status: state === 'cancelled' ? 'failed' : state || 'in_progress' };
    if (state === 'cancelled') out.error = `It was cancelled in ${who}.`;
    if (state === 'failed') out.error = (s.error || []).map(k => H.get(r.json, k)).find(v => typeof v === 'string' && v.trim()) || `${who} gave no reason.`;
    if (out.status === 'in_progress' && s.progress) {
      const p2 = typeof s.progress === 'string' ? H.get(r.json, s.progress) : (() => { const of = H.get(r.json, s.progress.of), done = H.get(r.json, s.progress.done); return of > 0 && Number.isFinite(done) ? done / of * 100 : null; })();
      if (Number.isFinite(p2)) out.progress = Math.max(0, Math.min(99, Math.round(p2)));
    }
    return out;
  }
  async function content(t, id) {
    if (b.answer) return wholeContent(id);
    const [method, p] = fill(b.content.http, { id }); const res = await H.open(at(t), method, p, { ms: 60000 });
    if (res.statusCode !== 200) { const r = { status: res.statusCode, text: await H.textOf(res) }; try { r.json = JSON.parse(r.text); } catch { /* not JSON */ } throw new Error(H.reason(r) || `it answered ${r.status}`); }
    if (!b.content.base64) return { type: res.headers['content-type'] || '', stream: res };
    const pick = new H.PickBase64(b.content.base64); pipeline(res, pick).catch(() => {});      // an error also ends pick, whose reader hears it
    return { type: '', stream: pick };
  }
  async function cancel(t, id) {
    if (b.answer) { const c = calls.get(id); if (!c) return false; c.state = 'failed'; c.error = 'It was cancelled.'; c.ac.abort(); return true; }
    if (!b.cancel) return false;
    const [method, p] = fill(b.cancel.http, { id }); const r = await H.call(at(t), method, p, { ms: 15000 });
    return r.status >= 200 && r.status < 300;
  }

  // ---- an engine that answers in one long call ----
  function whole(t, q) {
    const id = crypto.randomBytes(12).toString('hex'); const c = { state: 'in_progress', ac: new AbortController(), file: path.join(tmp, `${id}.call`), error: null }; calls.set(id, c);
    (async () => {
      const res = await H.open(at(t), q.method, q.path, { headers: q.headers, body: q.body, ms: 0, signal: AbortSignal.any([c.ac.signal, AbortSignal.timeout(LONG_MS)]) });
      if (res.statusCode < 200 || res.statusCode > 299) { const r = { status: res.statusCode, text: await H.textOf(res) }; try { r.json = JSON.parse(r.text); } catch { /* not JSON */ } throw refused(r); }
      fs.mkdirSync(tmp, { recursive: true }); let n = 0;
      const cap = async function* (src) { for await (const x of src) { n += x.length; if (n > MAX_BYTES) throw new Error('the video is larger than RoundHouse keeps'); yield x; } };
      await pipeline(...[res, b.answer.base64 ? new H.PickBase64(b.answer.base64) : null, cap, fs.createWriteStream(c.file)].filter(Boolean));
      c.state = 'completed';
    })().catch(e => { fs.rm(c.file, { force: true }, () => {}); if (c.state === 'in_progress') { c.state = 'failed'; c.error = e.aborted ? 'It took too long.' : e.down ? `${who} stopped answering before the video was ready.` : e.answered ? e.message : `The video from ${who} could not be read: ${e.message}.`; } });
    return { id };
  }
  function wholeStatus(id) {
    const c = calls.get(id);
    if (!c) throw Object.assign(new Error(`RoundHouse was restarted while ${who} was working. ${who} gives a video only to the request that asked for it, so this one is lost. Make it again.`), { gone: true });
    if (c.state === 'failed') { calls.delete(id); return { status: 'failed', error: c.error }; }
    return { status: c.state };
  }
  function wholeContent(id) {
    const c = calls.get(id); if (!c || c.state !== 'completed') throw new Error('the video is not there');
    const stream = fs.createReadStream(c.file); stream.on('close', () => fs.rm(c.file, { force: true }, () => {})); calls.delete(id);
    return { type: '', stream };
  }
  const forget = b.forget ? async (t, id) => { const [method, p] = fill(b.forget.http, { id }); await H.call(at(t), method, p, { ms: 15000 }); } : undefined;
  return { limits, create, status, content, cancel, ...(forget ? { forget } : {}), quit: () => { for (const c of calls.values()) c.ac.abort(); } };
}

module.exports = { make };
