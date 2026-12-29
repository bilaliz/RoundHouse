// Starts, watches and stops engine processes. Each one writes straight to its own log file, so a model keeps
// running (and can be picked up again) if RoundHouse itself is restarted. Only processes started here are stopped.
'use strict';
const { maskArgs, maskText } = require('./secrets');
// environment variable names that hold secrets (tokens, keys, passwords): kept from engines unless they are sign-ins
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIALS?|AUTH)$/i;
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn, execFile } = require('child_process');
const { fill, exeVars, modelVars, programOf, cwdFor, run, toWsl, glob, DATA } = require('./engines');
const services = require('./services');
const envpolicy = require('./envpolicy');
const platform = require('./platform');
const accounts = require('./accounts');
const roles = require('./roles');
const installcheck = require('./installcheck');

const LOGS = path.join(DATA, 'logs');
const STATE = path.join(DATA, 'instances.json');
const RUNS = path.join(DATA, 'runs');                      // per-start scratch folders (spec section 18)
const HOST = '127.0.0.1';
const instances = new Map();
let seq = 0;
// What happens to each instance, for the run history (lib/features/perf.js): 'start', 'ready', 'stopping' and 'end'.
// A listener's mistake never reaches the engine it is told about.
const events = new (require('events'))();
const tell = (what, inst) => { try { events.emit(what, inst); } catch (e) { console.error(`Run history (${what}): ${e.message}`); } };

