'use strict';
let lastHeaders = null;   // what the last chat request carried, for the tests
let lastBody = null;      // the body of the last POST it was sent, for the tests (answer settings)
let failNext = false;     // the next chat request answers 500, for the tests of plan B
let failing = null, asked = 0;   // /debug/failing?how=: every chat request fails so until how=no; asked: chat requests so far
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
// "<<STEPS>>" and then a JSON list scripts a talk with tools: [{ think, text, tools: [{ name, args | raw }], late, finish }, …]; the step used
// is the number of tool answers the request already holds.
const scripted = () => { try { return fs.readFileSync(process.env.FAKE_REPLY_FILE, 'utf8'); } catch { return null; } };
// What it reports at GET /props, like llama-server (spec section 28, read-back): the context it was given with --ctx-size
// or --max-model-len (4096 when none), or --report-ctx N to report another; --props-delay MS answers late; --no-props
// has no such address.
const CTX = +(arg('report-ctx') || arg('ctx-size') || arg('max-model-len') || 4096), SLOTS = +(arg('parallel') || 1);
const PROPS_DELAY = +(arg('props-delay') || 0), NO_PROPS = process.argv.includes('--no-props');
// Changes while it runs (spec section 29), as Project Maya makes them: POST /api/context { max_context } answers 202 at
// once and "reloads" in the background (GET /api/context says how it went: a context above 65,536 does not fit, so the
// old one stays and the error says why); POST /api/thinking-budget { budget } takes 0 or 256..262144 at once, and is
// refused by a model started with --no-think-budget. /props reports the context now.
let ctxNow = CTX, reload = null, budget = +(arg('reasoning-budget') || 0);
const NO_BUDGET = process.argv.includes('--no-think-budget'), CTX_MIN = 1024, CTX_MAX = 131072, FITS = 65536;

const tokens = text => String(text).split(/\s+/).filter(Boolean);
const promptOf = body => Array.isArray(body.messages) ? body.messages.map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n') : String(body.prompt || '');
let lastPrompt = [];   // a one-slot prompt cache, like llama-server's
const cached = words => { let n = 0; while (n < words.length && n < lastPrompt.length && words[n] === lastPrompt[n]) n++; return n; };
const sleep = ms => new Promise(r => setTimeout(r, ms * SPEED));
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

