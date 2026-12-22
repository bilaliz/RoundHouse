// OpenAI's Responses format (/v1/responses) for every engine: Codex speaks only this one. A request is translated into a
// chat request and sent through the core's gateway, so routing, load on demand, the answer settings and the request log
// work as for any other app; the answer is translated back (lib/responses.js). An engine whose own /v1/responses has been
// checked says "responses": "native" in its plug-in (docs/ENGINE-SPEC-v2.md, section 27) and gets the request as it is.
//   previous_response_id: the last answers are kept in memory for an hour, unless the app says "store": false.
//   GET, DELETE /v1/responses/<id>: one of those answers.
'use strict';
const store = require('./presets/store');
const { bridge } = require('../translate');
const { put } = require('../answers');
const { toChat, writer, Refused } = require('../responses');

const KEEP_MS = 3600000, KEEP_MOST = 200, KEEP_BYTES = 64 << 20;

module.exports = ctx => {
  const S = store(ctx);
  const { call, used, link, readAll, upstreamError, pump } = bridge(ctx);
  const told = new Set();                                   // said once in the log

  const json = (res, code, body, headers = {}) => { if (res.headersSent || res.destroyed) return; const s = JSON.stringify(body); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(s), ...headers }); res.end(s); };
  const TYPE = { 401: 'authentication_error', 403: 'permission_error', 429: 'rate_limit_error' };
  const oops = (res, status, message, { type, param = null, code = null } = {}) => json(res, status, { error: { message, type: type || TYPE[status] || (status >= 500 ? 'server_error' : 'invalid_request_error'), param, code } });

  // ---- answers kept for "previous_response_id" ----
  const kept = new Map(); let bytes = 0;                    // id -> { at, owner, items, response, size }, oldest first
  const forget = id => { const k = kept.get(id); if (k) { kept.delete(id); bytes -= k.size; } };
  function keep(id, owner, items, response) {
    const size = JSON.stringify(items).length; if (size > KEEP_BYTES / 4) return;
    kept.set(id, { at: Date.now(), owner, items, response, size }); bytes += size;
    for (const [k, v] of kept) { if (kept.size <= KEEP_MOST && bytes <= KEEP_BYTES && Date.now() - v.at < KEEP_MS) break; forget(k); }
  }
  // only for whoever asked: an answer made for one device's key is not there for another
  const recall = (id, owner) => { const k = kept.get(id); if (k && Date.now() - k.at >= KEEP_MS) { forget(id); return null; } return k && k.owner === owner ? k : null; };

  // the plug-in of the engine that will answer a model's name, as far as it is known now
  function manifestFor(name) {
    const ready = ctx.runner.list().filter(i => i.status === 'ready'); const w = typeof name === 'string' ? name.trim() : '';
    const on = ready.find(i => i.alias === w) || ready.find(i => i.modelName === w) || ready.find(i => i.serviceModel && i.serviceModel === w);
    if (on) return ctx.manifestOf(on.engine);
    let r = null; try { r = w ? S.resolve(w) : null; } catch { /* not a name here */ }
    if (r && r.plan) { const other = ready.find(i => i.model === r.plan.model); return ctx.manifestOf(other ? other.engine : r.plan.engine); }
    return ready.length === 1 ? ctx.manifestOf(ready[0].engine) : null;
  }
  const native = name => { const m = manifestFor(name); return !!m && m.responses === 'native'; };

  // the thinking level in the engine's own words, where its plug-in names them (docs/ENGINE-SPEC-v2.md, section 27)
  function thinking(b, chat) {
    const level = b.reasoning && b.reasoning.effort, own = level && ((manifestFor(b.model) || {}).answers || {}).thinking; if (!own) return;
    if (level === 'none' && own.off) { delete chat.chat_template_kwargs; for (const [k, v] of Object.entries(own.off)) chat[k] = k === 'chat_template_kwargs' ? { ...(b[k] || {}), ...v } : v; }
    else if (own.effort && level !== 'none') {
      const known = own.effort.values, fit = !known || known.includes(level) ? level : chat.reasoning_effort; delete chat.reasoning_effort;
      if (!known || known.includes(fit)) put(chat, own.effort.field, fit);
    }
  }

  async function create(req, res) {
    let b; try { b = JSON.parse((await ctx.readBody(req)).toString('utf8') || '{}'); } catch (e) { oops(res, e.status || 400, e.status ? e.message : 'The request body is not valid JSON.'); return true; }
    if (b && native(b.model)) return false;                 // the core passes it on as it is
    const owner = req.sbKey || null; let t, before = [];
    try {
      if (b && b.previous_response_id) {
        const k = recall(String(b.previous_response_id), owner);
        if (!k) throw new Refused('The earlier answer this request continues is not here any more. RoundHouse keeps answers for an hour, and only while it runs. Send the earlier messages in "input" instead.', 'previous_response_id', 'previous_response_not_found');
        before = k.items;
      }
      t = toChat(b, before); thinking(b, t.chat);
    } catch (e) { oops(res, e.status || 400, e.message, { param: e.param, code: e.code }); return true; }
    for (const k of t.left) if (!told.has(k)) { told.add(k); console.log(`A request asked for the tool "${k}", which OpenAI's servers carry out. A model here cannot, so it was left out.`); }

    const out = await call(req, '/v1/chat/completions', t.chat, 'POST', 'responses');
    link(res, out);
    if (out.statusCode !== 200) {
      const e = upstreamError(out, await readAll(out));
      // apps try again after a 5xx: a model that could not be started would then be started again and again
      const status = e.type === 'roundhouse_start_failed' ? 424 : e.status;
      const full = status === 400 && /context/i.test(e.message) && /exceed|larger|too long|too many|maximum|available/i.test(e.message);
      oops(res, status, e.message, { type: e.type || undefined, code: full ? 'context_length_exceeded' : null }); return true;
    }
    const stream = b.stream === true;
    const chars = JSON.stringify(t.chat.messages).length + (t.chat.tools ? JSON.stringify(t.chat.tools).length : 0);
    const w = writer({ b, model: t.chat.model || String(out.headers['x-model'] || ''), byName: t.byName, estIn: Math.max(1, Math.ceil(chars / 3.6)),
      emit: stream ? (type, data) => { if (!res.writableEnded && !res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); } : undefined });
    if (stream) res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', ...used(out) });
    w.start();
    try { await pump(out, p => { w.piece(p); return undefined; }); }
    catch (e) {
      const why = `The engine stopped answering: ${e.message}`;
      if (!stream) { oops(res, 502, why); return true; }
      w.fail(why); if (!res.destroyed) res.end(); return true;
    }
    if (res.destroyed) return true;                         // the app went away: nothing was finished
    const answer = w.end();
    if (b.store !== false) keep(w.id, owner, [...before, ...t.items, ...w.items()], answer);
    if (stream) res.end(); else json(res, 200, answer, used(out));
    return true;
  }

  return {
    rawRoute: async ({ req, res, url }) => {
      const p = url.pathname; if (p !== '/v1/responses' && !p.startsWith('/v1/responses/')) return false;
      try {
        if (p === '/v1/responses' && req.method === 'POST') return await create(req, res);
        const id = (p.match(/^\/v1\/responses\/([\w-]+)$/) || [])[1]; const k = id && recall(id, req.sbKey || null);
        if (k && req.method === 'GET') { json(res, 200, k.response); return true; }
        if (k && req.method === 'DELETE') { forget(id); json(res, 200, { id, object: 'response', deleted: true }); return true; }
        if (ctx.runner.list().some(i => i.status === 'ready' && (ctx.manifestOf(i.engine) || {}).responses === 'native')) return false;
        oops(res, 404, id ? 'That answer is not here. RoundHouse keeps answers for an hour, and only while it runs.' : `RoundHouse has no ${p}. It has POST /v1/responses, and GET and DELETE /v1/responses/<id>.`); return true;
      } catch (e) { if (!res.headersSent) oops(res, e.status || 500, e.message); else if (!res.writableEnded) res.end(); return true; }
    },
  };
};
