// ACE-Step 1.5 (v0.1.8, acestep/api/http): a song is a task (POST /release_task), asked about once a second
// (POST /query_result) and read from its temporary folder (GET /v1/audio?path=…). It has no way to stop a task: one
// whose app has gone away is finished and thrown away. Its fields that name files are never sent.
'use strict';
const { call, failed, refuse, wait } = require('./call');

const TYPES = { mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', opus: 'audio/ogg', aac: 'audio/aac' };
const LIMIT = 60 * 60 * 1000;                               // the engine's own limit for one task is an hour
const text = (v, name, max) => { if (v == null) return ''; if (typeof v !== 'string') throw refuse(`"${name}" must be text.`); if (v.length > max) throw refuse(`"${name}" is too long: at most ${max} characters.`); return v.trim(); };
const number = (v, name, min, max, whole) => { if (v == null || v === '') return null; const n = +v; if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) throw refuse(`"${name}" must be a ${whole ? 'whole ' : ''}number from ${min} to ${max}.`); return n; };
const data = r => (r.json && r.json.data !== undefined ? r.json.data : null);

module.exports = {
  routes: {
    '/v1/audio/music': async ({ parsed, target, signal }) => {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw refuse('Send the request as JSON with "prompt", what the music should sound like.');
      const prompt = text(parsed.prompt, 'prompt', 4000), lyrics = text(parsed.lyrics, 'lyrics', 12000);
      if (!prompt && !lyrics) throw refuse('Say what the music should sound like ("prompt"), or give "lyrics".');
      const format = String(parsed.response_format || 'mp3').toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(TYPES, format)) throw refuse(`"response_format" must be one of ${Object.keys(TYPES).join(', ')}.`);
      const seconds = number(parsed.seconds, 'seconds', 10, 600), seed = number(parsed.seed, 'seed', 0, 4294967295, true), steps = number(parsed.steps, 'steps', 1, 200, true), bpm = number(parsed.bpm, 'bpm', 30, 300, true);
      const language = text(parsed.language, 'language', 12); if (language && !/^[a-z-]+$/i.test(language)) throw refuse('"language" must be a short code such as "en".');
      const body = { prompt, lyrics, audio_format: format, batch_size: 1, ...(seconds != null ? { audio_duration: seconds } : {}), ...(seed != null ? { seed, use_random_seed: false } : {}), ...(steps != null ? { inference_steps: steps } : {}), ...(bpm != null ? { bpm } : {}), ...(language ? { vocal_language: language.toLowerCase() } : {}) };
      const made = await call(target, '/release_task', { method: 'POST', body, signal, max: 1 << 20 });
      const id = made.status === 200 && data(made) && data(made).task_id;
      if (!id) throw failed(target, made);
      for (const until = Date.now() + LIMIT; Date.now() < until;) {
        await wait(1000, signal);
        const r = await call(target, '/query_result', { method: 'POST', body: { task_id_list: [String(id)] }, signal, max: 8 << 20 });
        if (r.status !== 200) throw failed(target, r);
        const d = data(r); const t = Array.isArray(d) ? d.find(x => x && x.task_id === id) || d[0] : null;
        if (!t || t.status === 0) continue;
        let items = []; try { items = typeof t.result === 'string' ? JSON.parse(t.result) : t.result; } catch { /* not readable */ }
        const it = Array.isArray(items) ? items[0] : null;
        if (t.status !== 1) throw refuse(`${target.engineName} could not make this song: ${String((it && it.error) || 'its log has the reason').slice(0, 400)}`, 502);
        const file = it && typeof it.file === 'string' ? it.file : '';
        if (!/^\/v1\/audio\?path=[^\s#]+$/.test(file)) throw refuse(`${target.engineName} said the song is ready but gave no file.`, 502);
        const a = await call(target, file, { signal });
        if (a.status !== 200) throw failed(target, a);
        return { type: TYPES[format], buf: a.buf };
      }
      throw refuse(`${target.engineName} did not finish the song within an hour.`, 504);
    },
  },
};
