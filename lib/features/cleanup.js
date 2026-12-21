'use strict';
// Clean up: what engines leave behind when they crash or are ended forcefully, found and removed safely.
//
//   Files  - unpacked copies in %TEMP% (KoboldCpp and other one-file programs: _MEI*, onefile_*), RoundHouse's own run
//            folders, half-finished engine updates (*.partial), Windows crash dumps and crash reports of engine
//            programs, Hugging Face downloads an engine never finished (*.incomplete), unfinished model downloads and
//            old engine logs, and old copies of engines that the engine updates feature does not remove by itself
//            (ones RoundHouse did not install, its own that hold files added since, and what is left of one whose
//            removal stopped halfway: lib/features/updates/oldcopies.js lists, checks and removes them).
//   Programs - engine programs still running that RoundHouse is not tracking (Windows, inside WSL, and Docker
//            containers RoundHouse named), with their port and memory, so a crash that left one holding the GPU can be
//            ended.
//
// Nothing in use is touched: an unpacked folder is first renamed, which Windows refuses while a program still has a file
// open in it; a program is only ended when it is still the same process (id and start time) that was listed. Files go
// only when asked, or, with "auto" on, the ones that are always safe: unpacked copies of engines, run folders and
// unfinished updates, when RoundHouse starts, after an engine fails, and once a day.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const MIN = 60000, HOUR = 36e5, DAY = 864e5;
// programs that are not one engine's own (an engine run through them is found by its folder instead)
const GENERIC = /^(python[\d.]*w?|pythonw|py|node|cmd|powershell|pwsh|bash|sh|wsl|docker|podman|nerdctl|uv|uvx|conda|java|dotnet|rundll32|conhost)(\.exe)?$/i;
// what runs engines inside WSL
const WSL_ENGINE = /(^|[\s/])(vllm|sglang|lmdeploy|lightllm|aphrodite|tabbyapi|exllamav?\d?|llama-server|litgpt|xinference|chitu|kyojin|krasis|candle-vllm|ktransformers|text-generation-launcher|mistralrs-server|trtllm-serve|tritonserver)\b/i;

