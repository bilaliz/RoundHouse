// The "Try" page's server side: embeddings, speech to text, images and speech, beyond chat (docs/FEATURES.md).
// Most requests go from the window straight to the shared /v1 address, which routes JSON by its "model" field.
// Audio uploads are multipart, not JSON, so the shared address cannot read the model they name; the window sends
// audio here instead (as JSON, in pieces), and this passes it to the chosen speech model as a normal upload.
'use strict';
const http = require('http');

// The value of one plain field in a multipart/form-data body, or null. Small and strict: enough for "model".
function multipartField(body, contentType, name) {
  const m = String(contentType || '').match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!m || !body) return null;
  const sep = Buffer.from(`--${m[1] || m[2]}`);
  let at = body.indexOf(sep);
  while (at !== -1) {
    const start = at + sep.length;
    const next = body.indexOf(sep, start);
    if (next === -1) break;
    const part = body.subarray(start, next);
    const headEnd = part.indexOf('\r\n\r\n');
    if (headEnd !== -1) {
      const head = part.subarray(0, headEnd).toString('latin1');
      const dn = head.match(/content-disposition:[^\r\n]*\bname="([^"]*)"/i);
      if (dn && dn[1] === name && !/filename=/i.test(head)) return part.subarray(headEnd + 4, part.length - 2).toString('utf8');
    }
    at = next;
  }
  return null;
}

// What a running instance can do, from its engine and how it was started. Kept in step with public/features/media.js.
function kindsOf(i, model) {
  const args = (i.args || []).join(' ');
  const k = new Set();
  if (i.engine === 'whisper-cpp' || /--whispermodel/.test(args) || /whisper/i.test(i.serviceModel || '')) k.add('speech');
  if (i.engine === 'sd-cpp' || i.engine === 'comfyui' || /--sdmodel/.test(args)) k.add('images');
  if (i.engine === 'kokoro-fastapi-docker' || /--ttsmodel/.test(args) || /kokoro|tts/i.test(i.serviceModel || '')) k.add('speak');
  if ((model && model.category === 'embedding') || /--embeddings?\b|--rerank|--runner pooling|--embeddingsmodel/.test(args) || /^(tei|tei-docker|infinity-docker)$/.test(i.engine)) k.add('embeddings');
  return k;
}

// The address of one engine's OpenAI-style routes: its own port, or for a service its base and "openai" path.
function routeOf(ctx, i) {
  if (i.kind === 'service') { const m = ctx.manifestOf(i.engine); const u = i.upstream || {}; return { host: u.host || ctx.HOST, port: u.port, base: `${u.prefix || ''}${(m && m.service.openai) || '/v1'}` }; }
  return { host: ctx.HOST, port: i.port, base: '/v1' };
}

// Sends one WAV piece to a speech model as a multipart upload and gives its text. Shared with the Chat page's
// helpers (lib/features/assist.js).
function transcribe(ctx, i, wav, { language, prompt } = {}) {
  const to = routeOf(ctx, i);
  const boundary = `----roundhouse${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const field = (n, v) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`);
  const parts = [field('model', i.serviceModel || i.servedAs || i.alias), field('response_format', 'json')];
  if (language) parts.push(field('language', language));
  if (prompt) parts.push(field('prompt', prompt));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n`), wav, Buffer.from(`\r\n--${boundary}--\r\n`));
  const body = Buffer.concat(parts);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: to.host, port: to.port, path: `${to.base}/audio/transcriptions`, method: 'POST', timeout: 600000,
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let j = null; try { j = JSON.parse(text); } catch { /* plain text answer */ }
        if (res.statusCode !== 200) return reject(new Error((j && j.error && (j.error.message || j.error)) || text.trim().slice(0, 300) || `The engine answered ${res.statusCode}.`));
        resolve(j && typeof j === 'object' ? String(j.text ?? '') : text);
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('The engine took too long to answer.')));
    req.on('error', e => reject(new Error(`The engine did not answer: ${e.message}`)));
    req.end(body);
  });
}

module.exports = ctx => {
  const ready = () => ctx.runner.list().filter(i => i.status === 'ready');
  const modelOf = i => ctx.lib().models.find(m => m.id === i.model);
  return {
    multipartField,                                            // for the core, should it want to route uploads by "model"
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'media') return false;
      // POST /api/media/transcribe { instance, audio: base64 WAV, language?, prompt? } -> { text, ms }
      if (p[1] === 'transcribe' && M === 'POST') {
        const i = ready().find(x => x.id === body.instance);
        if (!i) { ctx.fail(res, 404, 'That model is no longer running.'); return true; }
        const wav = Buffer.from(String(body.audio || ''), 'base64');
        if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF') { ctx.fail(res, 400, 'Send the audio as a WAV file.'); return true; }
        const t0 = Date.now();
        try { ctx.send(res, 200, { text: await transcribe(ctx, i, wav, { language: body.language ? String(body.language).slice(0, 12) : '', prompt: body.prompt ? String(body.prompt).slice(0, 800) : '' }), ms: Date.now() - t0 }); }
        catch (e) { ctx.fail(res, 502, e.message); }
        return true;
      }
      // GET /api/media/kinds -> what each running model can be tried with
      if (p[1] === 'kinds' && M === 'GET') { ctx.send(res, 200, { kinds: Object.fromEntries(ready().map(i => [i.id, [...kindsOf(i, modelOf(i))]])) }); return true; }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
    // An audio upload names its model inside the multipart body, which the shared address does not read, so it goes
    // to the newest running model. When that model cannot transcribe but another can, say which address to use
    // instead of letting a chat engine answer "not found".
    beforeRoute: async ({ req, res, url, parsed }) => {
      if (parsed || !/^\/v1\/audio\/(transcriptions|translations)$/.test(url.pathname) || req.method !== 'POST') return false;
      const list = ready(); if (list.length < 2) return false;
      const picked = list[0];
      if (kindsOf(picked, modelOf(picked)).has('speech')) return false;
      const speech = list.filter(i => kindsOf(i, modelOf(i)).has('speech'));
      if (!speech.length) return false;
      const where = speech.map(i => `${i.alias} at ${i.endpoint}/audio/transcriptions`).join(', ');
      ctx.send(res, 409, { error: { type: 'roundhouse_upload_route', message: `Several models are running and the shared address cannot read the model named in an audio upload. Send it to the speech model's own address: ${where}.` } });
      return true;
    },
  };
};
module.exports.multipartField = multipartField;
module.exports.kindsOf = kindsOf;
module.exports.transcribe = transcribe;
module.exports.routeOf = routeOf;
