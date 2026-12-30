// The ComfyUI a person installed themselves: where it is, and how to start it as its own app would (engine spec section 30).
//   find()   every copy on this computer: [{ id, name, dir, python, args, from }], the most certain first
//              Comfy Desktop   its own list of installations (installations.json), with the model folders and start options it keeps
//              comfy-cli       the workspace its settings name
//              a folder        portable or from Git: "main.py" beside "comfy", with the Python it came with or an environment in it
//              the one the person pointed to
//   start(), stop()   only the server of such a copy, on 127.0.0.1, and only one RoundHouse started is ever stopped
// Nothing in the person's ComfyUI is changed: its files are read, and its server is run with its own Python.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const { spawn } = require('child_process');
const crypto = require('crypto');
const platform = require('../platform');

const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const json = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
const names = d => { try { return fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } };

// Where to look. ROUNDHOUSE_COMFY_FIND names a folder that stands for this computer (tests, so that they never find a real one).
function places() {
  const only = process.env.ROUNDHOUSE_COMFY_FIND;
  if (only) return { config: [path.join(only, 'config')], cli: [path.join(only, 'cli')], near: [path.join(only, 'home')], drives: [] };
  const home = os.homedir(), E = process.env;
  const near = [home, path.join(home, 'Desktop'), path.join(home, 'Documents'), path.join(home, 'Downloads')];
  if (platform.WIN) {
    const drives = []; for (let c = 67; c <= 90; c++) { const d = `${String.fromCharCode(c)}:\\`; if (isDir(d)) drives.push(d); }
    return { config: [E.APPDATA].filter(Boolean), cli: [E.LOCALAPPDATA && path.join(E.LOCALAPPDATA, 'comfy-cli')].filter(Boolean), near, drives };
  }
  if (platform.MAC) return { config: [path.join(home, 'Library', 'Application Support')], cli: [path.join(home, 'Library', 'Application Support', 'comfy-cli')], near, drives: [] };
  return { config: [E.XDG_CONFIG_HOME || path.join(home, '.config')], cli: [path.join(E.XDG_CONFIG_HOME || path.join(home, '.config'), 'comfy-cli')], near: [...near, '/opt'], drives: [] };
}

