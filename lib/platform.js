// What differs between Windows, Linux and macOS (what is read from a Mac is in lib/mac.js), in one place: where the data lives, how paths are compared and expanded,
// how a program is found on the PATH, how a process tree is ended, and the "choose a folder / file" window.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, execFileSync, spawn } = require('child_process');
const mac = require('./mac');

const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const OS = WIN ? 'windows' : MAC ? 'mac' : 'linux';          // the names plug-ins use in "platforms" and for their override blocks
const ROOT = path.join(__dirname, '..');
const HOME = os.homedir();
const WSL = !WIN && (() => { try { return /microsoft/i.test(fs.readFileSync('/proc/sys/kernel/osrelease', 'utf8')); } catch { return false; } })();

// Settings and caches hold paths, so each system keeps its own.
// Linux keeps them in the home folder: the app folder may sit on a Windows drive that Linux mounts read-only.
// Windows keeps them in %LOCALAPPDATA%\RoundHouse, readable by this user only (lib/migrate.js copies an older data\
// folder from beside the app). A file named "portable" beside server.js keeps data\ beside the app, for a copy on a USB drive.
const LEGACY_DATA = path.join(ROOT, 'data');
const PORTABLE = fs.existsSync(path.join(ROOT, 'portable'));
const DATA = process.env.ROUNDHOUSE_DATA ? path.resolve(expandHome(process.env.ROUNDHOUSE_DATA))
  : WIN ? (PORTABLE ? LEGACY_DATA : path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'RoundHouse'))
  : MAC ? path.join(HOME, 'Library', 'Application Support', 'RoundHouse')          // where Apple says a program keeps its own files
  : path.join(process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share'), 'roundhouse');

function expandHome(p) { return String(p).replace(/^~(?=[\\/]|$)/, HOME); }
// %NAME% on both systems (an unset one becomes empty), a leading ~, and {home}.
const expand = p => expandHome(String(p).replace(/%([^%]+)%/g, (_, v) => process.env[v] || '').replace(/\{home\}/g, HOME));

// Paths are compared without case on Windows only: on Linux "Model.gguf" and "model.gguf" are two files.
const pathKey = p => (WIN ? String(p || '').toLowerCase() : String(p || ''));
const samePath = (a, b) => pathKey(a) === pathKey(b);

// A program name on the PATH. Windows asks "where"; Linux looks itself, because "which" is not on every system.
// Inside WSL the Windows folders that are added to the PATH are skipped: their programs are not Linux programs.
// Where a program name leads on the PATH, or null. Answers are kept for 15 seconds: with dozens of plug-ins the same
// few names (docker, wsl) are asked for on every page load.
const pathSeen = new Map();
function onPath(name) {
  const hit = pathSeen.get(name);
  if (hit && Date.now() - hit.at < 15000) return hit.path;
  const found = findOnPath(name);
  pathSeen.set(name, { at: Date.now(), path: found });
  return found;
}
function findOnPath(name) {
  if (WIN) {
    // read the PATH folders directly (starting "where" for each name took about 70 ms a time)
    const exts = path.extname(name) ? [''] : ['', ...String(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)];
    for (const dir of String(process.env.PATH || process.env.Path || '').split(';')) {
      if (!dir) continue;
      for (const ext of exts) {
        const p = path.join(dir.replace(/^"|"$/g, ''), name + ext);
        try { if (fs.statSync(p).isFile()) return p; } catch { /* not here */ }
      }
    }
    return null;
  }
  for (const dir of String(process.env.PATH || '').split(':')) {
    if (!dir || (WSL && /^\/mnt\/[a-z]\//i.test(dir))) continue;
    const p = path.join(dir, name);
    try { const st = fs.statSync(p); if (st.isFile()) { fs.accessSync(p, fs.constants.X_OK); if (MAC && mac.isStub(p)) continue; return p; } } catch { /* not here */ }
  }
  return null;
}

// Linux started from a desktop entry gets the desktop's PATH, which often lacks what a login shell adds (~/.local/bin,
// where compilers and tools installed for one user live). Engines such as vLLM compile small parts at start and need
// them, so the login shell's PATH is merged in front once at start-up.
function adoptLoginPath() {
  if (WIN || process.env.ROUNDHOUSE_KEEP_PATH) return [];
  const shell = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : MAC ? '/bin/zsh' : '/bin/bash';
  let login = '';
  try {
    const out = execFileSync(shell, ['-lc', 'printf "\\n__ROUNDHOUSE_PATH__%s\\n" "$PATH"'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
    login = (out.match(/__ROUNDHOUSE_PATH__(.*)/) || [])[1] || '';
  } catch { /* no login shell to ask */ }
  const now = String(process.env.PATH || '').split(':').filter(Boolean);
  // on a Mac also Homebrew's folders: a program opened from the Finder or at sign-in does not get them
  const extra = [...login.split(':'), path.join(HOME, '.local', 'bin'), path.join(HOME, 'bin'), ...(MAC ? ['/opt/homebrew/bin', '/usr/local/bin'] : [])]
    .filter(d => d && !now.includes(d) && fs.existsSync(d));
  const added = [...new Set(extra)];
  if (added.length) process.env.PATH = [...added, ...now].join(':');
  return added;
}

// ---- Windows paths as Linux sees them ----
// The mounted Windows drives: WSL's /mnt/<letter>, and NTFS / exFAT / FAT drives Linux mounted anywhere.
let mountCache = null;
function windowsMounts() {
  if (WIN) return [];
  if (mountCache && Date.now() - mountCache.at < 60000) return mountCache.list;
  const list = [];
  try {
    for (const line of fs.readFileSync('/proc/mounts', 'utf8').split('\n')) {
      const [dev, mp, type] = line.split(' ');
      if (!mp || !/^(ntfs3?|fuseblk|9p|drvfs|vfat|exfat)$/.test(type)) continue;
      if (type === '9p' && !/^[A-Za-z]:/.test(dev.replace(/\\134/g, '\\'))) continue;   // WSL's own 9p mounts that are not drives
      const where = mp.replace(/\\040/g, ' ').replace(/\\011/g, '\t').replace(/\\134/g, '\\');
      const letter = (dev.match(/^([A-Za-z]):/) || where.match(/^\/mnt\/([a-z])$/i) || [])[1];
      list.push({ mp: where, letter: letter ? letter.toLowerCase() : null });
    }
  } catch { /* no /proc */ }
  mountCache = { at: Date.now(), list };
  return list;
}
// "E:\models" (or "\??\E:\…", or "E:/…") -> where that folder is on this Linux, when it can be found.
// The drive's own mount is tried first (/mnt/e on WSL); otherwise any Windows drive that has the same folder in it.
function fromWindowsPath(p) {
  if (WIN) return null;
  const d = String(p || '').replace(/^(\\\\\?\\|\\\?\?\\|\/\?\?\/)/, '').match(/^([A-Za-z]):[\\/]?(.*)$/);
  if (!d) return null;
  const rest = d[2].replace(/\\/g, '/').replace(/\/+$/, '');
  const letter = d[1].toLowerCase();
  const mounts = windowsMounts();
  const order = [...mounts.filter(m => m.letter === letter), { mp: `/mnt/${letter}` }, ...mounts.filter(m => m.letter !== letter)];
  for (const m of order) { const c = path.join(m.mp, rest); if (fs.existsSync(c)) return c; }
  return null;
}

// ---- ending a process tree ----
// Linux: engines are started as the leader of their own process group, so the group is signalled; children that left
// the group (and the children of those) are found through /proc (on macOS through ps) and signalled too. A polite stop
// first, then a hard one.
function procTable() {
  if (MAC) return mac.psTable();
  const out = [];
  let names = []; try { names = fs.readdirSync('/proc'); } catch { return out; }
  // mark: which start of this computer, and how long after it the process began. No other process has the same, and unlike
  // "created" it stays the same when the clock is set
  let id = ''; try { id = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { /* no mark */ }
  let boot = 0; try { boot = +(fs.readFileSync('/proc/stat', 'utf8').match(/^btime (\d+)/m) || [])[1] * 1000 || 0; } catch { /* no /proc/stat */ }
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    try {
      const s = fs.readFileSync(`/proc/${n}/stat`, 'utf8'); const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
      out.push({ pid: +n, state: f[0], ppid: +f[1], pgrp: +f[2], created: boot ? boot + Math.round(+f[19] * 10) : 0, mark: id ? `${id}:${f[19]}` : null, name: s.slice(s.indexOf('(') + 1, s.lastIndexOf(')')) });   // starttime in 1/100 s
    } catch { /* gone */ }
  }
  return out;
}
function treeOf(pid) {
  const all = procTable(); const set = new Set();
  for (const p of all) if (p.pid === pid || p.pgrp === pid) set.add(p.pid);
  for (let grew = true; grew;) { grew = false; for (const p of all) if (!set.has(p.pid) && set.has(p.ppid)) { set.add(p.pid); grew = true; } }
  return set;
}
const running = pid => { try { process.kill(pid, 0); } catch { return false; } try { return !/^\S+ \([^]*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- Windows: the process helper (lib/win/sbproc.cs) for what Node cannot do itself ----
// An installed RoundHouse has it prebuilt in <app>\bin\sbproc.exe, used only when its SHA-256 matches the one written
// at build time (bin\sbproc.sha256). Nothing is compiled on the user's computer. Only a copy from git (a .git folder
// beside it) still compiles it once with the C# compiler that is part of Windows into <data>\bin, for development.
// Without it engines start the way they used to (no console of their own) and the process checks say "unknown" (null).
const HELPER_SRC = path.join(ROOT, 'lib', 'win', 'sbproc.cs');
const HELPER_BUILT = path.join(ROOT, 'bin', 'sbproc.exe');
const HELPER_PIN = path.join(ROOT, 'bin', 'sbproc.sha256');
let helperMade = null;
function winHelper() {
  if (!WIN) return Promise.resolve(null);
  if (helperMade) return helperMade;
  helperMade = (async () => {
    if (fs.existsSync(HELPER_BUILT)) {
      const want = (() => { try { return fs.readFileSync(HELPER_PIN, 'utf8').trim().toLowerCase().split(/\s+/)[0]; } catch { return ''; } })();
      const got = crypto.createHash('sha256').update(fs.readFileSync(HELPER_BUILT)).digest('hex');
      if (!/^[a-f0-9]{64}$/.test(want) || got !== want) throw new Error('the bundled process helper does not match its checksum. Reinstall RoundHouse');
      return HELPER_BUILT;
    }
    if (!fs.existsSync(path.join(ROOT, '.git'))) throw new Error('the process helper is missing from this install. Reinstall RoundHouse');
    const hash = crypto.createHash('sha1').update(fs.readFileSync(HELPER_SRC)).digest('hex').slice(0, 10);
    const dir = path.join(DATA, 'bin'); const exe = path.join(dir, `sbproc-${hash}.exe`);
    if (fs.existsSync(exe)) return exe;
    const net = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET');
    const csc = [path.join(net, 'Framework64', 'v4.0.30319', 'csc.exe'), path.join(net, 'Framework', 'v4.0.30319', 'csc.exe')].find(f => fs.existsSync(f));
    if (!csc) throw new Error('the C# compiler that comes with Windows (.NET Framework 4) is not on this computer');
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `sbproc-${hash}-${process.pid}.tmp.exe`);
    await new Promise((resolve, reject) => execFile(csc, ['/nologo', '/optimize+', '/target:exe', `/out:${tmp}`, HELPER_SRC], { windowsHide: true, timeout: 120000 },
      (e, out, err) => (e ? reject(new Error(String(out || err || e.message).trim().split(/\r?\n/).slice(-2).join(' '))) : resolve())));
    try { fs.renameSync(tmp, exe); } catch (e) { if (!fs.existsSync(exe)) throw e; try { fs.unlinkSync(tmp); } catch { /* in use */ } }
    for (const f of fs.readdirSync(dir)) if (/^sbproc-.*\.exe$/i.test(f) && f !== path.basename(exe)) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* still running */ } }
    return exe;
  })().catch(e => { console.error(`RoundHouse's process helper could not be made (${e.message}). Engines start without a console of their own, so output of programs they start may be lost.`); return null; });
  return helperMade;
}
const helperRun = (args, ms = 15000) => winHelper().then(h => (h ? new Promise(resolve => execFile(h, args, { windowsHide: true, timeout: ms, maxBuffer: 16 << 20 }, (e, out) => resolve(e ? null : String(out)))) : null));

// The processor's real cores (Windows): the text of the helper's "cores", or null.
const coreList = () => helperRun(['cores'], 5000);

// A Windows command line item, quoted the way the C runtime reads it back (the rules Node itself uses).
function winQuote(a) {
  a = String(a); if (a === '') return '""';
  if (!/[\s"]/.test(a)) return a;
  let out = '"', bs = 0;
  for (const ch of a) {
    if (ch === '\\') { bs++; continue; }
    out += ch === '"' ? `${'\\'.repeat(bs * 2 + 1)}"` : `${'\\'.repeat(bs)}${ch}`; bs = 0;
  }
  return `${out}${'\\'.repeat(bs * 2)}"`;
}
const fileTimeMs = ft => (+ft > 0 ? Math.round(+ft / 10000 - 11644473600000) : 0);

// Starts an engine through the helper (Windows): a console of its own without a window, output appended to the log,
// its own process group, and outside any job RoundHouse runs in where Windows allows it. Gives { pid, created }, or
// null when there is no helper (the caller then starts it the old way). Throws when the program could not be started.
async function startEngine({ program, args, cwd, env, log, job }) {
  const h = await winHelper(); if (!h) return null;
  const exe = /[\\/]/.test(program) ? program : (onPath(program) || program);
  const line = [exe, ...args].map(winQuote).join(' ');
  return new Promise((resolve, reject) => {
    let out = '', err = '', settled = false;
    const child = spawn(h, ['start', log || '', cwd || '', Buffer.from(line, 'utf8').toString('base64'), ...(job ? [job] : [])], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: true });
    const finish = (e, v) => { if (settled) return; settled = true; clearTimeout(t); child.stdout.destroy(); child.stderr.destroy(); child.unref(); if (e) reject(e); else resolve(v); };
    const t = setTimeout(() => finish(new Error('Windows did not start it within 30 seconds.')), 30000);
    child.stdout.on('data', d => { out += d; const m = out.match(/^(\d+) (\d+)\r?\n/); if (m) finish(null, { pid: +m[1], created: fileTimeMs(m[2]) }); });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => finish(e));
    child.on('exit', code => setTimeout(() => finish(new Error(err.trim() || `The helper stopped with code ${code}.`)), 50));
  });
}

// Every process now: Map pid -> { pid, ppid, created (ms, 0 when unknown), name }. Null when it cannot be read.
async function procs() {
  if (!WIN) { const t = procTable(); return t.length ? new Map(t.map(p => [p.pid, p])) : null; }
  const out = await helperRun(['ps']); if (out == null) return null;
  const map = new Map();
  for (const l of out.split(/\r?\n/)) { const m = l.match(/^(\d+) (\d+) (\d+) (.*)$/); if (m) map.set(+m[1], { pid: +m[1], ppid: +m[2], created: fileTimeMs(m[3]), name: m[4] }); }
  return map;
}
// The processes listening on a TCP port (any address, IPv4 or IPv6), or null when that cannot be read (Linux).
async function listeners(port) {
  // (on macOS only this user's own programs are listed, so none found means "unknown")
  if (MAC) { const l = await mac.listening(); const pids = l ? [...new Set(l.filter(x => x.port === +port).map(x => x.pid))] : []; return pids.length ? pids : null; }
  if (!WIN) return null;
  const out = await helperRun(['listen']); if (out == null) return null;
  return [...new Set(out.split(/\r?\n/).map(l => l.split(' ')).filter(([p]) => +p === +port).map(([, pid]) => +pid).filter(Boolean))];
}
// A process and everything below it, followed through parent ids even when one in between has ended. Only processes
// started after `since` count, so a parent id that Windows has given to a newer process does not pull in strangers.
function descendants(root, table, since = 0) {
  const r = table.get(root); const from = (r && r.created) || since || 0;
  const set = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of table.values()) if (!set.has(p.pid) && set.has(p.ppid) && p.pid !== p.ppid && (!from || !p.created || p.created >= from - 1000)) { set.add(p.pid); grew = true; }
  }
  return set;
}

// Ends a process and everything it started, and returns once they are gone (or after about 10 seconds more), with the
// ids still left. Windows: the children first, so a launcher that waits for them (PyInstaller's, which then deletes its
// unpacked copy in %TEMP%, Basalt's) can tidy up and end by itself; the rest after graceMs. `since` (ms) is for a
// process that has already ended, so its leftovers can still be found by their parent id.
// `known` ([pid, created] pairs seen in the tree earlier) adds processes whose parent has ended since, which the parent
// ids no longer lead to; each counts only while its start time still matches. `job` is the job object the helper put the
// engine in: whatever is still in it at the end goes too, so nothing it started can be missed.
async function killWin(pid, graceMs = 5000, { since = 0, known = [], job = null } = {}) {
  const tk = p => new Promise(r => execFile('taskkill', ['/PID', String(p), '/T', '/F'], { windowsHide: true }, () => r()));
  const table = await procs();
  const tree = table ? descendants(pid, table, since) : new Set([pid]);
  if (table) for (const [p, created] of known || []) { const x = table.get(p); if (x && (!created || !x.created || Math.abs(x.created - created) < 2000)) for (const q of descendants(p, table, created)) tree.add(q); }
  // (conhost.exe is the engine's console, not a worker: it goes when the engine does)
  const kids = table ? [...table.values()].filter(p => p.ppid === pid && tree.has(p.pid) && !/^conhost\.exe$/i.test(p.name)).map(p => p.pid) : [];
  for (const k of kids) await tk(k);
  for (const until = Date.now() + (kids.length ? graceMs : 0); Date.now() < until && running(pid);) await sleep(200);
  if (running(pid)) await tk(pid);
  for (const p of tree) if (p !== pid && running(p)) await tk(p);
  if (job) { const out = await helperRun(['kill', job]); for (const p of String(out || '').trim().split(/\s+/).filter(Boolean)) tree.add(+p); }
  for (const until = Date.now() + 10000; ;) {
    const left = [...tree].filter(running);
    if (!left.length || Date.now() > until) return left;
    for (const p of left) await tk(p);
    await sleep(300);
  }
}
// Ends what is left in an engine's job (Windows; see killWin). Gives the ids it ended.
const killJob = job => (WIN && job ? helperRun(['kill', job]).then(out => String(out || '').trim().split(/\s+/).filter(Boolean).map(Number)) : Promise.resolve([]));
// `win` (Windows only): { since, known, job }, as for killWin.
function killTree(pid, graceMs = 15000, win = {}) {
  if (WIN) return killWin(pid, Math.min(graceMs, 5000), win);
  return new Promise(resolve => {
    const known = treeOf(pid);
    const signal = sig => { try { process.kill(-pid, sig); } catch { /* no such group */ } for (const p of treeOf(pid)) known.add(p); for (const p of known) { try { process.kill(p, sig); } catch { /* gone */ } } };
    // (a Mac has no /proc to tell a process that has ended and was not collected yet from one that runs: ps does)
    const left = () => { const l = [...known].filter(running); if (!MAC || !l.length) return l; const ended = new Set(procTable().filter(p => p.state === 'Z').map(p => p.pid)); return l.filter(p => !ended.has(p)); };
    signal('SIGTERM');
    const until = Date.now() + graceMs;
    const check = () => {
      if (!left().length) return resolve();
      if (Date.now() < until) return setTimeout(check, 250);
      signal('SIGKILL'); setTimeout(resolve, 1000);
    };
    setTimeout(check, 250);
  });
}

// ---- the "choose a folder / file" window ----
// Windows: the system's own dialog through PowerShell. macOS: its own dialog through AppleScript. Linux: zenity or kdialog when there is a desktop to show them on.
// Without either, { manual: true } tells the page to ask for the path as text instead.
const hasDisplay = () => !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
let pickerCache;
function picker() {
  if (WIN) return 'powershell';
  if (MAC) return process.env.SSH_CONNECTION ? null : 'osascript';
  if (pickerCache !== undefined && pickerCache.display === hasDisplay()) return pickerCache.tool;
  const tool = hasDisplay() ? (onPath('zenity') ? 'zenity' : onPath('kdialog') ? 'kdialog' : null) : null;
  pickerCache = { tool, display: hasDisplay() };
  return tool;
}
const canPick = () => !!picker();
function pick(kind) {
  const file = kind === 'file'; const folder = kind === 'work' ? 'Choose the folder to work in' : 'Choose a folder that holds models';
  const tool = picker();
  if (!tool) return Promise.resolve({ path: null, manual: true });
  let prog, args;
  if (tool === 'osascript') return new Promise(resolve => execFile('/usr/bin/osascript', mac.chooser(file, folder), { timeout: 300000 }, (e, out, err) => resolve(mac.chosen(e ? 1 : 0, out, err))));
  if (tool === 'powershell') {
    prog = 'powershell';
    args = ['-NoProfile', '-STA', '-Command', file
      ? "Add-Type -AssemblyName System.Windows.Forms; $o = New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title='Choose the engine program'; $d.Filter='Programs (*.exe;*.cmd;*.bat)|*.exe;*.cmd;*.bat|All files (*.*)|*.*'; if ($d.ShowDialog($o) -eq 'OK') { [Console]::Out.Write($d.FileName) }"
      : "Add-Type -AssemblyName System.Windows.Forms; $o = New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='" + folder + "'; $d.ShowNewFolderButton=$false; if ($d.ShowDialog($o) -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }"];
  } else if (tool === 'zenity') {
    prog = 'zenity'; args = ['--file-selection', `--title=${file ? 'Choose the engine program' : folder}`, `--filename=${HOME}/`, ...(file ? [] : ['--directory'])];
  } else {
    prog = 'kdialog'; args = [file ? '--getopenfilename' : '--getexistingdirectory', HOME, '--title', file ? 'Choose the engine program' : folder];
  }
  return new Promise(resolve => execFile(prog, args, { windowsHide: true, timeout: 300000 }, (e, out, err) => {
    const chosen = String(out || '').trim().split(/\r?\n/)[0] || null;
    if (chosen) return resolve({ path: chosen });
    // closed without a choice: exit code 1 and nothing said. Anything else means the window could not be shown.
    const failed = e && (typeof e.code !== 'number' || e.code > 1 || /display|cannot open|gtk|qt\.qpa/i.test(String(err || '')));
    resolve({ path: null, manual: !WIN && !!failed });
  }));
}

// ---- opening a folder or a web page in the system's own program ----
// what to run: a folder in the file manager, or with "select" the folder with that file picked out where the system can
function opener(target, { select = false } = {}) {
  if (WIN) return { exe: 'explorer.exe', args: select ? ['/select,', target] : [target] };
  if (MAC) return { exe: '/usr/bin/open', args: select ? ['-R', target] : [target] };
  return { exe: 'xdg-open', args: [select ? path.dirname(target) : target] };
}

// A batch file (.bat, .cmd) is run by cmd.exe, which acts on & | < > ^ % ! even inside quotes: a model file named
// "q4&calc.gguf", or a batch file kept in a folder named "a&calc", would run calc. What must be refused, or null: the
// first of the batch file's own path and its arguments that holds one. Used wherever RoundHouse runs a program: reading
// its settings (lib/engines.js), starting a model (lib/runner.js) and install steps (lib/features/updates/recipes.js).
const isBatch = exe => /\.(bat|cmd)$/i.test(String(exe));
const CMD_ACTS_ON = /[&|<>^%!\r\n]/;
const batchProblem = (exe, args = []) => { const bad = [exe, ...(args || [])].find(a => CMD_ACTS_ON.test(String(a))); return bad === undefined ? null : String(bad).slice(0, 120); };

module.exports = { isBatch, batchProblem, opener, WIN, MAC, OS, WSL, ROOT, HOME, DATA, LEGACY_DATA: WIN ? LEGACY_DATA : null, PORTABLE, expand, expandHome, pathKey, samePath, onPath, adoptLoginPath, windowsMounts, fromWindowsPath, killTree, treeOf, running, pick, canPick,
  winHelper, startEngine, procs, listeners, descendants, winQuote, killJob, coreList };
