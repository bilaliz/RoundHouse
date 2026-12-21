'use strict';
let lastHeaders = null;   // what the last chat request carried, for the tests
let lastBody = null;      // the body of the last POST it was sent, for the tests (answer settings)
let failNext = false;     // the next chat request answers 500, for the tests of plan B
// A stand-in for llama-server, so tests can drive start, gateway, performance records and benches without a GPU.
// Usage: node test/fake-engine.js --port N [--alias NAME] [--host 127.0.0.1] [--model FILE]
// Speeds are fixed and known, so tests can check the numbers that come out the other end:
//   prompt processing 1000 tokens/s, generation 50 tokens/s, and the prompt cache reuses any prefix seen before.
const http = require('http');
const fs = require('fs');

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const PORT = +arg('port', 8099), HOST = arg('host', '127.0.0.1'), ALIAS = arg('alias', 'fake-model');
const PP = +(process.env.FAKE_PP_TPS || 1000), TG = +(process.env.FAKE_TG_TPS || 50);
const SPEED = +(process.env.FAKE_SPEED || 1);   // 0.01 makes every wait 100 times shorter, for fast tests
const REPLY_ENV = process.env.FAKE_REPLY ? process.env.FAKE_REPLY.split(/(?<= )/) : null;   // a fixed answer, for the model-test runner's tests
// FAKE_REPLY_FILE: a chat answer read again for every request, so a test can script each one. In it, "<<CUT>>" drops the
// connection at that point (a model failing mid-answer), and a first line "<<SLOW:ms>>" waits that long before each piece.
const scripted = () => { try { return fs.readFileSync(process.env.FAKE_REPLY_FILE, 'utf8'); } catch { return null; } };
// What it reports at GET /props, like llama-server (spec section 28, read-back): the context it was given with --ctx-size
// or --max-model-len (4096 when none), or --report-ctx N to report another; --props-delay MS answers late; --no-props
// has no such address.
const CTX = +(arg('report-ctx') || arg('ctx-size') || arg('max-model-len') || 4096), SLOTS = +(arg('parallel') || 1);
const PROPS_DELAY = +(arg('props-delay') || 0), NO_PROPS = process.argv.includes('--no-props');

const tokens = text => String(text).split(/\s+/).filter(Boolean);
const promptOf = body => Array.isArray(body.messages) ? body.messages.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n') : String(body.prompt || '');
let lastPrompt = [];   // a one-slot prompt cache, like llama-server's
const cached = words => { let n = 0; while (n < words.length && n < lastPrompt.length && words[n] === lastPrompt[n]) n++; return n; };
const sleep = ms => new Promise(r => setTimeout(r, ms * SPEED));
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

