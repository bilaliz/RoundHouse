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
const platform = require('../platform');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');
const AT = require('../addengine/attach');
const RU = require('../addengine/rules');
const GH = require('../addengine/github');
const HE = require('../addengine/helper');
const SH = require('../addengine/share');
const os = require('os');
const { maskText, maskArgs } = require('../secrets');
const { check } = require('../addengine/check');

const UA = 'RoundHouse (add an engine)';
const today = () => new Date().toISOString().slice(0, 10);
const err = (message, status = 400, extra = {}) => Object.assign(new Error(message), { status, ...extra });

// One GET or POST to a server on this computer (or one the person typed and confirmed): no sign-in headers, no
// cookies, no Origin, a time limit, and at most 1 MB of answer.
function call(base, method, p, body, ms = 4000, extra = {}) {
  return new Promise(resolve => {
    let u; try { u = new URL(`${base}${p}`); } catch (e) { return resolve({ status: 0, error: e.message }); }
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const t0 = Date.now();
    const req = http.request({ host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port, path: u.pathname + u.search, method, timeout: ms,
      headers: { 'User-Agent': UA, Accept: 'application/json', ...extra, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, res => {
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

// The TCP ports something listens on, on this computer: netstat on Windows, /proc/net/tcp on Linux, lsof on macOS. Only listening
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
  if (process.platform === 'darwin') return require('../mac').listening().then(l => [...new Set((l || []).filter(x => /^(127\.0\.0\.1|\*|0\.0\.0\.0|::1|::)$/.test(x.host)).map(x => x.port))]);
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
    const own = AT.kindOf(model.id);
    if (!['chat', 'embedding'].includes(own) && !['chat', 'embedding'].includes(body.kind)) throw err(`${model.id} looks like a ${own === 'images' ? 'picture' : own === 'rerank' ? 'reranking' : 'speech'} model. Try it sends one chat or embedding request, so choose a chat or embedding model to try it with.`);
    const kind = ['chat', 'embedding'].includes(body.kind) ? body.kind : own === 'embedding' ? 'embedding' : 'chat';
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

  // ---- way 2: a program on this computer ----
  //   POST /api/addengine/program/plan   { exe, args }          the help commands RoundHouse would run, shown before any runs
  //   POST /api/addengine/program/read   { session, confirm }   runs them (help and version only), and works it out
  //   POST /api/addengine/program/answer { session, answers }   what the answers make of the start command
  //   POST /api/addengine/program/try    { session, answers, model, confirm, waitSec }   the command; with confirm, a try
  //   GET  /api/addengine/job/<id>                              how a try is going;  POST .../cancel stops it
  //   POST /api/addengine/program/save   { session, answers, name, tagline }
  const sessions = new Map();        // id -> { exe, prefix, confirmed, analysis, version, tried, way, install }
  const jobs = new Map();            // try id -> { state, … }
  const HELP_MS = 25000, TEXT_MAX = 400000, MAX_SUBS = 12;
  const sweepOld = () => { const now = Date.now(); for (const [k, x] of sessions) if (now - x.at > 6 * 3600e3) sessions.delete(k); for (const [k, j] of jobs) if (j.done && now - j.done > 3600e3) jobs.delete(k); };
  const sessionOf = id => { const x = sessions.get(String(id || '')); if (!x) throw err('That reading is no longer kept. Start again from the program.', 404); x.at = Date.now(); return x; };
  const quoteArg = a => (/[\s"]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a);
  // exactly what runs: a batch file is run by cmd.exe (lib/engines.js), so the command says so
  const shownCmd = (exe, args) => [...(process.platform === 'win32' && /\.(bat|cmd)$/i.test(String(exe)) ? ['cmd.exe', '/d', '/c'] : []), exe, ...args].map(quoteArg).join(' ');
  // a program file the person chose: it must exist and be a program, not a script a shell would run for it
  function programOf(body) {
    const exe = path.resolve(ctx.platform.expand(String(body.exe || '').trim().replace(/^"(.*)"$/, '$1')));
    if (!body.exe || !fs.existsSync(exe)) throw err('That file does not exist. Choose the program that runs the engine.');
    if (fs.statSync(exe).isDirectory()) throw err('That is a folder. Choose the program file inside it.');
    // a batch file (.bat, .cmd) is run by cmd.exe as Windows runs it; a PowerShell or VBScript script or a shortcut is not
    if (/\.(ps1|vbs|lnk)$/i.test(exe)) throw err('Choose the program the script starts, or a .bat or .cmd file: RoundHouse does not run PowerShell or VBScript scripts or shortcuts.');
    if (platform.isBatch(exe) && platform.batchProblem(exe) !== null) throw err('A batch file whose path holds & | < > ^ % or ! cannot be run safely. Move it to a folder without those characters.');
    const prefix = (Array.isArray(body.args) ? body.args : String(body.args || '').trim() ? String(body.args).trim().split(/\s+/) : []).map(String).slice(0, 6);
    if (prefix.some(a => /[&|<>^%!`$;\r\n]/.test(a))) throw err('The words before its options may not hold & | < > ^ % ! ` $ or ;.');
    return { exe, prefix };
  }
  // the commands a reading may run: help and version only; a subcommand's help only for one its own help names
  function helpPlan(x) {
    return [{ args: [...x.prefix, '--help'], when: 'always' }, { args: [...x.prefix, '-h'], when: 'only if --help lists no options' },
      { args: [...x.prefix, '<command>', '--help'], when: `and the help of each command its help lists (serve, server and api first; at most ${MAX_SUBS})` }, { args: [...x.prefix, '--version'], when: 'only if its help lists --version' }];
  }
  // a script run by python or node is named after the script, not after python or node
  const nameFor = x => RU.nameOf(x.prefix.find(a => /\.(py|js|mjs)$/i.test(a)) || (x.prefix[0] === '-m' && x.prefix[1] ? x.prefix[1].split('.')[0] : null) || x.exe);
  function programPlan(body) {
    const x = programOf(body); sweepOld();
    const id = crypto.randomBytes(8).toString('hex');
    sessions.set(id, { ...x, at: Date.now(), confirmed: false, way: body.way === 'github' ? 'github' : 'program' });
    return { session: id, exe: x.exe, name: nameFor(x), runs: helpPlan(x).map(c => ({ command: shownCmd(x.exe, c.args), when: c.when })), limits: `Each one may run for ${HELP_MS / 1000} seconds and print ${TEXT_MAX / 1000} KB at most.` };
  }
  const runHelp = (x, args) => ctx.engines.run(x.exe, args, path.dirname(x.exe), HELP_MS).then(r => ({ args, text: `${r.stdout || ''}\n${r.stderr || ''}`.slice(0, TEXT_MAX), code: r.code, timedOut: !!r.timedOut, error: r.code === -1 ? r.error : null }));
  async function programRead(body) {
    const x = sessionOf(body.session);
    if (!x.confirmed && body.confirm !== true) throw err('Confirm the commands first.', 409, { confirm: true });
    x.confirmed = true;
    const ran = []; const helps = [];
    const first = await runHelp(x, [...x.prefix, '--help']); ran.push(first);
    if (first.error && !first.text.trim()) throw err(`${path.basename(x.exe)} could not be run: ${first.error}`, 400);
    let top = first;
    if (!require('../helpparse').parseHelp(first.text).length) { const h = await runHelp(x, [...x.prefix, '-h']); ran.push(h); if (require('../helpparse').parseHelp(h.text).length) top = h; }
    helps.push({ args: top.args.slice(x.prefix.length), text: top.text });
    // the help of each command it lists: serve, server and api first, then the others, so one whose own help has the
    // model and the port (Strata's "launch") is found too; never "help" itself, at most MAX_SUBS
    const listed = RU.subcommands(top.text).filter(c => c !== 'help' && /^[a-z][\w-]{0,30}$/.test(c));
    const subs = [...RU.SERVE.filter(c => listed.includes(c)), ...listed.filter(c => !RU.SERVE.includes(c))].slice(0, MAX_SUBS);
    for (const c of subs) {
      const h = await runHelp(x, [...x.prefix, c, '--help']); ran.push(h);
      if (h.text.trim()) helps.push({ args: [c, '--help'], text: h.text });
      if (RU.SERVE.includes(c) && h.text.trim()) break;                // a serve command is the server: the rest need not be read
    }
    x.analysis = RU.analyse({ helps, exe: x.exe, prefix: x.prefix, name: nameFor(x) });
    x.version = null;
    if (x.analysis.found.version) { const v = await runHelp(x, [...x.prefix, '--version']); ran.push(v); x.version = (v.text.split(/\r?\n/).map(l => l.trim()).find(l => /\d+\.\d+|\bb\d{3,}|version/i.test(l)) || '').slice(0, 80) || null; }
    x.helpText = helps.map(h => h.text).join('\n').slice(0, TEXT_MAX);
    x.ran = ran.map(r => ({ command: shownCmd(x.exe, r.args), code: r.code, timedOut: r.timedOut }));
    return view(x, {});
  }
  // what the rules found, in words, and the start command the answers make
  function view(x, answers) {
    const an = x.analysis; const f = RU.settle(an.found, answers || {});
    const open = RU.stillOpen(f);
    const says = [
      ['Start', f.sub ? `with its "${f.sub}" command` : f.mode ? `with ${f.mode}` : 'as it is'],
      ['Model', f.model.positional ? 'given on its own' : f.model.flag ? `with ${f.model.flag}` : null, f.model.how],
      ['Port', f.port.addr ? `with ${f.port.addr} (address and port together)` : f.port.flag ? `with ${f.port.flag}` : null, f.port.how],
      ['Address', f.host.flag ? `with ${f.host.flag} (RoundHouse gives 127.0.0.1)` : 'it lists no address setting: it listens where it does by default', f.host.how],
      ['Name apps use', f.alias && f.alias.flag ? `with ${f.alias.flag}` : 'it has no such setting: RoundHouse asks it for its own name', f.alias && f.alias.how],
      ['Model files', f.formats.list.length ? f.formats.list.map(t => (t === 'safetensors' ? 'Hugging Face model folders' : `.${t}`)).join(', ') : null, f.formats.how],
    ].map(([what, value, how]) => ({ what, value, how: how || null }));
    return { session: [...sessions].find(([, v]) => v === x)[0], exe: x.exe, name: an.name, tagline: an.found.tagline, version: x.version, ran: x.ran || [], options: an.found.optionCount,
      found: says, questions: an.questions.map(q => ({ ...q, answered: answers && answers[q.id] != null ? answers[q.id] : null })), open,
      command: open.length ? null : RU.commandOf(f), formats: f.formats.list, tried: x.tried && sameTry(x.tried, x, answers) ? x.tried : null };
  }
  const sameTry = (t, x, answers) => t.exe === x.exe && JSON.stringify(t.answers || {}) === JSON.stringify(answers || {});
  // the plug-in the answers make, for a try (not saved) or for the file
  function draftOf(x, answers, o = {}) {
    try { return RU.build(x.analysis, answers || {}, { exe: x.exe, ...o }); } catch (e) { throw err(e.message, 400, e.open ? { open: e.open } : {}); }
  }
  const loaded = m => { const n = ctx.engines._normalize(JSON.parse(JSON.stringify(m)), `${m.id}.json`); if (!n) throw err('That plug-in is not for this system.'); return n; };
  const libModel = (id, m) => {
    const model = (ctx.lib().models || []).find(x => x.id === String(id || ''));
    if (!model) throw err('Choose a model from your library to try it with.');
    if (!m.formats.includes(model.format) || model.service) throw err(`${model.name} is a ${String(model.format).toUpperCase()} model; this engine runs ${m.formats.map(f => f.toUpperCase()).join(', ')} models. Choose another, or change the model file types.`);
    return model;
  };
  async function programTry(body) {
    const x = sessionOf(body.session); if (!x.analysis) throw err('Read the program first.', 409);
    const answers = body.answers || {};
    const m = loaded(draftOf(x, answers, { id: x.id || (x.id = freeId(x.analysis.name)) }));
    const model = libModel(body.model, m);
    const preview = ctx.runner.buildArgs(m, x.exe, model, 'PORT', 'ALIAS', {}, '', []);
    const command = shownCmd(preview.program, preview.args).replace(/\bPORT\b/g, '<a free port>').replace(/\bALIAS\b/g, model.name.replace(/[^\w.-]+/g, '-'));
    if (body.confirm !== true) return { command, cwd: preview.cwd, model: model.name };
    if ([...jobs.values()].some(j => !j.done)) throw err('A try is running already. Wait for it, or cancel it.', 409);
    const waitSec = Math.max(3, Math.min(1800, +body.waitSec || 600));
    const job = { id: crypto.randomBytes(6).toString('hex'), session: body.session, state: 'starting', command, model: model.name, at: Date.now(), done: null, result: null, waitSec };
    jobs.set(job.id, job);
    runTry(job, x, m, model, answers).catch(e => { job.state = 'failed'; job.result = { ok: false, why: e.message }; job.done = Date.now(); });
    return { job: jobView(job) };
  }
  const jobView = j => ({ id: j.id, state: j.state, command: j.command, model: j.model, at: j.at, done: j.done, ms: (j.done || Date.now()) - j.at, result: j.result, waitSec: j.waitSec });
  const ask = (port, method, p, body, ms) => call(`http://127.0.0.1:${port}`, method, p, body, ms);
  async function runTry(job, x, m, model, answers) {
    let inst = null;
    const finish = async result => {
      if (inst) { job.state = 'stopping'; try { await ctx.stopModel(inst.id, { by: 'roundhouse', why: 'add-engine-try' }); } catch { /* ended already */ } }
      job.result = result; job.state = result.ok ? 'worked' : 'failed'; job.done = Date.now();
      x.tried = { ...result, exe: x.exe, answers, at: Date.now(), model: model.name, modelFile: path.basename(model.file || model.name), version: x.version };
    };
    try { inst = await ctx.runner.start({ manifest: m, exe: x.exe, model, values: {}, extra: '', options: [] }); }
    catch (e) { return finish({ ok: false, why: `It could not be started: ${e.message}` }); }
    job.instance = inst.id; job.port = inst.port; job.state = 'loading';
    const t0 = Date.now();
    for (;;) {
      const i = ctx.runner.get(inst.id);
      if (job.cancel) return finish({ ok: false, why: 'Cancelled.', cancelled: true });
      if (!i || i.status === 'failed' || i.status === 'stopped') { const tail = logTail(inst.id); inst = null; return finish({ ok: false, why: `It ended before it was ready.${i && i.reason ? ` ${i.reason}` : ''}`, log: tail }); }
      if (i.status === 'ready') break;
      if (Date.now() - t0 > job.waitSec * 1000) { const tail = logTail(inst.id); return finish({ ok: false, why: `It did not answer at /health or /v1/models on port ${inst.port} within ${job.waitSec} seconds. The port setting may be wrong, or the model takes longer to load.`, log: tail }); }
      await new Promise(r => setTimeout(r, 250));
    }
    job.state = 'asking'; const readyMs = Date.now() - t0;
    const health = (await ask(inst.port, 'GET', '/health', null, 3000)).status || null;
    const listed = await ask(inst.port, 'GET', '/v1/models', null, 3000);
    const ids = AT.modelsIn(listed.json) || [];
    const servedAs = m.command.includes('{alias}') ? inst.alias : (ids[0] && ids[0].id) || inst.alias;
    const embed = model.category === 'embedding';
    const route = embed ? '/v1/embeddings' : '/v1/chat/completions';
    const req = embed ? { model: servedAs, input: 'Hello.' } : { model: servedAs, messages: [{ role: 'user', content: 'Say hello in one word.' }], max_tokens: 8, temperature: 0, stream: false };
    const t = await ask(inst.port, 'POST', route, req, 180000);
    const said = t.json && t.json.choices && t.json.choices[0] ? String((t.json.choices[0].message && t.json.choices[0].message.content) || t.json.choices[0].text || '') : t.json && Array.isArray(t.json.data) && t.json.data[0] && Array.isArray(t.json.data[0].embedding) ? `${t.json.data[0].embedding.length} numbers` : '';
    const ok = t.status === 200 && !!(said || (t.json && t.json.choices));
    return finish({ ok, readyMs, port: inst.port, health, models: listed.status === 200 ? ids.length : null, servedAs: m.command.includes('{alias}') ? null : (ids[0] && ids[0].id) || null, route, said: said.slice(0, 200), ms: t.ms || null,
      why: ok ? null : t.status ? `It was ready, but answered ${t.status} at ${route}${t.json && t.json.error ? `: ${maskText(String(t.json.error.message || t.json.error)).slice(0, 200)}` : ''}.` : `It was ready, but did not answer at ${route}: ${t.error}.`, log: ok ? null : logTail(inst.id) });
  }
  function logTail(id) { try { const l = ctx.runner.logs(id); const text = typeof l === 'string' ? l : (l && l.text) || ''; return maskText(text).split(/\r?\n/).filter(s => s.trim()).slice(-14).join('\n'); } catch { return ''; } }
  async function programSave(body) {
    const x = sessionOf(body.session); if (!x.analysis) throw err('Read the program first.', 409);
    const answers = body.answers || {};
    const name = String(body.name || x.analysis.name).trim().slice(0, 60); if (!name) throw err('Give it a name.');
    const t = x.tried && x.tried.ok && sameTry(x.tried, x, answers) ? x.tried : null;
    const id = x.id && !ctx.engines.fileTaken(x.id) && AT.idOf(name) === x.id ? x.id : freeId(name);
    const verified = t ? { on: today(), version: t.version || 'not reported', what: `started ${t.modelFile} on port ${t.port}, ready after ${Math.max(1, Math.round(t.readyMs / 1000))} s, and it answered a ${t.route === '/v1/embeddings' ? 'request' : 'chat request'} at ${t.route}` } : false;
    const m = draftOf(x, answers, { id, name, tagline: body.tagline, verified, ...(x.install ? { install: x.install.auto, installUrl: x.install.url, installSummary: x.install.summary } : {}) });
    if (t && t.servedAs) m.servedAs = 'auto';
    if (x.install && x.install.exe) m.executable = { candidates: [x.install.exe] };
    write(m, x.way, { from: x.way === 'github' ? x.install.repo : path.basename(x.exe), ...(x.install && x.install.dir ? { dir: x.install.dir } : {}) });
    sessions.delete(body.session);
    return { engine: m.id, name: m.name, verified: !!m.verified };
  }
  const routesProgram = {
    'POST program/plan': programPlan,
    'POST program/read': programRead,
    'POST program/answer': body => view(sessionOf(body.session), body.answers || {}),
    'POST program/try': programTry,
    'POST program/save': programSave,
  };
  function jobRoute(M, p) {
    const j = jobs.get(String(p[2] || '')); if (!j) throw err('That try is no longer kept.', 404);
    if (M === 'GET' && !p[3]) return jobView(j);
    if (M === 'POST' && p[3] === 'cancel') { j.cancel = true; return jobView(j); }
    throw err('Not found.', 404);
  }

  // ---- way 3: a project on GitHub ----
  //   POST /api/addengine/github/read     { repo }                         its releases and README, read; the download picked
  //   POST /api/addengine/github/plan     { session, use, asset }          the install, step by step, before anything runs
  //   POST /api/addengine/github/install  { session, use, asset, confirm }  runs it (an install job, as the Engines page shows)
  //   GET  /api/addengine/github/install/<session>                         how it is going; when done, the programs it put there
  //   POST /api/addengine/github/program  { session, exe }                 way 2 takes over on the installed program
  // GitHub is read over HTTPS from api.github.com only, without a key. (A test may point it at a server on this computer.)
  const GH_API = (() => { const t = process.env.ROUNDHOUSE_ADDENGINE_GITHUB; return t && /^http:\/\/127\.0\.0\.1:\d+$/.test(t) ? t : 'https://api.github.com'; })();
  async function gh(p, raw = false) {
    const r = await fetch(`${GH_API}/${p}`, { headers: { 'User-Agent': UA, Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, redirect: 'follow', signal: AbortSignal.timeout(20000) })
      .catch(e => { throw err(`GitHub could not be reached: ${e.message}.`, 502); });
    if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') {
      const at = new Date(+r.headers.get('x-ratelimit-reset') * 1000);
      throw err(`GitHub's hourly limit of lookups without a key is used up. Try again after ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`, 429);
    }
    if (r.status === 404) return null;
    if (!r.ok) throw err(`GitHub answered ${r.status}.`, 502);
    if (raw) { const t = await r.text(); return t.slice(0, 200000); }
    return r.json();
  }
  async function system() {
    let hw = {}; try { hw = await require('../hardware').get(); } catch { hw = {}; }
    const gpus = Array.isArray(hw.gpus) ? hw.gpus : [];
    const nv = gpus.find(g => g.vendor === 'nvidia');
    const drv = nv && nv.driver ? parseFloat(nv.driver) : 0;
    return { os: ctx.platform.OS, arch: hw.arch || (process.arch === 'arm64' ? 'arm64' : 'x64'), gpu: nv ? 'nvidia' : (gpus.find(g => ['amd', 'intel', 'apple'].includes(g.vendor)) || {}).vendor || null,
      cuda: !nv ? null : drv >= 580 ? 13.9 : drv >= 525 ? 12.9 : drv >= 450 ? 11.8 : drv ? null : 12.9 };
  }
  async function githubRead(body) {
    let repo; try { repo = GH.parseRepo(body.repo); } catch (e) { throw err(e.message, 400); }
    const about = await gh(`repos/${repo}`);
    if (!about) throw err(`GitHub has no public project ${repo}.`, 404);
    const [latest, releases, readme] = await Promise.all([gh(`repos/${repo}/releases/latest`), gh(`repos/${repo}/releases?per_page=10`), gh(`repos/${repo}/readme`, true)]);
    const sys = await system();
    const a = GH.analyse({ repo: about.full_name || repo, about, latest, releases: Array.isArray(releases) ? releases : [], readme: readme || '', sys });
    const id = crypto.randomBytes(8).toString('hex'); sweepOld();
    sessions.set(id, { at: Date.now(), way: 'github', github: a, readme: String(readme || '').slice(0, 60000), repo: a.repo, sys });
    return { session: id, ...a, sys, read: [`GET ${GH_API}/repos/${repo}`, `GET ${GH_API}/repos/${repo}/releases/latest`, `GET ${GH_API}/repos/${repo}/releases?per_page=10`, `GET ${GH_API}/repos/${repo}/readme`],
      recipe: a.kind === 'release' ? GH.recipe(a) : null };
  }
  // the plug-in as it stands before the install: its install steps; the rest is filled in after it, from the program
  function preInstall(x, body) {
    const a = x.github; const use = ['release', 'pip', 'docker'].includes(body.use) ? body.use : 'release';
    let auto; try { auto = GH.recipe(a, { use, picked: body.asset }); } catch (e) { throw err(e.message, 400); }
    const name = a.repo.split('/').pop();
    x.id = x.id || freeId(name);
    return { use, m: { id: x.id, name, kind: 'process', formats: ['gguf'], command: ['{exe}', '--model', '{model}', '--port', '{port}'], install: { auto, url: `https://github.com/${a.repo}` } } };
  }
  const updates = () => { const u = (ctx.features() || []).find(f => f.name === 'updates'); if (!u || !u.recipePlan) throw err('Installing is not available in this RoundHouse.', 501); return u; };
  async function githubPlan(body) {
    const x = sessionOf(body.session); if (!x.github) throw err('Read a GitHub project first.', 409);
    const { use, m } = preInstall(x, body);
    const p = await updates().recipePlan(m);
    x.plan = { use, asset: body.asset || x.github.picked, dir: p.dir };
    return { use, dir: p.dir, steps: p.steps.map(st => ({ say: st.say, command: st.cmd })), notes: p.notes, after: use === 'docker' ? 'After the image is downloaded, RoundHouse cannot yet work out by itself how to start an engine in Docker: the install steps go into a plug-in only for programs it can try.' : 'After the install, RoundHouse reads the program\'s help and you try it, as for a program on this computer.' };
  }
  async function githubInstall(body) {
    const x = sessionOf(body.session); if (!x.github) throw err('Read a GitHub project first.', 409);
    if (body.confirm !== true) throw err('Look at the steps, then press Install.', 409, { confirm: true });
    const { use, m } = preInstall(x, body);
    const u = updates(); const p = await u.recipePlan(m);
    x.install = { auto: m.install.auto, url: m.install.url, summary: `RoundHouse installs it from ${x.github.repo}'s ${use === 'release' ? 'GitHub release' : use === 'pip' ? 'Python package' : 'Docker image'}.`, repo: x.github.repo, dir: p.dir, use, engine: m.id };
    return { job: u.runRecipe(m, p), dir: p.dir };
  }
  function filesIn(dir, depth = 4, out = []) {
    if (depth < 0 || out.length > 4000) return out;
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of ents) { const f = path.join(dir, e.name); if (e.isDirectory()) { if (!/^(lib|include|site-packages|__pycache__|node_modules|share|licenses?)$/i.test(e.name)) filesIn(f, depth - 1, out); } else out.push(f); }
    return out;
  }
  function githubInstalled(p) {
    const x = sessionOf(p[3]); if (!x.install) throw err('Nothing was installed from this project here yet.', 409);
    const j = updates().job(x.install.engine);
    const done = j && j.endedAt && j.step === 'done';
    const programs = done ? GH.programs(filesIn(x.install.dir), x.github.repo, ctx.platform.OS).slice(0, 12).map(c => ({ exe: c.file, score: c.score })) : [];
    return { job: j, dir: x.install.dir, programs, use: x.install.use };
  }
  function githubProgram(body) {
    const x = sessionOf(body.session); if (!x.install) throw err('Install it first.', 409);
    const exe = path.resolve(String(body.exe || ''));
    if (!exe.toLowerCase().startsWith(path.resolve(x.install.dir).toLowerCase() + path.sep.toLowerCase())) throw err('Choose a program from the folder the install made.');
    const rel = path.relative(x.install.dir, exe).split(path.sep).join('/');
    const plan = programPlan({ exe, way: 'github' });
    const s2 = sessions.get(plan.session);
    s2.install = { ...x.install, auto: { ...x.install.auto, exe: `{dir}/${rel}` }, exe }; s2.id = x.install.engine; s2.readme = x.readme;
    return plan;
  }
  const routesGithub = {
    'POST github/read': githubRead,
    'POST github/plan': githubPlan,
    'POST github/install': githubInstall,
    'POST github/program': githubProgram,
  };

  // ---- the optional helper: a chat model on this computer proposes a candidate for an open question ----
  //   GET  /api/addengine/helper            on or off, the model it would ask, the download offered when there is none
  //   POST /api/addengine/helper/settings   { on }
  //   POST /api/addengine/helper/propose    { session, question, start }   one proposal (start: true lets it start the model)
  // The model is chosen the way "Explain what went wrong" chooses (lib/features/explain.js): one running now, the more
  // capable first, else one that last ran fine and fits now, started only when the person says so and stopped after.
  // The question goes to RoundHouse's own /v1 address under the model's name, with the answer settings off.
  const helperOn = () => !(ctx.config.addengine && ctx.config.addengine.helper === false);
  async function helperChoice() {
    const ex = (ctx.features() || []).find(f => f.name === 'explain');
    if (!ex || !ex.choose) return { best: null, running: [], start: [] };
    try { return await ex.choose(); } catch { return { best: null, running: [], start: [] }; }
  }
  const candName = c => (c ? { kind: c.kind, modelName: c.modelName, engineName: c.engineName, instance: c.instance || null, engine: c.engine, model: c.model, params: c.params ? c.params.b : null } : null);
  async function helperView() {
    const ch = await helperChoice();
    const llama = ctx.manifestOf('llama-cpp');
    return { on: helperOn(), ask: candName(ch.best), download: ch.best ? null : { ...HE.DOWNLOAD, size: `${Math.round(HE.DOWNLOAD.bytes / 1e6)} MB`, engineName: llama ? llama.name : 'llama.cpp' },
      note: 'It proposes; it never decides. Its answer is offered as a choice, and the try shows the command before anything runs.' };
  }
  const THINK = /^(llama-cpp|ik-llama-cpp|vllm[\w-]*|sglang[\w-]*)$/;
  async function propose(body) {
    if (!helperOn()) throw err('The helper is off. Answer the question in the form, or turn the helper on under Settings.', 409);
    const x = sessionOf(body.session); if (!x.analysis) throw err('Read the program first.', 409);
    const id = String(body.question || '');
    if (!HE.ASK[id]) throw err('That question cannot be given to the helper.');
    const text = HE.excerpt(id, x.helpText || '', x.readme || '');
    if (!text.trim()) throw err('Its help text says nothing about that, so there is nothing to give the helper.', 400);
    const ch = await helperChoice(); const pick = ch.best;
    if (!pick) throw err('There is no chat model on this computer to ask. Start one, or download the one offered.', 409, { download: true });
    let inst = null, started = false;
    if (pick.kind === 'running') inst = ctx.runner.get(pick.instance);
    else {
      if (body.start !== true) throw err(`RoundHouse would have to start ${pick.modelName} on ${pick.engineName} to ask it. Press "Start it and ask" to let it.`, 409, { start: candName(pick) });
      try { inst = await ctx.startModel({ engine: pick.engine, model: pick.model, values: {}, extra: '', by: 'add-engine', pinned: false }); started = true; }
      catch (e) { throw err(`${pick.modelName} could not be started: ${e.message}`, 503); }
      if (!(await ctx.waitReady(inst.id, 600000))) { await ctx.stopModel(inst.id, { by: 'roundhouse', why: 'add-engine-helper' }).catch(() => {}); throw err(`${pick.modelName} did not become ready.`, 503); }
      inst = ctx.runner.get(inst.id);
    }
    if (!inst || inst.status !== 'ready') throw err(`${pick.modelName} is no longer running. Ask again.`, 409);
    const m = ctx.manifestOf(inst.engine); const off = m && m.answers && m.answers.thinking && m.answers.thinking.off;
    const req = { model: inst.alias, messages: HE.messages(id, text), max_tokens: 200, temperature: 0, stream: false,
      ...(off && typeof off === 'object' ? JSON.parse(JSON.stringify(off)) : THINK.test(inst.engine) ? { chat_template_kwargs: { enable_thinking: false } } : {}) };
    let r;
    try { r = await call(`http://127.0.0.1:${ctx.PORT}`, 'POST', '/v1/chat/completions', req, 180000, { 'X-RoundHouse-Defaults': 'off' }); }
    finally { if (started) await ctx.stopModel(inst.id, { by: 'roundhouse', why: 'add-engine-helper' }).catch(() => {}); }
    if (r.status !== 200) throw err(`${inst.modelName} answered ${r.status || 'nothing'}${r.json && r.json.error ? `: ${String(r.json.error.message || r.json.error).slice(0, 200)}` : r.error ? `: ${r.error}` : ''}.`, 502);
    const said = r.json && r.json.choices && r.json.choices[0] ? String((r.json.choices[0].message && r.json.choices[0].message.content) || r.json.choices[0].text || '') : '';
    const out = HE.read(id, said, text);
    x.proposals = { ...(x.proposals || {}), [id]: out.candidates };
    return { question: id, model: { modelName: inst.modelName, engineName: inst.engineName, started }, ...out, gave: text.length,
      say: out.candidates.length ? `${inst.modelName} proposes ${out.candidates.map(c => (c === '{positional}' ? 'the model on its own' : c)).join(', ')}. It is only a proposal: Try it proves it or not, and shows the command first.` : `${inst.modelName} proposed nothing RoundHouse could use${out.discarded.length ? ` (it said ${out.discarded.join(', ')}, which ${out.discarded.length === 1 ? 'is' : 'are'} not in the help text)` : ''}.` };
  }
  const routesHelper = {
    'GET helper': helperView,
    'POST helper/settings': body => { ctx.config.addengine = { ...(ctx.config.addengine || {}), helper: body.on !== false }; ctx.saveConfig(); return helperView(); },
    'POST helper/propose': propose,
  };

  // ---- an engine added here: a copy to share, and Remove ----
  //   POST /api/addengine/share   { engine, folder }   the cleaned plug-in; with a folder, written there as <id>.json
  //   POST /api/addengine/remove  { engine, copy, confirm }   without confirm: what would go; with it, the plug-in file
  //                                                          (and with copy: true, the copy RoundHouse installed for it)
  const ownFile = id => path.join(ctx.engines.USER_DIR, `${id}.json`);
  const runtimeDir = () => { try { const u = (ctx.features() || []).find(f => f.name === 'updates'); return u && u.runtimeDir ? u.runtimeDir() : null; } catch { return null; } };
  function share(body) {
    const id = String(body.engine || '');
    if (!/^[a-z0-9-]+$/.test(id) || !fs.existsSync(ownFile(id))) throw err('Only an engine in your own engines folder can be shared from here.', 404);
    const raw = JSON.parse(fs.readFileSync(ownFile(id), 'utf8'));
    let m; try { m = SH.clean(raw, { home: os.homedir(), user: os.userInfo().username, runtime: runtimeDir() }); } catch (e) { throw err(e.message, 400); }
    const text = `${JSON.stringify(m, null, 2)}\n`;
    if (!body.folder) return { file: `${id}.json`, text };
    const dir = path.resolve(ctx.platform.expand(String(body.folder).trim().replace(/^"(.*)"$/, '$1')));
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw err('That folder does not exist.');
    const to = path.join(dir, `${id}.json`);
    if (path.resolve(to).toLowerCase() === path.resolve(ownFile(id)).toLowerCase()) throw err('Choose another folder than RoundHouse\'s own engines folder.');
    if (fs.existsSync(to) && body.replace !== true) throw err(`${to} exists already.`, 409, { confirm: true });
    fs.writeFileSync(to, text);
    return { file: to, text };
  }
  function folderSize(dir) { let n = 0; const stack = [dir]; let files = 0; while (stack.length && files < 50000) { const d = stack.pop(); let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; } for (const e of es) { const f = path.join(d, e.name); if (e.isDirectory() && !e.isSymbolicLink()) stack.push(f); else if (e.isFile()) { files++; try { n += fs.statSync(f).size; } catch { /* gone */ } } } } return n; }
  const recycle = target => new Promise((resolve, reject) => {
    if (process.platform !== 'win32') { try { fs.rmSync(target, { recursive: true, force: true }); return resolve(); } catch (e) { return reject(e); } }
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:SB_TARGET,'OnlyErrorDialogs','SendToRecycleBin')"],
      { windowsHide: true, timeout: 600000, env: { ...process.env, SB_TARGET: target } }, e => (e || fs.existsSync(target) ? reject(new Error('It could not be moved to the Recycle Bin.')) : resolve()));
  });
  async function remove(body) {
    const id = String(body.engine || ''); const a = added[id];
    if (!a || !fs.existsSync(ownFile(id))) throw err('That engine was not added here.', 404);
    const rt = runtimeDir();
    const copy = a.dir && rt && path.resolve(a.dir).toLowerCase().startsWith(path.resolve(rt).toLowerCase() + path.sep) && fs.existsSync(a.dir) ? a.dir : null;
    const busy = ctx.runner.list().filter(i => i.engine === id && (i.status === 'ready' || i.status === 'starting'));
    const plan = { file: ownFile(id), copy, copySize: copy ? folderSize(copy) : null, running: busy.map(i => i.modelName),
      say: `This puts ${id}.json aside in your engines folder (as ${id}.json.removed).${copy ? ` It can also move the copy RoundHouse installed for it, ${copy}, to the ${process.platform === 'win32' ? 'Recycle Bin' : 'bin'}.` : ''} No model is touched.` };
    if (body.confirm !== true) return plan;
    if (busy.length) throw err(`Stop ${busy.map(i => i.modelName).join(' and ')} first.`, 409);
    if (body.copy === true && copy) await recycle(copy);
    ctx.engines.remove(id);
    if (ctx.config.engines) delete ctx.config.engines[id];
    ctx.saveConfig();
    delete added[id]; saveAdded();
    try { ctx.rescan(); } catch { /* read again later */ }
    return { removed: id, copy: body.copy === true && copy ? copy : null };
  }
  const routesShare = { 'POST share': share, 'POST remove': remove };

  const routes = {
    'GET ': async () => ({ added: mine().map(id => ({ id, ...added[id] })) }),
    'GET found': async () => ({ found: await found() }),
    'POST server/read': serverRead,
    'POST server/try': serverTry,
    'POST server/save': serverSave,
    ...routesProgram,
    ...routesGithub,
    ...routesHelper,
    ...routesShare,
  };

  return {
    status: () => ({ added: mine(), trying: [...jobs.values()].filter(j => !j.done).map(j => j.id) }),
    quit: async () => { for (const j of jobs.values()) if (!j.done) j.cancel = true; },
    async api({ p, M, body, res }) {
      if (p[0] !== 'addengine') return false;
      const key = `${M} ${p.slice(1).join('/')}`;
      const fn = p[1] === 'job' ? (() => jobRoute(M, p)) : p[1] === 'github' && p[2] === 'install' && p[3] && M === 'GET' ? (() => githubInstalled(p)) : routes[key];
      try {
        if (!fn) throw err('Not found.', 404);
        ctx.send(res, 200, await fn(body || {}, p));
      } catch (e) { if (!res.headersSent) ctx.send(res, e.status || 500, { error: e.message, ...(e.confirm ? { confirm: true, host: e.host } : {}), ...(e.known ? { known: e.known } : {}), ...(e.open ? { open: e.open } : {}), ...(e.start ? { start: e.start } : {}), ...(e.download ? { download: true } : {}) }); }
      return true;
    },
    // for the tests and other features
    _internal: { call, listening },
  };
};
