'use strict';
// Engines already on this computer: every copy of every engine, wherever it was put, found and tried.
//
//   Where it looks  - the folders on PATH, programs that are running, the usual install folders, and every fixed drive a
//                     few folders deep (model folders, system folders, Git and package caches are skipped).
//   What it finds   - an engine's own program by its file name (llama-server.exe, ollama.exe, ...), and for engines run
//                     through Python, a Python environment that holds the engine (llama_cpp, text-generation-webui, ...).
//   Proof           - each copy is tried with its plug-in's own check, and its version is read, so only copies that
//                     start are offered for use.
//
// Then, per copy: use it (RoundHouse points the engine at it where it is), install a fresh copy beside it, replace it
// (a fresh copy is installed, and this one is removed once the fresh one works), remove it, or leave it alone.
// Removing never deletes outright: a folder goes to the Recycle Bin, a Python package is uninstalled from its own
// environment, and a program that was installed with an installer is removed with its own uninstaller. A copy that is
// running, that RoundHouse uses, or whose folder also holds models is never removed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const MIN = 60000;
const OUTPUT = /^(bin|scripts|release|debug|x64|x86_64|win64)$/i;      // folders that only hold a program's files
const GENERIC = /^(python[\d.]*w?|pythonw|py|wsl|docker|podman|node|bash|sh|cmd|powershell|pwsh|uv|uvx|conda)(\.exe)?$/i;
const MODEL_EXT = /\.(gguf|safetensors|ckpt|pt|pth|onnx|bin|mlx|nemo|engine|plan)$/i;
// folders that are never walked into: system, caches, source control, model stores
const SKIP = new Set(['windows', '$recycle.bin', 'system volume information', '$windows.~bt', '$windows.~ws', '$winreagent', 'recovery', 'perflogs', 'msocache',
  'windowsapps', 'winsxs', 'node_modules', '.git', '.svn', '.hg', '__pycache__', 'site-packages', 'dist-packages', 'include', 'temp', 'tmp', 'packages',
  'models', 'blobs', 'snapshots', 'datasets', '.cache', 'cache', 'caches', 'logs', '.npm', '.nuget', '.cargo', '.rustup', 'go', '.gradle', '.m2',
  'crashdumps', 'inetcache', 'webcache', 'history', 'd3dscache', 'nvidia corporation', 'steamapps', 'epic games', 'microsoft visual studio']);
// Python engines: the plug-in's check needs the right environment, so a Python found while walking is only tried for an
// engine when that environment or the folder around it holds the engine's files
const sitePackages = py => { const d = path.dirname(py); const root = /^(scripts|bin)$/i.test(path.basename(d)) ? path.dirname(d) : d;
  return [path.join(root, 'Lib', 'site-packages'), path.join(root, 'lib', 'site-packages')]; };
const hasPkg = (py, name) => sitePackages(py).some(s => fs.existsSync(path.join(s, name)));
const upward = (py, test, n = 5) => { let d = path.dirname(py); for (let i = 0; i < n; i++) { if (test(d)) return d; const up = path.dirname(d); if (up === d) break; d = up; } return null; };
const PY_ENGINES = {
  'llama-cpp-python': { test: py => hasPkg(py, path.join('llama_cpp', 'server')), pkg: 'llama-cpp-python' },
  textgen: { test: py => fs.existsSync(path.join(path.dirname(py), '..', 'server.py')) && fs.existsSync(path.join(path.dirname(py), '..', 'modules')), project: py => path.resolve(path.dirname(py), '..') },
  tabbyapi: { test: py => fs.existsSync(path.join(path.dirname(py), '..', '..', 'main.py')) && hasPkg(py, 'exllamav3'), project: py => path.resolve(path.dirname(py), '..', '..') },
  polystrata: { test: py => !!upward(py, d => fs.existsSync(path.join(d, 'polystrata.py')) && fs.existsSync(path.join(d, 'serve', 'server.py'))), project: py => upward(py, d => fs.existsSync(path.join(d, 'polystrata.py'))) },
  speedy: { test: py => !!upward(py, d => fs.existsSync(path.join(d, 'SPEEDY.md')) && fs.existsSync(path.join(d, 'serve', 'server.py'))), project: py => upward(py, d => fs.existsSync(path.join(d, 'SPEEDY.md'))) },
  'project-maya': { test: py => !!upward(py, d => fs.existsSync(path.join(d, 'maya.py')) && fs.existsSync(path.join(d, 'serve', 'server.py'))), project: py => upward(py, d => fs.existsSync(path.join(d, 'maya.py'))) },
};

