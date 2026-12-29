'use strict';
// A stand-in for a service engine such as Ollama (spec sections 7 and 28.1), so tests can drive a service's load
// settings, its read-back and a model another app loaded, without the real service.
// Usage: node test/fake-service.js --port N [--model-path FILE] [--max-ctx N] [--preloaded NAME]
//   GET  /api/version         { version }
//   GET  /api/tags            its models: "tiny:latest" (at --model-path, so it is the library's own file) and "other:latest"
//   GET  /api/ps              the models in memory, each with context_length, size and size_vram
//   POST /api/load            { model, keep_alive, options: { num_ctx, num_gpu } }: loads it. The context is cut to
//                             --max-ctx (as a service that cannot fit more would), 4096 when none is asked. num_gpu
//                             below 32 (the fake model's layers) puts that share of it in graphics memory.
//   POST /api/unload          { model }
//   GET  /config?model=NAME   what it keeps for all its models: { kv_cache_type: "q8_0" }
//   POST /v1/chat/completions a short answer
//   GET  /debug/loads         every load body it was sent, the last chat body, and every load and unload in order (events)
//   POST /debug/max-ctx       { n }: the most context it gives from now on (0: no limit)
//   GET  /api/states          every model with its state, as Magnitude's models list --json nests it:
//                             { models: [{ name, state: { tag: "Unloaded" | "Loading" | "Ready" | "Failed", failure?: { message } } }] }
//                             Each answer counts one poll of a load that /debug/next-load made slow.
//   POST /debug/next-load     { polls, then: "ready" | "failed" | "never", reason }: the next /api/load answers at once
//                             but leaves the model "Loading" for that many polls of /api/states, then ready or failed
//                             (with reason); "never" keeps it loading
// --fail-ctx-above N: a load asking for more context than N is refused (500), as a service without the memory for it would.
// --preloaded NAME: NAME is in memory from the start, loaded by "another app" (16,384 tokens, half in graphics memory).
const http = require('http');
const fs = require('fs');

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const PORT = +arg('port', 8098), MODEL_PATH = arg('model-path', '');
let maxCtx = +arg('max-ctx', 0); const FAIL_CTX = +arg('fail-ctx-above', 0);
const TOTAL = 4e9, LAYERS = 32;
const models = [{ name: 'tiny:latest', model: 'tiny:latest', size: MODEL_PATH && fs.existsSync(MODEL_PATH) ? fs.statSync(MODEL_PATH).size : 1000, ...(MODEL_PATH ? { path: MODEL_PATH } : {}) },
  { name: 'other:latest', model: 'other:latest', size: 2000 }];
const loaded = new Map();     // name -> its /api/ps entry
const loads = []; const events = []; let lastChat = null;
let nextLoad = null; const pending = new Map(); const stateAnswers = [];   // name -> { polls, then, reason }
const pre = arg('preloaded'); if (pre) loaded.set(pre, { name: pre, model: pre, size: TOTAL, size_vram: TOTAL / 2, context_length: 16384 });

const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
http.createServer((req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c));
  req.on('end', () => {
    let body = {}; try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { return send(res, 400, { error: 'bad json' }); }
    const u = new URL(req.url, 'http://x'); const p = u.pathname;
    if (p === '/api/version') return send(res, 200, { version: '0.0.1-fake' });
    if (p === '/api/tags') return send(res, 200, { models });
    if (p === '/api/ps') return send(res, 200, { models: [...loaded.values()] });
    if (p === '/config') return send(res, 200, { kv_cache_type: 'q8_0' });
    if (p === '/debug/pid') return send(res, 200, { pid: process.pid });
    if (p === '/debug/loads') return send(res, 200, { loads, lastChat, events, stateAnswers });
    if (p === '/debug/next-load' && req.method === 'POST') { nextLoad = body; return send(res, 200, { ok: true }); }
    if (p === '/api/states') {
      const state = name => {
        if (loaded.has(name)) return { tag: 'Ready' };
        const w = pending.get(name); if (!w) return { tag: 'Unloaded' };
        if (w.then === 'never' || w.polls > 0) { w.polls--; return { tag: 'Loading' }; }
        if (w.then === 'failed') return { tag: 'Failed', ...(w.reason ? { failure: { message: w.reason } } : {}) };
        pending.delete(name); loaded.set(name, w.entry); return { tag: 'Ready' };
      };
      const list = models.map(m => ({ name: m.name, state: state(m.name) }));
      stateAnswers.push(Object.fromEntries(list.map(m => [m.name, m.state.tag])));
      return send(res, 200, { models: list });
    }
    if (p === '/debug/max-ctx' && req.method === 'POST') { maxCtx = +body.n || 0; return send(res, 200, { ok: true }); }
    if (p === '/api/load' && req.method === 'POST') {
      loads.push(body); events.push({ op: 'load', body });
      if (!models.some(m => m.name === body.model)) return send(res, 404, { error: `model "${body.model}" not found` });
      const o = body.options || {}; const asked = +o.num_ctx || 4096;
      if (FAIL_CTX && asked > FAIL_CTX) return send(res, 500, { error: `model requires more system memory than is available for a ${asked}-token context` });
      const gpu = o.num_gpu != null && +o.num_gpu < LAYERS ? Math.round(TOTAL * Math.max(0, +o.num_gpu) / LAYERS) : TOTAL;
      const entry = { name: body.model, model: body.model, size: TOTAL, size_vram: gpu, context_length: maxCtx ? Math.min(asked, maxCtx) : asked };
      if (nextLoad) { pending.set(body.model, { polls: +nextLoad.polls || 0, then: nextLoad.then || 'ready', reason: nextLoad.reason || '', entry }); nextLoad = null; return send(res, 200, { model: body.model, requested: true }); }
      loaded.set(body.model, entry);
      return send(res, 200, { model: body.model, done: true });
    }
    if (p === '/api/unload' && req.method === 'POST') { events.push({ op: 'unload', body }); loaded.delete(body.model); pending.delete(body.model); return send(res, 200, { ok: true }); }
    if (p === '/v1/models') return send(res, 200, { object: 'list', data: [...loaded.keys()].map(id => ({ id, object: 'model' })) });
    if (p === '/v1/chat/completions' && req.method === 'POST') {
      lastChat = body;
      if (!loaded.has(body.model)) return send(res, 404, { error: { message: `model "${body.model}" is not loaded` } });
      return send(res, 200, { id: 'fake', object: 'chat.completion', created: 0, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    }
    send(res, 404, { error: `not found: ${p}` });
  });
}).listen(PORT, '127.0.0.1', () => console.log(`fake service listening on http://127.0.0.1:${PORT}`));
process.on('SIGTERM', () => process.exit(0));
