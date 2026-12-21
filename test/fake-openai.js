'use strict';
// A stand-in for an OpenAI-style server someone already runs (a llama.cpp server, vLLM, llama-swap), for "Add an
// engine" way 1. It only answers; it is never started by RoundHouse.
// Usage: node test/fake-openai.js --port N [--models a,b] [--owner llamacpp] [--key SECRET] [--no-health] [--list-key models]
//   GET  /v1/models            { object: "list", data: [{ id, object: "model", owned_by }] } (or under "models")
//   GET  /health               { status: "ok" } unless --no-health
//   POST /v1/chat/completions  a one-word answer
//   POST /v1/embeddings        three numbers
//   GET  /debug/requests       every request it was sent: { method, path, auth, origin, body }
// --key SECRET: every /v1 request without "Authorization: Bearer SECRET" is answered 401.
const http = require('http');
const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const PORT = +arg('port', 8097), MODELS = String(arg('models', 'tiny-chat,tiny-embed')).split(',').filter(Boolean), OWNER = arg('owner', 'llamacpp');
const KEY = arg('key', null), HEALTH = !process.argv.includes('--no-health'), LIST = arg('list-key', 'data');
const seen = [];
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
http.createServer((req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c));
  req.on('end', () => {
    let body = null; try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null; } catch { return send(res, 400, { error: { message: 'bad json' } }); }
    const p = req.url.split('?')[0];
    if (p === '/debug/requests') return send(res, 200, { requests: seen });
    seen.push({ method: req.method, path: p, auth: req.headers.authorization || null, origin: req.headers.origin || null, cookie: req.headers.cookie || null, body });
    if (p === '/health') return HEALTH ? send(res, 200, { status: 'ok' }) : send(res, 404, { error: 'not found' });
    if (p.startsWith('/v1/') && KEY && req.headers.authorization !== `Bearer ${KEY}`) return send(res, 401, { error: { message: 'Invalid API Key', type: 'authentication_error' } });
    if (p === '/v1/models' && req.method === 'GET') return send(res, 200, { object: 'list', [LIST]: MODELS.map(id => ({ id, object: 'model', owned_by: OWNER })) });
    if (p === '/v1/chat/completions' && req.method === 'POST') {
      if (!MODELS.includes(body && body.model)) return send(res, 404, { error: { message: `model "${body && body.model}" not found` } });
      return send(res, 200, { id: 'x', object: 'chat.completion', created: 0, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } });
    }
    if (p === '/v1/embeddings' && req.method === 'POST') return send(res, 200, { object: 'list', data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }], model: body && body.model });
    send(res, 404, { error: { message: `not found: ${p}` } });
  });
}).listen(PORT, '127.0.0.1', () => console.log(`fake openai server listening on http://127.0.0.1:${PORT}`));
process.on('SIGTERM', () => process.exit(0));
// --exit-after MS: ends by itself after that long (a manual browser pass leaves nothing running)
if (+arg('exit-after', 0)) setTimeout(() => process.exit(0), +arg('exit-after', 0)).unref();