async function step(res, body, list) {
  const s = list[Math.min(list.length - 1, body.messages.filter(m => m.role === 'tool').length)], calls = (s.tools || []).map((t, k) => ({ index: k, id: `call_${Date.now()}_${k}`, type: 'function', function: { name: t.name, arguments: t.raw != null ? t.raw : t.args ? JSON.stringify(t.args) : '' } }));
  const usage = { prompt_tokens: 120, completion_tokens: 9, total_tokens: 129, prompt_tokens_details: { cached_tokens: 20 } }, finish_reason = s.finish || (calls.length ? 'tool_calls' : 'stop');
  if (!body.stream) return send(res, 200, { id: 'fake-1', object: 'chat.completion', model: ALIAS, choices: [{ index: 0, message: { role: 'assistant', content: s.text || null, ...(s.think ? { reasoning_content: s.think } : {}), ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason }], usage });
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const say = (delta, more = {}) => res.write(`data: ${JSON.stringify({ id: 'fake-1', object: 'chat.completion.chunk', model: ALIAS, choices: [{ index: 0, delta, finish_reason: null, ...more }] })}\n\n`);
  for (const w of (s.think || '').split(/(?<= )/).filter(Boolean)) say({ reasoning_content: w });
  for (const w of (s.text || '').split(/(?<= )/).filter(Boolean)) say({ content: w });
  // the arguments come in two parts, and those of several calls mixed
  for (const c of calls) say({ tool_calls: [{ ...c, function: { name: c.function.name, arguments: c.function.arguments.slice(0, 5) } }] });
  for (const c of calls) say({ tool_calls: [{ index: c.index, function: { arguments: c.function.arguments.slice(5) } }] });
  if (s.late) say({ content: s.late });
  say({}, { finish_reason });
  res.end(`data: ${JSON.stringify({ id: 'fake-1', object: 'chat.completion.chunk', model: ALIAS, choices: [], usage })}\n\ndata: [DONE]\n\n`);
}

async function complete(req, res, body, chat) {
  const words = tokens(promptOf(body)); const hit = cached(words); lastPrompt = words;
  let script = chat && process.env.FAKE_REPLY_FILE ? scripted() : null, slow = 0, cut = -1;
  if (script != null && script.startsWith('<<STEPS>>')) return step(res, body, JSON.parse(script.slice(9)));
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
// FAKE_FAIL_CTX_ABOVE=N: a context above N does not fit, so it says so and ends before it listens, as a real engine would
if (+process.env.FAKE_FAIL_CTX_ABOVE && CTX > +process.env.FAKE_FAIL_CTX_ABOVE) { console.error(`error: failed to allocate the KV cache for a ${CTX}-token context: out of memory`); process.exit(1); }

function silentWav() { const n = 1600, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); return b; }
const PNG1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
// What the live stand-in answers: the message itself, or for sound what Sophon-Realtime sent. Loud sound is speech; a pause
// brings an answer, whose end comes 300 ms later, and speech before that cuts it off.
let liveTalk = false, liveN = 0, liveEnd = null;
// The same in turns (FAKE_AUDIO_IN=turns), as llama.cpp does it: sound of 16 bits is only kept, "response.create" ends the turn.
let turnSound = 0;
const turnSays = (m, say) => {
  if (m.type === 'session.update') return say({ type: 'session.updated', session: { type: 'realtime', instructions: m.session.instructions || '', audio: { input: m.session.audio.input, output: { format: { type: 'audio/pcm', rate: 16000 } } } } });
  if (m.type === 'input_audio_buffer.append') { turnSound += Buffer.from(m.audio, 'base64').length / 2; return; }
  const id = `resp-${liveN}`, done = status => { clearTimeout(liveEnd); liveEnd = null; say({ type: 'response.done', response: { id: `resp-${liveN}`, status } }); };
  if (m.type === 'response.cancel') { if (liveEnd) done('cancelled'); return; }
  if (m.type !== 'response.create' || !turnSound) return say({ type: 'error', error: { message: `${m.type}: nothing was said` } });
  liveN++; const now = `resp-${liveN}`; say({ type: 'input_audio_buffer.committed', item_id: 'x' }); say({ type: 'response.created', response: { id: now, status: 'in_progress' } });
  for (const w of [`Turn ${liveN} `, `of ${Math.round(turnSound / 1600) / 10} s.`]) say({ type: 'response.output_text.delta', response_id: now, delta: w }); turnSound = 0;
  say({ type: 'response.output_audio.delta', response_id: now, delta: Buffer.alloc(6400, 1).toString('base64') }); liveEnd = setTimeout(() => done('completed'), 400);
};
const liveSays = (m, say) => {
  if (process.env.FAKE_AUDIO_IN === 'turns') return turnSays(m, say);
  if (m.type === 'session.close') return; if (m.type !== 'input_audio_buffer.append') return say({ type: 'echo', echo: m });
  const b = Buffer.from(m.audio, 'base64'); let top = 0; for (let k = 0; k + 4 <= b.length; k += 4) top = Math.max(top, Math.abs(b.readFloatLE(k)));
  const id = () => `resp-${liveN}`, done = status => { clearTimeout(liveEnd); liveEnd = null; say({ type: 'response.done', response: { id: id(), status, ...(status === 'cancelled' ? { status_details: { type: 'cancelled', reason: 'turn_detected' } } : {}) } }); };
  if (top > 0.05 && !liveTalk) { liveTalk = true; say({ type: 'input_audio_buffer.speech_started', audio_start_ms: 0 }); if (liveEnd) done('cancelled'); }
  else if (top <= 0.05 && liveTalk) { liveTalk = false; liveN++; say({ type: 'input_audio_buffer.speech_stopped', audio_end_ms: 0 }); say({ type: 'response.created', response: { id: id(), status: 'in_progress' } });
    for (const w of ['Answer ', String(liveN), '.']) say({ type: 'response.output_audio_transcript.delta', response_id: id(), delta: w }); say({ type: 'response.output_audio.delta', response_id: id(), delta: Buffer.alloc(9600, 1).toString('base64'), format: 'pcm16', sample_rate_hz: 24000 }); liveEnd = setTimeout(() => done('completed'), 300); }
};
http.createServer((req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c));
  req.on('end', async () => {
    if (arg('video') && require('./fake-video').handle(arg('video'), ALIAS, req, res, Buffer.concat(chunks))) return;   // --video omni|sglang|sd|long
    let body = {}; try { body = chunks.length && !/^multipart\//.test(req.headers['content-type'] || '') ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { return send(res, 400, { error: { message: 'bad json' } }); }
    const p = req.url.split('?')[0];
    try {
      if (p === '/health') return send(res, 200, { status: 'ok' });
      if (p === '/props' && !NO_PROPS) { if (PROPS_DELAY) await new Promise(r => setTimeout(r, PROPS_DELAY)); return send(res, 200, { default_generation_settings: { n_ctx: ctxNow }, total_slots: SLOTS, ...(process.env.FAKE_AUDIO_IN ? { modalities: { vision: true, audio: true, ...(process.env.FAKE_AUDIO_IN === 'live' ? { live: true } : {}) } } : {}) }); }
      if (p === '/api/context' && req.method === 'GET') return send(res, 200, { context: ctxNow, min: CTX_MIN, max: CTX_MAX, reload });
      if (p === '/api/thinking-budget' && req.method === 'GET') return send(res, 200, { budget, supported: !NO_BUDGET });
      if (req.method === 'POST') lastBody = body;
      if (p === '/api/context' && req.method === 'POST') {
        const n = body.max_context;
        if (!Number.isInteger(n) || n < CTX_MIN || n > CTX_MAX) return send(res, 400, { error: { type: 'invalid_request_error', message: `the context must be between ${CTX_MIN} and ${CTX_MAX} tokens` } });
        if (reload && (reload.state === 'waiting' || reload.state === 'running')) return send(res, 400, { error: { type: 'invalid_request_error', message: 'the model is already reloading' } });
        reload = { state: 'waiting', from: ctxNow, to: n, error: null };
        send(res, 202, { reload });
        setTimeout(() => { reload.state = 'running'; setTimeout(() => { if (n > FITS) Object.assign(reload, { state: 'failed', error: `the engine did not start with a ${n}-token context (out of memory)` }); else { ctxNow = n; reload.state = 'done'; } }, 100); }, 50);
        return;
      }
      if (p === '/api/thinking-budget' && req.method === 'POST') {
        if (NO_BUDGET) return send(res, 400, { error: { type: 'invalid_request_error', message: 'this model has no thinking budget' } });
        const n = body.budget;
        if (!Number.isInteger(n) || (n !== 0 && (n < 256 || n > 262144))) return send(res, 400, { error: { type: 'invalid_request_error', message: 'the thinking budget is 0 (no limit) or 256 to 262144 tokens' } });
        budget = n; return send(res, 200, { budget, supported: true, saved: false });
      }
      if (p === '/debug/headers') return send(res, 200, { last: lastHeaders });
      // the engine ends by itself, as a crash would: its last words (or the lines a POST gives, { lines: [...] }), then the
      // exit code asked for
      if (p === '/debug/exit') {
        const code = +(new URL(req.url, 'http://x').searchParams.get('code') || body.code || 3); send(res, 200, { ok: true });
        if (Array.isArray(body.lines)) for (const l of body.lines) console.error(String(l)); else console.error('fatal: the fake engine broke on purpose');
        return setTimeout(() => process.exit(code), 50);
      }
      if (p === '/debug/argv') return send(res, 200, { argv: process.argv.slice(2) });   // the exact command it got
      if (p === '/debug/body') return send(res, 200, { last: lastBody });
      if (p === '/debug/fail-next') { failNext = true; return send(res, 200, { ok: true }); }
      // how: a status to answer with; "drop": the connection ends with no answer; "cut": a 500 whose words break off; "half": an
      // answer that breaks off after its first words
      if (p === '/debug/failing') { const how = new URL(req.url, 'http://x').searchParams.get('how'); failing = how === 'no' ? null : how; return send(res, 200, { ok: true }); }
      if (p === '/debug/asked') return send(res, 200, { asked });
      if (p === '/v1/chat/completions') asked++;
      if (p === '/v1/chat/completions' && failing) {
        if (failing === 'drop') return req.socket.destroy();
        if (failing === 'cut' || failing === 'half') { res.writeHead(failing === 'cut' ? 500 : 200, { 'Content-Type': 'application/json', 'Content-Length': 500 }); res.write('{"partly":'); return setTimeout(() => req.socket.destroy(), 100); }
        return send(res, +failing, { error: { message: `failing with ${failing}` } });
      }
      if (p === '/v1/chat/completions' && failNext) { failNext = false; return send(res, 500, { error: { message: 'failed on purpose' } }); }
      if (p === '/debug/env') return send(res, 200, { names: Object.keys(process.env), values: { HF_TOKEN: process.env.HF_TOKEN || null } });   // tests check what an engine was given
      if (p === '/v1/models') return send(res, 200, { object: 'list', data: [{ id: ALIAS, object: 'model', owned_by: 'fake' }] });
      if (p === '/tokenize') return send(res, 200, { tokens: tokens(body.content).map((_, i) => i) });
      if (p === '/v1/chat/completions' && req.method === 'POST') { lastHeaders = req.headers; lastBody = body; return await complete(req, res, body, true); }
      if (p === '/v1/completions' && req.method === 'POST') return await complete(req, res, body, false);
      // pictures: as many 1x1 PNGs as asked for; /debug/body says what the request carried
      if (p === '/v1/images/generations' && req.method === 'POST') return send(res, 200, { created: Math.floor(Date.now() / 1000), data: Array.from({ length: Math.max(1, +body.n || 1) }, () => ({ b64_json: PNG1 })) });
      // speech: FAKE_VOICES (comma-separated) lists voices as vLLM-Omni does; a speech request gets a short silent WAV
      if (p === '/v1/audio/voices' && req.method === 'GET') return process.env.FAKE_VOICES ? send(res, 200, { voices: process.env.FAKE_VOICES.split(','), uploaded_voices: [] }) : send(res, 404, { error: { message: 'speech is not configured' } });
      if (p === '/v1/audio/speech' && req.method === 'POST') { const wav = silentWav(); res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length }); return res.end(wav); }
      // speech to text: FAKE_HEARS is what it hears in any recording; without it the engine knows no such address
      if (p === '/v1/audio/transcriptions' && req.method === 'POST' && process.env.FAKE_HEARS) return send(res, 200, { text: process.env.FAKE_HEARS });
      if (p === '/v1/embeddings' && req.method === 'POST') return send(res, 200, { object: 'list', data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }], model: ALIAS, usage: { prompt_tokens: 1, total_tokens: 1 } });
      send(res, 404, { error: { message: `not found: ${p}` } });
    } catch (e) { if (!res.headersSent) send(res, 500, { error: { message: e.message } }); else res.end(); }
  });
}).on('upgrade', (req, socket) => {
  // live voice (FAKE_AUDIO_IN=live): says how it was asked, then answers each message with it. Frames as in RFC 6455.
  if (!['live', 'turns'].includes(process.env.FAKE_AUDIO_IN)) return socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n');
  const accept = require('crypto').createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${req.headers['sec-websocket-protocol'] ? `Sec-WebSocket-Protocol: ${req.headers['sec-websocket-protocol']}\r\n` : ''}\r\n`);
  const say = o => { const b = Buffer.from(JSON.stringify(o)), n = b.length; let h; if (n < 126) h = Buffer.from([0x81, n]); else if (n < 65536) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 126; h.writeUInt16BE(n, 2); } else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); } socket.write(Buffer.concat([h, b])); };
  say({ type: 'session.created', url: req.url, headers: req.headers, ...(process.env.FAKE_AUDIO_IN === 'turns' ? { session: { type: 'realtime', audio: { input: { format: { rate: 16000 } }, output: { format: { rate: 16000 } } } } } : {}) });
  let buf = Buffer.alloc(0), text = [];
  socket.on('error', () => {}); socket.on('data', d => { buf = Buffer.concat([buf, d]);
    for (;;) { if (buf.length < 2) return; let n = buf[1] & 127, at = 2; if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; } else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
      if (buf.length < at + 4 + n) return; const op = buf[0] & 15, fin = buf[0] & 128, mask = buf.subarray(at, at + 4), p = Buffer.from(buf.subarray(at + 4, at + 4 + n)); for (let k = 0; k < n; k++) p[k] ^= mask[k & 3]; buf = buf.subarray(at + 4 + n);
      if (op === 8) { socket.end(Buffer.from([0x88, 0])); return; } if (op > 2) continue; text.push(p); if (fin) { const m = JSON.parse(Buffer.concat(text).toString('utf8')); text = []; liveSays(m, say); } } });
}).listen(PORT, HOST, () => console.log(`fake engine listening on http://${HOST}:${PORT} as ${ALIAS}`));
process.on('SIGTERM', () => process.exit(0));
