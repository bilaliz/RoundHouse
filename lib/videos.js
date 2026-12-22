// Videos at the shared address (spec section 34): POST /v1/videos starts one on a running model and answers at once;
// GET /v1/videos lists them, GET /v1/videos/{id} says how one is going, GET /v1/videos/{id}/content gives the finished
// file, DELETE /v1/videos/{id} cancels or removes it. Only the POST names a model, so RoundHouse gives each video its
// own id and remembers which running model and which of its engine's jobs it stands for.
//
// What makes a video is a target: a running model, or something else a request can name (one of a person's ComfyUI
// workflows). Both have { id, alias, modelName, engine, engineName, status, reason? }. One that is not a running model also
// has "at", plain data kept with the job that finds the same place again, also after a restart, and may have "on", the
// running model that does the work. find(id, at) below is the only place that knows the two apart.
//
// How an engine makes a video is a provider's business. The first of these that has one is used:
//   1. the driver's `videos`           (spec sections 30 and 35: a ComfyUI of the person's, or RoundHouse's own copy)
//   2. the adapter's `videos`          (an adapter RoundHouse runs in front of a program)
//   3. the plug-in's own "videos" block (lib/videos/block.js)
// A provider is
//   limits(target)      -> { image: 'no'|'optional'|'required', sizes?, seconds?, fps?, steps?, guidance?, seed?, negative? }
//   create(target, job) -> { id }        status(target, id) -> { status, progress?, error? }
//   content(target, id) -> { type, stream | buf }           cancel(target, id) -> true | false
// and may have forget(target, id): RoundHouse has the file, so the engine may drop its own copy.
//
// A finished video is streamed from the engine into <data>/videos and served from there, so an app can still fetch it
// after the model or RoundHouse stopped. Kept 7 days and 4 GB in all, the oldest going first. The words of a request
// are never written down: jobs.json holds sizes and settings only.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Transform, Readable } = require('stream');
const { pipeline } = require('stream/promises');
const H = require('./videos/http');
const block = require('./videos/block');
const V = require('../public/features/media-videos.js');

const env = (k, d) => (+process.env[k] > 0 ? +process.env[k] : d);
const POLL_MS = env('ROUNDHOUSE_VIDEO_POLL_MS', 1500), LOST_MS = env('ROUNDHOUSE_VIDEO_LOST_MS', 60000), UNKNOWN_MS = Math.min(LOST_MS, 10000), LONG_MS = env('ROUNDHOUSE_VIDEO_MAX_MS', 6 * 3600000);
const KEEP_MS = env('ROUNDHOUSE_VIDEO_KEEP_MS', 7 * 86400000), KEEP_BYTES = env('ROUNDHOUSE_VIDEO_KEEP_MB', 4096) * 1048576, ONE_BYTES = Math.min(KEEP_BYTES, 2 * 1024 ** 3);
const PER_MODEL = 8, IN_ALL = 32, RECORDS = 500, UPLOAD = 32 << 20, PICTURE = 20 << 20, PROMPT = 32000;
const PATH = /^\/v1\/videos(?:\/([\w-]+)(\/content)?)?$/;

const sleep = ms => new Promise(r => { setTimeout(r, ms).unref(); });
const err = (status, message, type = 'invalid_request_error') => Object.assign(new Error(message), { status, type });
const answer = (res, code, body, headers = {}) => { const s = JSON.stringify(body); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(s), ...headers }); res.end(s); };
const refuse = (res, code, message, type = 'invalid_request_error', headers) => answer(res, code, { error: { message, type, param: null, code: null } }, headers);
const span = ms => { const d = Math.round(ms / 86400000), h = Math.max(1, Math.round(ms / 3600000)); return d >= 1 ? `${d} day${d === 1 ? '' : 's'}` : `${h} hour${h === 1 ? '' : 's'}`; };

// text with every whole-word showing of w taken out
const without = (text, w) => { const edge = c => !c || !/[\p{L}\p{N}]/u.test(c); return text.split(w).reduce((a, part) => a + (edge(a.slice(-1)) && edge(part[0]) ? '…' : w) + part); };