// The folder with main.py: the folder itself, or "ComfyUI" in it (how the portable copy and Comfy Desktop lay it out).
const codeIn = d => [d, path.join(d, 'ComfyUI')].find(x => isFile(path.join(x, 'main.py')) && isDir(path.join(x, 'comfy')) && isFile(path.join(x, 'nodes.py'))) || null;
// Its own Python: an environment in or beside it, or the one that came with it. Never the computer's: it may lack what ComfyUI needs.
function pythonOf(code) {
  const bin = platform.WIN ? ['Scripts', 'python.exe'] : ['bin', 'python'], up = path.dirname(code), exe = platform.WIN ? ['python.exe'] : ['bin', 'python3'];
  return [...['.venv', 'venv'].flatMap(v => [path.join(code, v, ...bin), path.join(up, v, ...bin)]), path.join(up, 'python_embeded', 'python.exe'), path.join(up, 'standalone-env', ...exe)].find(isFile) || null;
}
// A line of start options in words; the ones that say where it answers, or that open a browser, are RoundHouse's to give.
function options(line) {
  const all = (String(line || '').match(/"[^"]*"|'[^']*'|\S+/g) || []).map(w => w.replace(/^(["'])(.*)\1$/, '$2')), out = [];
  for (let k = 0; k < all.length; k++) {
    if (/^--(port|listen)$/.test(all[k])) { if (all[k + 1] && !all[k + 1].startsWith('--')) k++; continue; }
    if (/^--(port|listen)=|^--(auto-launch|windows-standalone-build|disable-auto-launch)$/.test(all[k])) continue; out.push(all[k]);
  }
  return out;
}
const idOf = code => crypto.createHash('sha1').update(platform.pathKey(code)).digest('hex').slice(0, 10);
function copy(dir, from, name, args = []) {
  const code = dir && codeIn(dir); if (!code) return null;
  const python = pythonOf(code);
  let version = null; try { version = (fs.readFileSync(path.join(code, 'comfyui_version.py'), 'utf8').match(/__version__\s*=\s*["']([\w.+-]+)["']/) || [])[1] || null; } catch { /* an old one */ }
  return { id: idOf(code), name: name || path.basename(path.basename(code).toLowerCase() === 'comfyui' ? path.dirname(code) : code), from, dir: code, python, args, version,
    why: python ? null : `No Python environment was found in ${path.dirname(code)}, so RoundHouse cannot start this copy.` };
}

// Comfy Desktop's own list, written by the app. A cloud entry has no folder.
function desktop(config) {
  const base = path.join(config, 'Comfy Desktop'), list = json(path.join(base, 'installations.json')); if (!Array.isArray(list)) return [];
  const set = json(path.join(base, 'settings.json')) || {};
  return list.filter(i => i && typeof i.installPath === 'string' && (i.status == null || i.status === 'installed'))
    .sort((a, b) => (+b.lastLaunchedAt || 0) - (+a.lastLaunchedAt || 0)).map(i => {
      const args = options(i.launchArgs), models = /^[\w-]+$/.test(String(i.id)) ? path.join(base, 'instance-model-paths', `${i.id}.yaml`) : '';
      if (isFile(models)) args.push('--extra-model-paths-config', models);
      if (typeof set.inputDir === 'string' && isDir(set.inputDir)) args.push('--input-directory', set.inputDir);
      if (typeof set.outputDir === 'string' && isDir(set.outputDir)) args.push('--output-directory', set.outputDir);
      return copy(i.installPath, 'Comfy Desktop', String(i.name || 'ComfyUI'), args);
    });
}
function cli(dir) {
  let t = ''; try { t = fs.readFileSync(path.join(dir, 'config.ini'), 'utf8'); } catch { return []; }
  return ['default_workspace', 'recent_workspace'].map(k => (t.match(new RegExp(`^${k}\\s*=\\s*(.+?)\\s*$`, 'm')) || [])[1]).filter(Boolean).map(d => copy(d, 'comfy-cli'));
}
// Folders named for it, in the usual places and at most two folders down from a drive's top
function folders({ near, drives }) {
  const tops = [...near, ...drives, ...drives.flatMap(d => names(d).filter(n => !/^(\$|windows$|program|system volume|users$|recovery$)/i.test(n)).slice(0, 200).map(n => path.join(d, n)))];
  return tops.flatMap(t => names(t).filter(n => /comfy/i.test(n)).map(n => copy(path.join(t, n), 'a folder')));
}

let seen = null;                                           // { at, chosen, list }
// chosen: a folder the person pointed to
const OURS = /[\\/]comfyui-own[\\/]/i;                     // RoundHouse's own copy is another engine
function find({ chosen = null, fresh = false } = {}) {
  if (!fresh && seen && seen.chosen === chosen && Date.now() - seen.at < 10 * 60000) return seen.list;
  const p = places();
  const all = [...(chosen ? [copy(chosen, 'your choice')] : []), ...p.config.flatMap(desktop), ...p.cli.flatMap(cli), ...folders(p)].filter(Boolean);
  const list = [], have = new Set();
  for (const c of all) { if (OURS.test(c.dir + path.sep) || have.has(c.id)) continue; have.add(c.id); list.push(c); }
  // the one Comfy Desktop knows best says how it is started, also when the person pointed to it
  if (chosen && list[0] && list[0].from === 'your choice') { const known = p.config.flatMap(desktop).filter(Boolean).find(c => c.id === list[0].id); if (known) list[0] = known; }
  list.sort((a, b) => (chosen ? 0 : !!b.python - !!a.python));
  seen = { at: Date.now(), chosen, list }; return list;
}

// ---- starting and stopping ----
const free = port => new Promise(r => { const s = net.connect({ port, host: '127.0.0.1' }); const end = v => { s.destroy(); r(v); }; s.setTimeout(3000, () => end(false)); s.once('connect', () => end(false)); s.once('error', () => end(true)); });
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const tail = (file, n = 12) => { try { return fs.readFileSync(file, 'utf8').split(/\r?\n/).map(s => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trimEnd()).filter(Boolean).slice(-n); } catch { return []; } };
const commandOf = (c, port) => ({ program: c.python, args: ['-s', path.join(c.dir, 'main.py'), '--listen', '127.0.0.1', '--port', String(port), '--disable-auto-launch', ...c.args], cwd: c.dir });

// file: where the running copy is written down, so that it is known again after RoundHouse restarts; log: its output
function starter({ file, log, env }) {
  let mine = json(file), state = { step: 'idle', error: null, since: 0 }, stopping = false;
  const same = async () => {                               // the process that was started, not another one with its number since
    if (!mine || !alive(mine.pid)) return false; if (!mine.created) return true;
    const t = await platform.procs().catch(() => null), p = t && t.get(mine.pid); return !t || (!!p && (!p.created || Math.abs(p.created - mine.created) < 5000));
  };
  const keep = v => { mine = v; try { if (v) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)); } else fs.rmSync(file, { force: true }); } catch { /* only not known after a restart */ } };
  // ComfyUI-Manager restarts ComfyUI now and then, while it starts and after nodes were installed: the process ends and one it
  // made goes on. So its children are remembered, and when it is gone the newest of theirs is the one from then on.
  async function follow() {
    if (!mine || stopping) return; const now = mine, t = await platform.procs().catch(() => null); if (!t || mine !== now || stopping) return;
    const me = t.get(now.pid), here = me && (!me.created || !now.created || Math.abs(me.created - now.created) < 5000);
    if (here) { const tree = [...platform.descendants(now.pid, t, now.created || 0)].filter(p => p !== now.pid).sort(); if (tree.join() !== (now.tree || []).join()) keep({ ...now, tree }); return; }
    const from = new Set([now.pid, ...(now.tree || [])]);
    const next = [...t.values()].filter(p => (from.has(p.ppid) || (now.tree || []).includes(p.pid)) && p.pid !== now.pid && (!now.created || !p.created || p.created >= now.created - 2000) && !/^conhost\.exe$/i.test(p.name)).sort((a, b) => (b.created || 0) - (a.created || 0))[0];
    if (next) keep({ ...now, pid: next.pid, created: next.created || 0, tree: [] });
  }
  // It answers, and the process that was started is gone without its children having been seen: the port was free before, so the
  // Python that listens there now and began after the start is the one.
  async function atPort(from) {
    if (!from || (mine && alive(mine.pid))) return; const [ids, t] = await Promise.all([platform.listeners(from.port), platform.procs()]).catch(() => [null, null]);
    const p = ids && t && [...ids].map(id => t.get(+id)).find(x => x && /^python/i.test(x.name) && (!x.created || x.created >= from.created - 2000)); if (p) keep({ ...from, pid: p.pid, created: p.created || 0, tree: [] });
  }
  setInterval(() => { if (mine) follow().catch(() => {}); }, 15000).unref();
  return {
    state: () => ({ step: state.step, error: state.error, since: state.since, mine: !!mine && alive(mine.pid), port: mine ? mine.port : null }),
    // up(): whether a ComfyUI answers at that port now
    async start(c, port, up, waitMs = 5 * 60000) {
      if (state.step === 'starting') return; if (!c.python) throw new Error(c.why);
      if (!await free(port)) throw new Error(`Another program uses port ${port} on this computer, so ComfyUI cannot answer there. Close that program, or give ComfyUI another address with Change address.`);
      state = { step: 'starting', error: null, since: Date.now(), name: c.name };
      const { program, args, cwd } = commandOf(c, port); fs.mkdirSync(path.dirname(log), { recursive: true }); fs.writeFileSync(log, `> ${[program, ...args].join(' ')}\n`);
      const how = env(); how.PYTHONUTF8 = '1'; how.PYTHONUNBUFFERED = '1';
      try {
        const w = await platform.startEngine({ program, args, cwd, env: how, log });
        if (w) keep({ pid: w.pid, created: w.created, port, dir: c.dir });
        else {
          const out = fs.openSync(log, 'a'); const child = spawn(program, args, { cwd, env: how, stdio: ['ignore', out, out], windowsHide: true, detached: true }); fs.closeSync(out);
          await new Promise((ok, no) => { child.once('spawn', ok); child.once('error', no); }); child.unref(); keep({ pid: child.pid, created: 0, port, dir: c.dir });
        }
      } catch (e) { state = { step: 'failed', error: `ComfyUI could not be started: ${e.message}`, since: Date.now() }; throw new Error(state.error); }
      const until = Date.now() + waitMs, run = state; run.from = mine; let gone = 0;
      (async () => {
        for (;;) {
          await new Promise(r => setTimeout(r, 700)); if (state !== run) return;     // stopped meanwhile
          await follow();
          if (await up()) { await atPort(run.from); state = { step: 'running', error: null, since: Date.now() }; return; }
          const said = () => { const l = tail(log).filter(x => !x.startsWith('> ')); return l.length ? ` It said last: ${(l.reverse().find(x => /error|exception|not /i.test(x)) || l[0]).slice(0, 300)}` : ''; };
          if (mine && alive(mine.pid)) gone = 0; else gone = gone || Date.now();      // a restart has a moment without either
          if (gone && Date.now() - gone > 6000) { keep(null); state = { step: 'failed', error: `ComfyUI ended while it was starting.${said()}`, since: Date.now() }; return; }
          if (Date.now() > until) { state = { step: 'failed', error: `ComfyUI was started, but did not answer within ${Math.round(waitMs / 60000)} minutes.${said()}`, since: Date.now() }; return; }
        }
      })().catch(e => { state = { step: 'failed', error: e.message, since: Date.now() }; });
    },
    async stop() {
      await follow().catch(() => {});
      if (!mine || !await same()) { keep(null); state = { step: 'idle', error: null, since: Date.now() }; return false; }
      const { pid, created } = mine; keep(null); state = { step: 'stopping', error: null, since: Date.now() };
      stopping = true;
      try { await platform.killTree(pid, 8000, { since: created || 0 }); } finally { stopping = false; }
      state = { step: 'idle', error: null, since: Date.now() }; return true;
    },
  };
}

module.exports = { find, starter, options, commandOf, codeIn, _forget: () => { seen = null; } };