const HINTS = [
  [/Failed to find C compiler|gcc: (command )?not found|No C compiler/i, platform.WIN
    ? 'The engine needs a C compiler and there is none. Inside WSL, run: sudo apt install -y build-essential'
    : platform.MAC ? "The engine needs a C compiler. It is part of Apple's Command Line Tools: run xcode-select --install in Terminal, finish the window it opens, then start the model again."
    : 'The engine needs a C compiler and none was found on the PATH. Install one (on Ubuntu: sudo apt install -y build-essential), then start RoundHouse again.'],
  [/Module path leaves model directory/i, 'This model is stored as links to files elsewhere, which this engine refuses. A copy stored as plain files will work.'],
  [/out of memory|CUDA error: out of memory|failed to allocate|unable to allocate|bad_alloc|not enough (memory|vram)|insufficient/i, 'The GPU or system ran out of memory. Stop another model, or lower the context length or the number of GPU layers.'],
  [/address already in use|only one usage of each socket|bind.*failed|couldn'?t bind/i, 'Another program is already using this port.'],
  [/failed to load model|error loading model|unable to load model|invalid magic|unknown model architecture/i, 'The engine could not read this model file. It may be a format or version this engine does not support.'],
  [/unrecognized arguments?|unknown (option|argument)|invalid (option|argument)|error: argument/i, 'The engine did not accept one of the options. Check the settings you changed.'],
  [/no such file|cannot find|not found|does not exist/i, 'A file the engine needs was not found.'],
  [/gated repo|GatedRepoError|access to model .* is restricted|401 Client Error|Invalid (user )?token|RepositoryNotFoundError/i, 'Hugging Face refused to hand over a file. The model may need you to accept its terms on its Hugging Face page, and a sign-in: add your token on the Accounts page, then start it again.'],
  [/api.?key|unauthori[sz]ed/i, 'The engine wants an API key.'],
];
// Said first, before the general hints: messages that look like something else.
const FIRST_HINTS = [
  // Basalt (and programs like it) on Windows: the server it runs ended with a negative code, so errno says nothing
  [/cannot run .*: No error/i, 'The engine\'s server process was ended from outside: its console window was closed, it got Ctrl+C, or another program ended it.'],
];
// Windows exit codes that say why a program ended without printing anything (NTSTATUS values, as Node reports them).
const EXIT_CODES = {
  0xC0000135: 'A DLL the program needs is missing (Windows code 0xC0000135). Install the runtime the engine needs (often the Microsoft Visual C++ Redistributable or the CUDA runtime), or install the engine again.',
  0xC0000139: 'A DLL the program needs is the wrong version (Windows code 0xC0000139). Another program\'s copy of that DLL may be found first on the PATH.',
  0xC000007B: 'The program or one of its DLLs is built for a different kind of Windows (Windows code 0xC000007B). Install the 64-bit build.',
  0xC0000142: 'A DLL the program needs could not start (Windows code 0xC0000142).',
  0xC000001D: 'The program uses processor instructions this CPU does not have (Windows code 0xC000001D). Use a build made for older processors.',
  0xC0000005: 'The program crashed (Windows code 0xC0000005, an access violation).',
  0xC0000409: 'The program stopped itself after an internal error (Windows code 0xC0000409).',
  0xC00000FD: 'The program crashed with a stack overflow (Windows code 0xC00000FD).',
  0xC000013A: 'It was closed from outside: its console was closed or it got Ctrl+C (Windows code 0xC000013A).',
  0xC0000017: 'Windows had no memory left for it (Windows code 0xC0000017). Close other programs or make the page file larger.',
  0xC000012D: 'Windows had no memory left for it: the page file is full (Windows code 0xC000012D). Close other programs or make the page file larger.',
  0xC000009A: 'Windows had no memory left for it (Windows code 0xC000009A).',
};
function hintFor(text) {
  const [re, say] = FIRST_HINTS.find(([r]) => r.test(text)) || HINTS.find(([r]) => r.test(text)) || [];
  return typeof say === 'function' ? say(String(text).match(re)) : say || null;
}
const exitWhy = code => (code == null ? null : EXIT_CODES[code >>> 0] || (!platform.WIN && code === 137 ? platform.MAC ? 'macOS ended it: often because memory ran out, or because the program is not signed as Apple silicon asks.' : 'It was killed, often by Linux when memory runs out.' : !platform.WIN && code === 139 ? 'The program crashed (segmentation fault).' : null));
// The lines of a log that say what went wrong: the last few that read like an error, else the last few lines at all.
// RoundHouse's own lines (the command, files it wrote, the exit code) are left out.
const ERRORISH = /\b(error|exception|traceback|failed|failure|fatal|panic|abort(ed)?|cannot|can't|could not|unable|not found|no such|denied|invalid|refused|unsupported|out of memory|killed)\b|Error:/i;
function lastLines(text, n = 3) {
  const lines = String(text || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n|\r/).map(l => l.trim())
    .filter(l => l && !/^> |^Wrote |^\[roundhouse\]|^--- .*'s own log/.test(l));
  const bad = lines.filter(l => ERRORISH.test(l) && !/^(\S+\s+)?(W|WARN|WARNING)\b|\bwarning\b/i.test(l));
  const pick = (bad.length ? bad : lines).slice(-n);
  return [...new Set(pick)].map(l => (l.length > 300 ? `${l.slice(0, 297)}…` : l)).join('\n') || null;
}
// "[roundhouse] exit code: N", written at the end of the log by the Windows helper when the engine ends
function exitMark(log) { const m = tail(log, 400).match(/\[roundhouse\] exit code: (\d+)\s*$/); return m ? +m[1] : undefined; }

const persist = () => {
  const live = [...instances.values()].filter(i => i.status === 'starting' || i.status === 'ready')
    .map(({ status, id, kind, engine, engineName, model, modelName, alias, port, pid, created, mark, viaHelper, known, job, args, exe, startedAt, log, readyPath, readyMatch, servedAs, ownEnv, failMatch, launcher, detached, startTimeout, logPatterns, logSizes, ownLog, stopCommand, stopTimeout, base, upstream, serviceModel, serviceId, attached, readyAt, runDir, engineExe, stopWhy, asked, reported, readback, request, changes, values, extra, previous, liveWhat, preset, adapter, driver, driverModel }) =>
      ({ status, id, kind, engine, engineName, model, modelName, alias, port, pid, created, mark, viaHelper, known, job, args, exe, startedAt, log, readyPath, readyMatch, servedAs, ownEnv, failMatch, launcher, detached, startTimeout, logPatterns, logSizes, ownLog, stopCommand, stopTimeout, base, upstream, serviceModel, serviceId, attached, readyAt, runDir, engineExe, stopWhy, asked, reported, readback, request, changes, values, extra, previous, liveWhat, preset, adapter, driver, driverModel }));
  // written beside it and then put in its place, so a power cut never leaves half a list and models nobody knows of
  const text = JSON.stringify(live, null, 1), part = `${STATE}.${process.pid}.new`;
  try { fs.writeFileSync(part, text); fs.renameSync(part, STATE); }
  catch { try { fs.rmSync(part, { force: true }); } catch { /* left behind */ } try { fs.writeFileSync(STATE, text); } catch { /* best effort */ } }
};

// Whether anything accepts a connection on a port of this computer. A test bind alone does not tell: on Windows a
// program listening on 0.0.0.0 or [::] leaves 127.0.0.1 free to bind.
function answers(port) {
  return new Promise(resolve => {
    const s = net.connect({ host: HOST, port }); const done = v => { s.destroy(); resolve(v); };
    s.once('connect', () => done(true)); s.once('error', () => done(false)); s.setTimeout(1500, () => done(false));
  });
}
const canBind = p => new Promise(resolve => { const s = net.createServer(); s.once('error', () => resolve(false)); s.once('listening', () => s.close(() => resolve(true))); s.listen(p, HOST); });
// A port an instance used rests for a while after it ended: a process of the old engine may still be on its way out
// and answer the new engine's readiness check.
const cooling = new Map();
const PORT_REST_MS = 20000;
// A port is free to bind until the engine binds it, which can take seconds. Meanwhile it is held for that start: here
// (two starts at once in this RoundHouse), and in a claim file every RoundHouse on this computer reads (another
// RoundHouse, or a test's, starting an engine at the same moment). A claim goes once the engine is ready or has ended;
// one left by a RoundHouse that was ended outright counts only while its process runs, and never past 10 minutes.
const held = new Set();
const ports = require('./port');
const CLAIMS = process.env.ROUNDHOUSE_PORT_CLAIMS || path.join(require('os').tmpdir(), 'roundhouse-ports');   // a test may keep its own
const PORTS_FROM = +process.env.ROUNDHOUSE_ENGINE_PORTS || 7801;   // tests start their engines elsewhere
function claim(p) {
  const f = path.join(CLAIMS, String(p));
  for (let k = 0; k < 2; k++) {
    try { fs.mkdirSync(CLAIMS, { recursive: true }); fs.writeFileSync(f, String(process.pid), { flag: 'wx' }); return true; }
    catch (e) {
      if (e.code !== 'EEXIST') return true;                // no claim can be written here: the checks above still hold
      let owner = 0, age = 0; try { owner = +fs.readFileSync(f, 'utf8'); age = Date.now() - fs.statSync(f).mtimeMs; } catch { continue; }
      if (owner === process.pid || (owner && alive(owner) && age < 600000)) return false;
      if (!owner && age < 5000) return false;                // being written at this moment
      try { fs.rmSync(f, { force: true }); } catch { return false; }      // a claim left behind: taken over
    }
  }
  return false;
}
function unclaim(p) {
  if (!p || !held.delete(p)) return;
  const f = path.join(CLAIMS, String(p));
  try { if (+fs.readFileSync(f, 'utf8') === process.pid) fs.rmSync(f, { force: true }); } catch { /* gone already */ }
}
async function freePort(from = PORTS_FROM) {
  const used = () => new Set([...instances.values()].filter(i => i.status !== 'stopped' && i.status !== 'failed').map(i => i.port));
  for (let p = from; p <= from + 200; p++) {
    if (held.has(p) || used().has(p) || (cooling.get(p) || 0) > Date.now()) continue;
    // claimed first and looked at second: looked at first, another RoundHouse's engine could take the port and let its
    // claim go in between, and both would be on the same port
    if (!claim(p)) continue;
    held.add(p); let free = false;
    try { free = await canBind(p) && !(await answers(p)); } finally { if (!free) unclaim(p); }
    if (free) return p;
  }
  throw new Error('No free port found.');
}

// 200 means ready; with "match" (a plug-in's ready.match) the answer's text must also fit, for engines that say 200 while still loading.
// Without a match, an answer that says in the usual words that it is still loading ("loaded": false, "status": "loading") is not ready.
const LOADING = /"(loaded|ready|model_loaded|is_loaded)"\s*:\s*false|"status"\s*:\s*"(loading|starting|initializing|initialising|warming[ _]?up)"/i;
function ping(port, p, match) {
  return new Promise(resolve => {
    const req = http.get({ host: HOST, port, path: p, timeout: 2500 }, res => {
      if (res.statusCode !== 200) { res.resume(); return resolve(false); }
      let body = ''; res.setEncoding('utf8'); res.on('data', d => { if (body.length < 65536) body += d; });
      res.on('end', () => { if (!match) return resolve(!LOADING.test(body)); try { resolve(new RegExp(match).test(body)); } catch { resolve(true); } }); res.on('error', () => resolve(false));
    });
    req.on('error', () => resolve(false)); req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

// Whether the program answering on an instance's port is the one RoundHouse started, not one that was there before
// (an engine still on its way out, or another program). Windows (through the helper) and macOS (lsof); engines reached through WSL
// or a container are answered by a relay that is not theirs, so they are not checked. True when it cannot be told.
const RELAYED = /^(wsl|docker|podman|nerdctl)(\.exe)?$/i;
async function answeredByOurs(inst) {
  if (!(platform.WIN || platform.MAC) || RELAYED.test(path.basename(String(inst.exe || '')))) return true;
  const pids = await platform.listeners(inst.port).catch(() => null);
  if (!pids || !pids.length) return true;
  const table = await platform.procs().catch(() => null); if (!table) return true;
  const older = pids.map(p => table.get(p)).filter(p => p && p.created && p.created < inst.startedAt - 2000);
  if (older.length < pids.length) return true;
  if (!inst.foreignNoted) {
    inst.foreignNoted = true;
    try { fs.appendFileSync(inst.log, `\n[roundhouse] Port ${inst.port} is answered by ${older.map(p => `${p.name} (process ${p.pid})`).join(', ')}, which was running before this start. Waiting for the engine itself to answer.\n`); } catch { /* log gone */ }
  }
  return false;
}

const sizeOf = f => { try { return fs.statSync(f).size; } catch { return 0; } };
// The engine's own log for this run: the first of its log files to grow after the start. Only what was written since then is shown.
function ownLog(inst) {
  if (inst.ownLog || !inst.logSizes) return inst.ownLog || null;
  let pick = null;
  for (const pattern of inst.logPatterns || []) for (const f of glob(pattern)) {
    let st; try { st = fs.statSync(f); } catch { continue; }
    const base = inst.logSizes[f] || 0;
    if (st.size > base && st.mtimeMs >= inst.startedAt - 2000 && (!pick || st.mtimeMs > pick.mtime)) pick = { file: f, base, mtime: st.mtimeMs };
  }
  if (pick) { inst.ownLog = { file: pick.file, base: pick.base }; persist(); }
  return inst.ownLog || null;
}
function readFrom(file, start, cap = 400000) {
  try {
    const size = fs.statSync(file).size; let at = Math.max(0, Math.min(start, size)); if (size - at > cap) at = size - cap;
    const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(size - at); fs.readSync(fd, b, 0, b.length, at); fs.closeSync(fd);
    return { text: b.toString('utf8'), next: size };
  } catch { return { text: '', next: start }; }
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

// a log without what RoundHouse wrote at its top: the command it ran (one line, or many for an inline script) and
// the files it wrote, so their words are never taken for the engine's own
const withoutHeader = text => String(text).replace(/^> [\s\S]*?\r?\n\r?\n(?:Wrote [^\n]*:\r?\n[\s\S]*?\r?\n\r?\n)*/, '');

function tail(file, bytes = 6000) {
  try { const st = fs.statSync(file); const fd = fs.openSync(file, 'r'); const n = Math.min(bytes, st.size); const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, st.size - n); fs.closeSync(fd); return b.toString('utf8'); }
  catch { return ''; }
}

// the first model id the engine lists at /v1/models (for "servedAs": "auto"), or null
function servedName(port) {
  return new Promise(resolve => {
    const req = http.get({ host: HOST, port, path: '/v1/models', timeout: 5000 }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', d => { if (body.length < 262144) body += d; });
      res.on('end', () => { try { const j = JSON.parse(body); const first = (j.data || j.models || [])[0]; resolve((first && (first.id || first.name)) || null); } catch { resolve(null); } });
      res.on('error', () => resolve(null));
    });
    req.on('error', () => resolve(null)); req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}
function watch(inst) {
  // the plug-in's own readiness address when it gives one; the two usual ones only when it does not, because some
  // engines answer those before the model is loaded
  const paths = inst.readyPath ? [inst.readyPath] : ['/health', '/v1/models'];
  let misses = 0, gone = 0;
  const tick = async () => {
    if (inst.status !== 'starting' && inst.status !== 'ready') return;
    if (inst.pid && !alive(inst.pid)) {
      if (inst.viaHelper) {
        // started through the Windows helper: there is no exit event here, the helper writes the exit code into the log
        const code = exitMark(inst.log);
        if (code === undefined && ++gone < 3) { inst.timer = setTimeout(tick, 700); return; }
        inst.exitCode = code ?? null;
        // a launcher ("detached" plug-ins) that did its job: the server runs on, and its answers say how it is
        if (inst.launcher && code === 0 && !inst.stopping) { inst.detached = true; inst.pid = null; persist(); }
        else return ended(inst, inst.exitCode);
      } else if (!inst.launcher) return ended(inst, inst.exitCode ?? null);   // a launcher's exit event says what happened
    }
    let ok = false;
    for (const p of paths) { if (await ping(inst.port, p, inst.readyMatch)) { ok = true; break; } if (inst.status === 'ready') break; }
    // an answer from a program that was on this port before the start (an engine on its way out) does not count
    if (ok && inst.status === 'starting' && !(await answeredByOurs(inst))) ok = false;
    // some engines keep their outer process alive after the part that loads the model has died: the log says so
    if (!ok && inst.status === 'starting' && inst.failMatch && ++inst.failTicks % 3 === 0) {
      let dead = false; try { dead = new RegExp(inst.failMatch).test(tail(inst.log, 20000)); } catch { /* a bad pattern never fails a start */ }
      if (dead) { if (inst.pid) platform.killTree(inst.pid, 5000, winKill(inst)).catch(() => {}); return ended(inst, inst.exitCode ?? 1); }
    }
    // the processes below the engine, noted now and then, so one whose parent has ended is still found at the stop
    if (platform.WIN && inst.pid && (Date.now() - (inst.knownAt || 0) > 30000 || (ok && inst.status === 'starting'))) { inst.knownAt = Date.now(); remember(inst).catch(() => {}); }
    if (ok && inst.status === 'starting') {
      if (inst.servedAs === 'auto') inst.servedAs = await servedName(inst.port);   // the engine names the model itself: ask it
      inst.status = 'ready'; inst.readyAt = Date.now(); persist(); unclaim(inst.port); tell('ready', inst);
      readBack(inst);
    }
    if (inst.launcher) {
      if (ok) misses = 0;
      else if (inst.status === 'ready' && ++misses >= 4) return ended(inst, null);                    // about 20 seconds with no answer
      else if (inst.status === 'starting' && inst.detached && Date.now() - inst.startedAt > (inst.startTimeout || 900) * 1000) return ended(inst, null);
    }
    inst.timer = setTimeout(tick, inst.status === 'ready' ? 5000 : 1000);
  };
  inst.timer = setTimeout(tick, 600);
}

// what killTree needs on Windows to find everything an instance started
const winKill = inst => ({ since: inst.created || inst.startedAt, known: inst.known, job: inst.job });

async function remember(inst) {
  const table = await platform.procs(); if (!table || !inst.pid) return;
  const known = new Map(inst.known || []);
  for (const p of platform.descendants(inst.pid, table, inst.created || inst.startedAt)) { const x = table.get(p); if (x && p !== inst.pid) known.set(p, x.created || 0); }
  for (const [p, c] of known) { const x = table.get(p); if (!x || (c && x.created && Math.abs(x.created - c) > 2000)) known.delete(p); }
  inst.known = [...known];
}

function ended(inst, code) {
  if (inst.status === 'stopped' || inst.status === 'failed') return;
  clearTimeout(inst.timer);
  inst.endedAt = Date.now(); inst.exitCode = code;
  if (inst.port) { cooling.set(inst.port, Date.now() + PORT_REST_MS); unclaim(inst.port); }
  if (inst.stopping) inst.status = 'stopped';
  else {
    inst.status = 'failed';
    // helpers the engine started (vLLM's engine core, a launcher's server) can outlive it and keep GPU memory and the
    // port: they go too. On Windows they are found by their parent id, which still names the ended engine.
    // (a server a launcher left is not ended here: it may only be too busy to answer; Stop ends it)
    if (inst.pid) platform.killTree(inst.pid, 5000, winKill(inst)).catch(() => {});
    explain(inst, code);
  }
  removeRunDir(inst.runDir);
  persist(); tell('end', inst);
}
// Why an instance stopped, in plain words (reason), and the engine's own last words about it (detail).
function explain(inst, code) {
  const own = ownLog(inst);
  const mine = withoutHeader(tail(inst.log, 20000)), theirs = own ? readFrom(own.file, Math.max(own.base, sizeOf(own.file) - 20000)).text : '';
  const text = `${mine}\n${theirs}`;
  // the hints are looked for in the lines that read like an error, so a word in the engine's ordinary start-up talk
  // (KoboldCpp mentions API keys) does not decide the reason
  const errorLines = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n|\r/).filter(l => ERRORISH.test(l) && !/^> |^\[roundhouse\]/.test(l.trim())).join('\n');
  // a package or library that is not there: the engine's install is incomplete, and Repair can put it back (spec
  // section 38). Running out of memory is said first, since a failed allocation can end in an import error too.
  const gone = /out of memory|bad_alloc/i.test(errorLines) ? null : installcheck.missingIn(errorLines, code);
  inst.incomplete = !!gone; if (gone) installcheck.forget(inst.engine);
  const hint = gone ? `${inst.engineName || 'The engine'}'s install is incomplete: ${gone.say}. Press Repair to put back what is missing, then start again.${gone.kind === 'package' ? ' If it stops the same way after that, this model needs a package the engine does not install by itself.' : ''}` : hintFor(errorLines);
  const silent = !lastLines(mine) && !lastLines(theirs);
  inst.detail = lastLines(theirs && !lastLines(mine) ? theirs : text);
  const when = inst.readyAt ? 'The engine stopped on its own.' : 'The engine stopped before the model was ready.';
  let why = hint || exitWhy(code);
  if (!why && silent) why = `${when} It printed nothing${code != null ? ` and ended with code ${code}` : ''}.`;
  if (platform.WIN && (inst.args || []).some(a => /^[A-Za-z]:[\\/]/.test(a) && a.length > 259)) why = `${why ? `${why} ` : `${when} `}A path it was given is longer than 260 characters, which many Windows programs cannot open: move the model to a shorter folder.`;
  inst.reason = `${inst.whileAway ? 'It stopped while RoundHouse was not running. ' : ''}${why || (inst.detail ? `${when} Its last words are below; the log has the rest.` : `${when} The log has the details.`)}`;
}
// The scratch folder goes with the instance. A container may still let go of it for a moment, hence the retries.
function removeRunDir(dir) {
  if (!dir || path.dirname(path.resolve(dir)) !== path.resolve(RUNS)) return;
  fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }, () => {});
}

// "prepare": files written before the start (spec section 18). Each path must lie inside {run_dir}. Content is a text
// template, or JSON written as JSON, where "{options}" stands for the options marked "place": "file".
function prepareFiles(manifest, vars, values = {}, options = []) {
  const files = manifest.prepare && Array.isArray(manifest.prepare.files) ? manifest.prepare.files : [];
  const fileOpts = services.optionObject(Object.fromEntries(Object.entries(values || {}).filter(([f]) => (options.find(o => o.flag === f) || {}).place === 'file')), options);
  const root = path.resolve(vars.run_dir);
  return files.filter(f => f && typeof f.path === 'string').map(f => {
    const file = path.resolve(fill(f.path, vars));
    if (!file.startsWith(root + path.sep)) throw new Error(`The plug-in wants to write ${file}, which is outside its run folder.`);
    const c = f.content;
    const text = typeof c === 'string' ? fill(c, vars) : `${JSON.stringify(services.fillBody(c ?? {}, vars, fileOpts), null, 2)}\n`;
    return { file, text };
  });
}

// Every template value for one start (spec section 3). config: the settings file the engine's own setup wrote for this
// model (spec section 23); without one, {config} and {config_dir} stay as written, so a preview shows what is missing.
const startVars = (exe, model, port, alias, id, config, manifest) => { const run_dir = path.join(RUNS, String(id));
  return { ...exeVars(exe, manifest), ...modelVars(model), data_dir: DATA, port: String(port), host: HOST, alias, id, run_dir, run_dir_wsl: toWsl(run_dir), ...(config ? { config, config_dir: path.dirname(config) } : {}) }; };
// the first of {config}, {config_dir} and {engine_dir} still in a command, or null
const unfilled = parts => { for (const a of parts) { const m = /\{(config|config_dir|engine_dir)\}/.exec(String(a)); if (m) return m[1]; } return null; };
// the names startVars can fill, for the plug-in checks (a "logFiles" placeholder outside these is never filled)
const START_VARS = ['exe', 'exe_dir', 'home', 'model', 'model_dir', 'model_name', 'model_file', 'model_base', 'mount_dir', 'model_rel', 'model_wsl', 'model_dir_wsl', 'model_repo', 'port', 'host', 'alias', 'id', 'run_dir', 'run_dir_wsl', 'data_dir', 'config', 'config_dir', 'engine_dir'];

// Values that name a role ("@context": 32768, spec section 28) as this engine's own flags.
const expandRoles = (manifest, options, values) => (Object.keys(values || {}).some(k => k.startsWith('@')) ? roles.expand(roles.resolve(manifest, options || []), values) : (values || {}));

// Spec section 28, read-back: once an instance is ready, what the engine says it uses ("readback" in the plug-in, or
// "service.readback" from the service's own list of loaded models), kept as inst.reported = { context: 65536, … }.
// Asked once, with a short time limit; it never holds up or fails the start. A failure is one line in the log.
const READBACK_MS = +process.env.ROUNDHOUSE_READBACK_MS || 4000;     // shorter in the tests
const READBACK_MAX = 1 << 20;                                          // an answer longer than 1 MB is not read on
// One request to the instance's own port on this computer, ended by READBACK_MS in all (not only while nothing arrives)
// and by READBACK_MAX bytes. A GET unless opts say otherwise: { method, body (JSON, sent as such), ms } (a change made
// while the engine runs, spec section 29). Never an Origin: the engine is asked by RoundHouse, not by a page. Gives
// { status, json } or { error }.
function askOwnPort(port, p, opts = {}) {
  const ms = opts.ms || READBACK_MS; const payload = opts.body !== undefined ? Buffer.from(JSON.stringify(opts.body)) : null;
  return new Promise(resolve => {
    let done = false; const end = r => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const headers = { accept: 'application/json', ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}) };
    const req = http.request({ host: HOST, port, path: p, method: opts.method || 'GET', headers }, res => {
      const chunks = []; let size = 0;
      res.on('data', c => { size += c.length; if (size > READBACK_MAX) { req.destroy(); end({ error: `its answer to ${p} was larger than 1 MB` }); } else chunks.push(c); });
      res.on('end', () => { let json; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not JSON */ } end({ status: res.statusCode, json }); });
      res.on('error', e => end({ error: e.message }));
    });
    const timer = setTimeout(() => { req.destroy(); end({ error: `no answer within ${ms / 1000} seconds` }); }, ms);
    req.on('error', e => end({ error: e.message }));
    req.end(payload || undefined);
  });
}
async function readBack(inst) {
  const spec = inst.readback; if (!spec || inst.reported) return;
  try {
    let json;
    if (spec.from === 'loaded') {
      if (!inst.manifest) return;
      let timer;
      const all = await Promise.race([services.list(inst.manifest, inst.exe, inst.base, 'loaded'), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`no answer within ${READBACK_MS / 1000} seconds`)), READBACK_MS); })]).finally(() => clearTimeout(timer));
      const e = (all || []).find(x => x.id === inst.serviceModel);
      if (!e) throw new Error(`${inst.engineName} does not list ${inst.serviceModel} as loaded`);
      json = e.entry;
    } else {
      const [, p] = String(spec.http).split(/\s+/);
      if (!/^\/[^\s]*$/.test(p || '') || !inst.port) return;
      const r = await askOwnPort(inst.port, p);
      if (r.error) throw new Error(r.error);
      if (r.status !== 200 || r.json === undefined) throw new Error(r.status !== 200 ? `${p} answered ${r.status}` : `${p} did not answer in JSON`);
      json = r.json;
    }
    const reported = {};
    // a service's bytes in graphics memory and of the whole model (section 28.1): 0 in graphics memory is an answer
    if (spec.from === 'loaded' && spec.memory) {
      const gpu = services.get(json, spec.memory.gpu), total = services.get(json, spec.memory.total);
      if (typeof gpu === 'number' && typeof total === 'number' && Number.isFinite(gpu) && Number.isFinite(total) && total > 0 && gpu >= 0) reported.memory = { gpu: Math.min(gpu, total), total };
    }
    for (const [role, dotted] of Object.entries(spec)) {
      if (role === 'http' || role === 'from' || role === 'memory') continue;
      // a number the engine has not settled yet (0 while it loads) says nothing
      const v = services.get(json, dotted); if (typeof v === 'number' && Number.isFinite(v) && v > 0) reported[role] = v;
    }
    if (!Object.keys(reported).length) throw new Error('its answer did not have the values named');
    if (inst.status !== 'ready') return;
    inst.reported = reported; persist(); tell('reported', inst);
  } catch (e) {
    try { fs.appendFileSync(inst.log, `\n[roundhouse] Could not read back what ${inst.engineName} uses: ${e.message}.\n`); } catch { /* log gone */ }
  }
}

