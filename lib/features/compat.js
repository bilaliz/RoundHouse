// Other API styles on RoundHouse's own address: Anthropic's Messages API (/v1/messages, for Claude Code and apps built
// with Anthropic's libraries) and Ollama's API (/api/tags, /api/chat… at the root, or under /ollama). Each request is
// translated into an OpenAI chat request and sent through the core's gateway, so routing, load on demand and the request
// log work as for any other app; the engine's answer is translated back. Engines that speak Anthropic or Ollama natively
// are not used for this: translating every time keeps one path for all engines.
//   GET  /api/compat   { claudeModel, choices }        POST /api/compat { claudeModel }
// Settings: config.compat.claudeModel, the model or preset that answers Claude model names ("claude-sonnet-4-5").
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const { Readable, PassThrough } = require('stream');
const { StringDecoder } = require('string_decoder');
const store = require('./presets/store');

const OLLAMA_VERSION = '0.12.6';                           // what /api/version reports; some apps check for a recent one
const OLLAMA_GET = new Set(['tags', 'version', 'ps']);
const OLLAMA_POST = new Set(['show', 'generate', 'chat', 'embed', 'embeddings', 'pull', 'push', 'create', 'copy', 'delete']);
const MANAGED = new Set(['pull', 'push', 'create', 'copy', 'delete']);
const FAR = '2318-08-05T00:00:00Z';                         // "kept loaded until stopped", as Ollama writes it

