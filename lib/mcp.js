// RoundHouse's tools for coding tools (Claude Code, Codex, Hermes, editors), as an MCP server on stdin and stdout
// (docs/CODING-TOOLS.md). One JSON message per line; nothing else is ever written to stdout. It talks to the RoundHouse
// that is running, through /api/tools and /v1, looks for it anew on every call, and so lives on when RoundHouse is closed
// and opened again. The key is read when it is needed, sent only to a program that proved it is this RoundHouse, and
// never told to anyone.
// Protocol versions: the ones with a handshake ("initialize"), and 2026-07-28, where each request says its version.
// A tool that can draw panels (MCP Apps) also gets lib/mcp-panel.html, shown with roundhouse_status.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const platform = require('./platform');
const { VERSION } = require('./version');

const ports = require('./port');
const LEGACY = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'], MODERN = ['2026-07-28'];
const UI = 'io.modelcontextprotocol/ui', PANEL = 'ui://roundhouse/panel', PANEL_TYPE = 'text/html;profile=mcp-app';
const META = k => `io.modelcontextprotocol/${k}`;
const START_WAIT = 50000, ASK_WAIT = 100000;                // many tools give up on a call after one or two minutes: answer before that
const ASK_TOKENS = 2048, ASK_TOKENS_MOST = 16384;

// ---- the RoundHouse that is running ----
class Plain extends Error {}                                // its message is for the reader as it is
const OPEN = { windows: 'Open it from its desktop icon or the Start menu', mac: 'Open it from its desktop icon or the Applications folder in your home folder', linux: 'Open it from the applications menu' };
const LAUNCHER = { windows: 'RoundHouse.cmd', mac: 'RoundHouse.command', linux: 'roundhouse.sh' };
const notRunning = (os = platform.OS) => `RoundHouse is not running. ${OPEN[os]} (or run ${LAUNCHER[os]} in its folder), then ask again.`;

// Looked up at each question, because Settings can change the port while a coding tool is open: ROUNDHOUSE_PORT where the
// person set it (a plug-in's starter passes on the one it read, and says so with _NOTED), else the one RoundHouse wrote
// down when it started (lib/features/where.js), else the one that is chosen.
function portNow(data) {
  if (+process.env.ROUNDHOUSE_PORT && !process.env.ROUNDHOUSE_PORT_NOTED) return +process.env.ROUNDHOUSE_PORT;
  try { const n = JSON.parse(fs.readFileSync(path.join(data, 'where.json'), 'utf8')).port; if (Number.isInteger(n) && n > 0 && n < 65536) return n; } catch { /* never started, or an old one */ }
  return +process.env.ROUNDHOUSE_PORT || ports.saved(data);
}

function hub({ port, data = platform.DATA } = {}) {
  let base;
  async function key(signal) {
    base = `http://127.0.0.1:${port || portNow(data)}`;
    const nonce = crypto.randomBytes(24).toString('base64url'); let ping;
    try { ping = await (await fetch(`${base}/api/ping?nonce=${nonce}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) })).json().catch(() => null); }
    catch (e) { if (signal.aborted) throw e; throw new Plain(e.name === 'TimeoutError' ? 'RoundHouse is running but did not answer in 30 seconds. The computer may be very busy: ask again in a moment.' : notRunning()); }
    let k = ''; try { k = fs.readFileSync(path.join(data, 'launch.key'), 'utf8').trim(); } catch { /* said below */ }
    const want = /^[0-9a-f]{64}$/.test(k) ? crypto.createHmac('sha256', k).update(`roundhouse-ping:${nonce}`).digest('hex') : null;
    if (!want || !ping || ping.proof !== want) throw new Plain(`The program at ${base} is not the RoundHouse of this user. Close it, or set ROUNDHOUSE_PORT and ROUNDHOUSE_DATA for this tool as they are set for RoundHouse.`);
    return k;
  }
  async function send(p, { method = 'GET', body, signal, headers = {} }) {
    const k = await key(signal);
    try { return await fetch(`${base}${p}`, { method, signal, headers: { 'X-RoundHouse-Key': k, 'User-Agent': `RoundHouse-MCP/${VERSION}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }); }
    catch (e) { if (signal.aborted) throw e; throw new Plain('RoundHouse closed while it was asked. Open it again, then ask again.'); }
  }
  async function json(p, o) {
    const r = await send(p, o); const j = await r.json().catch(() => null);
    if (!r.ok) throw new Plain(errorText(j) || `RoundHouse answered with an error (${r.status}). Open RoundHouse to see what happened.`);
    return j;
  }
  return { send, json };
}
const errorText = j => { const e = j && j.error; return typeof e === 'string' ? e : (e && e.message) || ''; };