// Which provider makes videos for a running model, or null.
function providerFor(target, { manifestOf, driverOf, adapterOf, blockOf }) {
  const m = manifestOf(target.engine); if (!m) return null;
  const d = driverOf ? driverOf(m) : null; if (d && d.videos) return d.videos;
  const a = adapterOf ? adapterOf(m) : null; if (a && a.videos) return a.videos;
  return m.videos && blockOf ? blockOf(m) : null;
}

// ---- reading a request ----
// Reads the body of POST /v1/videos, at most 32 MB, and leaves it on the request for the core. False: too large, and answered.
function readUpload(req, res) {
  if (req.sbBody) return Promise.resolve(true);
  const tooBig = () => {
    refuse(res, 413, `This request is too large. A start picture can be up to ${PICTURE >> 20} MB.`, 'invalid_request_error', { Connection: 'close' });
    req.resume(); setTimeout(() => req.destroy(), 10000).unref();   // the rest is let go of, so the app reads the answer instead of a broken connection
  };
  if (+req.headers['content-length'] > UPLOAD) { tooBig(); return Promise.resolve(false); }
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0, over = false;
    req.on('data', c => { if (over) return; n += c.length; if (n > UPLOAD) { over = true; chunks.length = 0; tooBig(); resolve(false); } else chunks.push(c); });
    req.on('end', () => { if (!over) { req.sbBody = Buffer.concat(chunks); resolve(true); } });
    req.on('error', reject); req.on('close', () => { if (!req.complete) reject(new Error('The upload stopped partway.')); });
  });
}
function picture(v) {
  let buf = Buffer.isBuffer(v) ? v : null;
  if (!buf) {
    if (v && typeof v === 'object') v = v.image_url && typeof v.image_url === 'object' ? v.image_url.url : v.image_url;
    if (typeof v !== 'string' || !v) throw err(400, 'Send the start picture itself: as a file in a form, or as a data URL in "input_reference". File ids are not kept here.');
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) throw err(400, 'RoundHouse does not fetch pictures from addresses. Send the start picture itself, as a file or a data URL.');
    buf = Buffer.from(v.replace(/^data:[^,]{0,200},/, ''), 'base64');
  }
  if (buf.length > PICTURE) throw err(413, `The start picture is too large. It can be up to ${PICTURE >> 20} MB.`);
  const type = H.pictureType(buf); if (!type) throw err(400, 'The start picture must be a PNG, JPEG or WebP picture.');
  return { buf, type };
}
// OpenAI's fields, and the names engines commonly use for the rest: { prompt, values }.
function readRequest({ parsed, body, type }) {
  let f = parsed, file = null;
  if (/^multipart\/form-data/i.test(type || '')) { const form = H.parseForm(body, type); f = form.fields; const up = form.files.input_reference || form.files['input_reference[]'] || form.files.image; if (up && up.buf.length) file = up.buf; }
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw err(400, 'Send the request as a JSON object or a form (multipart/form-data).');
  const any = (...ks) => { for (const k of ks) if (f[k] != null && f[k] !== '') return f[k]; return undefined; };
  if (typeof f.prompt !== 'string' || !f.prompt.trim()) throw err(400, 'Say what the video should show (prompt).');
  if (f.prompt.length > PROMPT) throw err(400, `The prompt can be up to ${PROMPT.toLocaleString('en-US')} characters.`);
  if (any('n') !== undefined && Number(any('n')) !== 1) throw err(400, 'One request makes one video. Send another request for each more.');
  if (any('num_frames', 'video_frames', 'frames') !== undefined) throw err(400, 'Give the length in "seconds" (and "fps" for frames per second), not as a number of frames.');
  const w = any('width'), hgt = any('height'), size = any('size');
  if (!size && (w !== undefined) !== (hgt !== undefined)) throw err(400, 'Give both "width" and "height", or "size" as width x height.');
  const neg = any('negative_prompt', 'negative'); if (neg !== undefined && (typeof neg !== 'string' || neg.length > PROMPT)) throw err(400, 'negative_prompt must be text.');
  const pic = file || any('input_reference');
  return { prompt: f.prompt, values: { size: size === 'auto' ? undefined : size ?? (w !== undefined ? `${w}x${hgt}` : undefined), seconds: any('seconds', 'duration'), fps: any('fps', 'frames_per_second'), seed: any('seed'),
    steps: any('steps', 'num_inference_steps'), guidance: any('guidance_scale', 'guidance', 'cfg_scale'), negative: neg, image: pic === undefined ? null : picture(pic) } };
}