const rand = (n = 24) => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, '').slice(0, n);
const str = v => (typeof v === 'string' ? v : v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const parseArgs = s => { if (s && typeof s === 'object') return s; try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
const ns = ms => Math.max(0, Math.round(ms * 1e6));
const lowerKeys = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k.toLowerCase(), v]));
// A base64 picture from an Ollama app carries no type: read it from the first bytes.
const mimeOf = b64 => (/^\/9j\//.test(b64) ? 'image/jpeg' : /^R0lG/.test(b64) ? 'image/gif' : /^UklG/.test(b64) ? 'image/webp' : 'image/png');
const dataUrl = s => (/^data:/i.test(s) ? s : `data:${mimeOf(s)};base64,${s}`);

class BadRequest extends Error {}

module.exports = ctx => {
  const S = store(ctx);
  const cfg = () => {
    const c = ctx.config.compat && typeof ctx.config.compat === 'object' ? ctx.config.compat : (ctx.config.compat = {});
    if (typeof c.claudeModel !== 'string') c.claudeModel = '';
    return c;
  };
  const own = new Set([`http://${ctx.HOST}:${ctx.PORT}`, `http://localhost:${ctx.PORT}`]);
  const ready = () => ctx.runner.list().filter(i => i.status === 'ready');
  const told = new Set();                                   // things said once in the log, such as an ignored num_ctx

  // ---- answering ----
  const json = (res, code, body, headers = {}) => {
    const s = JSON.stringify(body);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(s), ...headers });
    res.end(s);
  };
  const ANTHROPIC_TYPE = { 400: 'invalid_request_error', 401: 'authentication_error', 403: 'permission_error', 404: 'not_found_error', 413: 'request_too_large', 429: 'rate_limit_error', 529: 'overloaded_error' };
  const anthropicError = (res, code, message, rid) => {
    if (res.headersSent) { if (!res.writableEnded) res.end(); return; }
    json(res, code, { type: 'error', error: { type: ANTHROPIC_TYPE[code] || 'api_error', message } }, rid ? { 'request-id': rid } : {});
  };
  const ollamaError = (res, code, message) => { if (res.headersSent) { if (!res.writableEnded) res.end(); return; } json(res, code, { error: message }); };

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
  const link = (res, out) => res.on('close', () => { if (!out.destroyed) out.destroy(); });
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

  // ---- model names ----
  function known(name) {
    if (!name) return false;
    if (ready().some(i => i.alias === name || i.modelName === name || (i.serviceModel && i.serviceModel === name))) return true;
    try { return !!S.resolve(name); } catch { return false; }
  }
  // The name to send on. Ollama apps add ":latest" to names; Claude Code asks for Claude models by their own names.
  function nameFor(wanted, style) {
    const w = typeof wanted === 'string' ? wanted.trim() : '';
    if (style === 'ollama' && w && !known(w)) { const b = w.replace(/:latest$/i, ''); if (b !== w && known(b)) return { name: b }; }
    if (style === 'anthropic' && /^claude-/i.test(w) && !known(w)) {
      const c = cfg().claudeModel;
      if (c) return { name: c, mapped: true };
      const r = ready(); if (r.length === 1) return { name: r[0].alias, mapped: true };
      return { error: `The app asked for "${w}", a Claude model that is not here. In RoundHouse, open Settings and choose a model under "Answer Claude model names with", or set ANTHROPIC_MODEL to the name of one of your models.` };
    }
    return { name: w };
  }
  // A name's library model and running instance, for details in Ollama's lists.
  function infoFor(name) {
    const inst = ready().find(i => i.alias === name || i.modelName === name || (i.serviceModel && i.serviceModel === name)) || null;
    let m = inst ? ctx.lib().models.find(x => x.id === inst.model) || null : null;
    if (!m) { try { const r = S.resolve(name); if (r && r.plan) m = S.model(r.plan.model); else if (r && r.model) m = r.model; } catch { /* unknown */ } }
    return { inst, m };
  }
  const mtimes = new Map();
  const modifiedAt = m => {
    if (!m || !m.file) return new Date().toISOString();
    if (!mtimes.has(m.file)) { let t = Date.now(); try { t = fs.statSync(m.file).mtimeMs; } catch { /* gone */ } mtimes.set(m.file, new Date(t).toISOString()); }
    return mtimes.get(m.file);
  };
  const details = m => {
    const meta = (m && m.meta) || {};
    return { parent_model: '', format: (m && m.format) || 'gguf', family: meta.arch || '', families: meta.arch ? [meta.arch] : null, parameter_size: meta.params || '', quantization_level: (m && m.quant) || '' };
  };
  const ollamaModel = name => {
    const { m } = infoFor(name);
    return { name, model: name, modified_at: modifiedAt(m), size: (m && m.size) || 0, digest: crypto.createHash('sha256').update(m ? m.id : name).digest('hex'), details: details(m) };
  };
  // What the shared address lists for GET /v1/models: running models, and with load on demand those it can start.
  async function modelIds(req) {
    const out = await call(req, '/v1/models', null, 'GET');
    let j = {}; try { j = JSON.parse((await readAll(out)).toString('utf8')); } catch { /* none */ }
    return (Array.isArray(j.data) ? j.data : []).filter(x => x && x.id);
  }

  // ======================= Anthropic =======================
  function imagePart(c) {
    const s = c.source || {};
    if (s.type === 'base64') return { type: 'image_url', image_url: { url: `data:${s.media_type || 'image/png'};base64,${s.data}` } };
    if (s.type === 'url') return { type: 'image_url', image_url: { url: s.url } };
    throw new BadRequest('A picture must be sent as base64 or as a URL.');
  }
  function resultContent(content) {
    if (typeof content === 'string') return { text: content, images: [] };
    const text = [], images = [];
    for (const c of Array.isArray(content) ? content : []) { if (c.type === 'text') text.push(c.text || ''); else if (c.type === 'image') images.push(imagePart(c)); }
    return { text: text.join('\n'), images };
  }
  function fromAnthropic(b) {
    const out = { messages: [] };
    const sys = typeof b.system === 'string' ? b.system : Array.isArray(b.system) ? b.system.filter(x => x && x.type === 'text').map(x => x.text || '').join('\n\n') : '';
    if (sys) out.messages.push({ role: 'system', content: sys });
    for (const m of b.messages) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant')) throw new BadRequest('messages: each message needs the role "user" or "assistant".');
      const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content : [];
      if (m.role === 'assistant') {
        let text = ''; const calls = [];
        for (const c of blocks) {
          if (c.type === 'text') text += c.text || '';
          else if (c.type === 'tool_use') calls.push({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } });
        }                                                   // thinking blocks are the model's own notes: not sent back
        const msg = { role: 'assistant', content: text || (calls.length ? null : '') };
        if (calls.length) msg.tool_calls = calls;
        out.messages.push(msg);
        continue;
      }
      const parts = [];
      for (const c of blocks) {
        if (!c || typeof c !== 'object') continue;
        if (c.type === 'tool_result') {
          const r = resultContent(c.content);
          out.messages.push({ role: 'tool', tool_call_id: c.tool_use_id, content: (c.is_error ? 'Error: ' : '') + r.text });
          parts.push(...r.images);                        // a tool message holds text only: its pictures follow as the user's
        } else if (c.type === 'text') parts.push({ type: 'text', text: c.text || '' });
        else if (c.type === 'image') parts.push(imagePart(c));
        else if (c.type === 'document') {
          if (c.source && c.source.type === 'text') parts.push({ type: 'text', text: c.source.data || '' });
          else throw new BadRequest('Documents such as PDFs cannot be sent to local models. Send their text instead.');
        }
      }
      if (parts.length) out.messages.push({ role: 'user', content: parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('\n\n') : parts });
    }
    const tools = (Array.isArray(b.tools) ? b.tools : []).filter(t => t && t.name && t.input_schema)   // Anthropic's own server tools have no schema
      .map(t => ({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.input_schema } }));
    if (tools.length) {
      out.tools = tools;
      const tc = b.tool_choice;
      if (tc && tc.type === 'any') out.tool_choice = 'required';
      else if (tc && tc.type === 'tool' && tc.name) out.tool_choice = { type: 'function', function: { name: tc.name } };
      else if (tc && tc.type === 'none') out.tool_choice = 'none';
      else if (tc && tc.type === 'auto') out.tool_choice = 'auto';
      if (tc && tc.disable_parallel_tool_use) out.parallel_tool_calls = false;
    }
    if (b.max_tokens != null) out.max_tokens = +b.max_tokens;
    for (const k of ['temperature', 'top_p', 'top_k']) if (b[k] != null) out[k] = +b[k];
    if (b.thinking && (b.thinking.type === 'enabled' || b.thinking.type === 'disabled')) out.chat_template_kwargs = { enable_thinking: b.thinking.type === 'enabled' };
    return out;
  }
  // A rough count, for count_tokens and until the engine reports the real one: about 3.6 characters a token.
  function estimate(b) {
    let chars = 0, pics = 0;
    const walk = v => { if (typeof v === 'string') chars += v.length; else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if (v.type === 'image') { pics++; return; } for (const [k, x] of Object.entries(v)) if (k !== 'cache_control') walk(x); } };
    walk(b.system); walk(b.messages); if (Array.isArray(b.tools)) chars += JSON.stringify(b.tools).length;
    return Math.max(1, Math.ceil(chars / 3.6) + pics * 1000 + (b.messages || []).length * 4);
  }
  const STOP = { stop: 'end_turn', length: 'max_tokens', tool_calls: 'tool_use', function_call: 'tool_use', content_filter: 'refusal' };

  async function anthropicMessages(req, res) {
    const rid = `req_${rand(24)}`;
    let b; try { b = JSON.parse((await ctx.readBody(req)).toString('utf8') || '{}'); } catch (e) { return anthropicError(res, e.status || 400, e.status ? e.message : 'The request body is not valid JSON.', rid); }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return anthropicError(res, 400, 'The request body must be a JSON object.', rid);
    if (!Array.isArray(b.messages)) return anthropicError(res, 400, 'messages: Field required', rid);
    const nm = nameFor(b.model, 'anthropic');
    if (nm.error) return anthropicError(res, 404, nm.error, rid);
    let oai; try { oai = fromAnthropic(b); } catch (e) { return anthropicError(res, 400, e.message, rid); }
    oai.model = nm.name; oai.stream = true; oai.stream_options = { include_usage: true };
    const stops = (Array.isArray(b.stop_sequences) ? b.stop_sequences : []).filter(s => typeof s === 'string' && s);
    const longest = stops.reduce((n, s) => Math.max(n, s.length), 0);
    const est = estimate(b);

    const out = await call(req, '/v1/chat/completions', oai, 'POST', 'anthropic');
    link(res, out);
    if (out.statusCode !== 200) { const e = upstreamError(out, await readAll(out)); return anthropicError(res, e.status, e.message, rid); }

    const stream = !!b.stream, id = `msg_${rand(24)}`, model = typeof b.model === 'string' ? b.model : nm.name;
    const blocks = []; const tools = new Map();               // the engine's tool call index -> its block
    let cur = null, pinged = false, hold = '', stopSeq = null, finish = null, usage = null, chars = 0;
    const ev = (name, data) => { if (stream && !res.writableEnded) res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`); };
    const close = () => {
      if (!cur) return;
      if (cur.type === 'tool_use') cur.block.input = parseArgs(cur.json);
      ev('content_block_stop', { type: 'content_block_stop', index: cur.index }); cur = null;
    };
    const open = (type, extra = {}) => {
      close();
      const block = type === 'text' ? { type: 'text', text: '' } : type === 'thinking' ? { type: 'thinking', thinking: '', signature: '' } : { type: 'tool_use', id: extra.id, name: extra.name, input: {} };
      cur = { index: blocks.length, type, block, json: '' }; blocks.push(block);
      ev('content_block_start', { type: 'content_block_start', index: cur.index, content_block: { ...block, ...(type === 'tool_use' ? { input: {} } : {}) } });
      if (!pinged) { pinged = true; ev('ping', { type: 'ping' }); }
      return cur;
    };
    const emitText = t => {
      if (!t) return;
      if (!cur || cur.type !== 'text') open('text');
      cur.block.text += t; chars += t.length;
      ev('content_block_delta', { type: 'content_block_delta', index: cur.index, delta: { type: 'text_delta', text: t } });
    };
    const flush = () => { emitText(hold); hold = ''; };
    if (stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'request-id': rid, ...used(out) });
      ev('message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: est, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 } } });
    }
    try {
      await pump(out, p => {
        if (p.kind === 'usage') usage = p.usage;
        else if (p.kind === 'finish') finish = p.reason;
        else if (p.kind === 'think') {
          flush(); if (!cur || cur.type !== 'thinking') open('thinking');
          cur.block.thinking += p.text; chars += p.text.length;
          ev('content_block_delta', { type: 'content_block_delta', index: cur.index, delta: { type: 'thinking_delta', thinking: p.text } });
        } else if (p.kind === 'text') {
          if (!stops.length) return emitText(p.text);
          // a stop sequence is found here, not by the engine, so the answer can say which one ended it
          hold += p.text;
          let at = -1;
          for (const s of stops) { const k = hold.indexOf(s); if (k >= 0 && (at < 0 || k < at)) { at = k; stopSeq = s; } }
          if (at >= 0) { hold = hold.slice(0, at); flush(); return false; }
          const keep = Math.min(hold.length, longest - 1);
          emitText(hold.slice(0, hold.length - keep)); hold = hold.slice(hold.length - keep);
        } else if (p.kind === 'tool') {
          flush();
          let t = tools.get(p.index);
          if (!t) { t = open('tool_use', { id: p.id || `toolu_${rand(24)}`, name: p.name || '' }); tools.set(p.index, t); }
          else if (p.name && !t.block.name) t.block.name = p.name;
          if (p.args) {
            t.json += p.args; chars += p.args.length;
            if (t === cur) ev('content_block_delta', { type: 'content_block_delta', index: t.index, delta: { type: 'input_json_delta', partial_json: p.args } });
          }
        }
        return undefined;
      });
    } catch (e) {
      if (!stream) return anthropicError(res, 502, `The engine stopped answering: ${e.message}`, rid);
      ev('error', { type: 'error', error: { type: 'api_error', message: `The engine stopped answering: ${e.message}` } }); return res.end();
    }
    if (res.writableEnded || res.destroyed) return;
    flush(); close();
    for (const t of tools.values()) t.block.input = parseArgs(t.json);
    const stop_reason = stopSeq ? 'stop_sequence' : tools.size ? 'tool_use' : STOP[finish] || 'end_turn';
    const inTok = usage && Number.isFinite(+usage.prompt_tokens) ? +usage.prompt_tokens : est;
    const outTok = usage && Number.isFinite(+usage.completion_tokens) ? +usage.completion_tokens : Math.max(1, Math.round(chars / 4));
    if (stream) {
      if (!pinged) ev('ping', { type: 'ping' });
      ev('message_delta', { type: 'message_delta', delta: { stop_reason, stop_sequence: stopSeq }, usage: { input_tokens: inTok, output_tokens: outTok } });
      ev('message_stop', { type: 'message_stop' });
      return res.end();
    }
    return json(res, 200, { id, type: 'message', role: 'assistant', model, content: blocks, stop_reason, stop_sequence: stopSeq,
      usage: { input_tokens: inTok, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: outTok } }, { 'request-id': rid, ...used(out) });
  }

  async function anthropicCount(req, res) {
    let b; try { b = JSON.parse((await ctx.readBody(req)).toString('utf8') || '{}'); } catch (e) { return anthropicError(res, e.status || 400, e.status ? e.message : 'The request body is not valid JSON.'); }
    if (!b || !Array.isArray(b.messages)) return anthropicError(res, 400, 'messages: Field required');
    return json(res, 200, { input_tokens: estimate(b) });
  }

  // Anthropic's model list: { data: [{ id, type, display_name, created_at }], has_more, first_id, last_id }
  async function anthropicModels(req, res, path) {
    const list = (await modelIds(req)).map(x => ({ type: 'model', id: x.id, display_name: x.id, created_at: new Date((x.created || Math.floor(Date.now() / 1000)) * 1000).toISOString() }));
    const one = decodeURIComponent(path.replace(/^\/v1\/models\/?/, ''));
    if (one) {
      const hit = list.find(x => x.id === one);
      if (hit) return json(res, 200, hit);
      const nm = nameFor(one, 'anthropic');
      if (/^claude-/i.test(one) && nm.name) return json(res, 200, { type: 'model', id: one, display_name: `${one} (answered by ${nm.name})`, created_at: new Date().toISOString() });
      return anthropicError(res, 404, `model: ${one}`);
    }
    return json(res, 200, { data: list, has_more: false, first_id: list.length ? list[0].id : null, last_id: list.length ? list[list.length - 1].id : null });
  }

  // ======================= Ollama =======================
  function ollamaMessages(list) {
    const out = []; let pending = []; let n = 0;
    for (const m of Array.isArray(list) ? list : []) {
      if (!m || typeof m !== 'object') continue;
      const images = (Array.isArray(m.images) ? m.images : []).filter(x => typeof x === 'string' && x).map(x => ({ type: 'image_url', image_url: { url: dataUrl(x) } }));
      if (m.role === 'assistant') {
        const msg = { role: 'assistant', content: str(m.content) };
        if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
          pending = [];
          msg.tool_calls = m.tool_calls.map(tc => {
            const f = (tc && tc.function) || {}; const id = (tc && tc.id) || `call_${++n}`;
            pending.push({ id, name: f.name });
            return { id, type: 'function', function: { name: f.name, arguments: typeof f.arguments === 'string' ? f.arguments : JSON.stringify(f.arguments ?? {}) } };
          });
          if (!msg.content) msg.content = null;
        }
        out.push(msg);
      } else if (m.role === 'tool') {
        let k = pending.findIndex(p => (m.tool_name || m.name) && p.name === (m.tool_name || m.name)); if (k < 0) k = 0;
        const p = pending.splice(k, 1)[0];
        out.push({ role: 'tool', tool_call_id: m.tool_call_id || (p && p.id) || `call_${++n}`, content: str(m.content) });
      } else {
        const role = m.role === 'system' ? 'system' : 'user';
        out.push({ role, content: images.length && role === 'user' ? [{ type: 'text', text: str(m.content) }, ...images] : str(m.content) });
      }
    }
    return out;
  }
  // Ollama's request settings, as OpenAI fields. num_ctx is not something a request can change here.
  function ollamaOptions(b, out, model) {
    const o = b.options && typeof b.options === 'object' ? b.options : {};
    for (const k of ['temperature', 'top_p', 'top_k', 'min_p', 'seed', 'presence_penalty', 'frequency_penalty', 'repeat_penalty']) if (o[k] != null && Number.isFinite(+o[k])) out[k] = +o[k];
    if (o.num_predict != null && +o.num_predict > 0) out.max_tokens = Math.round(+o.num_predict);
    if (o.stop != null) out.stop = (Array.isArray(o.stop) ? o.stop : [o.stop]).map(str).filter(Boolean);
    if (o.num_ctx != null && !told.has(`ctx:${model}`)) { told.add(`ctx:${model}`); console.log(`Ollama-style request for ${model} asked for num_ctx ${o.num_ctx}. The context length is set when the model starts in RoundHouse, so it was left as it is.`); }
    if (b.format === 'json') out.response_format = { type: 'json_object' };
    else if (b.format && typeof b.format === 'object') out.response_format = { type: 'json_schema', json_schema: { name: 'response', schema: b.format, strict: true } };
    if (typeof b.think === 'boolean') out.chat_template_kwargs = { enable_thinking: b.think };
    else if (typeof b.think === 'string' && b.think) { out.reasoning_effort = b.think; out.chat_template_kwargs = { enable_thinking: true }; }
    if (Array.isArray(b.tools) && b.tools.length) out.tools = b.tools;
  }

  // /api/chat and /api/generate: streamed lines of JSON unless "stream": false, as Ollama does.
  async function ollamaGenerate(req, res, b, kind) {
    const t0 = Date.now();
    if (!b.model) return ollamaError(res, 400, 'model is required');
    const nm = nameFor(b.model, 'ollama');
    const stream = b.stream !== false;
    const model = str(b.model);
    let path = '/v1/chat/completions';
    const oai = { model: nm.name };
    if (kind === 'chat') oai.messages = ollamaMessages(b.messages);
    else if (b.raw) { path = '/v1/completions'; oai.prompt = str(b.prompt); }
    else {
      oai.messages = [];
      if (b.system) oai.messages.push({ role: 'system', content: str(b.system) });
      const images = (Array.isArray(b.images) ? b.images : []).filter(x => typeof x === 'string' && x).map(x => ({ type: 'image_url', image_url: { url: dataUrl(x) } }));
      oai.messages.push({ role: 'user', content: images.length ? [{ type: 'text', text: str(b.prompt) }, ...images] : str(b.prompt) });
    }
    ollamaOptions(b, oai, nm.name);
    // nothing to answer: the app only wants the model loaded (or unloaded, which RoundHouse leaves to its own settings)
    const empty = kind === 'chat' ? !oai.messages.length : !str(b.prompt) && !b.raw;
    if (empty) {
      if (b.keep_alive === 0 || b.keep_alive === '0' || b.keep_alive === '0s') return json(res, 200, kind === 'chat' ? { model, created_at: new Date().toISOString(), message: { role: 'assistant', content: '' }, done_reason: 'unload', done: true } : { model, created_at: new Date().toISOString(), response: '', done: true, done_reason: 'unload' });
      const probe = await call(req, '/v1/chat/completions', { model: nm.name, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 }, 'POST', 'ollama', true);
      link(res, probe);
      const buf = await readAll(probe);
      if (probe.statusCode !== 200) { const e = upstreamError(probe, buf); return ollamaError(res, e.status, e.message); }
      return json(res, 200, kind === 'chat' ? { model, created_at: new Date().toISOString(), message: { role: 'assistant', content: '' }, done_reason: 'load', done: true } : { model, created_at: new Date().toISOString(), response: '', done: true, done_reason: 'load' });
    }
    oai.stream = true; oai.stream_options = { include_usage: true };

    const out = await call(req, path, oai, 'POST', 'ollama');
    link(res, out);
    if (out.statusCode !== 200) { const e = upstreamError(out, await readAll(out)); return ollamaError(res, e.status, e.message); }
    const tHead = Date.now();
    let tFirst = 0, text = '', thinking = '', finish = null, usage = null, timings = null;
    const calls = new Map();
    const line = o => { if (!res.writableEnded) res.write(`${JSON.stringify(o)}\n`); };
    const piece = (t, isThink) => {
      const at = new Date().toISOString();
      if (kind === 'chat') line({ model, created_at: at, message: { role: 'assistant', content: isThink ? '' : t, ...(isThink ? { thinking: t } : {}) }, done: false });
      else line({ model, created_at: at, response: isThink ? '' : t, ...(isThink ? { thinking: t } : {}), done: false });
    };
    if (stream) res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache', ...used(out) });
    try {
      await pump(out, p => {
        if (p.kind === 'usage') usage = p.usage;
        else if (p.kind === 'timings') timings = p.timings;
        else if (p.kind === 'finish') finish = p.reason;
        else if (p.kind === 'think' || p.kind === 'text') {
          if (!tFirst) tFirst = Date.now();
          if (p.kind === 'think') thinking += p.text; else text += p.text;
          if (stream) piece(p.text, p.kind === 'think');
        } else if (p.kind === 'tool') {
          if (!tFirst) tFirst = Date.now();
          const c = calls.get(p.index) || { name: '', args: '' }; if (p.name) c.name = p.name; c.args += p.args; calls.set(p.index, c);
        }
      });
    } catch (e) {
      if (!stream) return ollamaError(res, 502, `The engine stopped answering: ${e.message}`);
      line({ error: `The engine stopped answering: ${e.message}` }); return res.end();
    }
    if (res.writableEnded || res.destroyed) return;
    const tEnd = Date.now(); if (!tFirst) tFirst = tEnd;
    const toolCalls = [...calls.values()].map((c, index) => ({ function: { index, name: c.name, arguments: parseArgs(c.args) } }));
    const tm = timings || {};
    const promptN = usage && Number.isFinite(+usage.prompt_tokens) ? +usage.prompt_tokens : Number.isFinite(+tm.prompt_n) ? +tm.prompt_n : 0;
    const evalN = usage && Number.isFinite(+usage.completion_tokens) ? +usage.completion_tokens : Number.isFinite(+tm.predicted_n) ? +tm.predicted_n : Math.round((text.length + thinking.length) / 4);
    const stats = { done: true, done_reason: finish === 'length' ? 'length' : 'stop', total_duration: ns(tEnd - t0), load_duration: ns(Math.max(0, tHead - t0)),
      prompt_eval_count: promptN, prompt_eval_duration: ns(Number.isFinite(+tm.prompt_ms) ? +tm.prompt_ms : tFirst - tHead),
      eval_count: evalN, eval_duration: ns(Number.isFinite(+tm.predicted_ms) ? +tm.predicted_ms : tEnd - tFirst) };
    const at = new Date().toISOString();
    if (stream) {
      if (toolCalls.length) line(kind === 'chat' ? { model, created_at: at, message: { role: 'assistant', content: '', tool_calls: toolCalls }, done: false } : { model, created_at: at, response: '', done: false });
      line(kind === 'chat' ? { model, created_at: at, message: { role: 'assistant', content: '' }, ...stats } : { model, created_at: at, response: '', ...stats });
      return res.end();
    }
    if (kind === 'chat') return json(res, 200, { model, created_at: at, message: { role: 'assistant', content: text, ...(thinking ? { thinking } : {}), ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, ...stats }, used(out));
    return json(res, 200, { model, created_at: at, response: text, ...(thinking ? { thinking } : {}), ...stats }, used(out));
  }

  async function ollamaEmbed(req, res, b, old) {
    const t0 = Date.now();
    if (!b.model) return ollamaError(res, 400, 'model is required');
    const nm = nameFor(b.model, 'ollama');
    const input = old ? str(b.prompt) : b.input;
    if (input == null || (Array.isArray(input) && !input.length)) return old ? json(res, 200, { embedding: [] }) : json(res, 200, { model: b.model, embeddings: [] });
    const body = { model: nm.name, input: Array.isArray(input) ? input.map(str) : str(input) };
    if (!old && Number.isFinite(+b.dimensions) && +b.dimensions > 0) body.dimensions = +b.dimensions;
    const out = await call(req, '/v1/embeddings', body, 'POST', 'ollama');
    link(res, out);
    const buf = await readAll(out);
    if (out.statusCode !== 200) { const e = upstreamError(out, buf); return ollamaError(res, e.status, e.message); }
    let j; try { j = JSON.parse(buf.toString('utf8')); } catch { return ollamaError(res, 502, 'The engine answered in a way RoundHouse could not read.'); }
    const vecs = (Array.isArray(j.data) ? j.data : []).slice().sort((a, b2) => (a.index || 0) - (b2.index || 0)).map(d => d.embedding);
    if (old) return json(res, 200, { embedding: vecs[0] || [] });
    const ms = Date.now() - t0;
    return json(res, 200, { model: b.model, embeddings: vecs, total_duration: ns(ms), load_duration: 0, prompt_eval_count: (j.usage && +j.usage.prompt_tokens) || 0 });
  }

  async function ollamaTags(req, res) {
    const seen = new Set(); const models = [];
    for (const x of await modelIds(req)) { if (seen.has(x.id)) continue; seen.add(x.id); models.push(ollamaModel(x.id)); }
    return json(res, 200, { models });
  }
  function ollamaPs(res) {
    const od = ctx.features().find(f => f.name === 'ondemand');
    let o = null; try { o = od && od.status ? od.status() : null; } catch { /* none */ }
    const models = ready().map(i => {
      const base = ollamaModel(i.alias);
      const mark = o && o.started && o.started[i.id];
      const expires = mark && o.idleMinutes ? new Date((mark.lastUse || Date.now()) + o.idleMinutes * 60000).toISOString() : FAR;
      return { ...base, expires_at: expires, size_vram: base.size, context_length: 0 };
    });
    return json(res, 200, { models });
  }
  function ollamaShow(res, b) {
    const name = str(b.model || b.name);
    if (!name) return ollamaError(res, 400, 'model is required');
    const nm = nameFor(name, 'ollama');
    if (!known(nm.name)) return ollamaError(res, 404, `model '${name}' not found`);
    const { inst, m } = infoFor(nm.name);
    const meta = (m && m.meta) || {}; const arch = meta.arch || 'unknown';
    const caps = m && m.category === 'embedding' ? ['embedding'] : ['completion', 'tools'];
    if (inst && Array.isArray(inst.args) && inst.args.some(a => a === '--mmproj' || a === '-mm' || a === '--mmproj-url')) caps.push('vision');
    if (/qwen3|deepseek|gpt-?oss|magistral|phi4|glm4/i.test(`${arch} ${m ? m.name : name}`) && caps[0] !== 'embedding') caps.push('thinking');
    const params = String(meta.params || '');
    const count = (() => { const x = params.match(/^([\d.]+)\s*([KMBT])$/i); return x ? Math.round(+x[1] * { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[x[2].toUpperCase()]) : undefined; })();
    const info = { 'general.architecture': arch, 'general.basename': m ? m.name : name };
    if (count) info['general.parameter_count'] = count;
    if (meta.ctx) info[`${arch}.context_length`] = meta.ctx;
    return json(res, 200, {
      license: '', modelfile: `# Served by RoundHouse at http://${ctx.HOST}:${ctx.PORT}. Its settings are chosen in RoundHouse.\nFROM ${(m && m.file) || name}\n`,
      parameters: '', template: '{{ .Prompt }}', details: details(m), model_info: info, capabilities: caps, modified_at: modifiedAt(m) });
  }

  async function ollama(req, res, name, via, url) {
    const M = req.method;
    // pages on other sites never reach here: the core refuses them first (lib/guard.js), so no cross-site header is sent
    const origin = req.headers.origin;
    const foreign = via !== 'network' && origin && !own.has(origin);
    if (OLLAMA_GET.has(name) && (M === 'GET' || M === 'HEAD')) {
      if (M === 'HEAD') { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(); }
      if (name === 'version') return json(res, 200, { version: OLLAMA_VERSION });
      if (name === 'ps') return ollamaPs(res);
      return ollamaTags(req, res);
    }
    if (foreign) return ollamaError(res, 403, 'Requests from other sites are not accepted.');
    let b = {};
    try { const buf = await ctx.readBody(req); b = buf.length ? JSON.parse(buf.toString('utf8')) : {}; } catch (e) { return ollamaError(res, e.status || 400, e.status ? e.message : 'The request body is not valid JSON.'); }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return ollamaError(res, 400, 'The request body must be a JSON object.');
    if (MANAGED.has(name)) return ollamaError(res, 403, `Models are managed in RoundHouse, so ${name} is not done here. Open RoundHouse at http://${ctx.HOST}:${ctx.PORT} to download, remove or change models. Nothing was changed.`);
    if (name === 'show') return ollamaShow(res, b);
    if (name === 'embed') return ollamaEmbed(req, res, b, false);
    if (name === 'embeddings') return ollamaEmbed(req, res, b, true);
    if (name === 'chat' || name === 'generate') return ollamaGenerate(req, res, b, name);
    return ollamaError(res, 404, 'Not found');
  }

  // Which requests are Ollama's: the paths Ollama has, and /api/chat only when it carries "messages" (RoundHouse's own
  // window uses /api/chat/... for saved conversations and never posts messages to /api/chat itself).
  async function isOllama(req, name) {
    const M = req.method;
    if (OLLAMA_GET.has(name)) return M === 'GET' || M === 'HEAD';
    if (name === 'delete' && M === 'DELETE') return true;
    if (!OLLAMA_POST.has(name) || M !== 'POST') return false;
    if (name !== 'chat') return true;
    let buf; try { buf = await ctx.readBody(req); } catch (e) { return e.status === 413; }   // kept on the request, so the core can still read it
    try { const b = JSON.parse(buf.toString('utf8')); return !!b && typeof b === 'object' && Array.isArray(b.messages) && typeof b.model === 'string'; } catch { return false; }
  }

  return {
    rawRoute: async ({ req, res, url, via }) => {
      let p = url.pathname;
      const prefixed = p === '/ollama' || p.startsWith('/ollama/');
      if (prefixed) p = p.slice(7) || '/';
      const M = req.method;
      try {
        if (p === '/' && (M === 'GET' || M === 'HEAD') && (prefixed || via === 'network')) {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(M === 'HEAD' ? undefined : 'Ollama is running'), true;
        }
        if (p === '/v1/messages' && M === 'POST') return await anthropicMessages(req, res), true;
        if (p === '/v1/messages/count_tokens' && M === 'POST') return await anthropicCount(req, res), true;
        if ((p === '/v1/models' || p.startsWith('/v1/models/')) && M === 'GET' && req.headers['anthropic-version']) return await anthropicModels(req, res, p), true;
        if (prefixed && (p === '/v1' || p.startsWith('/v1/'))) {    // Ollama's own OpenAI-style address, under the prefix
          const to = new URL(p + url.search, `http://${ctx.HOST}:${ctx.PORT}`); req.url = to.pathname + to.search;
          return await ctx.gateway(req, res, to), true;
        }
        if (p.startsWith('/api/')) {
          const name = p.slice(5).replace(/\/+$/, '');
          if (await isOllama(req, name)) return await ollama(req, res, name, via, url), true;
          if (prefixed) return ollamaError(res, 404, 'Not found'), true;
          return false;
        }
        if (prefixed) return ollamaError(res, 404, 'Not found'), true;
      } catch (e) {
        if (!res.headersSent) json(res, 500, p.startsWith('/v1/') ? { type: 'error', error: { type: 'api_error', message: e.message } } : { error: e.message }); else if (!res.writableEnded) res.end();
        return true;
      }
      return false;
    },

    api: async ({ p, M, body, req, res }) => {
      if (p[0] !== 'compat') return false;
      const c = cfg();
      if (M === 'POST') {
        const v = typeof body.claudeModel === 'string' ? body.claudeModel.trim().slice(0, 300) : '';
        c.claudeModel = v; ctx.saveConfig();
      }
      const choices = [...new Set((await modelIds(req)).map(x => x.id))];
      ctx.send(res, 200, { claudeModel: c.claudeModel, choices });
      return true;
    },
    status: () => ({ claudeModel: cfg().claudeModel }),
  };
};
