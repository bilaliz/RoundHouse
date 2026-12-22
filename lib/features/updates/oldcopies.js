// Old engine versions: what happens to the copy an update replaces. settings().oldVersions is 'all' (keep every old
// copy), 'one' (keep the copy just replaced, so "Use previous version" still works; the default) or 'none' (remove that
// one too, but only once the new copy has started a model here; for an engine whose starts cannot be tied to one copy,
// a service engine, 'none' works as 'one').
//
// The rule: when in doubt, nothing is deleted. A copy is RoundHouse's own only when all of these hold:
//   - an update made its folder and wrote the marker (MARKER) there, naming this engine and this very folder name;
//   - once the copy passed its checks, the update recorded every file it holds (LIST, beside the marker: relative path,
//     size and time) and kept the folder's real path in settings().made. A folder moved or copied elsewhere is the
//     user's, and so is every copy from before this (no list).
// Even then it is removed by itself only when it is in the engine's history, holds nothing that was not there when it
// was made (other than what an engine regenerates by itself: REGEN), did not have files the copy after it lacked (the
// update said so), is not, holds nothing of and is inside nothing of: the copy in use, another engine's program, a kept
// copy, a model folder or any model the library knows, RoundHouse's or the user's own folders, the runtime folder, the
// Python the copy in use runs on; and no program runs from it. Paths are compared as written and as real paths (links,
// junctions, \\?\ and short names followed): a path whose real place cannot be told counts as inside.
// Removal is renamed first (Windows refuses while a file in it is open), then deleted off the event loop. Everything
// that is kept for a reason that needs the user is listed on the Clean up page, unticked, with that reason.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { promisify } = require('util');
const { VERSION } = require('../../version');

const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);
const MARKER = '.roundhouse-copy.json';
const LIST = '.roundhouse-copy-files.json.gz';
const KIND = 'roundhouse-engine-copy';
const CHOICES = ['all', 'one', 'none'];
const UP = 4;                                   // how far above a program its copy's folder may be (vllm: <v>\venv\Scripts\vllm.exe)
// What an engine writes into its own folder by itself, and so never counts as a file the user added: Python's compiled
// bytecode (__pycache__ folders, *.pyc, *.pyo), which Python writes beside any module it imports. Nothing else: a log, a
// settings file or a model may be the user's.
const REGEN_DIR = /^__pycache__$/i;
const REGEN_FILE = /\.py[co]$/i;
// what an old copy RoundHouse did not make may not hold to be offered for removal: model weights and the user's documents
const MODEL_FILE = /\.(gguf|ggml|ggjt|safetensors|ckpt|pt|pth|llamafile|kcpps|kcppt)$/i;
const NOT_ENGINE = /\.(docx?|xlsx?|pptx?|od[tsp]|pdf|jpe?g|heic|mp4|mov|mkv|avi|mp3|wav|flac|psd)$/i;
// notes and tables are the user's too, unless they are the documents a release ships (README, LICENSE, docs\...)
const NOTES = /\.(txt|md|csv|rtf)$/i;
const RELEASE_DOC = /(^|\/)(readme|licen[cs]e|copying|notice|change_?log|changes|history|authors|credits|security|contributing|third[-_]?party)[^/]*$|(^|\/)(docs?|licen[cs]es|legal)\//i;
const BIG_BIN = 50e6;                           // a .bin this big is model weights
// small files a user may edit (settings, notes): their content is recorded too (a hash), so an edit that keeps the size
// and the time is still seen
const EDITABLE = /\.(json|ya?ml|ini|toml|cfg|conf|txt|kcpps|kcppt|env|bat|cmd|ps1|sh)$/i;
const EDITABLE_MAX = 1 << 20;
const MAX_FILES = 300000;                       // a folder with more is never looked through: kept
const WIN = process.platform === 'win32';

// "\\?\C:\x" and "\\?\UNC\server\share" as plain paths
const strip = p => { const s = String(p); return /^\\\\\?\\UNC\\/i.test(s) ? `\\\\${s.slice(8)}` : /^\\\\\?\\/.test(s) ? s.slice(4) : s; };

