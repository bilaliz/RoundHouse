// "Add an engine": a person adds an inference engine without writing JSON and without AI. Three ways in, each ending
// in a plug-in file in the person's own engines folder that has passed the same checks as a shipped one:
//   1. A server that is already running: an address on this computer (typed, or found among the ports that answer like
//      an OpenAI-style server). RoundHouse reads its /v1/models, sends one tiny request only when the person presses
//      Try it, and writes a service it only attaches to (spec section 30).
//   2. A program on this computer: RoundHouse runs only its help and version (the exact commands shown first, confirmed
//      once for that program), works the start command out by fixed rules (lib/addengine/rules.js), asks in a form what
//      the rules could not settle, starts it once on a free port with one model (the command shown first), sends one
//      tiny request, stops it, and writes the plug-in with a "verified" record of that run.
//   3. A project on GitHub: its releases are read from api.github.com, the download for this computer is picked by
//      fixed rules (lib/addengine/github.js), and the install is the plug-in's own one-click install, shown step by step
//      before anything runs. After the install, way 2 takes over on the installed program.
// A small local model may propose candidates where the rules leave a gap (lib/addengine/helper.js): only candidates,
// only flag names that appear in the text it was given, and nothing it proposes runs without being shown first.
//   GET  /api/addengine                    what was added here, and the helper's state
//   GET  /api/addengine/found              servers on this computer that answer like an OpenAI-style server
//   POST /api/addengine/server/read        { address, confirm }   its models
//   POST /api/addengine/server/try         { address, model, kind } one tiny request
//   POST /api/addengine/server/save        { address, name }      the plug-in
// Way 2 and 3 routes are described where they are handled below.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');
const AT = require('../addengine/attach');
const { check } = require('../addengine/check');

const UA = 'RoundHouse (add an engine)';
const today = () => new Date().toISOString().slice(0, 10);
const err = (message, status = 400, extra = {}) => Object.assign(new Error(message), { status, ...extra });

// One GET or POST to a server on this computer (or one the person typed and confirmed): no sign-in headers, no
// cookies, no Origin, a time limit, and at most 1 MB of answer.
function call(base, method, p, body, ms = 4000) {
  return new Promise(resolve => {
    let u; try { u = new URL(`${base}${p}`); } catch (e) { return resolve({ status: 0, error: e.message }); }
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const t0 = Date.now();
    const req = http.request({ host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port, path: u.pathname + u.search, method, timeout: ms,
      headers: { 'User-Agent': UA, Accept: 'application/json', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, res => {
      const chunks = []; let n = 0;
      res.on('data', c => { n += c.length; if (n <= 1 << 20) chunks.push(c); else req.destroy(); });
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json; try { json = JSON.parse(text); } catch { json = undefined; } resolve({ status: res.statusCode, text, json, ms: Date.now() - t0 }); });
      res.on('error', e => resolve({ status: 0, error: e.message }));
    });
    req.on('error', e => resolve({ status: 0, error: e.code === 'ECONNREFUSED' ? 'nothing answers there' : e.message }));
    req.on('timeout', () => { req.destroy(Object.assign(new Error(`no answer within ${Math.round(ms / 1000)} seconds`), { code: 'TIMEOUT' })); });
    req.end(data || undefined);
  });
}

// The TCP ports something listens on, on this computer: netstat on Windows, /proc/net/tcp on Linux. Only listening
// sockets on loopback or every address; read only.
function listening() {
  if (process.env.ROUNDHOUSE_ADDENGINE_PORTS) return Promise.resolve(process.env.ROUNDHOUSE_ADDENGINE_PORTS.split(/[,\s]+/).map(Number).filter(p => p > 0 && p < 65536));
  if (process.platform === 'win32') {
    return new Promise(resolve => execFile('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true, timeout: 10000, maxBuffer: 8 << 20 }, (e, out) => {
      const ports = new Set();
      for (const l of String(out || '').split(/\r?\n/)) { const m = l.match(/^\s*TCP\s+(127\.0\.0\.1|0\.0\.0\.0):(\d+)\s+\S+\s+LISTENING/i); if (m) ports.add(+m[2]); }
      resolve([...ports]);
    }));
  }
  const ports = new Set();
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const l of t.split('\n').slice(1)) { const c = l.trim().split(/\s+/); if (c[3] !== '0A') continue; const [addr, port] = String(c[1]).split(':'); if (/^(0100007F|00000000|0{32}|0{24}01000000)$/i.test(addr)) ports.add(parseInt(port, 16)); }
  }
  return Promise.resolve([...ports]);
}