// ---- words ----
const gb = mb => (mb == null ? null : `${(mb / 1024).toFixed(1)} GB`);
const ago = ms => (ms < 60000 ? `${Math.round(ms / 1000)} seconds` : ms < 7200000 ? `${Math.round(ms / 60000)} minutes` : `${Math.round(ms / 3600000)} hours`);
const FIT = { fits: 'fits in memory', partly: 'fits partly on the graphics card, so it is slower', no: 'too large for this computer', unknown: 'memory need not known' };
function runLine(r) {
  if (r.state === 'failed') return `${r.model} on ${r.engine}: failed. ${r.why || 'Ask roundhouse_why for the reason.'}`;
  if (r.state !== 'ready') return `${r.model} on ${r.engine}: ${r.state}.`;
  return `${r.model} on ${r.engine}: running${r.sinceMs != null ? ` for ${ago(r.sinceMs)}` : ''}${r.tps ? `, ${r.tps} tokens a second` : ''}${r.context ? `, context ${r.context}` : ''}. Its name at /v1 is "${r.name}".`;
}
function statusText(s) {
  const { gpu, ram } = s.memory;
  return [s.running.length ? s.running.map(runLine).join('\n') : 'No model is running. roundhouse_models lists the ones that can be started.',
    gpu ? `Graphics memory: ${gb(gpu.usedMb) || 'not known'} of ${gb(gpu.totalMb)} used${gpu.name ? ` (${gpu.name})` : ''}.` : 'No graphics card found.',
    ram ? `Memory: ${gb(ram.usedMb)} of ${gb(ram.totalMb)} used.` : null, `RoundHouse ${s.app.version}, ${s.app.url}`].filter(Boolean).join('\n');
}
const low = v => String(v == null ? '' : v).trim().toLowerCase();
const live = r => r.state === 'ready' || r.state === 'starting';
// a running model by its id, its name, its name at /v1, or a part of the name only one of them has
function which(running, want) {
  const w = low(want); const same = running.filter(r => r.id === String(want) || low(r.model) === w || low(r.name) === w || low(r.modelId) === w); if (same.length) return same;
  return running.filter(r => low(r.model).includes(w) || low(r.name).includes(w));
}
const sleep = (ms, signal) => new Promise((ok, no) => { if (signal.aborted) return no(signal.reason); const t = setTimeout(ok, ms); signal.addEventListener('abort', () => { clearTimeout(t); no(signal.reason); }, { once: true }); });