// Linux: whether a process runs a program or has a file mapped from inside a folder: 'in use', 'free' or 'unknown'.
// For each process in /proc, its program (exe) and mapped files (maps) are read:
//   - under the folder: 'in use';
//   - read, or nothing there to read (a process that ended meanwhile, a zombie): it has nothing to do with the folder;
//   - not readable: whose it is decides. It is someone else's when the kernel says so: any of its user ids (status: real,
//     effective, saved, filesystem) is not this user's (another user, root, a kernel thread), its files in /proc belong to
//     another user (a process that made itself not inspectable, such as systemd's (sd-pam)), or it holds capabilities this
//     process does not (systemd --user). Those are why the kernel refuses the read. Someone else's process is in use
//     when any word of its command line (which anyone can read) is or holds a path under the folder; an unreadable
//     command line: 'unknown'.
//   - a process of this user, without more privileges, that still cannot be read: 'unknown'.
// Every process is looked at: a process using the folder makes 'in use' even after one that cannot be told.
// io: the file functions (fs.promises), for tests.
async function procUsers(dir, { root = '/proc', uid = typeof process.getuid === 'function' ? process.getuid() : null, self = process.pid, io = fsp } = {}) {
  const d = dir.replace(/\/+$/, '');
  const under = p => { const x = String(p || '').replace(/ \(deleted\)$/, ''); return x === d || x.startsWith(`${d}/`); };
  const gone = e => !!e && (e.code === 'ENOENT' || e.code === 'ESRCH');
  const get = async fn => { try { return { v: await fn() }; } catch (e) { return { e }; } };
  const caps = text => { const m = /^CapPrm:\s*([0-9a-f]+)/im.exec(String(text || '')); return m ? BigInt(`0x${m[1]}`) : null; };
  const uids = text => { const m = /^Uid:\s*(.+)$/m.exec(String(text || '')); return m ? m[1].trim().split(/\s+/).map(Number) : null; };
  if (uid == null) return 'unknown';
  let pids; try { pids = (await io.readdir(root)).filter(n => /^\d+$/.test(n)); } catch { return 'unknown'; }
  if (!pids.length) return 'unknown';
  const mine = await get(() => io.readFile(path.posix.join(root, 'self', 'status'), 'utf8'));
  const ownCaps = caps(mine.v) || 0n;
  let unknown = false;
  for (const pid of pids) {
    if (+pid === self) continue;
    const at = n => path.posix.join(root, pid, n);
    const exe = await get(() => io.readlink(at('exe')));
    const maps = await get(() => io.readFile(at('maps'), 'utf8'));
    if (exe.v != null && under(exe.v)) return 'in use';
    if (maps.v != null) for (const line of maps.v.split('\n')) { const i = line.indexOf('/'); if (i >= 0 && under(line.slice(i).trim())) return 'in use'; }
    if ((exe.v != null || gone(exe.e)) && (maps.v != null || gone(maps.e))) continue;
    // not readable: whose is it?
    const status = await get(() => io.readFile(at('status'), 'utf8'));
    const owner = await get(() => io.lstat(at('maps')));
    if (gone(status.e) || gone(owner.e)) continue;                                   // ended meanwhile
    const ids = uids(status.v), held = caps(status.v);
    const elses = (ids && ids.some(u => u !== uid)) || (owner.v && owner.v.uid !== uid) || (held != null && (held & ~ownCaps) !== 0n);
    if (!elses) { unknown = true; continue; }
    const cmd = await get(() => io.readFile(at('cmdline'), 'utf8'));
    if (gone(cmd.e)) continue;
    if (cmd.e) { unknown = true; continue; }
    if (cmd.v.split('\0').some(x => under(x) || x.includes(`${d}/`))) return 'in use';
  }
  return unknown ? 'unknown' : 'free';
}

// Every file in a folder, without following links: [[relative path, size, seconds, hash of a small editable file]] (a
// link: size -1), skipping what an engine regenerates. null when the folder cannot be read through, or holds more than
// MAX_FILES.
async function listFiles(dir) {
  const out = [];
  async function walk(rel) {
    let ents; try { ents = await fsp.readdir(rel ? path.join(dir, rel) : dir, { withFileTypes: true }); } catch { throw new Error('unreadable'); }
    const subs = [];
    await Promise.all(ents.map(async e => {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (!rel && (e.name === MARKER || e.name === LIST)) return;
      if (e.isSymbolicLink()) { out.push([r, -1, 0]); return; }
      if (e.isDirectory()) { if (!REGEN_DIR.test(e.name)) subs.push(r); return; }
      if (REGEN_FILE.test(e.name)) return;
      let st; try { st = await fsp.lstat(path.join(dir, r)); } catch { throw new Error('unreadable'); }
      if (st.isSymbolicLink()) { out.push([r, -1, 0]); return; }
      const row = [r, st.size, Math.floor(st.mtimeMs / 1000)];
      if (EDITABLE.test(e.name) && st.size <= EDITABLE_MAX) { try { row.push(crypto.createHash('sha256').update(await fsp.readFile(path.join(dir, r))).digest('hex').slice(0, 24)); } catch { throw new Error('unreadable'); } }
      out.push(row);
    }));
    if (out.length > MAX_FILES) throw new Error('too many');
    for (const s of subs) await walk(s);
  }
  try { await walk(''); } catch { return null; }
  return out;
}

