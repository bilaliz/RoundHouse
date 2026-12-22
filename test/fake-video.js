'use strict';
// The video side of the fake engine (test/fake-engine.js --video omni|sglang|sd|long): each answers in the shapes of the
// real engine's own source (engine spec section 34 names them), with a made-up file instead of a video.
// What a prompt says steers it: "fail" fails, "slow" waits for POST /debug/video-finish, "junk" finishes with something
// that is no video, "big" makes 24 MB. Everything else is ready after two looks at its state.
const { parseForm } = require('../lib/videos/http');
const crypto = require('crypto');

const jobs = new Map(); const log = [];
const file = prompt => { if (/junk/.test(prompt)) return Buffer.from('<html><script>alert(1)</script></html>'); const n = /big/.test(prompt) ? 24 << 20 : 300000; const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + (i >> 8)) & 255; b.writeUInt32BE(24, 0); b.write('ftypisom', 4, 'latin1'); return b; };
const send = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
const step = j => { // one look at a job moves it on
  if (j.state === 'queued' && [...jobs.values()].some(x => x !== j && x.state === 'running')) return;     // one at a time
  if (j.state === 'queued') { j.state = 'running'; return; }
  if (j.state !== 'running' || /slow/.test(j.prompt)) return;
  if (++j.looks >= 1) j.state = /fail/.test(j.prompt) ? 'failed' : 'done';
};
const add = (prompt, got) => { const j = { id: `job_${crypto.randomBytes(6).toString('hex')}`, prompt, state: 'queued', looks: 0, got }; jobs.set(j.id, j); log.push(got); return j; };
const word = (j, w) => w[{ queued: 0, running: 1, done: 2, failed: 3 }[j.state]];

// True when it answered.
function handle(kind, alias, req, res, body) {
  const url = new URL(req.url, 'http://x'), p = url.pathname, M = req.method; const type = req.headers['content-type'] || '';
  if (p === '/debug/videos') { send(res, 200, { log, jobs: [...jobs.values()].map(j => ({ id: j.id, state: j.state, cancelled: !!j.cancelled })) }); return true; }
  if (p === '/debug/video-finish') { for (const j of jobs.values()) j.prompt = j.prompt.replace(/slow/g, ''); send(res, 200, {}); return true; }
  const form = () => { const f = parseForm(body, type); return { ...f.fields, ...Object.fromEntries(Object.entries(f.files).map(([k, v]) => [k, { bytes: v.buf.length, type: v.type }])) }; };
  const json = () => JSON.parse(body.toString('utf8'));
  let m;
  if (kind === 'omni' || kind === 'sglang') {
    if (kind === 'sglang' && p === '/model_info') { send(res, 200, { model_path: '/m', task_type: 'TI2V', supported_task_types: (process.env.FAKE_TASK_TYPES || 'TI2V').split(','), output_types: ['VIDEO'] }); return true; }
    const view = j => ({ id: j.id, object: 'video', status: word(j, ['queued', 'in_progress', 'completed', 'failed']), progress: { queued: 0, running: 40, done: 100, failed: 40 }[j.state], prompt: j.prompt, error: j.state === 'failed' ? { code: 'generation_error', message: 'CUDA out of memory' } : null });
    if (p === '/v1/videos' && M === 'POST') {
      if (kind === 'omni' && !/^multipart/.test(type)) { send(res, 422, { detail: [{ loc: ['body', 'prompt'], msg: 'Field required' }] }); return true; }
      const f = form(); if (kind === 'omni' && f.model && f.model !== alias) { send(res, 400, { detail: `Model mismatch: ${f.model}` }); return true; }
      if (/refuse/.test(f.prompt)) { send(res, 400, { detail: 'size must be a multiple of 16' }); return true; }
      send(res, 200, view(add(f.prompt, f))); return true;
    }
    if ((m = p.match(/^\/v1\/videos\/(\w+)(\/content)?$/))) {
      const j = jobs.get(m[1]); if (!j) { send(res, 404, { detail: 'Video not found' }); return true; }
      if (M === 'DELETE') { jobs.delete(j.id); log.push({ deleted: j.id, was: j.state }); send(res, 200, kind === 'omni' ? { id: j.id, deleted: true, object: 'video.deleted' } : { ...view(j), status: 'deleted' }); return true; }
      if (m[2]) { if (j.state !== 'done') { send(res, 404, { detail: 'Generation is still in-progress' }); return true; } const b = file(j.prompt); res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': b.length }); res.end(b); return true; }
      step(j); send(res, kind === 'omni' && j.state === 'failed' ? 500 : 200, view(j)); return true;      // vLLM-Omni: a failed job has an error status
    }
  }
  if (kind === 'sd') {
    if (p === '/sdcpp/v1/capabilities') { const d = { width: 512, height: 768, video_frames: 1, fps: 24, sample_params: { sample_steps: 12, guidance: { txt_cfg: 3.5, img_cfg: null } } }; send(res, 200, { supported_modes: (process.env.FAKE_SD_MODES || 'vid_gen').split(','), defaults_by_mode: { vid_gen: d } }); return true; }
    if (p === '/sdcpp/v1/vid_gen' && M === 'POST') { const b = json(); const j = add(b.prompt, { ...b, ...(b.init_image ? { init_image: b.init_image.length } : {}) }); send(res, 202, { id: j.id, kind: 'vid_gen', status: 'queued', created: Date.now(), poll_url: `/sdcpp/v1/jobs/${j.id}` }); return true; }
    if ((m = p.match(/^\/sdcpp\/v1\/jobs\/(\w+)(\/cancel)?$/))) {
      const j = jobs.get(m[1]); if (!j) { send(res, 404, { error: 'job not found' }); return true; }
      if (m[2]) { j.cancelled = true; j.state = 'failed'; send(res, 200, { id: j.id, status: 'cancelled' }); return true; }
      step(j);
      send(res, 200, { id: j.id, kind: 'vid_gen', status: j.cancelled ? 'cancelled' : word(j, ['queued', 'generating', 'completed', 'failed']), queue_position: 0, progress: j.state === 'running' ? { stage: 'sampling', pass: 1, completed: 5, total: 20, unit: 'steps' } : null,
        result: j.state === 'done' ? { b64_json: file(j.prompt).toString('base64'), output_format: 'mp4', mime_type: 'video/mp4', fps: 16, frame_count: 33 } : null, error: j.state === 'failed' ? { code: 'generation_failed', message: 'generate_video returned empty results' } : null }); return true;
    }
  }
  if (kind === 'long' && p === '/video' && M === 'POST') {
    const b = json(); const j = add(b.prompt, { ...b, ...(b.start_image ? { start_image: b.start_image.length } : {}) }); j.state = 'running'; res.on('close', () => { if (!res.writableEnded) j.cancelled = true; });
    const wait = () => { if (res.destroyed) return; if (/slow/.test(j.prompt)) return setTimeout(wait, 30); if (/fail/.test(j.prompt)) return send(res, 500, { error: { message: 'rpc error: backend failed', code: 500 } }); send(res, 200, { created: 1, id: 'x', data: [{ b64_json: file(j.prompt).toString('base64') }] }); };
    setTimeout(wait, 50); return true;
  }
  return false;
}
module.exports = { handle, file };