// ---- the tools ----
const text = description => ({ type: 'string', description });
const TOOLS = [
  { name: 'roundhouse_status', title: 'What RoundHouse is running', description: 'Models running on this computer in RoundHouse, their speed, and the memory in use.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'roundhouse_models', title: 'Models on this computer', description: 'Models on this computer that RoundHouse can start, and whether each fits in memory.', inputSchema: { type: 'object', properties: { search: text('Part of a name') }, additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'roundhouse_start', title: 'Start a model', description: 'Start a local model with its usual settings. Uses graphics memory until it is stopped.', inputSchema: { type: 'object', properties: { model: text('Name or id from roundhouse_models'), engine: text('Engine id. Leave out to let RoundHouse choose') }, required: ['model'], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: 'roundhouse_stop', title: 'Stop a model', description: 'Stop a running local model. An answer it is writing for anyone is cut off.', inputSchema: { type: 'object', properties: { model: text('Name or id from roundhouse_status') }, required: ['model'], additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } },
  { name: 'roundhouse_ask', title: 'Ask a local model', description: 'Send one prompt to a model running on this computer and get its answer. For small jobs: summaries, drafts, simple rewrites. It sees only the prompt, no files. Check its answer.', inputSchema: { type: 'object', properties: { prompt: text('Everything the model needs to know'), system: text('How it should answer'), model: text('A running model. Leave out for the one that runs'), max_tokens: { type: 'integer', minimum: 1, maximum: ASK_TOKENS_MOST, description: `Longest answer, ${ASK_TOKENS} unless set` } }, required: ['prompt'], additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'roundhouse_why', title: 'Why a model failed', description: 'Why a local model did not start or stopped by itself, from its log.', inputSchema: { type: 'object', properties: { model: text('Name or id. Leave out for the last one that failed') }, additionalProperties: false }, annotations: { readOnlyHint: true, openWorldHint: false } },
];

// Each gives { text, data }. io: { signal, progress(message) }.
const RUN = {
  async roundhouse_status(a, h, io) { const { models, ...s } = await h.json('/api/tools/summary', io); return { text: statusText(s), data: s }; },
  async roundhouse_models(a, h, io) {
    const all = (await h.json('/api/tools/summary', io)).models; const w = low(a.search); const hit = w ? all.filter(m => low(m.name).includes(w)) : all, some = hit.slice(0, 60);
    const line = m => `${m.name}${m.running ? ' (running)' : ''}: ${m.kind}, ${gb(m.sizeMb) || 'size not known'}, ${m.engineId ? `${FIT[m.fit]}, on ${m.engine}` : 'no installed engine runs it'}${m.lastTps ? `, ${m.lastTps} tokens a second last time` : ''}`;
    const none = w && all.length ? `No model here has "${a.search}" in its name.` : 'RoundHouse has found no models on this computer. Open Models in RoundHouse to download one.';
    return { text: some.length ? some.map(line).join('\n') + (hit.length > some.length ? `\n${hit.length - some.length} more. Use "search" to find one.` : '') : none, data: { models: some, total: hit.length } };
  },
  async roundhouse_start(a, h, io) {
    let r = (await h.json('/api/tools/start', { ...io, method: 'POST', body: { model: a.model, ...(a.engine ? { engine: a.engine } : {}), waitMs: 0 } })).running;
    const from = Date.now();
    while (r.state === 'starting' && Date.now() - from < START_WAIT) {
      io.progress(`Loading ${r.model}`); await sleep(1000, io.signal);
      const now = (await h.json('/api/tools/summary', io)).running.find(x => x.id === r.id);
      if (!now) throw new Plain(`${r.model} was stopped while it started.`); r = now;
    }
    if (r.state === 'failed' || r.state === 'stopped') { const e = new Plain(`${r.model} did not start on ${r.engine}. ${r.why || ''} roundhouse_why shows more.`.replace(/ {2,}/g, ' ')); e.data = { running: r }; throw e; }
    return { text: r.state === 'ready' ? `Started. ${runLine(r)}` : `${r.model} is still loading on ${r.engine}. Large models take minutes: ask roundhouse_status again soon.`, data: { running: r } };
  },
  async roundhouse_stop(a, h, io) {
    const on = (await h.json('/api/tools/summary', io)).running.filter(live), hit = which(on, a.model);
    if (!hit.length) throw new Plain(on.length ? `"${a.model}" is not running. Running now: ${on.map(r => r.model).join(', ')}.` : 'No model is running, so there is nothing to stop.');
    if (hit.length > 1) throw new Plain(`More than one running model matches "${a.model}". Give the id: ${hit.map(r => `${r.id} (${r.model} on ${r.engine})`).join(', ')}.`);
    await h.json('/api/tools/stop', { ...io, method: 'POST', body: { id: hit[0].id } });
    return { text: `Stopped ${hit[0].model}. Its memory is free again.`, data: { stopped: { id: hit[0].id, model: hit[0].model } } };
  },
  async roundhouse_ask(a, h, io) {
    const s = await h.json('/api/tools/summary', io), on = s.running.filter(live); let r;
    if (a.model) {
      const hit = which(on, a.model); r = hit.find(x => x.state === 'ready') || hit[0];
      if (!r) throw new Plain(`"${a.model}" is not running. Start it with roundhouse_start first${on.length ? `, or ask one that runs: ${on.map(x => x.model).join(', ')}` : ''}.`);
    } else {
      const chat = new Set(s.models.filter(m => m.kind === 'chat').map(m => m.id)); r = on.find(x => x.state === 'ready' && chat.has(x.modelId)) || on.find(x => x.state === 'starting' && chat.has(x.modelId));
      if (!r) { const best = s.models.find(m => m.kind === 'chat' && m.engineId && m.fit === 'fits') || s.models.find(m => m.kind === 'chat' && m.engineId && m.fit !== 'no'); throw new Plain(best ? `No chat model is running. Start one with roundhouse_start first, for example "${best.name}".` : 'No chat model is running, and none here can be started. Open Models in RoundHouse to download one.'); }
    }
    if (r.state !== 'ready') throw new Plain(`${r.model} is still loading. Ask again when roundhouse_status says it is running.`);
    const max = Math.min(ASK_TOKENS_MOST, Math.max(1, Math.round(+a.max_tokens) || ASK_TOKENS)), from = Date.now();
    const signal = AbortSignal.any([io.signal, AbortSignal.timeout(ASK_WAIT)]); let answer = '', thought = 0, finish = null, usage = null, broke = null;
    try {
      const q = await h.send('/v1/chat/completions', { method: 'POST', signal, body: { model: r.name, stream: true, stream_options: { include_usage: true }, max_tokens: max, messages: [...(a.system ? [{ role: 'system', content: a.system }] : []), { role: 'user', content: a.prompt }] } });
      if (!q.ok) throw new Plain(`${r.model} could not answer: ${errorText(await q.json().catch(() => null)) || `error ${q.status}`}`);
      const dec = new TextDecoder(); let buf = '', last = 0;
      const read = l => {
        if (!l.startsWith('data:')) return; let j; try { j = JSON.parse(l.slice(5)); } catch { return; }
        if (j.error) { broke = errorText(j) || 'the engine stopped'; return; }
        const c = (j.choices || [])[0] || {}, d = c.delta || {}; if (typeof d.content === 'string') answer += d.content; if (d.reasoning_content || d.reasoning) thought++;
        if (c.finish_reason) finish = c.finish_reason; if (j.usage) usage = j.usage;
      };
      for await (const c of q.body) {
        buf += dec.decode(c, { stream: true }); const lines = buf.split(/\r?\n/); buf = lines.pop(); lines.forEach(read);
        if (Date.now() - last > 1000) { last = Date.now(); io.progress(answer ? `${r.model} is writing` : `${r.model} is thinking`); }
      }
      read(buf); if (!finish && !broke) broke = 'the engine stopped partway';
    } catch (e) { if (io.signal.aborted || e instanceof Plain) throw e; if (signal.aborted) finish = 'time'; else broke = 'the connection closed'; }
    // a model that writes its thinking into the answer: only what follows it is the answer
    answer = answer.replace(/^\s*<think>[\s\S]*?(<\/think>|$)/, m => { thought++; return ''; }).trim();
    const cut = finish === 'length' ? `It was cut off at ${max} tokens. Ask with a larger max_tokens for the rest.` : finish === 'time' ? `It was stopped after ${ASK_WAIT / 1000} seconds. Ask for something shorter, or use a faster model.` : broke ? `It is not complete: ${broke}.` : null;
    if (!answer) throw new Plain(`${r.model} gave no answer${thought ? ', only its thinking' : ''}. ${cut || 'Ask in other words.'}`);
    const from_ = `From ${r.model}, a model running on this computer. Check it before relying on it.`;
    return { text: `${from_}${cut ? ` ${cut}` : ''}\n\n${answer}`, data: { note: from_, ...(cut ? { cut } : {}), answer, model: r.model, engine: r.engine, tokens: (usage && usage.completion_tokens) ?? null, seconds: Math.round((Date.now() - from) / 100) / 10 } };
  },
  async roundhouse_why(a, h, io) {
    const all = (await h.json('/api/tools/summary', io)).running, bad = all.filter(r => r.state === 'failed'), hit = a.model ? which(all, a.model) : bad, r = hit.find(x => x.state === 'failed');
    if (!r) throw new Plain(a.model && hit.length ? `${hit[0].model} did not fail: it is ${hit[0].state === 'ready' ? 'running' : hit[0].state}.` : `${a.model ? `"${a.model}" has not` : 'No model has'} failed in the last few minutes. For older runs open History in RoundHouse.`);
    const e = await h.json(`/api/explain/run/${encodeURIComponent(r.id)}`, io).catch(x => { if (io.signal.aborted) throw x; return {}; });
    const exit = (e.exit && e.exit.words) || null, log = (e.trouble || []).map(t => t.text).slice(0, 6), changed = (e.diffs || []).map(d => d.text).slice(0, 6), reason = r.why || (e.exit && e.exit.reason) || null;
    return { text: [`${r.model} on ${r.engine} failed. ${reason || exit || 'The engine gave no reason.'}`, reason && exit && !reason.includes(exit) ? exit : null, log.length ? `From the engine's log:\n${log.map(l => `  ${l}`).join('\n')}` : null,
      changed.length ? `Different from the last time it worked:\n${changed.map(d => `  ${d}`).join('\n')}` : null, 'RoundHouse can explain it further and change the settings: open History there.'].filter(Boolean).join('\n'), data: { model: r.model, engine: r.engine, reason, exit, log, changed } };
  },
};

// what is wrong with a call's arguments, or null
function argsWrong(tool, a) {
  const { properties, required = [] } = tool.inputSchema;
  for (const k of required) if (a[k] == null || (typeof a[k] === 'string' && !a[k].trim())) return `"${k}" is missing.`;
  for (const [k, v] of Object.entries(a)) { if (!properties[k]) return `There is no "${k}" here. It takes: ${Object.keys(properties).join(', ') || 'nothing'}.`; if (v != null && properties[k].type === 'string' && typeof v !== 'string') return `"${k}" must be text.`; }
  return null;
}

// ---- the protocol ----
const INSTRUCTIONS = 'RoundHouse runs AI models on this computer. Look at roundhouse_status before starting a model. Start or stop one only when the person wants it or the job needs it. It cannot install or download here: the person does that in RoundHouse.';
const rpc = (code, message, data) => Object.assign(new Error(message), { code, data });
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const drawsPanels = caps => { const u = isObj(caps) && isObj(caps.extensions) && caps.extensions[UI]; return !!u && (!Array.isArray(u.mimeTypes) || u.mimeTypes.includes(PANEL_TYPE)); };

function serve({ input, output, port, data, onEnd = () => {} }) {
  const h = hub({ port, data }), active = new Map(); let panels = false, closing = false;
  const write = m => { if (!output.destroyed && output.writable) output.write(`${JSON.stringify(m)}\n`); };
  const server = { name: 'roundhouse', title: 'RoundHouse', version: VERSION };

  const caps = ui => ({ tools: {}, resources: {}, ...(ui ? { extensions: { [UI]: {} } } : {}) });
  async function call(params, io) {
    const tool = TOOLS.find(t => t.name === params.name); if (!tool) throw rpc(-32602, `Unknown tool: ${String(params.name).slice(0, 80)}`);
    const a = isObj(params.arguments) ? params.arguments : {}, wrong = argsWrong(tool, a); let r;
    try { if (wrong) throw new Plain(wrong); r = await RUN[tool.name](a, h, io); }
    catch (e) {
      if (io.signal.aborted) throw e;
      return { content: [{ type: 'text', text: e instanceof Plain ? e.message : 'RoundHouse could not do that just now. Open RoundHouse to see what happened, then try again.' }], ...(e.data ? { structuredContent: e.data } : {}), isError: true };
    }
    return { content: [{ type: 'text', text: r.text }], structuredContent: r.data, isError: false };
  }
  async function handle(method, params, ctx) {
    const ui = ctx.ui;
    switch (method) {
      case 'tools/list': return { tools: TOOLS.map(t => (ui && t.name === 'roundhouse_status' ? { ...t, _meta: { ui: { resourceUri: PANEL } } } : t)) };
      case 'tools/call': return call(params, ctx.io);
      case 'resources/list': return { resources: ui ? [{ uri: PANEL, name: 'roundhouse-panel', title: 'RoundHouse', description: 'What is running, memory, and the models to start or stop.', mimeType: PANEL_TYPE }] : [] };
      case 'resources/templates/list': return { resourceTemplates: [] };
      case 'resources/read':
        if (params.uri !== PANEL) throw rpc(ctx.modern ? -32602 : -32002, 'Resource not found', { uri: params.uri });
        return { contents: [{ uri: PANEL, mimeType: PANEL_TYPE, text: fs.readFileSync(path.join(__dirname, 'mcp-panel.html'), 'utf8').replace('{{version}}', VERSION), _meta: { ui: { csp: {}, prefersBorder: true } } }] };
      default: throw rpc(-32601, `Method not found: ${String(method).slice(0, 80)}`);
    }
  }
  async function request(m) {
    const params = isObj(m.params) ? m.params : {}, meta = isObj(params._meta) ? params._meta : {}, asked = meta[META('protocolVersion')];
    if (m.method === 'initialize') {
      panels = drawsPanels(params.capabilities);
      return { protocolVersion: LEGACY.includes(params.protocolVersion) ? params.protocolVersion : LEGACY.at(-1), capabilities: caps(panels), serverInfo: server, instructions: INSTRUCTIONS };
    }
    const modern = asked !== undefined || m.method === 'server/discover';
    if (modern) {
      if (typeof asked !== 'string') throw rpc(-32602, `_meta must have "${META('protocolVersion')}"`);
      if (!MODERN.includes(asked)) throw rpc(-32022, 'Unsupported protocol version', { supported: MODERN, requested: asked });
      if (!isObj(meta[META('clientCapabilities')])) throw rpc(-32602, `_meta must have "${META('clientCapabilities')}"`);
    } else if (m.method === 'ping') return {};
    const ui = modern ? drawsPanels(meta[META('clientCapabilities')]) : panels;
    const abort = new AbortController(), token = meta.progressToken, from = Date.now(); let last = -1; active.set(m.id, abort);
    // seconds so far: how much is left is not known
    const progress = message => { const s = Math.round((Date.now() - from) / 100) / 10; if (token == null || abort.signal.aborted || s <= last) return; last = s; write({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: s, message: `${message} (${Math.round(s)} s)` } }); };
    try {
      const r = m.method === 'server/discover' ? { supportedVersions: MODERN, capabilities: caps(ui), instructions: INSTRUCTIONS } : await handle(m.method, params, { ui, modern, io: { signal: abort.signal, progress } });
      if (abort.signal.aborted) return undefined;
      if (!modern) return r;
      return { resultType: 'complete', ...r, ...(m.method === 'tools/call' ? {} : { ttlMs: 3600000, cacheScope: 'private' }), _meta: { [META('serverInfo')]: server } };
    } catch (e) { if (abort.signal.aborted) return undefined; throw e; }
    finally { if (active.get(m.id) === abort) active.delete(m.id); }
  }
  // the answer to one message, or null when it gets none
  async function answer(m) {
    if (!isObj(m) || m.jsonrpc !== '2.0' || (m.method !== undefined && typeof m.method !== 'string')) return { jsonrpc: '2.0', id: isObj(m) && (typeof m.id === 'string' || typeof m.id === 'number') ? m.id : null, error: { code: -32600, message: 'Invalid request' } };
    if (m.method === undefined) return null;                // an answer to something: this server asks nothing
    if (m.id === undefined || m.id === null) { if (m.method === 'notifications/cancelled' && isObj(m.params)) { const c = active.get(m.params.requestId); if (c) c.abort(); } return null; }
    try { const result = await request(m); return result === undefined ? null : { jsonrpc: '2.0', id: m.id, result }; }
    catch (e) { return { jsonrpc: '2.0', id: m.id, error: { code: Number.isInteger(e.code) ? e.code : -32603, message: Number.isInteger(e.code) ? e.message : 'Internal error', ...(e.data ? { data: e.data } : {}) } }; }
  }
  const pending = new Set();
  async function line(l) {
    let m; try { m = JSON.parse(l); } catch { return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    if (!Array.isArray(m)) { const r = await answer(m); if (r) write(r); return; }
    if (!m.length) return write(await answer(null));
    const list = (await Promise.all(m.map(answer))).filter(Boolean); if (list.length) write(list);   // several at once (2025-03-26)
  }
  const dec = new StringDecoder('utf8'); let buf = '';
  const take = l => { if (!l.trim()) return; const job = line(l).catch(() => {}).finally(() => { pending.delete(job); if (closing && !pending.size) onEnd(); }); pending.add(job); };
  input.on('data', c => { buf += dec.write(c); const lines = buf.split('\n'); buf = lines.pop(); lines.forEach(take); });
  input.on('end', () => {
    take(buf + dec.end()); closing = true; if (!pending.size) return onEnd();
    setTimeout(() => { for (const c of active.values()) c.abort(); onEnd(); }, 2000);   // the tool has gone: nothing is worked on for long
  });
  output.on('error', () => onEnd());
}

module.exports = { serve, hub, TOOLS, PANEL, PANEL_TYPE, LEGACY, MODERN, notRunning, statusText, which };