async function complete(req, res, body, chat) {
  const words = tokens(promptOf(body)); const hit = cached(words); lastPrompt = words;
  let script = chat && process.env.FAKE_REPLY_FILE ? scripted() : null, slow = 0, cut = -1;
  if (script != null) {
    const m = script.match(/^<<SLOW:(\d+)>>\r?\n?/); if (m) { slow = +m[1]; script = script.slice(m[0].length); }
    cut = script.indexOf('<<CUT>>'); if (cut >= 0) script = script.slice(0, cut);
  }
  const REPLY = script != null ? script.split(/(?<=\s)/) : REPLY_ENV;
  const nNew = Math.max(1, words.length - hit), out = REPLY ? REPLY.length : Math.max(1, Math.min(+body.max_tokens || 16, 4096));
  const ppMs = nNew / PP * 1000, tgMs = out / TG * 1000;
  const timings = { cache_n: hit, prompt_n: nNew, prompt_ms: ppMs, prompt_per_second: PP, predicted_n: out, predicted_ms: tgMs, predicted_per_second: TG };
  const usage = { prompt_tokens: words.length, completion_tokens: out, total_tokens: words.length + out, prompt_tokens_details: { cached_tokens: hit } };
  const id = `fake-${Date.now()}`, created = Math.floor(Date.now() / 1000);
  await sleep(ppMs);
  if (body.stream) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (let i = 0; i < out; i++) {
      if (slow) await new Promise(r => setTimeout(r, slow)); else await sleep(1000 / TG);
      if (res.destroyed) return;
      const piece = REPLY ? REPLY[i] : `w${i} `;
      const delta = chat ? { choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] } : { choices: [{ index: 0, text: piece, finish_reason: null }] };
      res.write(`data: ${JSON.stringify({ id, object: chat ? 'chat.completion.chunk' : 'text_completion', created, model: ALIAS, ...delta })}\n\n`);
    }
    if (cut >= 0) return res.socket.destroy();          // the answer stops partway, as when a model's engine fails
    const last = chat ? { choices: [{ index: 0, delta: {}, finish_reason: REPLY ? 'stop' : 'length' }] } : { choices: [{ index: 0, text: '', finish_reason: 'length' }] };
    res.write(`data: ${JSON.stringify({ id, object: chat ? 'chat.completion.chunk' : 'text_completion', created, model: ALIAS, ...last, usage, timings })}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  await sleep(tgMs);
  const text = REPLY ? REPLY.join('') : Array.from({ length: out }, (_, i) => `w${i}`).join(' ');
  send(res, 200, chat
    ? { id, object: 'chat.completion', created, model: ALIAS, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'length' }], usage, timings }
    : { id, object: 'text_completion', created, model: ALIAS, choices: [{ index: 0, text, finish_reason: 'length' }], usage, timings });
}

// --crash-at-start N: says it cannot read the model and ends with code N before it listens (a start that never gets ready)
if (arg('crash-at-start')) { console.error('error loading model: invalid magic number'); process.exit(+arg('crash-at-start')); }

http.createServer((req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c));
  req.on('end', async () => {
    let body = {}; try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { return send(res, 400, { error: { message: 'bad json' } }); }
    const p = req.url.split('?')[0];
    try {
      if (p === '/health') return send(res, 200, { status: 'ok' });
      if (p === '/props' && !NO_PROPS) { if (PROPS_DELAY) await new Promise(r => setTimeout(r, PROPS_DELAY)); return send(res, 200, { default_generation_settings: { n_ctx: CTX }, total_slots: SLOTS }); }
      if (req.method === 'POST') lastBody = body;
      if (p === '/debug/headers') return send(res, 200, { last: lastHeaders });
      // the engine ends by itself, as a crash would: its last words (or the lines a POST gives, { lines: [...] }), then the
      // exit code asked for
      if (p === '/debug/exit') {
        const code = +(new URL(req.url, 'http://x').searchParams.get('code') || body.code || 3); send(res, 200, { ok: true });
        if (Array.isArray(body.lines)) for (const l of body.lines) console.error(String(l)); else console.error('fatal: the fake engine broke on purpose');
        return setTimeout(() => process.exit(code), 50);
      }
      if (p === '/debug/body') return send(res, 200, { last: lastBody });
      if (p === '/debug/fail-next') { failNext = true; return send(res, 200, { ok: true }); }
      if (p === '/v1/chat/completions' && failNext) { failNext = false; return send(res, 500, { error: { message: 'failed on purpose' } }); }
      if (p === '/debug/env') return send(res, 200, { names: Object.keys(process.env), values: { HF_TOKEN: process.env.HF_TOKEN || null } });   // tests check what an engine was given
      if (p === '/v1/models') return send(res, 200, { object: 'list', data: [{ id: ALIAS, object: 'model', owned_by: 'fake' }] });
      if (p === '/tokenize') return send(res, 200, { tokens: tokens(body.content).map((_, i) => i) });
      if (p === '/v1/chat/completions' && req.method === 'POST') { lastHeaders = req.headers; lastBody = body; return await complete(req, res, body, true); }
      if (p === '/v1/completions' && req.method === 'POST') return await complete(req, res, body, false);
      if (p === '/v1/embeddings' && req.method === 'POST') return send(res, 200, { object: 'list', data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }], model: ALIAS, usage: { prompt_tokens: 1, total_tokens: 1 } });
      send(res, 404, { error: { message: `not found: ${p}` } });
    } catch (e) { if (!res.headersSent) send(res, 500, { error: { message: e.message } }); else res.end(); }
  });
}).listen(PORT, HOST, () => console.log(`fake engine listening on http://${HOST}:${PORT} as ${ALIAS}`));
process.on('SIGTERM', () => process.exit(0));
