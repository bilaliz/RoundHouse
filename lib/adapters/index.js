// Adapters (spec section 36): engines RoundHouse starts whose own interface is not OpenAI's. A plug-in names one
// ("adapter": "pocket-tts"); the code is here, one small file each, never in a plug-in. An adapter gives
//   routes   { '/v1/audio/speech': async ({ req, parsed, body, target, signal }) -> answer }
//            answer: { buf, type } the bytes to send, or { json } an object; both may say { status }
//   voices   async target -> { voices: [names], default }          (speech engines)
//   speech   { formats, speed: false } what a speech engine can answer in
//   cloning  true when a speech request may carry a sample of a voice to copy ("voice_sample"); sampleText: its words too
//   videos   the provider of /v1/videos: { limits, create, status, content, cancel }
//   passes   paths the engine answers itself in OpenAI's shape, which go to it unchanged
// "target" is the running instance; the engine is asked only at its own port on this computer (call.js).
'use strict';
const ADAPTERS = {
  'pocket-tts': () => require('./pocket-tts'),
  'fish-speech': () => require('./fish-speech'),
  'ace-step': () => require('./ace-step'),
  mineru: () => require('./mineru'),
  lightx2v: () => require('./lightx2v'),
};
const names = Object.keys(ADAPTERS);
const adapterOf = m => (m && m.kind !== 'service' && typeof m.adapter === 'string' && Object.prototype.hasOwnProperty.call(ADAPTERS, m.adapter) ? ADAPTERS[m.adapter]() : null);

const passes = (ad, pathname) => Array.isArray(ad.passes) && ad.passes.includes(pathname);

// Answers one request of the shared address. Gives the status sent. Nothing of the request is written to a log.
async function answer(ad, { req, res, url, parsed, body, target }) {
  const json = (status, o) => { if (res.headersSent || res.destroyed) return status; const b = Buffer.from(JSON.stringify(o)); res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length }); res.end(b); return status; };
  const error = (status, message, type) => json(status, { error: { message, type } });
  const route = Object.prototype.hasOwnProperty.call(ad.routes || {}, url.pathname) ? ad.routes[url.pathname] : null;
  if (!route) return error(404, `${target.engineName} does not answer ${url.pathname}. It answers ${[...Object.keys(ad.routes || {}), ...(ad.passes || []), ...(ad.videos ? ['/v1/videos'] : [])].join(' and ')}.`, 'roundhouse_not_offered');
  if (req.method !== 'POST') return error(405, `Send ${url.pathname} as a POST.`, 'invalid_request_error');
  const gone = new AbortController(); const onClose = () => { if (!res.writableEnded) gone.abort(); };
  res.on('close', onClose);
  try {
    const a = await route({ req, parsed, body, target, signal: gone.signal });
    if (a.json) return json(a.status || 200, a.json);
    if (res.destroyed) return 499;
    res.writeHead(a.status || 200, { 'Content-Type': a.type, 'Content-Length': a.buf.length }); res.end(a.buf);
    return a.status || 200;
  } catch (e) {
    if (gone.signal.aborted) return 499;
    return error(e.status || 502, e.message, e.status && e.status < 500 ? 'invalid_request_error' : 'roundhouse_upstream');
  } finally { res.off('close', onClose); }
}
module.exports = { names, adapterOf, answer, passes };