// ---- the store ----
// runner, manifestOf, driverOf, adapterOf: from the core. targets(id, at): a target that is not a running model, or null. keys(): the ids of the network keys there are now.
// started(job) and ended(job): so the core counts a video as one request that lasts until the video is there.
function create({ dir, runner, targets = async () => null, manifestOf, driverOf, adapterOf, keys = () => null, started = () => {}, ended = () => {}, log = t => console.log(t) }) {
  const FILE = path.join(dir, 'jobs.json'), TMP = path.join(dir, 'parts');
  const jobs = new Map(), words = new Map();   // words: a job's own text while it is made, only to keep it out of an engine's error
  const blocks = new Map(); let sig = 1, dirty = null;
  const blockOf = m => { const k = JSON.stringify(m.videos); let e = blocks.get(m.id); if (!e || e.k !== k) blocks.set(m.id, e = { k, p: block.make(m, { tmp: TMP }) }); return e.p; };
  const provider = t => providerFor(t, { manifestOf, driverOf, adapterOf, blockOf });
  const active = j => j.status === 'queued' || j.status === 'in_progress';
  const find = async (id, at) => (at ? targets(id, at) : runner.list().find(i => i.id === id) || null);
  const fileOf = j => path.join(dir, j.file.name);

  // The list is read at once, so an app that asks in the first moments after a restart finds its video.
  const before = []; try { for (const j of JSON.parse(fs.readFileSync(FILE, 'utf8'))) if (j && /^video_[0-9a-f]{32}$/.test(j.id) && (!j.file || /^video_[0-9a-f]{32}\.(mp4|webm|avi|webp)$/.test(j.file.name))) { jobs.set(j.id, j); before.push(j); } } catch { /* none yet */ }

  function save() {
    clearTimeout(dirty); dirty = null; sig++;
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${FILE}.new`, JSON.stringify([...jobs.values()], null, 1), { mode: 0o600 }); fs.renameSync(`${FILE}.new`, FILE); } catch (e) { log(`Videos: the list could not be saved: ${e.message}`); }
  }
  const later = () => { sig++; if (!dirty) { dirty = setTimeout(save, 5000); dirty.unref(); } };
  const drop = j => { jobs.delete(j.id); if (j.file) { try { fs.rmSync(fileOf(j), { force: true }); } catch { /* in use: the clean-up at the next start takes it */ } } };
  // Old videos, videos over the size kept, and those of a key that was deleted.
  function sweep() {
    const now = Date.now(), known = keys(); let gone = 0; const go = j => { drop(j); gone++; };
    for (const j of [...jobs.values()]) if (!active(j) && (now - j.completed > KEEP_MS || (j.owner && known && !known.includes(j.owner)))) go(j);
    let bytes = 0, n = 0;
    for (const j of [...jobs.values()].filter(x => !active(x)).sort((a, b) => b.completed - a.completed)) {
      const size = j.file ? j.file.bytes : 0;
      if (++n > RECORDS || (size && bytes + size > KEEP_BYTES)) go(j); else bytes += size;
    }
    if (gone) save();
  }
  function end(j, status, error) {
    if (!active(j)) return;
    j.status = status; j.error = (words.get(j.id) || []).reduce((t, w) => without(t, w), String(error || '')) || null; words.delete(j.id); j.completed = Date.now(); if (status === 'completed') j.progress = 100;
    save(); try { ended(j); } catch { /* never in the way of a video */ }
    sweep();
  }

  // From the engine to the disk, never whole in memory; what it is, is read from its first bytes.
  async function fetchFile(j, p, target) {
    const c = await p.content(target, j.engineJob); fs.mkdirSync(TMP, { recursive: true });
    const part = path.join(TMP, `${j.id}.part`); let bytes = 0, head = Buffer.alloc(0);
    const count = new Transform({ transform(x, e, cb) { bytes += x.length; if (head.length < 16) head = Buffer.concat([head, x.subarray(0, 16)]); cb(bytes > ONE_BYTES ? Object.assign(new Error(`it is larger than the ${Math.round(ONE_BYTES / 1048576)} MB RoundHouse keeps`), { final: true }) : null, x); } });
    const stop = new AbortController(); j.stopFetch = () => stop.abort();
    try {
      await pipeline(c.buf ? Readable.from([c.buf]) : c.stream, count, fs.createWriteStream(part, { mode: 0o600 }), { signal: stop.signal });
      const type = H.videoType(head); if (!type) throw Object.assign(new Error('what it sent is not a video'), { final: true });
      if (!active(j)) throw new Error('cancelled');
      const name = `${j.id}.${H.VIDEO_TYPES[type]}`; fs.renameSync(part, path.join(dir, name)); j.file = { name, type, bytes };
    } catch (e) { fs.rmSync(part, { force: true }); throw e; } finally { delete j.stopFetch; }
    if (p.forget) Promise.resolve().then(() => p.forget(target, j.engineJob)).catch(() => {});
  }
  const inTime = (promise, ms) => { let t; return Promise.race([promise, new Promise((_, no) => { t = setTimeout(() => no(new Error('it took too long to answer')), ms); t.unref(); })]).finally(() => clearTimeout(t)); };

  // Follows one job until it is done, whatever the app that asked for it does meanwhile.
  async function follow(j) {
    let lostAt = 0, unknownAt = 0, tries = 0, wait = Math.min(300, POLL_MS);
    while (active(j)) {
      await sleep(wait); wait = Math.min(POLL_MS, wait * 1.5); if (!active(j)) return;
      const t = await find(j.instance, j.at); if (!active(j)) return;
      if (!t || t.status === 'stopped') return end(j, 'failed', `${j.modelName} was stopped before the video was ready. Start it again, then make the video again.`);
      if (t.status === 'failed') return end(j, 'failed', `${j.engineName} ended before the video was ready.${t.reason ? ` ${t.reason}` : ''}`);
      if (t.status !== 'ready') continue;
      const p = provider(t); if (!p) return end(j, 'failed', `${j.engineName}'s plug-in no longer says how it makes videos.`);
      if (Date.now() - j.created > LONG_MS) { await inTime(Promise.resolve(p.cancel(t, j.engineJob)), 15000).catch(() => {}); return end(j, 'failed', `It was still not ready after ${span(LONG_MS)}, so RoundHouse stopped waiting.`); }
      try {
        const s = await inTime(p.status(t, j.engineJob), 45000); lostAt = unknownAt = 0; if (!active(j)) return;
        if (s.status === 'failed') return end(j, 'failed', String(s.error || `${j.engineName} gave no reason.`).slice(0, 600));
        if (s.status === 'completed') {
          if (j.status !== 'in_progress') { j.status = 'in_progress'; later(); }
          try { await fetchFile(j, p, t); return end(j, 'completed'); }
          catch (e) {
            if (!active(j)) return;
            if (e.code === 'ENOSPC') return end(j, 'failed', 'The video was made, but there is no room on the disk to keep it. Free some space, then make it again.');
            if (e.final || ++tries >= 3) return end(j, 'failed', `The video was made, but RoundHouse could not fetch it from ${j.engineName}: ${e.message}.`);
          }
          continue;
        }
        const progress = Number.isFinite(s.progress) ? Math.max(0, Math.min(99, Math.round(s.progress))) : j.progress, status = s.status === 'queued' ? 'queued' : 'in_progress';
        if (status !== j.status || progress !== j.progress) { j.status = status; j.progress = progress; later(); }
      } catch (e) {
        if (!active(j)) return;
        if (e.gone) return end(j, 'failed', e.message);
        // an engine that ended is noticed a moment later, and something else may answer at its port meanwhile
        if (e.status === 404) { unknownAt = unknownAt || Date.now(); if (Date.now() - unknownAt > UNKNOWN_MS) return end(j, 'failed', e.message); continue; }
        lostAt = lostAt || Date.now();                          // the engine may be busy: a job is not given up for one missed answer
        if (Date.now() - lostAt > LOST_MS) return end(j, 'failed', `${j.engineName} stopped answering before the video was ready.`);
      }
    }
  }
  const go = j => { try { started(j); } catch { /* same */ } follow(j).catch(e => end(j, 'failed', `RoundHouse lost track of this video: ${e.message}`)); };

  // Starts a video on a running model. owner: a network key's id, or null for this computer. Throws { status, type }.
  async function start({ target, request, owner = null, client = '' }) {
    const p = provider(target);
    if (!p) throw err(400, `${target.modelName} on ${target.engineName} does not make videos. Send this to a running video model.`, 'roundhouse_wrong_route');
    const vals = V.clean(request.values, await inTime(Promise.resolve(p.limits(target)), 20000), target.engineName || 'This engine');
    const busy = [...jobs.values()].filter(active), here = busy.filter(j => j.instance === target.id).length;
    if (here >= PER_MODEL || busy.length >= IN_ALL) throw err(429, `RoundHouse already has ${here >= PER_MODEL ? `${here} videos for ${target.modelName}` : `${busy.length} videos`} to make. Wait for one to finish, or cancel one.`, 'rate_limit_error');
    const { image, negative, ...settings } = vals;              // eslint-disable-line no-unused-vars
    const j = { id: `video_${crypto.randomBytes(16).toString('hex')}`, owner, instance: target.id, ...(target.at ? { at: target.at } : {}), ...(target.on ? { on: target.on } : {}), engine: target.engine, engineName: target.engineName, model: target.alias, modelName: target.modelName, engineJob: null,
      status: 'queued', progress: 0, error: null, created: Date.now(), completed: null, ...settings, picture: !!image, client: String(client).slice(0, 160), file: null };
    words.set(j.id, [request.prompt, request.prompt.trim(), negative].filter(w => w && w.length > 3));
    jobs.set(j.id, j);                                       // before the engine is asked, so the limit above holds for requests at the same moment
    try { j.engineJob = String((await p.create(target, { prompt: request.prompt, ...vals })).id); }
    catch (e) { jobs.delete(j.id); words.delete(j.id); throw e; }
    if (!active(j)) { Promise.resolve(p.cancel(target, j.engineJob)).catch(() => {}); throw err(409, 'This video was cancelled.'); }
    save(); go(j); return j;
  }
  // Cancels a video still being made, or forgets a finished one and its file. { stopped }: whether the engine stopped work.
  async function remove(j) {
    let stopped = null;
    if (active(j)) {
      j.cancelled = true; if (j.stopFetch) j.stopFetch(); end(j, 'failed', 'It was cancelled.');
      const ask = async () => { const t = await find(j.instance, j.at), p = t && t.status === 'ready' ? provider(t) : null; return p && j.engineJob ? await p.cancel(t, j.engineJob) === true : true; };
      stopped = await inTime(ask(), 20000).catch(() => false);
    }
    drop(j); save(); return { stopped };
  }

  // ---- answers ----
  const view = j => ({ id: j.id, object: 'video', model: j.model, status: j.status, progress: j.progress || 0, created_at: Math.floor(j.created / 1000), completed_at: j.status === 'completed' ? Math.floor(j.completed / 1000) : null,
    expires_at: j.status === 'completed' ? Math.floor((j.completed + KEEP_MS) / 1000) : null, size: j.size || null, seconds: j.seconds != null ? String(j.seconds) : null,
    ...Object.fromEntries(['fps', 'seed', 'steps', 'guidance'].filter(k => j[k] != null).map(k => [k, j[k]])), error: j.status === 'failed' ? { code: 'video_failed', message: j.error } : null });
  const mine = owner => [...jobs.values()].filter(j => (j.owner || null) === (owner || null)).reverse().sort((a, b) => b.created - a.created);

  async function content(req, res, j) {
    if (j.status === 'failed') return refuse(res, 409, `This video was not made. ${j.error}`, 'roundhouse_video_failed');
    if (j.status !== 'completed') return refuse(res, 409, `This video is not ready yet. Ask for /v1/videos/${j.id} until its status is "completed".`, 'roundhouse_video_not_ready', { 'Retry-After': '5' });
    let size; try { size = fs.statSync(fileOf(j)).size; } catch { return refuse(res, 410, 'The file of this video is no longer on the disk. Make it again.', 'roundhouse_video_gone'); }
    const etag = `"${j.id}"`; const r = !req.headers['if-range'] || req.headers['if-range'] === etag ? H.rangeOf(req.headers.range, size) : null;
    if (r === false) { res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Content-Length': 0, 'Accept-Ranges': 'bytes' }); return res.end(); }
    const { start: from, end: to } = r || { start: 0, end: size - 1 };
    res.writeHead(r ? 206 : 200, { 'Content-Type': j.file.type, 'Content-Length': to - from + 1, 'Accept-Ranges': 'bytes', ETag: etag, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `inline; filename="roundhouse-${j.id.slice(6, 14)}.${H.VIDEO_TYPES[j.file.type]}"`, ...(r ? { 'Content-Range': `bytes ${from}-${to}/${size}` } : {}) });
    if (req.method === 'HEAD') return res.end();
    return pipeline(fs.createReadStream(fileOf(j), { start: from, end: to }), res).catch(() => { res.destroy(); });
  }
  // Every /v1/videos request but the POST that starts one. True when it was answered here.
  async function handle({ req, res, url, owner = null }) {
    const m = url.pathname.match(PATH); if (!m) return false;
    const [, id, file] = m, M = req.method;
    if (!id && M === 'POST') return false;
    const allow = file ? ['GET', 'HEAD'] : id ? ['GET', 'DELETE'] : ['GET', 'POST'];
    if (!allow.includes(M)) { refuse(res, 405, `This address takes ${allow.join(' and ')}.`, 'invalid_request_error', { Allow: allow.join(', ') }); return true; }
    if (!id) {
      const q = url.searchParams; let list = mine(owner); if (q.get('order') === 'asc') list.reverse();
      const limit = Math.min(100, Math.max(1, Math.floor(+q.get('limit')) || 20));
      if (q.get('after')) { const k = list.findIndex(j => j.id === q.get('after')); list = k < 0 ? [] : list.slice(k + 1); }
      const page = list.slice(0, limit).map(view);
      answer(res, 200, { object: 'list', data: page, first_id: page.length ? page[0].id : null, last_id: page.length ? page[page.length - 1].id : null, has_more: list.length > limit }); return true;
    }
    // another key's video is answered as one that does not exist
    const j = jobs.get(id);
    if (!j || (j.owner || null) !== (owner || null)) { refuse(res, 404, `There is no video with this id. RoundHouse keeps finished videos for ${span(KEEP_MS)}.`); return true; }
    if (file) { const v = url.searchParams.get('variant'); if (v && v !== 'video') refuse(res, 400, 'RoundHouse has the video only, not a thumbnail or a spritesheet.'); else await content(req, res, j); return true; }
    if (M === 'DELETE') { const { stopped } = await remove(j); answer(res, 200, { id: j.id, object: 'video.deleted', deleted: true, ...(stopped === false ? { note: `${j.engineName} did not confirm that it stopped, so it may go on working on it.` } : {}) }); return true; }
    answer(res, 200, view(j)); return true;
  }

  // Once the running models are known again after a restart: unfinished videos are followed on when their model is
  // still running, or end with the reason.
  function resume() {
    // files of no video here, and halves of one that was being fetched when RoundHouse ended
    const born = Date.now() - process.uptime() * 1000;
    try { for (const f of fs.readdirSync(TMP)) { const p = path.join(TMP, f); if (fs.statSync(p).mtimeMs < born) fs.rmSync(p, { force: true }); } } catch { /* none, or one is in use */ }
    const have = new Set([...jobs.values()].filter(j => j.file).map(j => j.file.name));
    try { for (const f of fs.readdirSync(dir)) if (/^video_[0-9a-f]{32}\.\w+$/.test(f) && !have.has(f)) fs.rmSync(path.join(dir, f), { force: true }); } catch { /* no folder yet */ }
    for (const j of before) if (active(j) && jobs.has(j.id)) go(j);
    sweep(); setInterval(sweep, 3600000).unref();
  }

  return { start, handle, resume, sweep, provider,
    limits: async t => { const p = provider(t); return p ? inTime(Promise.resolve(p.limits(t)), 20000) : null; },
    status: () => ({ sig, active: [...jobs.values()].filter(j => active(j) && !j.owner).length, keep: { text: span(KEEP_MS), maxMb: Math.round(KEEP_BYTES / 1048576) } }),
    quit: () => { for (const e of blocks.values()) e.p.quit(); save(); } };
}

module.exports = { create, providerFor, readRequest, readUpload, refuse, PATH };