module.exports = ctx => {
  const DIR = path.join(ctx.DATA, 'addengine');
  const ADDED = path.join(DIR, 'added.json');
  // what was added here: id -> { way, at, from, dir (a copy RoundHouse installed, way 3) }
  let added = {}; try { added = JSON.parse(fs.readFileSync(ADDED, 'utf8')) || {}; } catch { added = {}; }
  const saveAdded = () => { try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(`${ADDED}.tmp`, JSON.stringify(added, null, 1)); fs.renameSync(`${ADDED}.tmp`, ADDED); } catch (e) { console.error(`Add an engine: ${e.message}`); } };
  // only plug-ins still in the person's own folder count as added by them
  const mine = () => Object.keys(added).filter(id => fs.existsSync(path.join(ctx.engines.USER_DIR, `${id}.json`)));

  // A free id: the name's, else with -2, -3… (a shipped plug-in's id is never taken over)
  const freeId = base => { const b = AT.idOf(base); for (let n = 1; n < 100; n++) { const id = n === 1 ? b : `${b.slice(0, 36)}-${n}`; if (!ctx.engines.fileTaken(id) && !ctx.manifestOf(id)) return id; } throw err('Choose another name.'); };
  // checked, then written to the person's own engines folder, the library read again; never over another plug-in
  function write(m, way, extra = {}) {
    check(m);
    if (ctx.engines.fileTaken(m.id) || ctx.manifestOf(m.id)) throw err(`An engine with the id ${m.id} exists already. Choose another name.`, 409);
    ctx.engines.save(m);
    added[m.id] = { way, at: Date.now(), ...extra }; saveAdded();
    try { ctx.rescan(); } catch (e) { console.error(`Add an engine: ${e.message}`); }
    return m;
  }

  // ---- way 1: a server that is already running ----
  const tries = new Map();           // base -> { ok, model, route, kind, at }
  // the addresses RoundHouse itself answers at, and those of the engines it runs or already knows
  function known() {
    const out = new Map();
    out.set(`http://127.0.0.1:${ctx.PORT}`, 'RoundHouse itself');
    for (const i of ctx.runner.list()) if (i.port && (i.status === 'ready' || i.status === 'starting')) out.set(`http://127.0.0.1:${i.port}`, `${i.engineName} (running ${i.modelName})`);
    for (const m of ctx.engines.load()) {
      if (m.kind !== 'service' || !m.service) continue;
      const set = ctx.config.engines && ctx.config.engines[m.id] && ctx.config.engines[m.id].address;
      for (const c of [set, ...((m.service.address && m.service.address.candidates) || [])]) { try { const a = AT.address(c); if (!out.has(a.base)) out.set(a.base, m.name); } catch { /* not an address */ } }
    }
    return out;
  }
  async function read(a) {
    const r = await call(a.base, 'GET', `${a.openai}/models`, null, 4000);
    if (!r.status) throw err(`Nothing answered at ${a.shown}: ${r.error}. Start the server first, then try again.`, 404);
    if (r.status === 401 || r.status === 403) throw err(`The server at ${a.shown} asks for a key (it answered ${r.status}). RoundHouse sends no key to a server added this way: start it without one, on this computer only.`, 400);
    const models = r.status === 200 ? AT.modelsIn(r.json) : null;
    if (!models) throw err(`The server at ${a.shown} answered ${r.status} at ${a.openai}/models${r.status === 200 ? ', but not with a list of models' : ''}. RoundHouse adds servers that answer like an OpenAI-style server.`, 400);
    const health = await call(a.base, 'GET', '/health', null, 2000);
    return { models, listKey: models.key, health: health.status || null, ms: r.ms };
  }
  async function found() {
    const ports = (await listening()).filter(p => p >= 1024 && p !== ctx.PORT).slice(0, 400);
    const k = known(); const out = [];
    let i = 0;
    const work = async () => { while (i < ports.length) {
      const port = ports[i++]; const base = `http://127.0.0.1:${port}`;
      const r = await call(base, 'GET', '/v1/models', null, 1500);
      const models = r.status === 200 ? AT.modelsIn(r.json) : null;
      if (!models) continue;
      out.push({ address: `127.0.0.1:${port}`, port, models: models.length, sample: models.slice(0, 4).map(m => m.id), known: k.get(base) || null });
    } };
    await Promise.all(Array.from({ length: 16 }, work));
    return out.sort((x, y) => (!!x.known - !!y.known) || x.port - y.port);
  }
  // A non-loopback address is read only when the person typed it and confirmed it ("confirm": true)
  function addressOf(body) {
    let a; try { a = AT.address(body && body.address); } catch (e) { throw err(e.message, 400); }
    if (!a.loopback && body.confirm !== true) throw err(`${a.host} is another computer. RoundHouse would send it GET ${a.openai}/models now, and later the requests of every app that uses this engine. Confirm to go on.`, 409, { confirm: true, host: a.host });
    return a;
  }
  async function serverRead(body) {
    const a = addressOf(body); const r = await read(a); const k = known().get(a.base) || null;
    const name = AT.suggestName(r.models, a);
    return { address: a.shown, base: a.base, openai: a.openai, loopback: a.loopback, models: r.models.map(m => ({ id: m.id, kind: AT.kindOf(m.id) })), health: r.health, known: k, name,
      said: [`GET ${a.base}${a.openai}/models`, 'GET /health'], tried: tries.get(a.base) || null };
  }
  async function serverTry(body) {
    const a = addressOf(body); const r = await read(a);
    const model = r.models.find(m => m.id === String(body.model || '')); if (!model) throw err('Choose one of the models the server lists.');
    const kind = ['chat', 'embedding'].includes(body.kind) ? body.kind : AT.kindOf(model.id) === 'embedding' ? 'embedding' : 'chat';
    const route = kind === 'embedding' ? `${a.openai}/embeddings` : `${a.openai}/chat/completions`;
    const req = kind === 'embedding' ? { model: model.id, input: 'Hello.' } : { model: model.id, messages: [{ role: 'user', content: 'Say hello in one word.' }], max_tokens: 8, temperature: 0, stream: false };
    const t = await call(a.base, 'POST', route, req, 120000);
    const said = t.json && t.json.choices && t.json.choices[0] ? String((t.json.choices[0].message && t.json.choices[0].message.content) || t.json.choices[0].text || '') : t.json && Array.isArray(t.json.data) && t.json.data[0] && Array.isArray(t.json.data[0].embedding) ? `${t.json.data[0].embedding.length} numbers` : '';
    const ok = t.status === 200 && (!!said || (t.json && t.json.choices));
    const result = { ok: !!ok, model: model.id, kind, route, status: t.status, ms: t.ms || null, said: said.slice(0, 200),
      why: ok ? null : t.status ? `It answered ${t.status}${t.json && t.json.error ? `: ${String(t.json.error.message || t.json.error).slice(0, 200)}` : ''}.` : `It did not answer: ${t.error}.`, at: Date.now(), sent: `POST ${a.base}${route} ${JSON.stringify(req)}` };
    tries.set(a.base, result);
    return result;
  }
  async function serverSave(body) {
    const a = addressOf(body); const r = await read(a);
    const name = String(body.name || AT.suggestName(r.models, a)).trim().slice(0, 60);
    if (!name) throw err('Give it a name.');
    const k = known().get(a.base); if (k && !body.again) throw err(`${k} already answers at ${a.shown} in RoundHouse.`, 409, { known: k });
    const tried = tries.get(a.base);
    const m = AT.plugin({ a, name, id: freeId(name), models: r.models, tried: tried && tried.ok ? tried : null, today: today(), listKey: r.listKey });
    write(m, 'running', { from: a.shown });
    return { engine: m.id, name: m.name, verified: !!m.verified };
  }

  const routes = {
    'GET ': async () => ({ added: mine().map(id => ({ id, ...added[id] })) }),
    'GET found': async () => ({ found: await found() }),
    'POST server/read': serverRead,
    'POST server/try': serverTry,
    'POST server/save': serverSave,
  };

  return {
    status: () => ({ added: mine() }),
    async api({ p, M, body, res }) {
      if (p[0] !== 'addengine') return false;
      const key = `${M} ${p.slice(1).join('/')}`;
      const fn = routes[key];
      try {
        if (!fn) throw err('Not found.', 404);
        ctx.send(res, 200, await fn(body || {}, p));
      } catch (e) { if (!res.headersSent) ctx.send(res, e.status || 500, { error: e.message, ...(e.confirm ? { confirm: true, host: e.host } : {}), ...(e.known ? { known: e.known } : {}), ...(e.open ? { open: e.open } : {}) }); }
      return true;
    },
    // for the tests and other features
    _internal: { call, listening },
  };
};