// values: { "--flag": true | "off" | "text" } as chosen in the UI; options: the engine's option list (for order, --no- forms
// and "place": "before"). Options marked "before" go where the command has the item "{options:before}".
function buildArgs(manifest, exe, model, port, alias, values = {}, extra = '', options = [], id = 'preview', config = null) {
  values = expandRoles(manifest, options, values);
  const vars = startVars(exe, model, port, alias, id, config, manifest);
  const byFlag = new Map(options.map(o => [o.flag, o]));
  const before = [], after = [];
  const words = [...String(extra || '').matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
  // a flag the extra arguments give themselves ("-c 4096" beside a context length of 32768) is passed once, as typed there
  const typed = o => [o.flag, ...(o.aliases || []), ...(o.negate ? [o.negate] : [])].some(n => /^-/.test(n) && words.some(w => w === n || w.startsWith(`${n}=`)));
  for (const [flag, v] of Object.entries(values || {})) {
    if (v === '' || v == null || v === false) continue;
    const o = byFlag.get(flag); if (o && (o.place === 'file' || o.place === 'env')) continue;   // written into a prepared file (section 18), or passed as a variable (section 36)
    if (typed(o || { flag })) continue;
    const out = o && o.place === 'before' ? before : after;
    if (v === true) out.push(flag);
    else if (v === 'off' && o && o.negate) out.push(o.negate);
    else if (v === 'on' && o && o.type === 'bool') out.push(flag);
    else if (o && / /.test(o.value || '') && !o.choices) out.push(flag, ...String(v).trim().split(/\s+/));   // "START END" takes two words
    else out.push(flag, String(v));
  }
  const args = [];
  let placed = false;
  for (const c of manifest.command) { if (c === '{options:before}') { args.push(...before); placed = true; } else args.push(fill(c, vars)); }
  if (!placed) args.push(...before);
  const program = args.shift();
  args.push(...after);
  args.push(...words);
  const cwd = cwdFor(manifest, exe, vars);
  const env = Object.fromEntries(Object.entries(manifest.env && typeof manifest.env === 'object' ? manifest.env : {}).map(([k, v]) => [k, fill(v, vars)]));
  const chosen = {};
  for (const o of options) if (o.place === 'env' && values && values[o.flag] != null && values[o.flag] !== '') { const v = values[o.flag]; chosen[o.flag] = v === true || v === 'on' ? 'true' : v === false || v === 'off' ? 'false' : String(v); }
  Object.assign(env, chosen);
  const stopCommand = manifest.stop && Array.isArray(manifest.stop.command) && manifest.stop.command.length ? manifest.stop.command.map(c => fill(c, vars)) : null;
  const servedAs = typeof manifest.servedAs === 'string' && manifest.servedAs ? (manifest.servedAs === 'auto' ? 'auto' : fill(manifest.servedAs, vars)) : null;
  return { program: programOf(program), args, cwd, env, servedAs, chosen, stopCommand, stopTimeout: (manifest.stop && +manifest.stop.timeoutSec) || 30, vars };
}

function uniqueAlias(model) {
  const taken = new Set([...instances.values()].filter(i => i.status === 'starting' || i.status === 'ready').map(i => i.alias));
  let alias = model.name.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'model';
  for (let n = 2; taken.has(alias); n++) alias = `${alias.replace(/-\d+$/, '')}-${n}`;
  return alias;
}
const newId = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;

// setup: { config, note } from lib/modelsetup.js for an engine set up per model: the file it starts with, and the line
// the log says about it
async function start(o) {
  o = { ...o, values: expandRoles(o.manifest, o.options, o.values) };
  const port = await freePort();
  // the port stays held until the engine is ready or ends (watch, ended); a start that fails before that lets it go
  try { return await startOn(port, o); } catch (e) { unclaim(port); throw e; }
}
async function startOn(port, { manifest, exe, model, values, extra, options, setup = null, asked = null }) {
  const alias = uniqueAlias(model);
  const id = newId();
  const { program, args, cwd, env: ownEnv, servedAs, chosen, stopCommand, stopTimeout, vars } = buildArgs(manifest, exe, model, port, alias, values, extra, options, id, setup && setup.config);
  // the settings file and the engine's own folder must be known by now: a command with {config} or {engine_dir} still in
  // it would start the engine on a path that does not exist
  const open = unfilled([program, ...args, manifest.cwd ? fill(manifest.cwd, vars) : '']);
  if (open) throw new Error(open === 'engine_dir'
    ? `${manifest.name}'s own folder was not found from ${path.dirname(exe)}, so RoundHouse cannot start it. Choose ${manifest.name}'s program inside its own folder on the Engines page.`
    : `${manifest.name} starts a model with the settings file its own setup wrote for it, and RoundHouse has none for ${model.name}, so it was not started.`);
  const prepared = prepareFiles(manifest, vars, values, options);
  // a copy of a program whose interface RoundHouse speaks ("driver", spec section 35): what that needs for this start
  const driver = manifest.driver ? services.driverOf(manifest) : null;
  const own = driver && driver.prepare ? await driver.prepare({ manifest, exe, model, vars, args }) : null;
  if (own) { prepared.push(...own.files); args.push(...own.args); }
  const runDir = prepared.length || (manifest.prepare && manifest.prepare.dir) ? vars.run_dir : null;
  if (runDir) {
    fs.mkdirSync(runDir, { recursive: true });
    try { for (const p of prepared) { fs.mkdirSync(path.dirname(p.file), { recursive: true }); fs.writeFileSync(p.file, p.text); } }
    catch (e) { removeRunDir(runDir); throw new Error(`The files the engine needs could not be written: ${e.message}`); }
  }
  fs.mkdirSync(LOGS, { recursive: true });
  const log = path.join(LOGS, `${id}-${manifest.id}.log`);
  // (a value that looks like a key, token or password is written as "(hidden)": lib/secrets.js)
  fs.writeFileSync(log, `> ${maskArgs([program, ...args]).map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}\n\n${prepared.map(p => `Wrote ${p.file}:\n${p.text.trimEnd()}\n\n`).join('')}${Object.keys(chosen).length ? `[roundhouse] Settings passed as variables: ${Object.entries(chosen).map(([k, v]) => `${k}=${v}`).join(' ')}\n` : ''}${setup && setup.note ? `[roundhouse] ${setup.note}\n` : ''}${((own && own.notes) || []).map(n => `[roundhouse] ${n}\n`).join('')}${((setup && setup.warnings) || []).map(w => `[roundhouse] Warning: ${w}\n`).join('')}`);
  // the patterns are filled with this start's values ({config_dir}, {exe_dir}), so they are kept filled for a restart
  const logPatterns = (manifest.logFiles || []).map(p => fill(p, vars)); const logSizes = {};
  for (const pattern of logPatterns) for (const f of glob(pattern)) logSizes[f] = sizeOf(f);
  // sign-ins from the Accounts page reach the engine as environment variables (never as arguments, so never in the log),
  // and only the ones the user allowed for this engine
  const signIns = accounts.env(manifest.id);
  // From RoundHouse's own environment, only what is on the list in lib/envpolicy.js, what the plug-in asks for by name
  // and what the user added in the settings. A secret, a proxy or PYTHONPATH in the shell that started it stays there.
  const inherited = Object.fromEntries(Object.entries(envpolicy.engineEnv(manifest)).filter(([k]) => !SECRET_NAME.test(k)));
  // Python writes its output in blocks when it goes to a file, so the last lines before a crash would be lost
  // and in this computer's code page, where a character outside it (a path, a progress mark) stops it with an error
  const env = { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', ...inherited, ...signIns };
  // A batch file (.bat, .cmd) is run by cmd.exe, which acts on & | < > ^ % ! even inside quotes. A model file named
  // "q4&calc&.gguf" would then run calc. Such names are refused for engines started through a batch file.
  // A shell as the program (cmd, PowerShell) runs whatever text it is given. Shipped plug-ins never need one; the user's
  // own may, and then get the same check as a batch file.
  const shell = /^(cmd|powershell|pwsh)(\.exe)?$/i.test(path.basename(program));
  if (shell && manifest.source !== 'yours') { removeRunDir(runDir); throw new Error(`${manifest.name} would be started through ${path.basename(program)}, which shipped plug-ins may not do.`); }
  if (platform.WIN && (platform.isBatch(program) || shell)) {
    const bad = platform.batchProblem(program, args);
    if (bad !== null) { removeRunDir(runDir); throw new Error(`${manifest.name} is started through a batch file, which cannot be given "${bad}" safely: it contains one of & | < > ^ % !. Rename the file or folder without those characters.`); }
  }
  // a name ending in "+" (such as "PATH+") is put in front of the value this computer already has, not in place of it
  for (const [k, v] of Object.entries(ownEnv)) {
    if (!k.endsWith('+')) { env[k] = v; continue; }
    const name = k.slice(0, -1); const have = Object.keys(env).find(x => x.toLowerCase() === name.toLowerCase()) || name;
    env[have] = [path.normalize(v), env[have]].filter(Boolean).join(path.delimiter);
  }
  require('./media').addTo(env, manifest, program);           // FFmpeg, for a plug-in that says it needs it (spec section 39)
  const passed = Object.keys(signIns);
  const viaDocker = /^docker(\.exe)?$/i.test(path.basename(program));
  if (passed.length && /^wsl(\.exe)?$/i.test(path.basename(program))) env.WSLENV = [env.WSLENV, ...passed.map(n => `${n}/u`)].filter(Boolean).join(':');
  if (passed.length && viaDocker && args.includes('run')) args.splice(args.indexOf('run') + 1, 0, ...passed.flatMap(n => ['-e', n]));   // "-e NAME" copies the value from this environment
  // engineExe: the engine's own program, which says which copy of it runs (exe is what is started, maybe wsl or a .bat)
  const inst = { id, kind: 'process', engine: manifest.id, engineName: manifest.name, model: model.id, modelName: model.name, alias, port, pid: null, exe: program, args, engineExe: exe,
    startedAt: Date.now(), status: 'starting', log, readyPath: manifest.ready && manifest.ready.path, readyMatch: (manifest.ready && manifest.ready.match) || null,
    servedAs, ownEnv, failMatch: (manifest.ready && manifest.ready.failMatch) || null, failTicks: 0, launcher: !!manifest.detached, startTimeout: (manifest.ready && +manifest.ready.timeoutSec) || null, format: model.format, logPatterns, logSizes, stopCommand, stopTimeout, runDir,
    values: values || {}, extra: extra || '', ...(asked && Object.keys(asked).length ? { asked } : {}), ...(manifest.readback ? { readback: manifest.readback } : {}), ...(manifest.adapter ? { adapter: manifest.adapter } : {}), ...(own ? own.inst : {}) };
  // Windows: through the helper, which gives the engine a console of its own without a window. The programs an engine
  // starts in turn (Basalt's Python, PyInstaller's inner process, wsl.exe's Linux side) then write into the log instead
  // of a console window of their own, and nothing ties the engine to RoundHouse's console or job.
  let started = null;
  const job = platform.WIN ? `Local\\RoundHouse-${id}` : null;
  try { started = await platform.startEngine({ program, args, cwd, env, log, job }); }
  catch (e) { removeRunDir(runDir); throw new Error(`The engine could not be started: ${e.message}`); }
  if (started) Object.assign(inst, { pid: started.pid, created: started.created, viaHelper: true, job });
  else {
    // without the helper (Linux, or Windows without it): the log is the engine's output. wsl.exe passes no output back
    // (and the Linux program loses its stdout) when it is started without a console, so on Windows it stays attached
    // to RoundHouse's own console. Everything else is detached.
    const fd = fs.openSync(log, 'a');
    const viaWsl = platform.WIN && /^wsl(\.exe)?$/i.test(path.basename(program));
    const child = spawn(program, args, { cwd, env, stdio: ['ignore', fd, fd], windowsHide: true, detached: !viaWsl });
    fs.closeSync(fd);
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', e => { removeRunDir(runDir); reject(new Error(`The engine could not be started: ${e.message}`)); }); });
    inst.pid = child.pid;
    // when it began, so that a restarted RoundHouse knows it again whatever it calls itself by then. (Read in one go
    // on these systems, so its end cannot be missed before the line below listens for it.)
    if (!platform.WIN) { const p = ((await platform.procs()) || new Map()).get(child.pid); if (p) Object.assign(inst, { created: p.created, mark: p.mark }); }
    child.unref();
    child.on('exit', code => {
      inst.exitCode = code;
      if (inst.launcher && code === 0 && !inst.stopping) { inst.detached = true; inst.pid = null; persist(); return; }   // the launcher did its job; the server runs on
      ended(inst, code);
    });
  }
  instances.set(id, inst); persist(); tell('start', inst); watch(inst);
  return inst;
}

// After a stop: wait (up to 15 seconds) until nothing answers on the port any more, so the next start there cannot be
// answered by the old engine. Says so in the log when something still does.
async function portReleased(inst) {
  if (!inst.port) return;
  for (const until = Date.now() + 15000; Date.now() < until;) { if (!(await answers(inst.port))) return; await new Promise(r => setTimeout(r, 300)); }
  try { fs.appendFileSync(inst.log, `\n[roundhouse] Something still answers on port ${inst.port} after the stop. RoundHouse will not use that port for a while.\n`); } catch { /* log gone */ }
}

// why: who stopped it and for what ({ by: 'user' } or { by: 'roundhouse', why: 'quit' | 'make-room' | 'idle' | …}, see
// docs/FEATURES.md). It is written down before anything is stopped, so RoundHouse's own stop is never taken for a crash,
// even when RoundHouse itself is ended halfway through.
function stop(id, why) {
  const inst = instances.get(id);
  if (!inst) throw new Error('That model is no longer in the list.');
  if (inst.status !== 'starting' && inst.status !== 'ready') return Promise.resolve(inst);
  if (!inst.stopWhy) { inst.stopWhy = why && why.by ? { by: String(why.by), ...(why.why ? { why: String(why.why) } : {}) } : { by: 'roundhouse', why: 'other' }; persist(); tell('stopping', inst); }
  if (inst.kind === 'service') return stopService(inst);
  inst.stopping = true;
  return new Promise(resolve => {
    const done = async left => {
      if (Array.isArray(left) && left.length) { try { fs.appendFileSync(inst.log, `\n[roundhouse] Processes ${left.join(', ')} did not end when asked.\n`); } catch { /* log gone */ } }
      await portReleased(inst).catch(() => {});
      ended(inst, inst.exitCode ?? exitMark(inst.log) ?? null); resolve(inst);
    };
    // The process tree: on Windows the children first, then the engine, and the call returns once they are gone; on
    // Linux the engine leads its own process group (it is started detached), so the group and every child is asked to
    // stop, and made to after 15 seconds.
    const kill = () => {
      // a detached server: the plug-in's stop command was the job; what it left in the engine's job object goes too
      if (!inst.pid) return platform.killJob(inst.job).then(left => done(), () => done());
      platform.killTree(inst.pid, platform.WIN ? 5000 : 15000, winKill(inst)).then(done, done);
    };
    if (!inst.stopCommand) return kill();
    // the plug-in's own stop first (a container outlives docker.exe), then the process tree as usual
    const [prog, ...args] = inst.stopCommand;
    try { fs.appendFileSync(inst.log, `\n> ${inst.stopCommand.join(' ')}\n`); } catch { /* log gone */ }
    const stopEnv = Object.fromEntries(Object.entries(inst.ownEnv || {}).filter(([k]) => !k.endsWith('+')));
    run(programOf(prog), args, path.dirname(inst.exe || '.'), Math.max(1, inst.stopTimeout || 30) * 1000, Object.keys(stopEnv).length ? stopEnv : undefined)
      .then(r => { try { fs.appendFileSync(inst.log, `${r.text.trim()}\n`); } catch { /* log gone */ } }).finally(kill);
  });
}

// ---- service engines: the service loads the model; the instance is the loaded model ----
function svcLog(inst, text) { try { fs.appendFileSync(inst.log, `${text}\n`); } catch { /* log gone */ } }
// a command's output for the log: no terminal colour codes or spinner frames, the last part only
const short = s => { const t = String(s || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r|\n/).map(l => l.trim()).filter(Boolean); return t.slice(-3).join('\n').slice(-600); };

// The service's own record of a model ({service_entry…}, spec section 16), read again so it is current. Null when the
// load action does not use it; throws when the service no longer lists the model.
async function serviceEntry(manifest, exe, base, serviceId) {
  if (!services.usesEntry(manifest.service.load)) return null;
  const all = await services.list(manifest, exe, base, 'models');
  const e = (all || []).find(x => x.id === serviceId);
  if (!e) throw new Error(`${manifest.name} no longer lists ${serviceId} among its models.`);
  return e.entry;
}

// The words shown for "Show command": what the load will do.
async function serviceCommand(manifest, exe, base, model, serviceId, values, options) {
  values = expandRoles(manifest, options, values);
  const alias = model.name.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'model';
  const vars = { ...startVars(exe, model, '', alias, 'preview', null, manifest), service_model: serviceId };
  vars.loaded_id = fill(manifest.service.loadedId || '{service_model}', vars);
  if (base) { try { const e = await serviceEntry(manifest, exe, base, serviceId); if (e != null) vars.service_entry = e; } catch { /* shown unfilled */ } }
  return services.describe(manifest.service.load, base, exe, vars, values, options);
}

async function startService({ manifest, exe, model, serviceId, values, options, settings, asked = null }) {
  values = expandRoles(manifest, options, values);
  const S = manifest.service;
  const already = [...instances.values()].find(i => i.kind === 'service' && i.engine === manifest.id && i.serviceId === serviceId && (i.status === 'starting' || i.status === 'ready'));
  if (already && !S.loadedId) throw new Error(`${model.name} is already loaded in ${manifest.name}.`);
  const id = newId(); const alias = uniqueAlias(model);
  fs.mkdirSync(LOGS, { recursive: true });
  const log = path.join(LOGS, `${id}-${manifest.id}.log`);
  fs.writeFileSync(log, `${manifest.name} loads ${model.name} (${serviceId}).\n`);
  const vars = { ...startVars(exe, model, '', alias, id, null, manifest), service_model: serviceId };
  vars.loaded_id = fill(S.loadedId || '{service_model}', vars);
  const inst = { id, kind: 'service', engine: manifest.id, engineName: manifest.name, model: model.id, modelName: model.name, alias, port: null, pid: null,
    exe, args: [], startedAt: Date.now(), status: 'starting', log, format: model.format, serviceId, serviceModel: vars.loaded_id, base: null, upstream: null, values: values || {}, extra: '',
    ...(asked && Object.keys(asked).length ? { asked } : {}), ...(S.readback ? { readback: S.readback } : {}) };
  // the fields the gateway adds to every request passed to it: the plug-in's "request", with this load's own value of
  // each option the service also wants in every request (Ollama's keep_alive), so a request does not undo the load
  const own = services.requestFields(values, options);
  if (Object.keys(own).length) inst.request = { ...(S.request && typeof S.request === 'object' ? S.request : {}), ...own };
  inst.manifest = manifest; inst.settings = settings;
  instances.set(id, inst); persist(); tell('start', inst);
  (async () => {
    try {
      const a = await services.ensureUp(manifest, exe, settings, t => svcLog(inst, t));
      setBase(inst, a.url);
      vars.port = inst.port;
      // Already in memory because another app loaded it: use it as it is. Loading it again would change its settings
      // (or, in LM Studio, load a second copy), and Stop must then leave it to the app that loaded it.
      // (a service with a driver, spec section 30, keeps no list of what another app loaded: nothing is attached there)
      const driver = services.driverOf(manifest);
      const before = S.loaded && !driver ? await services.list(manifest, exe, inst.base, 'loaded').catch(() => null) : null;
      const theirs = before && before.find(e => e.model === serviceId && ![...instances.values()].some(i => i !== inst && i.kind === 'service' && i.engine === manifest.id && i.serviceModel === e.id && (i.status === 'starting' || i.status === 'ready')));
      if (theirs) {
        Object.assign(inst, { attached: true, serviceModel: theirs.id });
        // nothing is sent, so nothing was asked: what the service reports is shown as that app's choice, never as a
        // mismatch with the start sheet
        delete inst.asked; delete inst.request;
        svcLog(inst, `${manifest.name} already has it loaded (as "${theirs.id}"), so RoundHouse uses it as it is, with the settings it was loaded with. Nothing from the start sheet was sent. Stop leaves it loaded.`);
      } else if (driver) {
        svcLog(inst, `> ${driver.describe('load', inst.base, serviceId).join(' ')}`);
        const r = await driver.load({ base: inst.base, serviceId, inst });
        svcLog(inst, r.text || '(no output)');
      } else {
        const entry = await serviceEntry(manifest, exe, inst.base, serviceId);
        if (entry != null) vars.service_entry = entry;
        svcLog(inst, `> ${maskText(services.describe(S.load, inst.base, exe, vars, values, options).join(' '))}`);
        const r = await services.act(S.load, { base: inst.base, exe, vars, values, options });
        svcLog(inst, short(r.text) || '(no output)');
        if (!r.ok) throw new Error(`${manifest.name} said: ${r.message}`);
      }
      if (inst.stopping) { if (!inst.attached) await unload(inst).catch(() => {}); return; }        // Stop was pressed while it loaded
      if (S.loaded) {
        // "waitSec" (spec section 7): a service whose load returns before the model is in memory (Magnitude) is asked
        // once a second until it lists the model, reports the load as failed ("failed"), or the time runs out
        const wait = +S.load.waitSec || 0; const since = Date.now();
        const old = before && before.failed && before.failed.find(f => f.id === inst.serviceModel);
        for (;;) {
          const now = await services.list(manifest, exe, inst.base, 'loaded').catch(() => null);
          if (inst.stopping) { await unload(inst).catch(() => {}); return; }                             // Stop was pressed while it loaded
          if (now && now.some(e => e.id === inst.serviceModel)) break;
          const bad = now && now.failed && now.failed.find(f => f.id === inst.serviceModel);
          // a failure the service still shows from before this load counts only after 15 seconds
          if (bad && !(old && old.reason === bad.reason && Date.now() - since < 15000)) throw new Error(bad.reason ? `${manifest.name} could not load ${model.name}: ${bad.reason}` : `${manifest.name} reported the load of ${model.name} as failed.`);
          if (!wait) { if (now) throw new Error(`${manifest.name} finished loading, but does not list ${inst.serviceModel} as loaded.`); break; }
          if (Date.now() - since >= wait * 1000) throw new Error(`${manifest.name} did not finish loading ${model.name} within ${wait % 60 ? `${wait} seconds` : `${wait / 60} minute${wait === 60 ? '' : 's'}`}.`);
          await new Promise(res => setTimeout(res, 1000));
        }
      }
      inst.status = 'ready'; inst.readyAt = Date.now(); svcLog(inst, driver ? `Ready. Apps reach it at RoundHouse's own address as "${inst.alias}"; ${manifest.name} is at ${inst.base}.` : `Loaded. Answers as "${inst.serviceModel}" at ${inst.base}${S.openai || '/v1'}`);
      persist(); tell('ready', inst); watchService(inst); readBack(inst);
    } catch (e) {
      if (inst.stopping) return;
      inst.status = 'failed'; inst.endedAt = Date.now();
      const hint = /ECONNRESET|ECONNREFUSED|socket hang up|stopped answering/i.test(e.message) && inst.base
        ? `${manifest.name} closed or restarted while it was loading the model. Open it again, then start the model again.`
        : /not found|no such model|unknown model/i.test(e.message) && inst.base
        ? `${manifest.name} at ${inst.base} does not have it. It may be set to use a different models folder.`
        : hintFor(e.message);
      inst.reason = hint ? `${e.message.replace(/\.?$/, '.')} ${hint}` : e.message;
      svcLog(inst, `Failed: ${e.message}`); persist(); tell('end', inst);
    }
  })();
  return inst;
}
function setBase(inst, url) {
  inst.base = url; const u = new URL(url);
  inst.port = +u.port || 80; inst.upstream = { host: u.hostname, port: inst.port, prefix: u.pathname.replace(/\/+$/, '') };
}

// While loaded: the service is asked every few seconds whether the model is still in memory. A service may drop a model
// from its list for a while when it reloads it (Ollama does, for a minute or more), so only a long absence counts.
function watchService(inst) {
  const m = inst.manifest; if (!m) return;
  let since = 0;
  const tick = async () => {
    if (inst.status !== 'ready') return;
    let now = null; try { now = await services.list(m, inst.exe, inst.base, 'loaded'); } catch { now = null; }
    if (inst.status !== 'ready') return;
    const there = now && now.some(e => e.id === inst.serviceModel);
    since = there ? 0 : since || Date.now();
    if (since && Date.now() - since > (now ? 150000 : 30000)) {
      inst.status = 'stopped'; inst.endedAt = Date.now();
      inst.reason = now ? `${inst.engineName} unloaded it.` : `${inst.engineName} stopped answering.`;
      svcLog(inst, inst.reason); persist(); tell('end', inst); return;
    }
    inst.timer = setTimeout(tick, 5000);
  };
  if (m.service.loaded || services.driverOf(m)) inst.timer = setTimeout(tick, 5000);
}

async function unload(inst) {
  const m = inst.manifest;
  if (!m || !inst.base) return { ok: true };
  const driver = services.driverOf(m);
  if (driver) { const r = await driver.unload(inst); svcLog(inst, r.text || 'Stopped.'); return r; }
  const vars = { service_model: inst.serviceId, loaded_id: inst.serviceModel, alias: inst.alias, id: inst.id, port: String(inst.port) };
  svcLog(inst, `> ${maskText(services.describe(m.service.unload, inst.base, inst.exe, vars, {}, []).join(' '))}`);
  const r = await services.act(m.service.unload, { base: inst.base, exe: inst.exe, vars });
  svcLog(inst, r.ok ? 'Unloaded.' : `Unload failed: ${r.message}`);
  if (!r.ok) throw new Error(`${inst.engineName} did not unload it: ${r.message}`);
  return r;
}
async function stopService(inst) {
  const wasReady = inst.status === 'ready';
  inst.stopping = true; clearTimeout(inst.timer);
  if (inst.attached) {                                     // another app loaded it: it stays loaded for that app
    svcLog(inst, `Left loaded in ${inst.engineName}: another app loaded it before RoundHouse used it.`);
    inst.status = 'stopped'; inst.endedAt = Date.now(); inst.reason = `Still loaded in ${inst.engineName}, which had it loaded for another app. Unload it there if nothing needs it.`; persist(); tell('end', inst);
    return inst;
  }
  try { await unload(inst); }
  catch (e) {
    if (wasReady) {
      // the service may have dropped the model already (to make room for another): then there is nothing left to stop
      const now = inst.manifest ? await services.list(inst.manifest, inst.exe, inst.base, 'loaded').catch(() => null) : null;
      const gone = now && !now.some(x => x.id === inst.serviceModel);
      if (!gone) { inst.stopping = false; delete inst.stopWhy; persist(); watchService(inst); throw e; }
      svcLog(inst, `${inst.engineName} had already unloaded it.`);
    }                                                                                    // still loading: the loader unloads it when done
  }
  inst.status = 'stopped'; inst.endedAt = Date.now(); persist(); tell('end', inst);
  return inst;
}

const stopAll = why => Promise.all([...instances.values()].filter(i => i.status === 'starting' || i.status === 'ready').map(i => stop(i.id, why)));
const dismiss = id => { const i = instances.get(id); if (i && (i.status === 'stopped' || i.status === 'failed')) instances.delete(id); };

// After a restart: take back the models that are still running.
// manifestOf(id) gives the engine's plug-in, for models a service holds.
// A model that was still loading is taken back as loading; one that does not answer at this moment (busy, or reloading)
// is taken back as loading too, and shows as ready again once it answers. One whose process has ended is listed as
// stopped, with what its log says, so the reason is not lost with it.
async function adopt(manifestOf = () => null) {
  let saved = []; try { saved = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { /* nothing saved */ }
  const table = saved.some(s => s.kind !== 'service' && s.pid) ? await platform.procs().catch(() => null) : null;
  for (const s of saved) {
    if (s.kind === 'service') {                             // still loaded in the service?
      const m = manifestOf(s.engine); if (!m || !s.base || s.status !== 'ready') continue;
      const now = await services.list(m, s.exe, s.base, 'loaded').catch(() => null);
      if (!now || !now.some(e => e.id === s.serviceModel)) continue;
      const inst = { ...s, status: 'ready', adopted: true, manifest: m };
      instances.set(inst.id, inst); watchService(inst); continue;
    }
    // the process id may have been given to another program since: its start must still match. The name says little: many
    // programs change their own (vLLM, Node), so it counts only for an engine whose start was not written down (by an
    // earlier version) and that did not begin about when the model was started
    let gone = !s.detached && !alive(s.pid);
    const p = !gone && s.pid && table ? table.get(s.pid) : null;
    const nameOf = n => String(n || '').toLowerCase().replace(/\.exe$/, '').slice(0, 15);     // Linux keeps 15 characters of the name
    if (p && s.mark && p.mark) gone = p.mark !== s.mark;
    else if (p && s.created && p.created) gone = Math.abs(p.created - s.created) > 2000;
    else if (p && !s.created && !(p.created && Math.abs(p.created - s.startedAt) < 60000) && s.exe && p.name && nameOf(path.basename(s.exe)) !== nameOf(p.name)) gone = true;
    if (gone) {
      // a stop RoundHouse had begun before it was ended itself still counts as that stop, not as a crash
      const inst = { ...s, status: 'starting', adopted: true, whileAway: true, stopping: !!s.stopWhy };
      instances.set(inst.id, inst);
      ended(inst, exitMark(s.log) ?? null);
      continue;
    }
    const up = s.readyPath ? await ping(s.port, s.readyPath, s.readyMatch) : (await ping(s.port, '/health') || await ping(s.port, '/v1/models'));
    // a server a launcher left running has no process here; the misses rule in watch() ends it if it stays silent
    const inst = { ...s, status: up || s.detached ? 'ready' : 'starting', readyAt: up || s.detached ? (s.readyAt || s.startedAt) : null, adopted: true, failTicks: 0 };
    if (!up && s.status === 'ready') svcLog(inst, '\n[roundhouse] RoundHouse restarted. The engine is still running but did not answer yet, so it shows as loading until it does.');
    instances.set(inst.id, inst); watch(inst);
  }
  persist();
  // run folders left by models that are not running any more
  const keep = new Set([...instances.values()].map(i => i.runDir && path.basename(i.runDir)).filter(Boolean));
  let left = []; try { left = fs.readdirSync(RUNS); } catch { /* none */ }
  for (const d of left) if (!keep.has(d)) removeRunDir(path.join(RUNS, d));
}

// The cursor is "position in RoundHouse's log,position in the engine's own log"; callers pass back what they were given.
function logs(id, from = '') {
  const inst = instances.get(id); if (!inst) return { text: '', next: '0,0' };
  const [a, b] = String(from || '').split(',').map(n => +n || 0);
  const main = readFrom(inst.log, a);
  const own = ownLog(inst);
  if (!own) return { text: main.text, next: `${main.next},0` };
  const extra = readFrom(own.file, Math.max(b, own.base));
  const header = b ? '' : `\n--- ${inst.engineName}'s own log: ${own.file} ---\n`;
  return { text: main.text + (extra.text ? header + extra.text : ''), next: `${main.next},${extra.text || b ? extra.next : 0}` };
}

const list = () => [...instances.values()].sort((a, b) => b.startedAt - a.startedAt)
  .map(({ timer, logSizes, logPatterns, manifest, settings, ...i }) => ({ ...i, kind: i.kind || 'process',
    // a service with a driver (spec section 30) is reached through RoundHouse's own address only
    endpoint: i.driver ? `http://${HOST}:${ports.now()}/v1` : i.kind === 'service' ? (manifest && manifest.service.driver ? `http://${HOST}:${ports.now()}/v1` : i.base ? `${i.base}${(manifest && manifest.service.openai) || '/v1'}` : null) : `http://${HOST}:${i.adapter ? ports.now() : i.port}/v1` }));   // an adapter's engine has no /v1 of its own (spec section 36)
const get = id => instances.get(id);

module.exports = { freePort, start, startService, serviceCommand, prepareFiles, stop, stopAll, dismiss, adopt, logs, list, get, buildArgs, HOST, withoutHeader, START_VARS, events, exitWhy, readBack, askOwnPort, persist };