module.exports = ({ ctx, platform, settings, runtimeDir, remover, proof, jobActive = () => false, nameOf = id => id, verOf = (id, v) => v,
  layoutOf = () => null, tied = () => true, processTable = async () => null, procCheck = procUsers, linux = process.platform === 'linux', mac = process.platform === 'darwin' }) => {
  const SEP = path.sep;
  const key = p => platform.pathKey(path.resolve(p));
  const inKeys = (d, x) => x === d || x.startsWith(d.endsWith(SEP) ? d : d + SEP);
  const within = (dir, p) => inKeys(key(dir), key(p));                         // as written
  const abs = p => { const x = p ? strip(platform.expand(String(p))) : ''; return x && path.isAbsolute(x) ? path.resolve(x) : null; };
  const isDir = p => { try { const s = fs.lstatSync(p); return s.isDirectory() && !s.isSymbolicLink(); } catch { return false; } };
  const choice = () => (CHOICES.includes(settings().oldVersions) ? settings().oldVersions : 'one');
  const history = () => (settings().history = settings().history || {});
  const pending = () => (Array.isArray(settings().oldPending) ? settings().oldPending : (settings().oldPending = []));
  const made = () => (Array.isArray(settings().made) ? settings().made : (settings().made = []));
  const save = () => { try { ctx.saveConfig(); } catch { /* next time */ } };

  // ---- real places ----
  // the real path; for a path that is not there, its nearest existing folder's real path with the rest added. null:
  // cannot be told (a folder on the way that cannot be read)
  let memo = null;
  function real(p) {
    const a = abs(p); if (!a) return null;
    if (memo && memo.has(a)) return memo.get(a);
    let cur = a; const rest = []; let r = null;
    for (let i = 0; i < 128; i++) {
      try { r = strip(fs.realpathSync.native(cur)); break; } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') break; }
      const up = path.dirname(cur); if (up === cur) break;
      rest.unshift(path.basename(cur)); cur = up;
    }
    const v = r ? path.resolve(r, ...rest) : null;
    if (memo) memo.set(a, v);
    return v;
  }
  const rootGone = p => { const a = abs(p); return !!a && !fs.existsSync(path.parse(a).root); };
  // whether p is inside dir (or is it): 'in', 'no', or '?' when a real place cannot be told
  function rel(dir, p) {
    if (!abs(dir) || !abs(p)) return '?';
    if (within(abs(dir), abs(p))) return 'in';
    const d = real(dir), x = real(p);
    // a path on a drive or share that is not there now cannot be inside a folder on one that is
    if (d && !x && rootGone(p) && key(path.parse(abs(p)).root) !== key(path.parse(d).root)) return 'no';
    if (!d || !x) return '?';
    return inKeys(key(d), key(x)) ? 'in' : 'no';
  }
  const near = (a, b) => rel(a, b) !== 'no';                                   // inside, or cannot tell

  // ---- the marker, the list of files, and the folders RoundHouse made ----
  // when an update has unpacked a copy into a folder it made: the marker, without a list yet
  function mark(dir, engine, version, folder = path.basename(dir)) {
    try { fs.writeFileSync(path.join(dir, MARKER), `${JSON.stringify({ kind: KIND, engine, version: version || null, folder, installedAt: new Date().toISOString(), roundhouse: VERSION, sealed: false }, null, 1)}\n`); return true; }
    catch { return false; }                  // a copy without its marker is only never removed by itself
  }
  function readMarker(dir) { try { return JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8')); } catch { return null; } }
  // once the copy passed its checks, before it is switched to: every file it holds, and its real place, kept. Only a
  // folder with this engine's marker that has no list yet (an update made it); gives whether it is RoundHouse's now.
  async function seal(dir, engine, version) {
    const m = readMarker(dir);
    if (!m || m.kind !== KIND || m.engine !== engine || platform.pathKey(m.folder) !== platform.pathKey(path.basename(dir))) return false;
    if (m.sealed) return mine(engine, dir);
    const files = await listFiles(dir); if (!files) return false;
    const body = JSON.stringify({ v: 1, files });
    try {
      await fsp.writeFile(path.join(dir, LIST), await gzip(body));
      const bytes = files.reduce((a, f) => a + Math.max(0, f[1]), 0);
      await fsp.writeFile(path.join(dir, MARKER), `${JSON.stringify({ ...m, version: version || m.version || null, sealed: true, sealedAt: new Date().toISOString(), count: files.length, bytes, list: LIST, sha256: crypto.createHash('sha256').update(body).digest('hex') }, null, 1)}\n`);
    } catch { return false; }
    const r = real(dir); if (!r) return false;
    settings().made = made().filter(x => key(x.dir) !== key(r)).concat([{ engine, dir: r, at: Date.now() }]).slice(-200);
    save();
    return true;
  }
  // RoundHouse's own copy of this engine: its marker for this folder, sealed, and its real place on the list
  function mine(id, dir) {
    const m = readMarker(dir);
    if (!m || m.kind !== KIND || m.engine !== id || typeof m.folder !== 'string' || platform.pathKey(m.folder) !== platform.pathKey(path.basename(dir))) return false;
    if (!m.sealed || !m.sha256) return false;
    const r = real(dir); if (!r) return false;
    return made().some(x => x.engine === id && key(x.dir) === key(r));
  }
  // what the folder holds now that it did not when it was made: { added, changed } (relative paths), or null when that
  // cannot be told (the list is missing or damaged, the folder cannot be read)
  async function changes(dir) {
    const m = readMarker(dir); if (!m || !m.sealed) return null;
    let then; try { const body = (await gunzip(await fsp.readFile(path.join(dir, LIST)))).toString('utf8'); if (crypto.createHash('sha256').update(body).digest('hex') !== m.sha256) return null; then = JSON.parse(body).files; } catch { return null; }
    const now = await listFiles(dir); if (!now) return null;
    const k = r => (WIN ? r.toLowerCase() : r);
    const was = new Map(then.map(f => [k(f[0]), f]));
    const added = [], changed = []; let bytes = 0;
    for (const f of now) {
      bytes += Math.max(0, f[1]);
      const w = was.get(k(f[0]));
      if (!w) added.push(f[0]);
      else if (w[1] !== f[1] || (f[1] >= 0 && Math.abs((w[2] || 0) - f[2]) > 2) || (w[3] || f[3] ? w[3] !== f[3] : false)) changed.push(f[0]);
    }
    return { added, changed, bytes };
  }
  // The folder of the copy a program belongs to: the nearest folder above it with a marker.
  function copyOf(id, exe) {
    const p = abs(exe); if (!p) return null;
    const rt = runtimeDir();
    let d = path.dirname(p);
    for (let i = 0; i < UP; i++) {
      if (key(d) === key(rt) || path.dirname(d) === d) return null;
      if (fs.existsSync(path.join(d, MARKER))) { const m = readMarker(d); return { dir: d, mine: mine(id, d), version: m && m.version }; }
      d = path.dirname(d);
    }
    return null;
  }

  // ---- what may never be removed ----
  function programsInUse() {
    const out = [];
    for (const m of ctx.engines.load()) {
      if (m.broken) continue;
      const own = ((ctx.config.engines || {})[m.id]) || {};
      const configured = abs(own.exe); if (configured) out.push({ engine: m.id, exe: configured });
      let r = null; try { r = abs(ctx.engines.resolveExe(m, own)); } catch { /* not installed */ }
      if (r) out.push({ engine: m.id, exe: r });
    }
    for (const [id, e] of Object.entries(ctx.config.engines || {})) { const x = abs(e && e.exe); if (x) out.push({ engine: id, exe: x }); }
    return out;
  }
  const currentOf = id => { const all = programsInUse().filter(x => x.engine === id); return all.length ? all[all.length - 1].exe : null; };
  // the folder a program's copy is: its marker's folder, the version folder above bin/Scripts, or its own folder
  function homeOf(exe) {
    const c = copyOf('', exe); if (c) return c.dir;
    const d = path.dirname(exe);
    return /^(bin|scripts)$/i.test(path.basename(d)) ? path.dirname(d) : d;
  }
  function libraryPaths() {
    const out = [];
    let lib = null; try { lib = ctx.lib ? ctx.lib() : null; } catch { /* none */ }
    for (const x of (lib && lib.models) || []) for (const v of [x.file, x.real, x.dir, x.folder, x.path, ...(Array.isArray(x.alsoAt) ? x.alsoAt : [])]) if (typeof v === 'string' && abs(v)) out.push(abs(v));
    return out;
  }
  // Python environments the copy in use runs from: pyvenv.cfg above its program, and up to two folders deep in its copy
  async function pythonsOf(exe) {
    const cfgs = [];
    for (let up = path.dirname(exe), i = 0; i < UP; i++, up = path.dirname(up)) cfgs.push(path.join(up, 'pyvenv.cfg'));
    const home = homeOf(exe);
    const dirsIn = async d => { try { return (await fsp.readdir(d, { withFileTypes: true })).filter(e => e.isDirectory() && !e.isSymbolicLink()).slice(0, 400).map(e => path.join(d, e.name)); } catch { return []; } };
    for (const a of await dirsIn(home)) { cfgs.push(path.join(a, 'pyvenv.cfg')); for (const b of await dirsIn(a)) cfgs.push(path.join(b, 'pyvenv.cfg')); }
    const out = [];
    for (const f of cfgs) {
      let cfg; try { cfg = await fsp.readFile(f, 'utf8'); } catch { continue; }
      for (const m of cfg.matchAll(/^\s*(home|executable|base-executable|base-prefix|prefix)\s*=\s*(.+)$/gim)) if (path.isAbsolute(m[2].trim())) out.push(m[2].trim());
    }
    return out;
  }
  // why a folder may not be removed at all, or null. keep: [{ exe, engine (null: a kept copy), current, why }]
  async function unsafe(dir, keep) {
    memo = new Map();
    try {
      if (!dir || !abs(dir)) return 'not a full path';
      const d = abs(dir); const r = real(d);
      if (!r) return 'its real place cannot be told';
      for (const x of [d, r]) if (path.relative(path.parse(x).root, x).split(path.sep).filter(Boolean).length < 2) return 'too near the top of the drive';
      if (!isDir(d)) return 'not a folder';
      const rt = runtimeDir();
      if (near(d, rt)) return 'holds the folder engines are installed in';
      for (const x of [d, r]) { const rr = real(rt); if (key(path.dirname(x)) === key(rt) || (rr && key(path.dirname(x)) === key(rr))) return 'holds every version of an engine'; }
      const home = os.homedir();
      for (const own of [ctx.DATA, ctx.ROOT]) if (own && (near(d, own) || near(own, d))) return "is one of RoundHouse's own folders";
      if (near(d, home)) return 'holds your home folder';
      for (const n of ['downloads', 'desktop', 'documents', 'pictures', 'videos', 'music', 'onedrive']) { const g = path.join(home, n); if (key(d) === key(g) || (real(g) && key(r) === key(real(g)))) return 'is a general folder'; }
      for (const x of ctx.config.roots || []) if (abs(x) && (near(d, x) || near(x, d))) return 'holds a model folder or is inside one';
      for (const f of libraryPaths()) if (near(d, f)) return 'holds a model in your library';
      for (const k of keep) {
        if (near(d, k.exe)) return k.engine ? `holds ${k.why || 'a program in use'}` : 'holds a copy that is kept';
        if (near(homeOf(k.exe), d)) return k.engine ? `is inside ${k.why || 'a program in use'}` : 'is inside a copy that is kept';
      }
      // the copy in use may run on a Python that lives in this one (a venv made from it)
      for (const k of keep) if (k.current) for (const py of await pythonsOf(k.exe)) if (near(d, py)) return 'holds the Python the copy in use runs on';
      return null;
    } finally { memo = null; }
  }
  // whether anything RoundHouse runs is using a folder now (or might be: an instance that does not say which copy it runs)
  // inJob: asked by the update job itself, which counts as busy for everyone else
  function running(id, dir, inJob) {
    for (const i of ctx.runner.list()) {
      if (i.status !== 'starting' && i.status !== 'ready') continue;
      if (i.engine === id && !i.engineExe) return true;
      const paths = [i.engineExe, i.exe, ...(Array.isArray(i.args) ? i.args : [])].map(String).filter(x => path.isAbsolute(strip(x)));
      if (paths.some(x => near(dir, x))) return true;
    }
    return !inJob && jobActive(id);
  }
  // whether any program on this computer runs from the folder: Linux reads /proc (anything it cannot tell: in use); on
  // Windows the process table Clean up reads, when it can be read (the rename before the delete is the guard otherwise); on
  // macOS what ps lists, and one that cannot be read counts as in use
  async function programsFrom(dir, table) {
    if (linux) { const r = real(dir); if (!r) return true; return (await procCheck(r)) !== 'free'; }
    if (!table) return mac;                              // a Mac lets a folder in use be renamed, so there is no other guard
    const d = key(dir), rd = real(dir) ? key(real(dir)) : d;
    for (const p of table.values()) {
      const exe = p.exe ? key(strip(p.exe)) : '';
      if (exe && (inKeys(d, exe) || inKeys(rd, exe))) return true;
      const cmd = platform.pathKey(String(p.cmd || ''));
      if (cmd && (cmd.includes(d + SEP) || cmd.includes(rd + SEP))) return true;
    }
    return false;
  }

  // ---- found missing: a copy that is gone leaves the history ----
  // Gone only when the program is not there and a folder near it still is: a drive or share that is not there right now
  // (unplugged, not mounted) says nothing about the copy, nor does a mount point with nothing under it.
  function gone(exe) {
    const x = abs(exe); if (!x || fs.existsSync(x)) return false;
    let d = path.dirname(x);
    for (let i = 0; !fs.existsSync(d); i++) { const up = path.dirname(d); if (up === d || i > 128) return false; d = up; }
    if (path.dirname(d) === d) return false;
    if (!WIN && /^\/(media|mnt|run\/media|Volumes)(\/[^/]+)?$/.test(d)) return false;
    return true;
  }
  function prune(id) {
    const h = history()[id]; if (!Array.isArray(h) || !h.length) return false;
    const left = h.filter(e => !gone(e.exe));
    if (left.length === h.length) return false;
    history()[id] = left; save(); return true;
  }
  function forget(id, dir) {
    const h = history()[id] || [];
    history()[id] = h.filter(e => { const x = abs(e.exe); return !x || !within(dir, x); });
    settings().oldPending = pending().filter(p => !(p.engine === id && key(p.dir) === key(dir)));
    const r = real(dir) || abs(dir);
    settings().made = made().filter(x => key(x.dir) !== key(dir) && key(x.dir) !== key(r));
    save();
  }

  // ---- what the current choice removes for one engine ----
  // Each history entry whose copy is RoundHouse's own: under 'one' all but the first (the copy just replaced), under
  // 'none' the first too, once the copy in use has become ready here since the switch (needsProof); for an engine whose
  // starts cannot be tied to a copy, 'none' is 'one'. An entry the update said to keep (hold) is listed with its reason.
  const effective = (id, ch = choice()) => (ch === 'none' && !tied(id) ? 'one' : ch);
  function candidates(id, ch = choice()) {
    const c0 = effective(id, ch); if (c0 === 'all') return [];
    const h = history()[id] || []; const out = [];
    h.forEach((e, i) => {
      if (i === 0 && c0 === 'one') return;
      const c = copyOf(id, e.exe); if (!c || !c.mine) return;
      if (out.some(o => key(o.dir) === key(c.dir))) return;
      out.push({ engine: id, exe: e.exe, dir: c.dir, version: e.version || c.version || null, at: e.at || 0, needsProof: i === 0, hold: e.keep || null });
    });
    return out;
  }
  function keepList(id, removing) {
    const keep = programsInUse().map(x => ({ ...x, current: x.engine === id, why: x.engine === id ? 'the copy in use' : `${nameOf(x.engine)}'s program` }));
    for (const [eid, h] of Object.entries(history())) for (const e of h || []) {
      const x = abs(e.exe); if (!x || removing.some(r => within(r.dir, x) && r.engine === eid)) continue;
      keep.push({ exe: x, engine: null });
    }
    return keep;
  }
  // a start on the copy in use since the switch; a switch whose time is not known is never proven
  const proven = (id, since) => { const cur = currentOf(id); return !!(since > 0 && cur && proof && proof.copyReady(id, cur) > since); };
  async function sizeOf(p) { const f = await listFiles(p); return f ? f.reduce((a, x) => a + Math.max(0, x[1]), 0) : 0; }
  function addPending(c, extra) {
    const list = pending().filter(p => !(p.engine === c.engine && key(p.dir) === key(c.dir)));
    list.push({ engine: c.engine, dir: c.dir, exe: c.exe, version: c.version, waiting: false, at: Date.now(), ...extra });
    settings().oldPending = list.slice(-50);
  }
  const HOLD = { lacking: 'it has files the copy after it did not have (the update said so)', settings: 'it holds your settings, which the new version did not take over' };
  // Tries to remove one copy: { removed, bytes } | { waiting } | { busy } | { partial } | { refused, user, files }
  async function removeOne(c, all, inJob, look) {
    if (c.hold) return { refused: HOLD[c.hold] || 'the update said to keep it', user: true };
    if (c.needsProof && !proven(c.engine, c.at)) { addPending(c, { waiting: true }); return { waiting: true }; }
    const why = await unsafe(c.dir, keepList(c.engine, all));
    if (why) { settings().oldPending = pending().filter(p => key(p.dir) !== key(c.dir)); return { refused: why }; }
    const ch = await changes(c.dir);
    if (!ch) return { refused: 'what it holds could not be compared with what RoundHouse put there', user: true };
    if (ch.added.length || ch.changed.length) return { refused: 'it holds files added or changed since it was installed', user: true, files: [...ch.added, ...ch.changed].slice(0, 5), count: ch.added.length + ch.changed.length };
    if (running(c.engine, c.dir, inJob) || await programsFrom(c.dir, await look())) { addPending(c); return { busy: true }; }
    const r = await remover(c.dir);
    if (r && r.ok) { forget(c.engine, c.dir); return { removed: true, bytes: ch.bytes }; }
    if (r && r.partial) {                        // renamed, then not all of it could be deleted: the rest is tried again
      forget(c.engine, c.dir); addPending({ ...c, dir: r.left }, { partial: true, from: c.dir }); return { partial: true };
    }
    addPending(c); return { busy: true };
  }
  function lookOnce() { let t; return async () => { if (t === undefined) { try { t = linux ? null : await processTable(); } catch { t = null; } } return t; }; }
  async function run(list, inJob = false) {
    const out = { removed: [], waiting: [], busy: [], partial: [], refused: [], kept: [], untied: [], freed: 0 };
    const going = list.filter(c => !c.hold && (!c.needsProof || proven(c.engine, c.at)));
    const look = lookOnce();
    for (const c of list) {
      let r; try { r = await removeOne(c, going, inJob, look); } catch (e) { r = { refused: `it could not be looked at: ${e.message}` }; }
      const item = { engine: c.engine, name: nameOf(c.engine), version: c.version ? verOf(c.engine, c.version) : null, dir: c.dir };
      if (r.removed) { out.removed.push({ ...item, bytes: r.bytes }); out.freed += r.bytes; }
      else if (r.waiting) out.waiting.push(item);
      else if (r.busy) out.busy.push(item);
      else if (r.partial) out.partial.push(item);
      else if (r.user) out.kept.push({ ...item, why: r.refused, files: r.files || [], count: r.count || 0 });
      else out.refused.push({ ...item, why: r.refused });
    }
    save(); return out;
  }
  const merge = (a, b) => { for (const k of Object.keys(a)) a[k] = k === 'freed' ? a.freed + b.freed : a[k].concat(b[k]); return a; };
  // after an update switched to a new copy, and for "Remove them now": the current choice, applied
  async function apply(id, { inJob = false } = {}) {
    prune(id); const r = await run(candidates(id), inJob);
    if (choice() === 'none' && !tied(id)) r.untied.push({ engine: id, name: nameOf(id) });
    return r;
  }
  async function applyAll() {
    const all = { removed: [], waiting: [], busy: [], partial: [], refused: [], kept: [], untied: [], freed: 0 };
    for (const id of Object.keys(history())) { if (jobActive(id)) continue; merge(all, await apply(id)); }
    return all;
  }
  // Later: the copies that were due but in use, waiting for the new copy to run a model, or partly removed. Only what the
  // current choice still removes: a looser choice made since then keeps them. onlyWaiting: just those waiting for proof.
  async function retry({ onlyWaiting = false } = {}) {
    const list = pending().slice(); if (!list.length) return null;
    const due = []; const out = { removed: [], waiting: [], busy: [], partial: [], refused: [], kept: [], untied: [], freed: 0 };
    for (const p of list) {
      if (onlyWaiting && !p.waiting) continue;
      if (jobActive(p.engine)) continue;
      if (p.partial) { await leftover(p, out); continue; }
      prune(p.engine);
      const c = candidates(p.engine).find(x => key(x.dir) === key(p.dir));
      if (!c) { settings().oldPending = pending().filter(x => x !== p); continue; }
      due.push(c);
    }
    if (due.length) merge(out, await run(due));
    save();
    return out.removed.length ? out : null;
  }
  const LEFT = /\.sbclean-\d+$/;
  // what is left of a copy whose removal stopped halfway: removed again, with the same checks
  async function leftover(p, out) {
    const drop = () => { settings().oldPending = pending().filter(x => x !== p); };
    if (!LEFT.test(p.dir) || !fs.existsSync(p.dir)) return drop();
    if (await unsafe(p.dir, keepList(p.engine, []))) return drop();
    if (running(p.engine, p.dir, false) || await programsFrom(p.dir, await lookOnce()())) return;
    const bytes = await sizeOf(p.dir);
    const r = await remover(p.dir, { renamed: true });
    if (r && r.ok) { drop(); out.removed.push({ engine: p.engine, name: nameOf(p.engine), version: p.version || null, dir: p.dir, bytes }); out.freed += bytes; }
  }
  // a choice changed: pending removals the new choice would not make are dropped (a stricter one adds none by itself)
  function setChoice(v) {
    if (!CHOICES.includes(v)) throw Object.assign(new Error('Choose all, one or none.'), { status: 400 });
    settings().oldVersions = v;
    settings().oldPending = pending().filter(p => p.partial || candidates(p.engine, v).some(c => key(c.dir) === key(p.dir)));
    save();
  }

  // ---- copies the user decides about, on the Clean up page ----
  // An old copy RoundHouse did not make is offered only when its folder is exactly where an update of this engine would
  // have put it: the program's own folder (or the version folder above its bin/Scripts, or above the program's place in
  // the plug-in's update layout), named like a version, inside the engine's folder of versions; and only when it holds no
  // model and nothing plainly not an engine's. Nothing above that folder is ever offered.
  const VERSIONISH = /^[vb]?\d+(?:\.\d+)*(?:[-+.][\w.]+)?$/i;
  function layoutFolder(id, exe) {
    const x = abs(exe); const L = layoutOf(id); if (!x || !L) return null;
    const d = path.dirname(x); const tries = [d];
    if (/^(bin|scripts)$/i.test(path.basename(d))) tries.push(path.dirname(d));
    for (const r of L.exeRels || []) {                 // the plug-in's update layout: <version>\venv\Scripts\vllm.exe
      const tail = path.join(...r.split(/[\\/]/).filter(Boolean));
      if (tail.includes(SEP) && platform.pathKey(x).endsWith(platform.pathKey(SEP + tail))) tries.push(x.slice(0, x.length - tail.length - 1));
    }
    for (const t of tries.reverse()) {
      if (!VERSIONISH.test(path.basename(t))) continue;
      if ((L.parents || []).some(par => key(path.dirname(t)) === key(par) || (real(path.dirname(t)) && real(par) && key(real(path.dirname(t))) === key(real(par))))) return t;
    }
    return null;
  }
  // what a folder holds that says it is not only an engine: a model or one of the user's documents; and its size and count
  async function looksLikeEngine(dir) {
    const files = await listFiles(dir); if (!files) return { ok: false, why: 'it could not be looked through' };
    let bytes = 0; const odd = [];
    for (const [r, s] of files) { bytes += Math.max(0, s); const n = r.split('/').pop(); if (MODEL_FILE.test(n) || NOT_ENGINE.test(n) || (NOTES.test(n) && !RELEASE_DOC.test(r)) || (/\.bin$/i.test(n) && s > BIG_BIN)) odd.push(r); }
    return odd.length ? { ok: false, why: `it holds ${odd.slice(0, 3).join(', ')}${odd.length > 3 ? ` and ${odd.length - 3} more` : ''}` } : { ok: true, bytes, count: files.length };
  }
  async function older() {
    const out = []; const inUse = programsInUse();
    const keepFor = (id, dir) => [...inUse.map(p => ({ ...p, current: p.engine === id, why: p.engine === id ? 'the copy in use' : `${nameOf(p.engine)}'s program` })),
      ...Object.entries(history()).flatMap(([, h]) => (h || []).map(e => abs(e.exe)).filter(x => x && !within(dir, x)).map(exe => ({ exe, engine: null })))];
    // RoundHouse's own copies that the setting would remove but that hold the user's files
    for (const id of Object.keys(history())) {
      prune(id);
      for (const c of candidates(id)) {
        if (out.some(o => key(o.path) === key(c.dir))) continue;
        const ch = c.hold ? null : await changes(c.dir);
        if (!c.hold && ch && !ch.added.length && !ch.changed.length) continue;
        if (await unsafe(c.dir, keepFor(id, c.dir))) continue;
        const files = await listFiles(c.dir); if (!files) continue;
        const note = c.hold ? `Kept because ${HOLD[c.hold] || 'the update said to keep it'}.`
          : ch ? `Kept because it holds files added or changed since RoundHouse installed it: ${[...ch.added, ...ch.changed].slice(0, 3).join(', ')}${ch.added.length + ch.changed.length > 3 ? ` and ${ch.added.length + ch.changed.length - 3} more` : ''}.`
            : 'Kept because what it holds could not be compared with what RoundHouse put there.';
        out.push({ path: c.dir, engine: id, name: nameOf(id), version: c.version ? verOf(id, c.version) : null, inUse: running(id, c.dir), bytes: files.reduce((a, f) => a + Math.max(0, f[1]), 0), files: files.length, note, kind: 'old-copy' });
      }
    }
    // copies RoundHouse did not make
    for (const id of Object.keys(history())) {
      for (const e of history()[id] || []) {
        const x = abs(e.exe); if (!x || !fs.existsSync(x)) continue;
        const c = copyOf(id, x); if (c && c.mine) continue;              // RoundHouse's own: the setting decides
        const dir = layoutFolder(id, x); if (!dir || out.some(o => key(o.path) === key(dir))) continue;
        if (await unsafe(dir, keepFor(id, dir))) continue;
        const look = await looksLikeEngine(dir); if (!look.ok) continue;
        out.push({ path: dir, engine: id, name: nameOf(id), version: e.version ? verOf(id, e.version) : path.basename(dir), inUse: running(id, dir), bytes: look.bytes, files: look.count, note: null, kind: 'old-copy' });
      }
    }
    // what is left of a copy whose removal stopped halfway
    for (const p of pending()) {
      if (!p.partial || !LEFT.test(p.dir) || !fs.existsSync(p.dir) || out.some(o => key(o.path) === key(p.dir))) continue;
      if (await unsafe(p.dir, keepFor(p.engine, p.dir))) continue;
      const files = await listFiles(p.dir); if (!files) continue;
      out.push({ path: p.dir, engine: p.engine, name: nameOf(p.engine), version: p.version ? verOf(p.engine, p.version) : null, inUse: running(p.engine, p.dir), bytes: files.reduce((a, f) => a + Math.max(0, f[1]), 0), files: files.length, note: 'Partly removed: the rest could not be deleted then.', kind: 'old-leftover' });
    }
    return out;
  }
  // the user ticked one on the Clean up page: the same checks as any removal, then removed and forgotten
  async function removeChosen(item) {
    const dir = abs(item.path); if (!dir) return { ok: false, why: 'not a full path' };
    const listed = (await older()).find(o => key(o.path) === key(dir));
    if (!listed) return { ok: false, why: 'it is no longer offered' };
    const keep = [...programsInUse().map(p => ({ ...p, current: p.engine === listed.engine, why: p.engine === listed.engine ? 'the copy in use' : `${nameOf(p.engine)}'s program` })),
      ...Object.entries(history()).flatMap(([, h]) => (h || []).map(e => abs(e.exe)).filter(x => x && !within(dir, x)).map(exe => ({ exe, engine: null })))];
    const why = await unsafe(dir, keep); if (why) return { ok: false, why };
    if (running(listed.engine, dir, false) || await programsFrom(dir, await lookOnce()())) return { ok: false, why: 'in use' };
    const r = await remover(dir, { renamed: listed.kind === 'old-leftover' });
    if (r && r.ok) {
      if (listed.kind === 'old-leftover') settings().oldPending = pending().filter(p => key(p.dir) !== key(dir)); else forget(listed.engine, dir);
      save(); return { ok: true, bytes: listed.bytes };
    }
    if (r && r.partial) { forget(listed.engine, dir); addPending({ engine: listed.engine, dir: r.left, version: listed.version }, { partial: true, from: dir }); save(); return { ok: false, why: 'partly removed' }; }
    return { ok: false, why: (r && r.why) || 'in use' };
  }

  // ---- what the window shows ----
  let usageCache = null, usageRun = null;
  async function usage(fresh) {
    if (!fresh && usageCache && Date.now() - usageCache.at < 60000) return usageCache;
    if (usageRun) return usageRun;
    usageRun = (async () => {
      let marked = 0, unmarked = 0, count = 0; const seen = new Set();
      for (const [id, h] of Object.entries(history())) for (const e of h || []) {
        const x = abs(e.exe); if (!x || !fs.existsSync(x)) continue;
        const c = copyOf(id, x); const dir = c && c.mine ? c.dir : layoutFolder(id, x);
        if (!dir || seen.has(key(dir))) continue; seen.add(key(dir));
        const cur = currentOf(id); if (cur && within(dir, cur)) continue;
        const n = await sizeOf(dir); count++;
        if (c && c.mine) marked += n; else unmarked += n;
      }
      usageCache = { at: Date.now(), marked, unmarked, count };
      return usageCache;
    })().finally(() => { usageRun = null; });
    return usageRun;
  }
  const size = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
  const list = xs => (xs.length === 1 ? xs[0] : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  // a few plain sentences for an update's result
  function say(r) {
    if (!r) return null;
    const bits = [];
    const v = x => (x.version ? ` (${x.version})` : '');
    if (r.removed.length === 1) bits.push(`The old copy${v(r.removed[0])} was removed: ${size(r.freed)} freed.`);
    else if (r.removed.length) bits.push(`${r.removed.length} old copies were removed: ${size(r.freed)} freed.`);
    if (r.waiting.length) bits.push(`The copy it replaced${v(r.waiting[0])} is kept until the new one has started a model.`);
    if (r.busy.length) bits.push(`${r.busy.length === 1 ? `An old copy${v(r.busy[0])} is` : `${r.busy.length} old copies are`} in use, so RoundHouse removes ${r.busy.length === 1 ? 'it' : 'them'} later.`);
    for (const x of r.partial || []) bits.push(`The old copy${v(x)} was only partly removed: some files could not be deleted. RoundHouse tries the rest again later, and it is listed under Clean up.`);
    for (const x of r.kept || []) bits.push(`The old copy${v(x)} is kept because ${x.why}${x.files && x.files.length ? ` (${list(x.files.slice(0, 3))}${x.count > 3 ? ` and ${x.count - 3} more` : ''})` : ''}. You can remove it on the Storage page under Clean up.`);
    for (const x of r.untied || []) bits.push(`${x.name} runs as a service, so RoundHouse cannot tell which copy started a model: Keep none works as Keep one for it, and the copy it replaced is kept.`);
    return bits.join(' ') || null;
  }
  // what an update's confirmation says will happen to the copy in use now
  function planSay(id, current) {
    const ch = effective(id); if (!current || ch === 'all') return null;
    const c = copyOf(id, current);
    const older = (history()[id] || []).some(e => { const x = copyOf(id, e.exe); return x && x.mine; });
    const rest = older ? ' Older copies RoundHouse installed are removed, unless they hold files added since.' : '';
    const svc = choice() === 'none' && !tied(id) ? ` ${nameOf(id)} runs as a service, so Keep none works as Keep one for it.` : '';
    if (!c || !c.mine) return `Your current copy stays where it is: RoundHouse did not install it, so it never removes it.${rest}${svc}`;
    if (ch === 'one') return `Your current copy stays, so you can switch back.${rest}${svc}`;
    return `Your current copy is removed once the new one has started a model, unless it holds files added since. Until then you can switch back.${rest}`;
  }

  return { MARKER, LIST, mark, seal, readMarker, changes, copyOf, mine, choice, setChoice, candidates, apply, applyAll, retry, prune, forget, older, removeChosen, usage, say, planSay, unsafe, list, real,
    pending: () => pending().slice() };
};
module.exports.procUsers = procUsers;
module.exports.listFiles = listFiles;
module.exports.REGEN = { dir: REGEN_DIR, file: REGEN_FILE };
