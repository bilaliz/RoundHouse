// The "Try" page's server side: embeddings, speech to text, images and speech, beyond chat (docs/FEATURES.md).
// Most requests go from the window straight to the shared /v1 address, which routes JSON by its "model" field.
// Audio uploads are multipart, not JSON, so the shared address cannot read the model they name; the window sends
// audio here instead (as JSON, in pieces), and this passes it to the chosen speech model as a normal upload.
'use strict';
const http = require('http');
const adapters = require('../adapters');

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

// What a running instance can do: from its engine's plug-in "tasks", the model's own kind and how it was started.
// The same rules as the window's (public/features/media-kinds.js, which both load).
const shared = require('../../public/features/media-kinds.js');
const kindsOf = (i, model, engine) => shared.kindsOf(i, model || null, engine || null);

// The address of one engine's OpenAI-style routes: its own port, or for a service its base and "openai" path.
function routeOf(ctx, i) {
  if (i.kind === 'service') { const m = ctx.manifestOf(i.engine); const u = i.upstream || {}; return { host: u.host || ctx.HOST, port: u.port, base: `${u.prefix || ''}${(m && m.service.openai) || '/v1'}` }; }
  return { host: ctx.HOST, port: i.adapter ? ctx.PORT : i.port, base: '/v1' };   // an adapter's engine answers at the shared address (spec section 36)
}

// The voices a speech engine lists (spec section 31, a plug-in's "voices"): { voices: [names], default } from the
// instance's own address, or null when the engine does not say where. Only a GET to the instance's own address.
const getPath = (o, dotted) => (!dotted ? o : String(dotted).split('.').reduce((x, k) => (x != null && typeof x === 'object' ? x[k] : undefined), o));
function voicesOf(ctx, i) {
  const ad = adapters.adapterOf(i); if (ad && ad.voices) return Promise.resolve(ad.voices(i));
  const m = ctx.manifestOf(i.engine); const v = m && m.voices; if (!v) return Promise.resolve(null);
  const at = i.kind === 'service' ? (i.upstream || {}) : { host: ctx.HOST, port: i.port, prefix: '' };
  const p = `${at.prefix || ''}${v.http.replace(/^GET /, '')}`;
  return new Promise((resolve, reject) => {
    const req = http.request({ host: at.host || ctx.HOST, port: at.port, path: p, method: 'GET', timeout: 5000 }, res => {
      const chunks = []; let size = 0; res.on('data', c => { size += c.length; if (size > 1 << 20) req.destroy(new Error('The list of voices is too long.')); else chunks.push(c); });
      res.on('end', () => {
        let j = null; try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not JSON */ }
        if (res.statusCode !== 200 || !j) return reject(new Error(`${m.name} did not list its voices (${v.http} answered ${res.statusCode}).`));
        const list = getPath(j, v.list);
        const names = (Array.isArray(list) ? list : []).map(x => (typeof x === 'string' ? x : x && typeof x === 'object' ? getPath(x, v.id || 'id') : null)).filter(x => typeof x === 'string' && x).slice(0, 500);
        const def = v.default && typeof getPath(j, v.default) === 'string' ? getPath(j, v.default) : null;
        resolve({ voices: names, default: def && names.includes(def) ? def : names[0] || null });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`${m.name} took too long to list its voices.`)));
    req.on('error', e => reject(new Error(e.message)));
    req.end();
  });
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
  const kinds = i => kindsOf(i, modelOf(i), ctx.manifestOf(i.engine));
  return {
    multipartField,                                            // for the core, should it want to route uploads by "model"
    api: async ({ p, M, body, url, res }) => {
      if (p[0] !== 'media') return false;
      // POST /api/media/transcribe { instance, audio: base64 WAV, language?, prompt? } -> { text, ms }
      if (p[1] === 'transcribe' && M === 'POST') {
        const i = ready().find(x => x.id === body.instance);
        if (!i) { ctx.fail(res, 404, 'That model is no longer running.'); return true; }
        // sent to a chat model, audio only comes back as an error nobody can read
        if (!kinds(i).has('speech')) { const m = ctx.manifestOf(i.engine); ctx.fail(res, 409, `${i.modelName || i.alias} on ${(m && m.name) || i.engine} cannot turn speech into text. Start a speech-to-text model, such as Whisper with whisper.cpp.`); return true; }
        const wav = Buffer.from(String(body.audio || ''), 'base64');
        if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF') { ctx.fail(res, 400, 'Send the audio as a WAV file.'); return true; }
        const t0 = Date.now();
        try { ctx.send(res, 200, { text: await transcribe(ctx, i, wav, { language: body.language ? String(body.language).slice(0, 12) : '', prompt: body.prompt ? String(body.prompt).slice(0, 800) : '' }), ms: Date.now() - t0 }); }
        catch (e) { ctx.fail(res, 502, e.message); }
        return true;
      }
      // GET /api/media/voices?instance=<id> -> { voices: [names], default } or { voices: null } when its plug-in does not say
      if (p[1] === 'voices' && M === 'GET') {
        const i = ready().find(x => x.id === url.searchParams.get('instance'));
        if (!i) { ctx.fail(res, 404, 'That model is no longer running.'); return true; }
        try { ctx.send(res, 200, (await voicesOf(ctx, i)) || { voices: null }); } catch (e) { ctx.fail(res, 502, e.message); }
        return true;
      }
      // GET /api/media/kinds -> what each running model can be tried with
      if (p[1] === 'kinds' && M === 'GET') { ctx.send(res, 200, { kinds: Object.fromEntries(ready().map(i => [i.id, [...kinds(i)]])) }); return true; }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
    // An audio upload names its model inside the multipart body, which the shared address does not read, so it goes
    // to the newest running model. When that model cannot transcribe but another can, say which address to use
    // instead of letting a chat engine answer "not found".
    beforeRoute: async ({ req, res, url, parsed }) => {
      if (parsed || !/^\/v1\/audio\/(transcriptions|translations)$/.test(url.pathname) || req.method !== 'POST') return false;
      const list = ready(); if (list.length < 2) return false;
      const picked = list[0];
      if (kinds(picked).has('speech')) return false;
      const speech = list.filter(i => kinds(i).has('speech'));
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
module.exports.voicesOf = voicesOf;