// other apps keep their own private copies of engines (LM Studio's llama.cpp backends, Unsloth Studio's builds): those
// can be used, but never removed, since that would break the app they belong to
const APPS = [[/[\\/]\.lmstudio[\\/]|[\\/]LM Studio[\\/]/i, 'LM Studio'], [/[\\/]\.unsloth[\\/]/i, 'Unsloth Studio'], [/[\\/]jan[\\/]|[\\/]\.jan[\\/]/i, 'Jan'],
  [/[\\/]ComfyUI[^\\/]*[\\/]/i, 'ComfyUI'], [/[\\/]open-?webui[^\\/]*[\\/]/i, 'Open WebUI'], [/[\\/]gpt4all[\\/]/i, 'GPT4All'], [/[\\/]Msty[\\/]/i, 'Msty'],
  [/[\\/]AnythingLLM[^\\/]*[\\/]/i, 'AnythingLLM'], [/[\\/]Pinokio[\\/]|[\\/]pinokio[\\/]/i, 'Pinokio'], [/[\\/]stability matrix[\\/]|[\\/]StabilityMatrix[\\/]/i, 'Stability Matrix']];
const partOf = exe => { const hit = APPS.find(([re]) => re.test(exe)); return hit ? hit[1] : null; };
// a program that is also a library other projects install with them: only a copy in a folder named for it counts
const LIBRARY = { 'transformers-serve': /transformers/i };

