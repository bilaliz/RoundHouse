// What every other API style on RoundHouse's address shares (Anthropic and Ollama: lib/features/compat.js, OpenAI's
// Responses: lib/features/responses.js): sending a chat request through the core's gateway from inside, and reading an
// engine's answer, streamed or whole, as simple pieces.
'use strict';
const crypto = require('crypto');
const { Readable, PassThrough } = require('stream');
const { StringDecoder } = require('string_decoder');

const rand = (n = 24) => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, '').slice(0, n);
const str = v => (typeof v === 'string' ? v : v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const lowerKeys = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k.toLowerCase(), v]));

function bridge(ctx) {
  // ---- the core's gateway, called from here: a request made in memory, and its answer read back as a stream ----
  // Resolves once the answer's status and headers are known: { statusCode, headers } and the body to read.
  function call(req, path, body, method = 'POST', via = null, own = false) {
    const buf = body == null ? null : Buffer.from(JSON.stringify(body));
    const fake = Readable.from(buf ? [buf] : []);
    fake.method = method; fake.url = path; fake.via = via; fake.socket = req.socket;
    fake.headers = { host: `${ctx.HOST}:${ctx.PORT}`, accept: body && body.stream ? 'text/event-stream' : 'application/json', 'user-agent': req.headers['user-agent'] || '' };
    if (req.headers['x-roundhouse-defaults']) fake.headers['x-roundhouse-defaults'] = req.headers['x-roundhouse-defaults'];   // the app's "off" (spec section 27)
    if (own) fake.headers['x-roundhouse-defaults'] = 'off';   // RoundHouse's own request (a probe that loads the model): no answer settings
    if (buf) { fake.headers['content-type'] = 'application/json'; fake.headers['content-length'] = String(buf.length); fake.sbBody = buf; }
    const out = new PassThrough();
    out.statusCode = 0; out.headers = {}; out.headersSent = false;
    out.writeHead = (code, headers) => { out.statusCode = code; out.headers = lowerKeys(headers); out.headersSent = true; out.emit('head'); return out; };
    out.setHeader = (k, v) => { out.headers[String(k).toLowerCase()] = v; };
    out.getHeader = k => out.headers[String(k).toLowerCase()];
    const head = new Promise(resolve => { out.once('head', () => resolve(out)); out.once('close', () => resolve(out)); });
    Promise.resolve().then(() => ctx.gateway(fake, out, new URL(path, `http://${ctx.HOST}:${ctx.PORT}`)))
      .catch(e => { if (!out.headersSent) { out.writeHead(500, { 'content-type': 'application/json' }); out.end(JSON.stringify({ error: { message: e.message } })); } else out.end(); });
    return head;
  }
  // The answer settings the gateway filled in (spec section 27), passed on to the app.
  const used = out => (out.headers['x-roundhouse-defaults'] ? { 'X-RoundHouse-Defaults': out.headers['x-roundhouse-defaults'] } : {});
  // When the app goes away, the engine stops working on its answer too.
  const link = (res, out) => { if (res.destroyed) out.destroy(); else res.on('close', () => { if (!out.destroyed) out.destroy(); }); };   // (it may have gone while the model loaded)
  const readAll = s => new Promise(resolve => {
    const chunks = []; let done = false; const fin = () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } };
    s.on('data', c => chunks.push(c)); s.on('end', fin); s.on('error', fin); s.on('close', fin);
  });
  // An error answer from the gateway or the engine, in plain words, with the status to pass on.
  function upstreamError(out, buf) {
    let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch { /* not JSON */ }
    const e = j && (j.error !== undefined ? j.error : j);
    let message = (e && typeof e === 'object' ? e.message : typeof e === 'string' ? e : '') || buf.toString('utf8').slice(0, 400) || `The engine answered with status ${out.statusCode || 'none'}.`;
    const type = e && typeof e === 'object' ? e.type || '' : '';
    let status = out.statusCode || 502;
    if (type === 'roundhouse_no_model') status = 404;
    if (/image/i.test(message) && /not supported|mmproj|multimodal|vision/i.test(message)) { status = 400; message = `This model cannot read pictures. Start it with its vision add-on (mmproj) in RoundHouse, or choose a model that can see. The engine said: ${message}`; }
    return { status, message, type };
  }

  // ---- reading an engine's answer: OpenAI's streamed chunks (or one whole answer), as simple pieces ----
  // on({ kind: 'think'|'text'|'tool'|'finish'|'usage'|'timings', ... }) may return false to stop early (the engine is told).
  function pieces(j, on, whole) {
    if (j.error) throw new Error(str(j.error.message || j.error));
    if (j.usage) on({ kind: 'usage', usage: j.usage });
    if (j.timings) on({ kind: 'timings', timings: j.timings });
    const ch = (j.choices || [])[0]; if (!ch) return true;
    const d = (whole ? ch.message : ch.delta) || {};
    const think = d.reasoning_content || d.reasoning;
    if (think && on({ kind: 'think', text: str(think) }) === false) return false;
    const text = typeof d.content === 'string' ? d.content : Array.isArray(d.content) ? d.content.map(p => p.text || '').join('') : typeof ch.text === 'string' ? ch.text : '';
    if (text && on({ kind: 'text', text }) === false) return false;
    (d.tool_calls || []).forEach((tc, k) => on({ kind: 'tool', index: tc.index ?? k, id: tc.id, name: tc.function && tc.function.name, args: str(tc.function && tc.function.arguments) }));
    if (ch.finish_reason) on({ kind: 'finish', reason: ch.finish_reason });
    return true;
  }
  async function pump(out, on) {
    if (!/event-stream/i.test(String(out.headers['content-type'] || ''))) {
      const buf = await readAll(out); let j;
      if (out.sbUpstreamCut) throw new Error('the engine stopped partway through its answer');
      try { j = JSON.parse(buf.toString('utf8')); } catch { throw new Error('The engine answered in a way RoundHouse could not read.'); }
      pieces(j, on, true); return;
    }
    const dec = new StringDecoder('utf8'); let buf = '', stop = false;
    const block = b => {
      const data = b.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
      if (!data || data === '[DONE]') return;
      let j; try { j = JSON.parse(data); } catch { return; }
      if (pieces(j, on, false) === false) stop = true;
    };
    try {
      for await (const c of out) {
        buf += dec.write(c);
        const parts = buf.split(/\r?\n\r?\n/); buf = parts.pop();
        for (const b of parts) { block(b); if (stop) { out.destroy(); return; } }
      }
    } catch (e) { if (out.sbUpstreamCut) throw new Error('the engine stopped partway through its answer'); if (out.destroyed && !stop) return; throw e; }
    if (out.sbUpstreamCut) throw new Error('the engine stopped partway through its answer');
    if (buf.trim()) block(buf);
  }

  return { call, used, link, readAll, upstreamError, pump };
}

module.exports = { bridge, rand, str };