module.exports = ctx => {
  const P = ctx.platform; const WIN = P.WIN;
  const TEMP = os.tmpdir(); const HOME = os.homedir();
  const RUNS = path.join(ctx.DATA, 'runs');
  const settings = () => { if (!ctx.config.cleanup || typeof ctx.config.cleanup !== 'object') ctx.config.cleanup = {}; const c = ctx.config.cleanup; if (typeof c.auto !== 'boolean') c.auto = true; return c; };
  const key = p => P.pathKey(path.resolve(p));
  const run = (cmd, args, ms = 15000) => new Promise(resolve => execFile(cmd, args, { windowsHide: true, timeout: ms, maxBuffer: 64 << 20 }, (e, out) => resolve(e && !out ? null : String(out || ''))));

  function sizeOf(p, depth = 0) {
    let st; try { st = fs.lstatSync(p); } catch { return 0; }
    if (st.isSymbolicLink()) return 0;
    if (!st.isDirectory()) return st.size;
    if (depth > 14) return 0;
    let n = 0; let names = []; try { names = fs.readdirSync(p); } catch { /* unreadable */ }
    for (const x of names) n += sizeOf(path.join(p, x), depth + 1);
    return n;
  }
  const age = p => { try { return Date.now() - fs.statSync(p).mtimeMs; } catch { return 0; } };
  const ls = d => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };

  // ---- the engines' programs: name, the folder that is theirs alone, and the program's file name ----
  function generic(dir) {
    const d = key(dir); const home = key(HOME);
    if (d === home || key(path.dirname(dir)) === home || path.dirname(path.resolve(dir)) === path.resolve(dir)) return true;
    return /\\(windows|program files( \(x86\))?|programdata|appdata\\local\\programs|appdata\\local|appdata\\roaming|system32|windowsapps)$/i.test(d)
      || /^(downloads|desktop|documents)$/i.test(path.basename(dir));
  }
  let progCache = null;
  function programs() {
    if (progCache && Date.now() - progCache.at < 60000) return progCache.list;
    const list = [];
    for (const m of ctx.engines.load()) {
      if (m.broken || m.kind === 'service') continue;
      let exe = null; try { exe = ctx.engines.resolveExe(m, (ctx.config.engines || {})[m.id]); } catch { /* not installed */ }
      if (!exe || !path.isAbsolute(exe)) continue;
      const base = path.basename(exe);
      let root = path.dirname(exe); if (/^(bin|scripts|build)$/i.test(path.basename(root))) root = path.dirname(root);
      if (generic(root)) root = null;
      // a shared program (python.exe, node.exe) names no engine; its folder does only when the folder is the engine's
      // own (Strata's bundled Python), not a Python installed for everything
      if (GENERIC.test(base)) {
        const words = `${m.id} ${m.name}`.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !/^(python|docker|windows|server)$/.test(w));
        if (!root || !words.some(w => root.toLowerCase().includes(w))) continue;
      }
      list.push({ id: m.id, name: m.name, exe, base: GENERIC.test(base) ? null : base.toLowerCase(), root });
    }
    progCache = { at: Date.now(), list };
    return list;
  }

  // ---- files ----
  function unpacked() {
    const out = [];
    for (const e of ls(TEMP)) {
      if (!e.isDirectory() || !/^(_MEI\d+|onefile_\d+_\d+)$/i.test(e.name)) continue;
      const p = path.join(TEMP, e.name);
      if (age(p) < 10 * MIN) continue;                        // one being unpacked right now
      const names = ls(p).slice(0, 600).map(x => x.name.toLowerCase()).join(' ');
      const who = /koboldcpp|kcpp|klite/.test(names) ? 'KoboldCpp' : /ggml|llama|whisper|stable-diffusion|gguf/.test(names) ? 'a llama.cpp-based engine' : null;
      out.push({ path: p, group: who ? 'unpacked' : 'unpacked-other', label: who ? `Unpacked copy of ${who}` : 'Unpacked copy of another program', engine: !!who, checked: !!who, dir: true });
    }
    return out;
  }
  function runFolders() {
    const keep = new Set(ctx.runner.list().filter(i => i.status === 'starting' || i.status === 'ready').map(i => i.runDir && key(i.runDir)).filter(Boolean));
    return ls(RUNS).filter(e => e.isDirectory()).map(e => path.join(RUNS, e.name)).filter(p => !keep.has(key(p)))
      .map(p => ({ path: p, group: 'runs', label: 'Files written for a model that is no longer running', checked: true, dir: true, engine: true }));
  }
  function partials() {
    const out = []; const seen = new Set();
    const updates = ctx.features().find(f => f.name === 'updates');
    const busy = (() => { try { const s = updates && updates.status && updates.status(); return !!(s && (s.installing || s.busy || s.active)); } catch { return false; } })();
    const parents = new Set();
    const rt = ctx.config.updates && ctx.config.updates.runtimeDir ? ctx.config.updates.runtimeDir : path.resolve(ctx.ROOT, '..', 'runtime');
    parents.add(rt); for (const e of ls(rt)) if (e.isDirectory()) parents.add(path.join(rt, e.name));
    for (const g of programs()) if (g.root) parents.add(path.dirname(g.root));
    for (const d of parents) for (const e of ls(d)) {
      if (!/\.partial$/i.test(e.name)) continue;
      const p = path.join(d, e.name); if (seen.has(key(p))) continue; seen.add(key(p));
      if (busy && age(p) < 6 * HOUR) continue;
      if (age(p) < HOUR) continue;
      out.push({ path: p, group: 'partial', label: 'An engine update that never finished', checked: true, dir: e.isDirectory(), engine: true });
    }
    return out;
  }
  function crashFiles() {
    if (!WIN) return [];
    const progs = programs(); if (!progs.length) return [];
    const names = new Map(progs.filter(g => g.base).map(g => [g.base, g.name]));
    const out = [];
    const dumps = path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'CrashDumps');
    for (const e of ls(dumps)) {
      const m = e.name.match(/^(.+\.exe)\.\d+\.dmp$/i); if (!m || !names.has(m[1].toLowerCase())) continue;
      out.push({ path: path.join(dumps, e.name), group: 'crash', label: `Crash dump of ${names.get(m[1].toLowerCase())}`, checked: true, dir: false });
    }
    const wer = path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'Microsoft', 'Windows', 'WER');
    for (const sub of ['ReportArchive', 'ReportQueue']) for (const e of ls(path.join(wer, sub))) {
      if (!e.isDirectory() || !/^AppCrash_/i.test(e.name)) continue;
      const g = progs.find(x => x.base && e.name.toLowerCase().startsWith(`appcrash_${x.base.slice(0, 16)}_`));
      if (g) out.push({ path: path.join(wer, sub, e.name), group: 'crash', label: `Crash report of ${g.name}`, checked: true, dir: true });
    }
    return out;
  }
  function hfIncomplete() {
    const hub = process.env.HF_HUB_CACHE || (process.env.HF_HOME ? path.join(process.env.HF_HOME, 'hub') : path.join(HOME, '.cache', 'huggingface', 'hub'));
    const out = [];
    for (const r of ls(hub)) {
      if (!r.isDirectory() || !/^models--/.test(r.name)) continue;
      const blobs = path.join(hub, r.name, 'blobs');
      for (const b of ls(blobs)) if (/\.incomplete$/i.test(b.name)) {
        const p = path.join(blobs, b.name); if (age(p) < 3 * DAY) continue;
        out.push({ path: p, group: 'hf', label: `Unfinished Hugging Face download: ${r.name.slice(8).replace('--', '/')}`, checked: true, dir: false });
      }
    }
    return out;
  }
  // old copies of engines the user decides about: ones RoundHouse did not make, its own ones that hold files added since,
  // and what is left of one whose removal stopped halfway. Only ever removed when the user ticks them, with the same
  // checks as any removal (lib/features/updates/oldcopies.js).
  const updates = () => ctx.features().find(f => f.name === 'updates');
  async function oldCopies() {
    const u = updates(); let list = [];
    try { list = u && u.oldCopies ? await u.oldCopies.list() : []; } catch { return []; }
    return list.map(c => ({ path: c.path, group: c.kind === 'old-leftover' ? 'old-leftover' : 'old-copy', label: c.kind === 'old-leftover' ? `Partly removed copy of ${c.name}${c.version ? ` (${c.version})` : ''}` : `Older copy of ${c.name}${c.version ? ` (${c.version})` : ''}`,
      checked: false, dir: true, engine: false, inUse: !!c.inUse, oldEngine: c.engine, bytes: c.bytes, count: c.files, note: c.note || null }));
  }
  function diskOwn() {
    const disk = ctx.features().find(f => f.name === 'disk');
    const out = [];
    try { for (const f of (disk && disk.leftovers ? disk.leftovers() : [])) out.push({ path: f.path, group: 'downloads', label: 'Unfinished model download, untouched for over a week', checked: false, dir: false }); } catch { /* none */ }
    try { for (const f of (disk && disk.oldLogs ? disk.oldLogs() : [])) out.push({ path: f.path, group: 'logs', label: 'Engine log older than a week', checked: true, dir: false }); } catch { /* none */ }
    return out;
  }

  // Whether Windows still has a file open in a folder: renaming it is refused then. Gives the new name when it moved.
  function claim(p) {
    const to = `${p}.sbclean-${process.pid}`;
    try { fs.renameSync(p, to); return to; } catch (e) { return e.code === 'ENOENT' ? '' : null; }
  }
  function inUse(p) {
    const to = claim(p); if (!to) return to === null;
    try { fs.renameSync(to, p); } catch { /* left under the new name: it is deleted when cleaned */ }
    return false;
  }

  // ---- programs ----
  async function winTable() {
    if (!WIN) return null;
    const ps = "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ i=$_.ProcessId; p=$_.ParentProcessId; n=$_.Name; e=$_.ExecutablePath; c=$_.CommandLine; t=$(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }); w=$_.WorkingSetSize } } | ConvertTo-Json -Compress";
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], 30000);
    if (!out) return null;
    let rows; try { rows = JSON.parse(out); } catch { return null; }
    if (!Array.isArray(rows)) rows = [rows];
    const map = new Map();
    for (const r of rows) map.set(r.i, { pid: r.i, ppid: r.p, name: r.n || '', exe: r.e || '', cmd: r.c || '', created: r.t ? Math.round(r.t / 1e4 - 11644473600000) : 0, mem: +r.w || 0 });
    return map;
  }
  async function gpuMem() {
    const out = await run('nvidia-smi', ['--query-compute-apps=pid,used_memory', '--format=csv,noheader,nounits'], 8000);
    const m = new Map(); for (const l of String(out || '').split(/\r?\n/)) { const [pid, mb] = l.split(',').map(s => s.trim()); if (+pid && +mb) m.set(+pid, (m.get(+pid) || 0) + +mb * 1048576); }
    return m;
  }
  function below(table, root) {
    const r = table.get(root); const from = r ? r.created : 0; const set = new Set([root]);
    for (let grew = true; grew;) { grew = false; for (const p of table.values()) if (!set.has(p.pid) && set.has(p.ppid) && p.pid !== p.ppid && (!from || !p.created || p.created >= from - 1000)) { set.add(p.pid); grew = true; } }
    return set;
  }
  async function winStrays() {
    const progs = programs(); if (!progs.length) return [];
    const table = await winTable(); if (!table) return [];
    const tracked = new Set();
    for (const i of ctx.runner.list()) {
      if (i.status !== 'starting' && i.status !== 'ready') continue;
      if (i.pid) for (const q of below(table, i.pid)) tracked.add(q);
      for (const [p, c] of i.known || []) { const x = table.get(p); if (x && (!c || !x.created || Math.abs(x.created - c) < 2000)) for (const q of below(table, p)) tracked.add(q); }
    }
    const ownerOf = p => {
      const exe = p.exe.toLowerCase(); const cmd = p.cmd.toLowerCase();
      return progs.find(g => g.base && path.basename(exe) === g.base)
        || progs.find(g => g.root && (exe.startsWith(g.root.toLowerCase() + '\\') || cmd.includes(g.root.toLowerCase() + '\\')));
    };
    const hits = new Map();
    // what RoundHouse itself runs now (an engine's version or help being read, a check) is not left over, nor is
    // anything only seconds old
    for (const q of below(table, process.pid)) tracked.add(q);
    for (const p of table.values()) { if (tracked.has(p.pid) || !p.exe || (p.created && Date.now() - p.created < 20000)) continue; const g = ownerOf(p); if (g) hits.set(p.pid, { p, g }); }
    // one entry per group: the topmost matching process, with what it started
    const roots = [...hits.values()].filter(({ p }) => { const par = table.get(p.ppid); return !(par && hits.has(par.pid) && par.created <= p.created); });
    const ports = new Map();
    try { const h = await P.winHelper(); if (h) { const out = await run(h, ['listen'], 10000); for (const l of String(out || '').split(/\r?\n/)) { const [port, pid] = l.trim().split(' ').map(Number); if (port && pid) { if (!ports.has(pid)) ports.set(pid, new Set()); ports.get(pid).add(port); } } } } catch { /* none */ }
    const gpu = await gpuMem();
    return roots.map(({ p, g }) => {
      const tree = [...below(table, p.pid)].map(x => table.get(x)).filter(Boolean);
      const par = table.get(p.ppid); const parentAlive = !!(par && par.created && p.created && par.created <= p.created);
      const own = tree.flatMap(x => [...(ports.get(x.pid) || [])]);
      const ended = ctx.runner.list().find(i => i.engine === g.id && (i.status === 'failed' || i.status === 'stopped') && (own.includes(i.port) || (i.known || []).some(([k]) => tree.some(x => x.pid === k))));
      return { key: `proc:${p.pid}:${p.created}`, kind: 'windows', engine: g.name, engineId: g.id, pid: p.pid, created: p.created, name: p.name, exe: p.exe,
        ports: [...new Set(own)].sort((a, b) => a - b), memory: tree.reduce((a, x) => a + x.mem, 0), gpu: tree.reduce((a, x) => a + (gpu.get(x.pid) || 0), 0), count: tree.length,
        startedBy: parentAlive ? par.name : null, fromRoundHouse: !!ended, orphan: !parentAlive || /^sbproc/i.test(par ? par.name : ''),
        checked: !!ended || !parentAlive };
    });
  }
  async function wslStrays() {
    if (!WIN || !ctx.engines.load().some(m => !m.broken && /-wsl$/.test(m.id))) return [];
    const running = await run('wsl.exe', ['-l', '--running', '-q'], 6000);
    if (!running || !running.replace(/\0/g, '').trim()) return [];
    const out = await run('wsl.exe', ['-e', 'sh', '-c', 'ps -eo pid=,ppid=,sid=,etimes=,rss=,args=; echo ---; ss -ltnpH 2>/dev/null'], 10000);
    if (!out) return [];
    const [psPart, ssPart = ''] = out.split(/^---$/m);
    const rows = psPart.split(/\r?\n/).map(l => l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean)
      .map(m => ({ pid: +m[1], ppid: +m[2], sid: +m[3], secs: +m[4], rss: +m[5] * 1024, args: m[6] }));
    const portsOf = new Map();
    for (const l of ssPart.split(/\r?\n/)) { const port = +((l.match(/:(\d+)\s/) || [])[1]); for (const m of l.matchAll(/pid=(\d+)/g)) { if (!portsOf.has(+m[1])) portsOf.set(+m[1], new Set()); if (port) portsOf.get(+m[1]).add(port); } }
    const live = ctx.runner.list().filter(i => (i.status === 'starting' || i.status === 'ready') && /^wsl(\.exe)?$/i.test(path.basename(i.exe || '')));
    const keepSid = new Set();
    for (const r of rows) for (const port of portsOf.get(r.pid) || []) if (live.some(i => i.port === port)) keepSid.add(r.sid);
    // an engine still loading has no port yet: whatever started after it in WSL is taken to be its own
    for (const i of live) if (i.status === 'starting') for (const r of rows) if (r.secs <= (Date.now() - i.startedAt) / 1000 + 5) keepSid.add(r.sid);
    const groups = new Map();
    for (const r of rows) {
      // checks that come and go (an engine being looked for, its version read) are not left over
      if (!WSL_ENGINE.test(r.args) || keepSid.has(r.sid) || r.secs < 60 || /^(ps|ss|grep)\b/.test(r.args)
        || /\b(command -v|which|type|--version|--help|-h|pip3? (show|list)|import |-c ['"]?import)\b/.test(r.args)) continue;
      if (!groups.has(r.sid)) groups.set(r.sid, []); groups.get(r.sid).push(r);
    }
    return [...groups.entries()].map(([sid, rs]) => {
      rs.sort((a, b) => b.secs - a.secs);
      const ports = [...new Set(rs.flatMap(r => [...(portsOf.get(r.pid) || [])]))].sort((a, b) => a - b);
      const ended = ctx.runner.list().some(i => (i.status === 'failed' || i.status === 'stopped') && ports.includes(i.port));
      return { key: `wsl:${sid}:${rs.map(r => r.pid).join(',')}`, kind: 'wsl', engine: (rs[0].args.match(WSL_ENGINE) || [])[2] || 'engine', pid: rs[0].pid, pids: rs.map(r => r.pid),
        name: rs[0].args.slice(0, 160), ports, memory: rs.reduce((a, r) => a + r.rss, 0), gpu: 0, count: rs.length, startedAt: Date.now() - rs[0].secs * 1000,
        fromRoundHouse: ended, orphan: true, checked: ended };
    });
  }
  async function containers() {
    if (!P.onPath('docker')) return [];
    const out = await run('docker', ['ps', '-a', '--filter', 'name=roundhouse-', '--format', '{{.ID}}\t{{.Names}}\t{{.State}}\t{{.Status}}\t{{.Image}}'], 8000);
    if (!out) return [];
    const live = new Set(ctx.runner.list().filter(i => i.status === 'starting' || i.status === 'ready').map(i => `roundhouse-${i.id}`));
    return out.split(/\r?\n/).map(l => l.split('\t')).filter(c => c.length >= 4 && /^roundhouse-/.test(c[1]) && !live.has(c[1]))
      .map(([id, name, state, status, image]) => ({ key: `docker:${id}`, kind: 'docker', engine: image || 'container', id, name, state, status, ports: [], memory: 0, gpu: 0, count: 1,
        fromRoundHouse: true, orphan: true, checked: true }));
  }

  // ---- one look at everything ----
  let last = null; let scanning = null;
  async function scan() {
    if (scanning) return scanning;
    scanning = (async () => {
      const files = [...unpacked(), ...runFolders(), ...partials(), ...crashFiles(), ...hfIncomplete(), ...diskOwn(), ...await oldCopies()];
      for (const f of files) {
        f.key = `file:${f.path}`; if (typeof f.bytes !== 'number') f.bytes = sizeOf(f.path);
        try { f.at = fs.statSync(f.path).mtimeMs; } catch { f.at = null; }
        if (/^unpacked/.test(f.group)) { f.inUse = inUse(f.path); if (f.inUse) f.checked = false; }
      }
      const [w, l, d] = await Promise.all([winStrays().catch(e => { console.error('Clean up: programs not listed:', e.message); return []; }), wslStrays().catch(() => []), containers().catch(() => [])]);
      last = { at: Date.now(), files, programs: [...w, ...l, ...d] };
      return last;
    })().finally(() => { scanning = null; });
    return scanning;
  }

  function remove(f) {
    let target = f.path;
    if (f.dir) { const to = claim(f.path); if (to === null) return { ok: false, why: 'in use' }; if (to === '') return { ok: true, bytes: 0 }; target = to; }
    try { fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); return { ok: true, bytes: f.bytes }; }
    catch (e) { return { ok: false, why: e.code || e.message }; }
  }
  // A whole folder, off the event loop (an engine copy can hold tens of thousands of files): renamed first, which Windows
  // refuses while a file in it is open, then deleted. Links inside it are removed, never followed. When the delete stops
  // halfway, what is left keeps its new name: { ok: false, partial: true, left }.
  async function removeDir(p) {
    const to = claim(p); if (to === null) return { ok: false, why: 'in use' }; if (to === '') return { ok: true };
    try { await fs.promises.rm(to, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); return { ok: true }; }
    catch (e) { return fs.existsSync(to) ? { ok: false, partial: true, left: to, why: e.code || e.message } : { ok: true }; }
  }
  async function endProgram(x) {
    if (x.kind === 'windows') { await P.killTree(x.pid, 5000); return { ok: !P.running(x.pid) }; }
    if (x.kind === 'wsl') { const ids = x.pids.join(' '); await run('wsl.exe', ['-e', 'sh', '-c', `kill ${ids} 2>/dev/null; sleep 4; kill -9 ${ids} 2>/dev/null; true`], 20000); return { ok: true }; }
    if (x.kind === 'docker') { const r = await run('docker', ['rm', '-f', x.id], 30000); return { ok: r !== null }; }
    return { ok: false, why: 'unknown' };
  }

  // Cleans what `keys` name, from a fresh look (so only what is still there and still the same is touched).
  async function clean(keys, why = 'asked') {
    const want = new Set(keys);
    const s = await scan();
    const done = [], failed = [];
    for (const f of s.files) if (want.has(f.key)) {
      if (f.inUse) { failed.push({ key: f.key, label: f.label, path: f.path, bytes: 0, why: 'in use' }); continue; }
      // an old engine copy: checked again and removed by the engine updates feature, which also takes it out of the
      // engine's history, so "Use previous version" never points at it
      const r = f.group === 'old-copy' || f.group === 'old-leftover'
        ? await updates().oldCopies.removeChosen(f).catch(e => ({ ok: false, why: e.message }))
        : remove(f);
      (r.ok ? done : failed).push({ key: f.key, label: f.label, path: f.path, bytes: r.ok ? (r.bytes != null ? r.bytes : f.bytes) || 0 : 0, why: r.why });
    }
    for (const x of s.programs) if (want.has(x.key)) {
      try { const r = await endProgram(x); (r.ok ? done : failed).push({ key: x.key, label: `${x.engine} (${x.kind === 'docker' ? x.name : `process ${x.pid}`})`, bytes: 0, why: r.why }); }
      catch (e) { failed.push({ key: x.key, label: x.engine, why: e.message }); }
    }
    const missing = [...want].filter(k => !done.some(d => d.key === k) && !failed.some(d => d.key === k));
    const r = { at: Date.now(), why, done: done.length, failed, gone: missing.length, freed: done.reduce((a, d) => a + d.bytes, 0) };
    settings().lastRun = { at: r.at, why, done: r.done, freed: r.freed, failed: failed.length }; ctx.saveConfig();
    last = null;
    return r;
  }
  // what "auto" cleans: only what is certain to be a leftover
  async function autoClean(why) {
    if (!settings().auto) return null;
    const s = await scan();
    const keys = [...s.files.filter(f => f.engine && !f.inUse && f.checked && (f.group === 'unpacked' || f.group === 'runs' || f.group === 'partial')).map(f => f.key),
      ...s.programs.filter(x => x.kind === 'docker' && x.state !== 'running').map(x => x.key)];
    if (!keys.length) return null;
    const r = await clean(keys, why);
    if (r.done) console.log(`Clean up (${why}): ${r.done} leftover${r.done === 1 ? '' : 's'} removed, ${(r.freed / 1048576).toFixed(0)} MB freed.`);
    return r;
  }

  // old engine copies an update could not remove (in use) or that wait for the new copy to run a model: tried again when
  // RoundHouse starts and on the daily pass, whether or not "auto" is on (they follow the engine updates setting)
  const oldPass = async why => { try { const u = updates(); const r = u && u.oldCopies ? await u.oldCopies.retry() : null; if (r && r.removed.length) console.log(`Old engine versions (${why}): ${r.removed.length} removed, ${(r.freed / 1048576).toFixed(0)} MB freed.`); } catch (e) { console.error('Old engine versions:', e.message); } };

  const view = s => ({ at: s.at, files: s.files.map(({ key: k, group, label, path: p, bytes, at, checked, inUse: u, count, note }) => ({ key: k, group, label, path: p, bytes, at, checked, inUse: !!u, ...(count != null ? { count } : {}), ...(note ? { note } : {}) })),
    programs: s.programs, auto: settings().auto, lastRun: settings().lastRun || null });

  let timer = null, failedSeen = new Set(), daily = null;
  const watchFailures = () => {
    for (const i of ctx.runner.list()) if (i.status === 'failed' && !failedSeen.has(i.id)) {
      failedSeen.add(i.id);
      setTimeout(() => autoClean('after a failed engine').catch(() => {}), 30000).unref();
    }
  };

  return {
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'cleanup') return false;
      if (M === 'GET' && !p[1]) { const fresh = last && Date.now() - last.at < 4000 ? last : await scan(); ctx.send(res, 200, view(fresh)); return true; }
      if (M === 'POST' && p[1] === 'run') {
        const keys = Array.isArray(body.keys) ? body.keys.map(String) : [];
        if (!keys.length) { ctx.fail(res, 400, 'Choose what to clean up.'); return true; }
        ctx.send(res, 200, await clean(keys)); return true;
      }
      if (M === 'POST' && p[1] === 'settings') { if (typeof body.auto === 'boolean') settings().auto = body.auto; ctx.saveConfig(); ctx.send(res, 200, { auto: settings().auto }); return true; }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
    ready: async () => {
      settings();
      for (const i of ctx.runner.list()) if (i.status === 'failed') failedSeen.add(i.id);
      setTimeout(async () => { await oldPass('when RoundHouse started'); autoClean('when RoundHouse started').catch(e => console.error('Clean up:', e.message)); }, 60000).unref();
      timer = setInterval(watchFailures, 10000); timer.unref();
      daily = setInterval(async () => { await oldPass('daily'); autoClean('daily').catch(() => {}); }, DAY); daily.unref();
    },
    quit: async () => { clearInterval(timer); clearInterval(daily); },
    status: () => ({ auto: settings().auto, lastRun: settings().lastRun || null }),
    scan, clean, programs,                                     // for tests
    // for the engine updates feature: the safe removal of a folder, and the programs running now (Windows: the process
    // table, { pid -> { exe, cmd } }, or null when it cannot be read)
    removeSafely: p => removeDir(p),
    processes: () => winTable(),
  };
};
