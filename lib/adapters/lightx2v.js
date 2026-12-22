// LightX2V (0.6.1, lightx2v/server): pictures have OpenAI's addresses already and go to it unchanged; a video is a task
// (POST /v1/tasks/video/, GET …/status, GET …/result, DELETE). One start makes videos from text ("--task t2v") or from
// a picture ("--task i2v"), never both. Steps and guidance are fixed at the start, by its settings file.
'use strict';
const http = require('http');
const crypto = require('crypto');
const { call, failed, refuse } = require('./call');

const FPS = 24, STATES = { pending: 'queued', processing: 'in_progress', completed: 'completed', failed: 'failed', cancelled: 'failed' };
// the last "--task" of the command wins, as in the engine
const taskOf = target => { const a = target.args || []; const i = a.lastIndexOf('--task'); return i >= 0 ? a[i + 1] : 't2v'; };
const okId = id => { if (!/^[\w-]{1,80}$/.test(String(id))) throw refuse('That is not a video of this engine.', 404); return id; };

const videos = {
  limits: target => ({ image: taskOf(target) === 'i2v' ? 'required' : 'no', sizes: ['1280x704', '704x1280'], seconds: [1, 5], fps: [FPS, FPS], seed: true, negative: true,
    usual: { size: '1280x704', seconds: 5, fps: FPS }, ours: ['size', 'seconds'] }),
  async create(target, job) {
    const image = taskOf(target) === 'i2v';
    if (image && !job.image) throw refuse(`${target.engineName} was started for videos from a picture: add a picture, or start it with the task "t2v".`);
    if (!image && job.image) throw refuse(`${target.engineName} was started for videos from text: leave the picture out, or start it with the task "i2v".`);
    const size = /^(\d+)x(\d+)$/.exec(job.size || '1280x704'); if (!size) throw refuse('The size must be such as 1280x704.');
    const seconds = Math.min(5, Math.max(1, +job.seconds || 5));
    const body = { prompt: job.prompt, size: [+size[2], +size[1]], num_frames: Math.round(seconds * FPS / 4) * 4 + 1,   // height first; frames in fours, plus the first
      save_result_path: `roundhouse-${crypto.randomBytes(8).toString('hex')}.mp4`, ...(job.negative ? { negative_prompt: job.negative } : {}), seed: job.seed ?? crypto.randomInt(2 ** 31),   // without one it always uses 42 (0.6.1, lightx2v/server/schema.py)
      ...(job.image ? { image_path: `data:${job.image.type};base64,${job.image.buf.toString('base64')}` } : {}) };
    const r = await call(target, '/v1/tasks/video/', { method: 'POST', body, max: 1 << 20 });
    if (r.status !== 200 || !r.json || !r.json.task_id) throw failed(target, r);
    return { id: String(r.json.task_id) };
  },
  async status(target, id) {
    const r = await call(target, `/v1/tasks/${okId(id)}/status`, { max: 1 << 20, ms: 15000 });
    if (r.status !== 200 || !r.json) throw failed(target, r);
    const status = STATES[r.json.status] || 'in_progress';
    return { status, ...(status === 'failed' ? { error: String(r.json.error || (r.json.status === 'cancelled' ? 'It was cancelled.' : 'The engine gave no reason.')).slice(0, 400) } : {}) };
  },
  content: (target, id) => new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: target.port, path: `/v1/tasks/${okId(id)}/result`, timeout: 60000 }, res => {
      if (res.statusCode === 200) return resolve({ type: 'video/mp4', stream: res });
      res.resume(); reject(refuse(`${target.engineName} has no video for this any more (it answered ${res.statusCode}).`, 502));
    });
    req.on('timeout', () => req.destroy(new Error(`${target.engineName} did not answer in time.`))); req.on('error', reject);
  }),
  async cancel(target, id) {
    const r = await call(target, `/v1/tasks/${okId(id)}`, { method: 'DELETE', ms: 15000, max: 1 << 20 });
    return r.status === 200 && !!r.json && r.json.stop_status === 'success';
  },
};
module.exports = { passes: ['/v1/images/generations', '/v1/images/edits'], routes: {}, videos };