module.exports = ctx => {
  const { platform } = ctx; const WIN = platform.WIN;
  const FILE = path.join(ctx.DATA, 'engine-scan.json');
  const key = p => platform.pathKey(path.resolve(p));
  let state = { at: 0, copies: [], ignored: {}, apps: [] };
  try { const s = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (s && Array.isArray(s.copies)) state = { ...state, ...s }; } catch { /* never scanned */ }
  const save = () => { try { fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(state)); fs.renameSync(`${FILE}.tmp`, FILE); } catch (e) { console.error('Engine scan: not saved:', e.message); } };
  let scan = null;                                    // { started, phase, dirs, found, abort }
  const busy = new Map();                             // engine id + path key -> { what, status, error, jobId }
  const upd = () => (ctx.features().find(f => f.name === 'updates') || null);

  // ---- what to look for ----
  function targets() {
    const byName = new Map(); const py = [];
    let SOURCES = {}; try { SOURCES = require('./updates/sources'); } catch { /* none */ }
    for (const m of ctx.engines.load()) {
      if (m.broken) continue;
      if (PY_ENGINES[m.id]) { py.push(m); continue; }
      const names = new Set();
      for (const c of (m.executable && m.executable.candidates) || []) { const b = path.basename(String(c).replace(/\\/g, '/')); if (b && !GENERIC.test(b) && !/[{}%]/.test(b)) names.add(WIN && !/\.\w{2,4}$/.test(b) ? `${b}.exe` : b); }
      if (SOURCES[m.id] && SOURCES[m.id].exe && !GENERIC.test(SOURCES[m.id].exe)) names.add(SOURCES[m.id].exe);
      for (const n of names) { const k = n.toLowerCase(); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(m.id); }
    }
    return { byName, py };
  }

  // ---- where to look ----
  function roots() {
    const out = []; const add = (p, depth) => { if (p && fs.existsSync(p)) out.push({ p: path.resolve(p), depth }); };
    for (const d of String(process.env.PATH || '').split(path.delimiter)) add(d, 0);
    const home = os.homedir();
    if (WIN) {
      const L = process.env.LOCALAPPDATA, A = process.env.APPDATA;
      add(path.join(L || '', 'Programs'), 3); add(L, 3); add(A, 3); add(home, 6);
      add(process.env.ProgramFiles, 4); add(process.env['ProgramFiles(x86)'], 3); add(process.env.ProgramData, 3);
      for (let c = 67; c <= 90; c++) { const d = `${String.fromCharCode(c)}:\\`; try { fs.accessSync(d); add(d, 5); } catch { /* no such drive */ } }
    } else {
      add(home, 5); add('/opt', 4); add('/usr/local', 3); if (process.platform === 'darwin') { add('/Applications', 4); add('/opt/homebrew/bin', 0); add(path.join(home, 'Library', 'Application Support'), 4); }
    }
    return out;
  }
  function skipped() {
    const s = new Set((ctx.config.roots || []).map(r => key(r)));
    for (const p of [ctx.DATA, path.join(ctx.ROOT, 'node_modules'), process.env.TEMP, process.env.TMP, os.tmpdir()]) if (p) s.add(key(p));
    return s;
  }

  // ---- the walk: breadth first, many folders at once, with a time and size limit ----
  async function walk(onFile, signal, progress) {
    const skip = skipped(); const seen = new Set(); const queue = roots().map(r => ({ dir: r.p, left: r.depth }));
    const until = Date.now() + 3 * MIN; let dirs = 0;
    const one = async ({ dir, left }) => {
      const k = key(dir); if (seen.has(k) || skip.has(k)) return; seen.add(k); dirs++;
      let ents; try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (e.isFile()) onFile(path.join(dir, e.name), e.name);
        else if (left > 0 && e.isDirectory() && !e.isSymbolicLink()) {
          const n = e.name.toLowerCase(); if (SKIP.has(n) || n.includes('.broken-') || (n.startsWith('.') && !/^\.(lmstudio|ollama|local|venv|venvs|pyenv|conda|docker|bin)$/.test(n) && left < 5)) continue;
          queue.push({ dir: path.join(dir, e.name), left: left - 1 });
        }
      }
    };
    while (queue.length) {
      if (signal.aborted) throw new Error('cancelled');
      if (Date.now() > until || dirs > 600000) { progress.cut = true; break; }
      await Promise.all(queue.splice(0, 48).map(one)); progress.dirs = dirs;
    }
  }

  // apps installed with an installer, and running programs (Windows)
  function windowsFacts() {
    if (!WIN) return Promise.resolve({ apps: [], procs: [] });
    const ps = `$ErrorActionPreference='SilentlyContinue'
$apps = Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object { $_.DisplayName -and $_.UninstallString } | ForEach-Object { [pscustomobject]@{ name=$_.DisplayName; loc=$_.InstallLocation; icon=$_.DisplayIcon; un=$_.UninstallString; quiet=$_.QuietUninstallString } }
$procs = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { [pscustomobject]@{ pid=$_.ProcessId; exe=$_.ExecutablePath } }
[pscustomobject]@{ apps=@($apps); procs=@($procs) } | ConvertTo-Json -Depth 3 -Compress`;
    return new Promise(resolve => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 60000, maxBuffer: 32 << 20 }, (e, out) => {
      try { const j = JSON.parse(String(out)); resolve({ apps: [].concat(j.apps || []), procs: [].concat(j.procs || []) }); } catch { resolve({ apps: [], procs: [] }); }
    }));
  }
  const appDir = a => { const loc = String(a.loc || '').replace(/^"|"$/g, '').trim(); if (loc) return loc;
    const icon = String(a.icon || '').replace(/,\s*-?\d+$/, '').replace(/^"|"$/g, '').trim(); return icon && /\.exe$/i.test(icon) ? path.dirname(icon) : ''; };
  const within = (p, dir) => { const a = key(p), b = key(dir).replace(/[\\/]+$/, ''); return !!b && (a === b || a.startsWith(b + path.sep)); };
  const appOf = exe => state.apps.filter(a => appDir(a) && within(exe, appDir(a)) && key(appDir(a)).length > 4).sort((x, y) => appDir(y).length - appDir(x).length)[0] || null;

  // ---- versions: "b6123", "0.8.0", "v1.2.3 (build 4)" ----
  function vkey(v) {
    const s = String(v || ''); const b = s.match(/\bb(?:uild\s*)?(\d{3,6})\b/) || s.match(/^(\d{3,6})\b(?!\.)/); if (b) return [+b[1]];
    const m = s.match(/(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?/); return m ? m.slice(1).filter(x => x != null).map(Number) : null;
  }
  function vcmp(a, b) { const x = vkey(a), y = vkey(b); if (!x || !y) return 0; for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; }

  // ---- the scan ----
  async function runScan() {
    const signal = scan.abort.signal; const { byName, py } = targets(); const hits = new Map();     // key -> { exe, ids:Set }
    const hit = (exe, id) => { const k = `${id}|${key(exe)}`; if (!hits.has(k)) hits.set(k, { exe: path.resolve(exe), id }); };
    const consider = (full, name) => {
      const n = name.toLowerCase(); const ids = byName.get(n); if (ids) for (const id of ids) hit(full, id);
      if (/^python(\d[\d.]*)?(\.exe)?$/i.test(name)) for (const m of py) { try { if (PY_ENGINES[m.id].test(full)) hit(full, m.id); } catch { /* unreadable */ } }
    };
    scan.phase = 'Looking at installed programs'; const facts = await windowsFacts(); state.apps = facts.apps;
    for (const p of facts.procs) consider(p.exe, path.basename(p.exe));
    // what each plug-in already points at, and what RoundHouse put in its own runtime folder
    for (const m of ctx.engines.load()) { const exe = ctx.engines.resolveExe(m, ctx.config.engines[m.id] || {}); if (exe && fs.existsSync(exe)) consider(exe, path.basename(exe)); }
    scan.phase = 'Looking through the drives'; await walk(consider, signal, scan);
    scan.phase = 'Trying each copy'; scan.found = hits.size;
    const list = [...hits.values()].filter(c => !LIBRARY[c.id] || LIBRARY[c.id].test(path.relative(path.parse(c.exe).root, path.dirname(path.dirname(c.exe))))); const copies = []; let i = 0;
    const work = async () => { while (i < list.length) {
      if (signal.aborted) throw new Error('cancelled');
      const c = list[i++]; const m = ctx.manifestOf(c.id); if (!m) continue;
      let ok = false, why = '', version = null;
      try { const d = await ctx.engines.detect(m, c.exe, true); ok = !!d.ok; why = ok ? '' : (ctx.engines.detectProblem(m, d) || 'Its check did not pass.'); } catch (e) { why = e.message; }
      if (ok) { const lack = ctx.engines.missing(m, c.exe); if (lack) { ok = false; why = lack.why; } }
      if (ok) { const IC = require('../installcheck'); const v = IC.verdict(m, c.exe, await IC.check(m, c.exe)); if (v.block) { ok = false; why = v.problem; } }
      if (ok && Array.isArray(m.version)) { try { version = await ctx.engines.version(m, c.exe); } catch { /* no version */ } }
      if (version && (/error|unknown|usage|not found|traceback/i.test(version) || !/\d+\.\d+|\d{3,}/.test(version.replace(/\([^)]*\)/g, '')))) version = null;
      copies.push({ id: c.id, exe: c.exe, ok, why: String(why || '').slice(0, 300), version, size: null });
      scan.tried = (scan.tried || 0) + 1;
    } };
    await Promise.all([work(), work(), work(), work()]);
    // one program that passes the check of two plug-ins (llama-server.exe of llama.cpp and ik_llama.cpp) belongs to the first
    const order = new Map(ctx.engines.load().map((m, n) => [m.id, n])); const uses = new Map();
    for (const m of ctx.engines.load()) { const x = ctx.engines.resolveExe(m, ctx.config.engines[m.id] || {}); if (x && ctx.config.engines[m.id] && ctx.config.engines[m.id].exe) uses.set(key(x), m.id); }
    const owner = new Map(); for (const c of copies.filter(c => c.ok).sort((a, b) => order.get(a.id) - order.get(b.id))) if (!owner.has(key(c.exe))) owner.set(key(c.exe), uses.get(key(c.exe)) || c.id);
    state.copies = copies.filter(c => !c.ok || owner.get(key(c.exe)) === c.id || !copies.some(o => o.ok && o.id === owner.get(key(c.exe)) && key(o.exe) === key(c.exe)));
    state.copies = state.copies.filter(c => c.ok || !state.copies.some(o => o.ok && key(o.exe) === key(c.exe)));   // a failed check for a plug-in that is not its own is not news
    state.at = Date.now(); state.cut = !!scan.cut; save();
  }
  function startScan() {
    if (scan && !scan.endedAt) return;
    scan = { started: Date.now(), phase: 'Starting', dirs: 0, found: 0, tried: 0, abort: new AbortController() };
    runScan().then(() => { scan.endedAt = Date.now(); scan.error = null; }, e => { scan.endedAt = Date.now(); scan.error = e.message === 'cancelled' ? null : e.message; if (e.message !== 'cancelled') console.error('Engine scan failed:', e.stack || e.message); });
  }

  // ---- removing a copy: how, and whether it is safe ----
  const runtime = () => { const u = upd(); try { return u ? u.runtimeDir() : path.resolve(ctx.ROOT, '..', 'runtime'); } catch { return path.resolve(ctx.ROOT, '..', 'runtime'); } };
  const pkgOf = m => {
    if (PY_ENGINES[m.id] && PY_ENGINES[m.id].pkg) return PY_ENGINES[m.id].pkg;
    const a = m.install && m.install.auto; const steps = (a && (a.steps || (a.windows && a.windows.steps))) || [];
    const py = steps.map(x => x && (x.python || x['wsl-python'])).find(x => x && Array.isArray(x.packages));
    const first = py && py.packages.find(p => !/[{}\\/]/.test(p)); return first ? first.replace(/\[.*$/, '').replace(/[<>=!~ ].*$/, '') : null;
  };
  function protectedDir(d) {
    const h = os.homedir(); const L = process.env.LOCALAPPDATA || '', A = process.env.APPDATA || '';
    const fixed = [h, path.join(h, 'Desktop'), path.join(h, 'Downloads'), path.join(h, 'Documents'), path.join(h, 'AppData'), L, A, path.join(L, 'Programs'),
      process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData, process.env.SystemRoot, path.dirname(h), ctx.ROOT, ctx.DATA, runtime(), '/usr', '/usr/local', '/opt', '/Applications']
      .filter(Boolean).map(key);
    if (fixed.includes(key(d)) || path.parse(d).root === path.resolve(d) || within(ctx.ROOT, d) || within(ctx.DATA, d)) return true;
    return String(process.env.PATH || '').split(path.delimiter).filter(Boolean).some(p => key(p) === key(d));
  }
  // NUL, CON, AUX, PRN, COM1-9, LPT1-9 (with any extension) are device names to Windows. A file with such a name (a
  // command run in Git Bash that sent its output "> NUL" makes one) cannot be moved to the Recycle Bin, and stops the
  // whole folder from going there, so such files are deleted first, and the confirmation says so.
  const RESERVED = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\..*)?$/i;
  const longPath = f => (WIN && !f.startsWith('\\\\?\\') ? `\\\\?\\${path.resolve(f)}` : f);
  async function folderFacts(dir) {
    let bytes = 0, files = 0, models = [], reserved = []; const stack = [dir];
    while (stack.length && files < 60000) {
      const d = stack.pop(); let ents; try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) { const f = path.join(d, e.name);
        if (e.isDirectory() && !e.isSymbolicLink()) stack.push(f);
        else if (e.isFile()) { files++; if (WIN && RESERVED.test(e.name)) { reserved.push(f); continue; } let st; try { st = await fs.promises.stat(f); } catch { continue; } bytes += st.size; if (MODEL_EXT.test(e.name) && st.size > 200e6 && models.length < 5) models.push(f); } }
    }
    return { bytes, files, models, reserved, partial: files >= 60000 };
  }
  async function removal(c, m, procs) {
    const exe = c.exe; const inUse = await currentExe(m);
    if (inUse && key(inUse) === key(exe)) return { can: false, why: `RoundHouse uses this copy of ${m.name}. Choose another copy first.` };
    if (procs.some(p => within(p.exe, path.dirname(exe)))) return { can: false, why: 'It is running right now. Stop it first, then remove it.' };
    const part = partOf(exe); if (part && !within(exe, runtime())) return { can: false, why: `It is part of ${part}. Removing it would break ${part}, so remove it from ${part} instead.` };
    const rt = runtime();
    if (within(exe, rt)) {
      const rel = path.relative(rt, exe).split(/[\\/]/); let target = path.join(rt, ...rel.slice(0, Math.min(2, rel.length - 1)));
      if (OUTPUT.test(path.basename(target)) && rel.length > 2) target = path.dirname(target);       // runtime\x\Scripts is the environment runtime\x
      if (key(target) === key(rt)) return { can: false, why: 'RoundHouse cannot tell which folder is this copy.' };
      const f = await folderFacts(target); if (f.models.length) return { can: false, why: `Its folder also holds models (${path.basename(f.models[0])}).` };
      return { can: true, how: 'folder', target, bytes: f.bytes, reserved: f.reserved, say: `Move ${target} (${(f.bytes / 1e9).toFixed(1)} GB, a copy RoundHouse installed) to the Recycle Bin.${reservedNote(f.reserved)}` };
    }
    const app = appOf(exe);
    if (app) return { can: true, how: 'uninstaller', target: appDir(app), app: app.name, cmd: app.un, say: `Open ${app.name}'s own uninstaller. It was installed with an installer, so it is removed the same way.` };
    const d = path.dirname(exe); const envRoot = /^(scripts|bin)$/i.test(path.basename(d)) ? path.dirname(d) : null;
    const pyEnv = envRoot && (fs.existsSync(path.join(envRoot, 'pyvenv.cfg')) || fs.existsSync(path.join(envRoot, 'conda-meta')) || fs.existsSync(path.join(d, WIN ? 'python.exe' : 'python')) || fs.existsSync(path.join(envRoot, 'python.exe')));
    const pkg = pkgOf(m);
    if (PY_ENGINES[m.id] && PY_ENGINES[m.id].project) {
      const target = PY_ENGINES[m.id].project(exe);
      if (!target || protectedDir(target)) return { can: false, why: 'RoundHouse cannot tell which folder is this copy, so it leaves it alone.' };
      const f = await folderFacts(target); if (f.models.length) return { can: false, why: `Its folder also holds models (${path.basename(f.models[0])}), so RoundHouse will not remove it. Move the models out first, or remove it by hand.` };
      return { can: true, how: 'folder', target, bytes: f.bytes, reserved: f.reserved, say: `Move ${target} (${(f.bytes / 1e9).toFixed(1)} GB) to the Recycle Bin.${reservedNote(f.reserved)}` };
    }
    if (pyEnv && pkg) {
      const pyExe = [path.join(d, WIN ? 'python.exe' : 'python'), path.join(envRoot, 'python.exe'), path.join(envRoot, 'bin', 'python')].find(p => fs.existsSync(p));
      const uvTool = WIN && within(envRoot, path.join(process.env.APPDATA || '', 'uv', 'tools'));
      if (uvTool) return { can: true, how: 'uvtool', target: envRoot, pkg, say: `Run uv tool uninstall ${pkg}. It was installed as a uv tool.` };
      if (pyExe) return { can: true, how: 'pip', target: envRoot, py: pyExe, pkg, say: `Uninstall the ${pkg} package from the Python environment in ${envRoot}. The environment itself and anything else in it stay.` };
    }
    // the program's own folder: bin\ (or build\bin\Release\) belongs with the folder around it, when that holds nothing else in use
    let dir = d; while (OUTPUT.test(path.basename(dir)) && !protectedDir(path.dirname(dir)) && !(await usedIn(path.dirname(dir), m))) dir = path.dirname(dir);
    if (protectedDir(dir)) return { can: false, why: `${dir} is a shared folder, so RoundHouse will not remove it. Remove ${path.basename(exe)} by hand if you want it gone.` };
    const f = await folderFacts(dir);
    if (f.models.length) return { can: false, why: `Its folder also holds models (${path.basename(f.models[0])}), so RoundHouse will not remove it. Move the models out first, or remove it by hand.` };
    if (f.bytes > 40e9 || f.partial) return { can: false, why: `Its folder is large (${(f.bytes / 1e9).toFixed(0)} GB or more), so RoundHouse will not remove it. Check what is in ${dir}, then remove it by hand.` };
    const other = await usedIn(dir, m); if (other) return { can: false, why: `${other}, which RoundHouse uses, is in the same folder.` };
    if (!WIN) return { can: false, why: `Remove ${dir} by hand.` };
    return { can: true, how: 'folder', target: dir, bytes: f.bytes, reserved: f.reserved, say: `Move ${dir} (${(f.bytes / 1e9).toFixed(1)} GB) to the Recycle Bin.${reservedNote(f.reserved)}` };
  }
  const reservedNote = list => (!list || !list.length ? '' : ` ${list.length === 1 ? `One file in it, ${path.basename(list[0])},` : `${list.length} files in it (${list.slice(0, 3).map(x => path.basename(x)).join(', ')})`} ${list.length === 1 ? 'has' : 'have'} a name Windows keeps for devices, so ${list.length === 1 ? 'it' : 'they'} cannot go to the Recycle Bin and will be deleted instead.`);
  const recycle = target => new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:SB_TARGET,'OnlyErrorDialogs','SendToRecycleBin')"],
    { windowsHide: true, timeout: 10 * MIN, env: { ...process.env, SB_TARGET: target } }, (e, out, err) => (e || fs.existsSync(target) ? reject(new Error(`It could not be moved to the Recycle Bin${err ? `: ${String(err).trim().split(/\r?\n/)[0]}` : '.'}`)) : resolve())));
  const runCmd = (prog, args) => new Promise((resolve, reject) => execFile(prog, args, { windowsHide: true, timeout: 10 * MIN }, (e, out, err) => (e ? reject(new Error(String(err || out || e.message).trim().split(/\r?\n/).slice(-1)[0])) : resolve())));
  async function doRemove(c, r) {
    if (r.how === 'folder') {
      for (const f of r.reserved || []) { try { fs.unlinkSync(longPath(f)); } catch (e) { throw new Error(`${f} could not be deleted: ${e.message}`); } }   // through \\?\, the only way to reach a file named NUL
      await recycle(r.target);
    }
    else if (r.how === 'pip') { const uv = platform.onPath('uv') || path.join(os.homedir(), '.local', 'bin', WIN ? 'uv.exe' : 'uv');
      try { await runCmd(r.py, ['-m', 'pip', 'uninstall', '-y', r.pkg]); } catch (e) { if (fs.existsSync(uv)) await runCmd(uv, ['pip', 'uninstall', '--python', r.py, r.pkg]); else throw e; } }
    else if (r.how === 'uvtool') await runCmd(platform.onPath('uv') || path.join(os.homedir(), '.local', 'bin', 'uv.exe'), ['tool', 'uninstall', r.pkg]);
    else if (r.how === 'uninstaller') { spawn(r.cmd, { shell: true, detached: true, stdio: 'ignore', windowsHide: false }).unref(); return 'opened'; }
    return 'removed';
  }

  // the name of an engine RoundHouse uses whose program is inside dir, or null
  async function usedIn(dir, self) { for (const m2 of ctx.engines.load()) { const x = await currentExe(m2); if (x && within(x, dir)) return m2.name; } return null; }
  async function currentExe(m) {
    const exe = ctx.engines.resolveExe(m, ctx.config.engines[m.id] || {}); if (!exe) return null;
    const d = ctx.engines.detectNow(m, exe); return (d && d.ok === false) || require('../installcheck').blocked(m, exe) ? null : exe;
  }
  function useCopy(m, exe) {
    const E = ctx.config.engines; E[m.id] = { ...(E[m.id] || {}), exe }; ctx.saveConfig();
    ctx.engines.forgetDetect(m.id); try { ctx.services.forgetAddress(m.id); } catch { /* not a service */ } ctx.forgetVersion();
  }
  const ignoredKey = c => `${c.id}|${key(c.exe)}`;

  // ---- the view: one group per engine that has copies here ----
  async function view() {
    const byId = new Map(); for (const c of state.copies) { if (!fs.existsSync(c.exe)) continue; if (!byId.has(c.id)) byId.set(c.id, []); byId.get(c.id).push(c); }
    const rt = runtime(); const groups = [];
    for (const [id, cs] of byId) {
      const m = ctx.manifestOf(id); if (!m) continue;
      const cur = await currentExe(m); const curVersion = cur ? (cs.find(c => key(c.exe) === key(cur)) || {}).version || null : null;
      const copies = cs.map(c => {
        const b = busy.get(ignoredKey(c));
        return { exe: c.exe, ok: c.ok, why: c.why, version: c.version, current: !!cur && key(cur) === key(c.exe), managed: within(c.exe, rt), app: (appOf(c.exe) || {}).name || null, part: within(c.exe, rt) ? null : partOf(c.exe),
          ignored: !!state.ignored[ignoredKey(c)], newer: !!cur && c.ok && !!c.version && !!curVersion && vcmp(c.version, curVersion) > 0, busy: b ? { what: b.what, status: b.status, error: b.error || null, job: b.jobId ? (upd() && upd().job(id)) : null } : null };
      }).sort((a, b) => (b.current - a.current) || (b.ok - a.ok) || (!!a.part - !!b.part) || vcmp(b.version, a.version));
      const extra = copies.filter(c => !c.current);
      if (!extra.length) continue;
      const best = !cur ? (copies.find(c => c.ok && !c.part) || copies.find(c => c.ok)) : null;
      if (best) best.best = true;
      const open = extra.filter(c => !c.ignored && !c.part).length;
      if (cur && !extra.some(c => !c.part)) continue;              // only other apps' private copies: nothing to decide
      const u = upd(); const canInstall = !!(u && !cur && await Promise.race([u.canInstall(id), new Promise(r => setTimeout(() => r(false), 4000))]));
      groups.push({ id, name: m.name, inUse: cur, inUseVersion: curVersion, copies, open, canInstall, kind: !cur ? (copies.some(c => c.ok) ? 'unused' : 'broken') : 'extra' });
    }
    const order = { unused: 0, extra: 1, broken: 2 }; groups.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
    return { at: state.at, cut: !!state.cut, scanning: !!(scan && !scan.endedAt), progress: scan ? { phase: scan.phase, dirs: scan.dirs, found: scan.found, tried: scan.tried || 0, error: scan.error || null } : null,
      groups, open: groups.reduce((n, g) => n + (g.kind === 'broken' ? 0 : g.open), 0) };
  }

  const findCopy = (id, exe) => state.copies.find(c => c.id === id && key(c.exe) === key(exe));
  async function act(body) {
    const id = String(body.engine || ''); const m = ctx.manifestOf(id); if (!m) throw Object.assign(new Error('That engine is not in the list.'), { status: 404 });
    const c = findCopy(id, String(body.exe || '')); if (!c) throw Object.assign(new Error('That copy is not in the last scan. Scan again.'), { status: 404 });
    const k = ignoredKey(c); const b = busy.get(k); if (b && b.status === 'running') throw Object.assign(new Error('RoundHouse is still working on that copy.'), { status: 409 });
    if (body.action === 'ignore') { if (body.on === false) delete state.ignored[k]; else state.ignored[k] = Date.now(); save(); return { ok: true }; }
    if (body.action === 'use') {
      if (!c.ok) throw Object.assign(new Error(`This copy of ${m.name} did not pass its check, so RoundHouse will not use it.`), { status: 400 });
      useCopy(m, c.exe); const r = await ctx.installed(m, 20000);
      if (!r.found) throw Object.assign(new Error(`${m.name} still does not start from ${c.exe}.`), { status: 400 });
      return { ok: true, say: `${m.name} now runs from ${c.exe}.` };
    }
    const procs = (await windowsFacts()).procs;
    if (body.action === 'remove') {
      const r = await removal(c, m, procs); if (body.dry) return { plan: r };
      if (!r.can) throw Object.assign(new Error(r.why), { status: 400 });
      busy.set(k, { what: 'remove', status: 'running' });
      try { const how = await doRemove(c, r); busy.delete(k); if (how === 'removed') { state.copies = state.copies.filter(x => x !== c); save(); }
        return { ok: true, say: how === 'opened' ? `${r.app}'s uninstaller is open. Follow it, then scan again.` : `${m.name} at ${r.target} was removed${r.how === 'folder' ? ' (it is in the Recycle Bin)' : ''}.` }; }
      catch (e) { busy.set(k, { what: 'remove', status: 'failed', error: e.message }); throw e; }
    }
    if (body.action === 'replace') {
      const r = await removal(c, m, procs); const u = upd();
      if (body.dry) return { plan: r, canInstall: !!(u && await u.canInstall(id)) };
      if (!r.can) throw Object.assign(new Error(r.why), { status: 400 });
      if (!u) throw new Error('Installing is not available.');
      const started = await u.install(id); const jobId = started.job && started.job.id;
      busy.set(k, { what: 'replace', status: 'running', jobId });
      (async () => {
        for (;;) { await new Promise(res => setTimeout(res, 3000)); const j = u.job(id); if (!j || j.id !== jobId) break; if (!j.endedAt && !['done', 'failed', 'cancelled'].includes(j.step)) continue;
          if (j.step !== 'done') { busy.set(k, { what: 'replace', status: 'failed', error: j.error || 'The fresh install did not finish, so the old copy was kept.' }); return; }
          break; }
        try { const how = await doRemove(c, await removal(c, m, (await windowsFacts()).procs)); if (how === 'removed') { state.copies = state.copies.filter(x => x !== c); save(); } busy.set(k, { what: 'replace', status: 'done', opened: how === 'opened' }); }
        catch (e) { busy.set(k, { what: 'replace', status: 'failed', error: `The fresh copy is installed, but the old one could not be removed: ${e.message}` }); }
      })();
      return { ok: true, say: `Installing a fresh ${m.name}. The copy at ${c.exe} is removed once the fresh one works.` };
    }
    throw Object.assign(new Error('Unknown action.'), { status: 400 });
  }

  return {
    ready: async () => { if (!state.at) setTimeout(() => { try { startScan(); } catch (e) { console.error('Engine scan:', e.message); } }, 30000); },
    status: () => ({ scanning: !!(scan && !scan.endedAt), at: state.at }),
    async api({ p, M, body, res }) {
      if (p[0] !== 'enginescan') return false;
      const send = (code, o) => { ctx.send(res, code, o); return true; };
      try {
        if (!p[1] && M === 'GET') return send(200, await view());
        if (p[1] === 'scan' && M === 'POST') { startScan(); return send(200, await view()); }
        if (p[1] === 'cancel' && M === 'POST') { if (scan && !scan.endedAt) scan.abort.abort(); return send(200, await view()); }
        if (p[1] === 'act' && M === 'POST') return send(200, await act(body || {}));
      } catch (e) { return send(e.status || 500, { error: e.message }); }
      return false;
    },
  };
};
