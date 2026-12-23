// Access from other devices: an optional second address, on the network, that serves only the OpenAI-compatible /v1
// paths and only to a request that carries one of the user's keys. RoundHouse's own address (127.0.0.1) is untouched:
// the window and /api are never reachable from here. Keys are kept only as SHA-256 hashes in config.network.
'use strict';
const http = require('http');
const os = require('os');
const crypto = require('crypto');

const DEFAULT_PORT = 7778;
const KEEP_FROM = 90 * 864e5;     // a device's address is kept 90 days after its key was last used, then forgotten
const LIMIT = 10;                 // failed key attempts allowed per address...
const WINDOW = 60000;             // ...in this many milliseconds; after that, 429 until the minute is over

module.exports = ctx => {
  const cfg = () => {
    const c = ctx.config.network = ctx.config.network && typeof ctx.config.network === 'object' ? ctx.config.network : {};
    if (!Array.isArray(c.keys)) c.keys = [];
    if (!c.port || c.port === ctx.PORT) c.port = ctx.PORT === DEFAULT_PORT ? DEFAULT_PORT + 1 : DEFAULT_PORT;   // never RoundHouse's own
    // this computer only until the user chooses a network: turning it on never opens it to every network at once
    if (!c.bind) c.bind = '127.0.0.1';
    // a key in the address (/key/<key>, ?key=) ends up in app settings, logs and history: off until asked for
    if (typeof c.urlKeys !== 'boolean') c.urlKeys = false;
    return c;
  };
  const hash = key => crypto.createHash('sha256').update(String(key), 'utf8').digest('hex');
  const newKey = () => `sb-${crypto.randomBytes(24).toString('base64url')}`;
  const newId = () => crypto.randomBytes(6).toString('hex');

  let server = null, state = 'off', error = null, listeningOn = null;
  const failures = new Map();       // ip -> { n, since }
  const used = new Map();           // key id -> { at, ip } (kept in memory, written to the settings now and then)
  let usedDirty = false;

  // ---- the computer's addresses ----
  const isTailscale = ip => { const [a, b] = ip.split('.').map(Number); return a === 100 && b >= 64 && b <= 127; };
  function interfaces() {
    const out = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.family !== 'IPv4' && a.family !== 4) continue;
        if (a.internal) continue;
        if (/^169\.254\./.test(a.address)) continue;          // a link-local address no other device can use
        const ts = isTailscale(a.address) || /tailscale/i.test(name);
        out.push({ address: a.address, name, tailscale: ts, label: ts ? 'Tailscale' : name });
      }
    }
    return out;
  }
  function addresses() {
    const c = cfg();
    const list = c.bind === '0.0.0.0' ? interfaces() : c.bind === '127.0.0.1' ? [{ address: '127.0.0.1', label: 'This computer only' }] : interfaces().filter(i => i.address === c.bind);
    return list.map(i => ({ label: i.label, tailscale: !!i.tailscale, url: `http://${i.address}:${c.port}/v1` }));
  }

  // ---- answering ----
  const oaiError = (res, code, message, type, extra = {}) => {
    const body = JSON.stringify({ error: { message, type, param: null, code: extra.code || null } });
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...(extra.headers || {}) };
    res.writeHead(code, headers); res.end(body);
  };
  const keyOf = req => {
    const auth = String(req.headers.authorization || '');
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m) return m[1].trim();
    return String(req.headers['x-api-key'] || '').trim() || null;
  };
  function matchKey(key) {
    if (!key) return null;
    const h = Buffer.from(hash(key), 'hex');
    let found = null;
    for (const k of cfg().keys) {                            // every key is compared, in constant time, so timing says nothing
      let stored; try { stored = Buffer.from(k.hash, 'hex'); } catch { continue; }
      if (stored.length === h.length && crypto.timingSafeEqual(stored, h)) found = k;
    }
    return found;
  }
  const clientIp = req => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  function locked(ip) {
    const f = failures.get(ip);
    if (!f) return 0;
    if (Date.now() - f.since > WINDOW) { failures.delete(ip); return 0; }
    return f.n >= LIMIT ? Math.ceil((f.since + WINDOW - Date.now()) / 1000) : 0;
  }
  function failed(ip) {
    const f = failures.get(ip);
    if (!f || Date.now() - f.since > WINDOW) failures.set(ip, { n: 1, since: Date.now() }); else f.n++;
    if (failures.size > 5000) failures.clear();              // never grows without end
  }
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Api-Key, Anthropic-Version, Anthropic-Beta, X-RoundHouse-Defaults', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Expose-Headers': 'X-RoundHouse-Defaults' };   // "How it answers" (spec section 27): an app may turn it off, and see what was used
  // a video can also be removed, and read in pieces (spec section 34)
  const CORS_VIDEO = { ...CORS, 'Access-Control-Allow-Headers': `${CORS['Access-Control-Allow-Headers']}, Range`, 'Access-Control-Allow-Methods': 'GET, HEAD, POST, DELETE, OPTIONS', 'Access-Control-Expose-Headers': 'X-RoundHouse-Defaults, Content-Range, Accept-Ranges' };
  const corsFor = req => (/^\/v1\/videos([/?]|$)/.test(req.url) ? CORS_VIDEO : CORS);

  async function handle(req, res) {
    try {
      let url = new URL(req.url, 'http://network.invalid');
      // Apps that cannot send a key (most Ollama apps) carry it in the address: http://<address>:<port>/key/<key>
      // as their base URL. ?key=<key> works too. Either is taken off before the request goes on.
      let urlKey = null;
      const km = url.pathname.match(/^\/key\/([^/]+)(\/.*)?$/);
      if (km) { try { urlKey = decodeURIComponent(km[1]); } catch { urlKey = km[1]; } url = new URL((km[2] || '/') + url.search, 'http://network.invalid'); }
      if (url.searchParams.has('key')) { urlKey = urlKey || url.searchParams.get('key'); url.searchParams.delete('key'); }
      if (km || urlKey) req.url = url.pathname + url.search;
      if (urlKey && !cfg().urlKeys) { failed(clientIp(req)); return oaiError(res, 401, 'Keys in the address are turned off. Send the key as "Authorization: Bearer <key>", or turn on keys in the address in RoundHouse (Settings, Other devices).', 'invalid_request_error', { code: 'url_keys_off' }); }
      const isV1 = url.pathname === '/v1' || url.pathname.startsWith('/v1/');
      // Anthropic's address is under /v1; Ollama's is /api/... (or /ollama/...), answered by the compat feature
      const isOther = url.pathname === '/' || url.pathname.startsWith('/api/') || url.pathname === '/ollama' || url.pathname.startsWith('/ollama/');
      if (!isV1 && !isOther) return oaiError(res, 404, 'Not found. Only the OpenAI-, Anthropic- and Ollama-style addresses are offered here.', 'invalid_request_error', { code: 'not_found' });
      for (const [k, v] of Object.entries(corsFor(req))) res.setHeader(k, v);
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      const ip = clientIp(req);
      const wait = locked(ip);
      if (wait) return oaiError(res, 429, `Too many wrong keys from this device. Try again in ${wait} seconds.`, 'rate_limit_error', { code: 'rate_limit_exceeded', headers: { 'Retry-After': String(wait) } });
      const given = keyOf(req) || urlKey;
      const k = matchKey(given);
      if (!k) {
        failed(ip);
        return oaiError(res, 401, given ? 'That API key is not accepted. Make a key in RoundHouse, on the Settings page.' : 'An API key is needed. Send it as "Authorization: Bearer <key>", or put it in the address: /key/<key>.', 'invalid_request_error', { code: 'invalid_api_key', headers: { 'WWW-Authenticate': 'Bearer' } });
      }
      failures.delete(ip);
      used.set(k.id, { at: Date.now(), ip }); usedDirty = true;
      delete req.headers.authorization; delete req.headers['x-api-key'];   // the key stays here; engines never see it
      req.sbKey = k.id;                                    // which key asked: a video belongs to the key that made it (lib/videos.js)
      for (const f of ctx.features()) if (f.rawRoute && await f.rawRoute({ req, res, url, via: 'network' }) === true) return;
      if (!isV1) return oaiError(res, 404, 'Not found.', 'invalid_request_error', { code: 'not_found' });
      return await ctx.gateway(req, res, url);
    } catch (e) {
      if (!res.headersSent) oaiError(res, e.status || 500, e.message, e.type || 'server_error'); else res.end();
    }
  }

  // ---- the listener ----
  function stopListener() {
    return new Promise(resolve => {
      if (!server) { state = 'off'; return resolve(); }
      const s = server; server = null; listeningOn = null; state = 'off';
      s.close(() => resolve());
      s.closeAllConnections && s.closeAllConnections();
      setTimeout(resolve, 1500);
    });
  }
  async function startListener() {
    await stopListener();
    const c = cfg();
    error = null; state = 'starting';
    const s = http.createServer(handle);
    s.headersTimeout = 30000; s.requestTimeout = 0; s.keepAliveTimeout = 75000;   // answers can stream for minutes
    return new Promise(resolve => {
      s.once('error', e => {
        state = 'failed';
        error = e.code === 'EADDRINUSE' ? `Port ${c.port} is already used by another program. Choose another port.`
          : e.code === 'EADDRNOTAVAIL' ? `This computer no longer has the address ${c.bind}. Choose where to listen again.`
          : e.code === 'EACCES' ? `Windows did not allow listening on port ${c.port}. Choose another port.` : e.message;
        resolve(false);
      });
      s.listen(c.port, c.bind, () => {
        server = s; state = 'on'; listeningOn = { port: c.port, bind: c.bind };
        s.on('error', e => { error = e.message; });
        resolve(true);
      });
    });
  }

  function view(extra = {}) {
    const c = cfg();
    return {
      enabled: !!c.enabled, port: c.port, bind: c.bind, urlKeys: !!c.urlKeys, state, error, addresses: state === 'on' ? addresses() : [],
      interfaces: interfaces(),
      keys: c.keys.map(k => { const u = used.get(k.id); const at = (u && u.at) || k.lastUsedAt || null; return { id: k.id, name: k.name, createdAt: k.createdAt, lastUsedAt: at, lastFrom: at && Date.now() - at < KEEP_FROM ? (u && u.ip) || k.lastFrom || null : null }; }),
      blocked: [...failures.entries()].filter(([, f]) => f.n >= LIMIT && Date.now() - f.since <= WINDOW).length,
      ...extra,
    };
  }
  const flushUsed = () => {
    if (!usedDirty) return; usedDirty = false;
    for (const k of cfg().keys) { const u = used.get(k.id); if (u) { k.lastUsedAt = u.at; k.lastFrom = u.ip; } else if (k.lastFrom && (!k.lastUsedAt || Date.now() - k.lastUsedAt > KEEP_FROM)) { delete k.lastFrom; usedDirty = true; } }
    try { ctx.saveConfig(); } catch { /* next time */ }
  };
  const flushTimer = setInterval(flushUsed, 60000); flushTimer.unref();

  function addKey(name) {
    const c = cfg();
    const clean = String(name || '').trim().slice(0, 40) || (c.keys.length ? `Key ${c.keys.length + 1}` : 'First key');
    if (c.keys.some(k => k.name.toLowerCase() === clean.toLowerCase())) throw new Error(`There is already a key named "${clean}". Choose another name.`);
    const key = newKey(); const k = { id: newId(), name: clean, hash: hash(key), createdAt: Date.now() };
    c.keys.push(k);
    return { id: k.id, name: k.name, key };
  }
  function checkSettings(body) {
    const c = cfg();
    if (body.port != null && body.port !== '') {
      const p = Number(body.port);
      if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new Error('Choose a port number from 1024 to 65535.');
      if (p === ctx.PORT) throw new Error(`Port ${p} is RoundHouse's own. Choose another one.`);
      c.port = p;
    }
    if (body.urlKeys != null) c.urlKeys = !!body.urlKeys;
    if (body.bind != null) {
      const b = String(body.bind);
      if (b !== '0.0.0.0' && b !== '127.0.0.1' && !interfaces().some(i => i.address === b)) throw new Error('This computer does not have that address.');
      c.bind = b;
    }
  }

  return {
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'network') return false;
      const c = cfg();
      try {
        if (M === 'GET' && !p[1]) return ctx.send(res, 200, view()), true;
        if (M === 'POST' && p[1] === 'enable') {
          checkSettings(body);
          let created = null;
          if (!c.keys.length) created = addKey(body.name || 'First key');
          c.enabled = true; ctx.saveConfig();
          await startListener();
          return ctx.send(res, 200, view({ newKey: created })), true;
        }
        if (M === 'POST' && p[1] === 'disable') { c.enabled = false; ctx.saveConfig(); await stopListener(); return ctx.send(res, 200, view()), true; }
        if (M === 'POST' && p[1] === 'settings') {
          checkSettings(body); ctx.saveConfig();
          if (c.enabled) await startListener();
          return ctx.send(res, 200, view()), true;
        }
        if (p[1] === 'keys' && !p[2] && M === 'POST') { const created = addKey(body.name); ctx.saveConfig(); return ctx.send(res, 200, view({ newKey: created })), true; }
        if (p[1] === 'keys' && p[2]) {
          const k = c.keys.find(x => x.id === p[2]);
          if (!k) return ctx.fail(res, 404, 'That key is no longer in the list.'), true;
          if (M === 'DELETE') { c.keys = c.keys.filter(x => x !== k); used.delete(k.id); ctx.saveConfig(); return ctx.send(res, 200, view()), true; }
          if (M === 'POST' && p[3] === 'renew') {
            const key = newKey(); k.hash = hash(key); k.createdAt = Date.now(); delete k.lastUsedAt; delete k.lastFrom; used.delete(k.id); ctx.saveConfig();
            return ctx.send(res, 200, view({ newKey: { id: k.id, name: k.name, key } })), true;
          }
          if (M === 'POST' && p[3] === 'rename') {
            const name = String(body.name || '').trim().slice(0, 40);
            if (!name) throw new Error('Give the key a name.');
            if (c.keys.some(x => x !== k && x.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a key named "${name}".`);
            k.name = name; ctx.saveConfig(); return ctx.send(res, 200, view()), true;
          }
        }
        return ctx.fail(res, 404, 'Not found.'), true;
      } catch (e) { return ctx.fail(res, 400, e.message), true; }
    },
    status: () => ({ enabled: !!cfg().enabled, state, port: cfg().port, error }),
    ready: async () => { if (cfg().enabled) { const ok = await startListener(); if (!ok) console.error(`Other devices: ${error}`); } },
    quit: async () => { flushUsed(); await stopListener(); },
  };
};
