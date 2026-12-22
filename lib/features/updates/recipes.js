// One-click installs for engines that are not a plain download: a plug-in's "install.auto" lists the steps, in order.
// Each step is shown to the person before anything runs (what it does and the exact command), then run one after the
// other with its output streamed to the install's progress. Steps:
//   { "docker": "pull", "image": "vllm/vllm-openai:latest" }          download a Docker image (skipped when it is there)
//   { "docker": "create", "name": "local-ai", "args": [...] }         make a stopped container once (skipped when it exists)
//   { "docker": "cli", "args": ["desktop", "enable", ...] }           any other docker command
//   { "winget": "Microsoft.FoundryLocal" }                             winget install of that package id
//   { "script": "https://…/install.ps1" }                              the project's own PowerShell installer (irm … | iex)
//   { "sh": "https://…/install.sh", "args": [...], "env": {...} }      Linux, macOS: the project's own shell installer, downloaded
//                                                                      over https and run as you, with no input and no terminal,
//                                                                      so a question fails instead of waiting. Never as root
//   { "packages": ["build-essential", "git-lfs"] }                     Linux: what is missing of these, from the distribution's
//                                                                      own package manager, as root (lib/linux.js lists the
//                                                                      names and says how root is reached). Left out when it is
//                                                                      all there; without a way to ask for the password the plan
//                                                                      has "terminal": the one line to run by hand first.
//                                                                      macOS: only what Apple's Command Line Tools bring, and
//                                                                      Apple's own window installs them (lib/mac.js). Never root
//   { "brew": "text-embeddings-inference" }                            macOS: a Homebrew package, for a project whose own
//                                                                      instructions say so, and only when Homebrew is there
//   { "setup": { "repo": "o/r", "asset": "regex" } }                   download the project's setup program from its newest
//                                                                      GitHub release and run it (.msi with msiexec)
//   { "python": { "version": "3.12", "packages": [...], "torch": true, "args": [...] } }
//                                                                      a Python environment in {dir}/.venv made with uv; torch
//                                                                      picks the CUDA build that suits this computer's driver
//   { "git": "https://github.com/o/r", "into": "{dir}" }               clone, or update a clone that is there
//   { "run": ["{dir}/start.bat", "--flag"], "cwd": "{dir}" }           a program the project ships, run once
//   { "wsl-python": { "venv": "~/venvs/x", "version": "3.12", "packages": [...], "torch": true } }
//                                                                      the same as "python", inside WSL
//   { "wsl": "bash script", "root": false }                            a script inside WSL (as root when "root" is true)
//   { "window": ["{dir}/START-HERE.bat", "--no-start"], "ask": "…", "expect": "{dir}/x-*.json" }
//                                                                      the project's own setup, in a window the person answers:
//                                                                      it asks which model to set up and may wait for a key.
//                                                                      "ask" says so before the install starts; "expect" is a
//                                                                      file the setup writes when a model was set up. The window
//                                                                      is not RoundHouse's child: restarting or stopping
//                                                                      RoundHouse leaves it open, and a restarted RoundHouse
//                                                                      waits for it again (windows.json in its data folder)
//   { "rescan": true }                                                 look through the model folders again
//   { "copy": { "from": "{dir}/a", "to": "{dir}/b", "match": "\\.dll$" } }   copy the matching files of a folder into another
//                                                                      folder, leaving files that are there already
//   { "fetch": { "repo": "o/r", "asset": "regex", "into": "{dir}/x" } } download a file of the project's newest GitHub
//                                                                      release (an update: of the release it installs),
//                                                                      check its SHA-256, and unpack it into a folder, over
//                                                                      what is there (a second archive over the first); a file
//                                                                      that is not an archive (one program) is put there as it
//                                                                      is. "tag": a pattern of release tags, pre-releases
//                                                                      included, for a project whose builds are all
//                                                                      pre-releases: the newest whose tag fits and has the file.
//                                                                      "asset" may be { "x64": …, "arm64": … }; "strip": leave
//                                                                      out that many leading folders; "as": the file's new name.
//                                                                      On Linux lib/unpack.js unpacks it (.tar.gz, .tar.zst,
//                                                                      .zip) and refuses an archive that writes elsewhere.
//                                                                      "source": true in place of "asset": the project's own
//                                                                      source at that release's tag, for a program that is run
//                                                                      from its source (GitHub publishes no checksum for it)
//   { "file": { "path": "{dir}/x.cmd", "text": "…" } }                 write a small text file into the engine's own folder
//                                                                      (a launcher), as given; only inside RoundHouse's runtime folder
// Beside the steps, for macOS: "x64" (why it cannot be installed on a Mac with an Intel processor) and "macos" (the oldest
// macOS it runs on), checked before anything is downloaded. For Linux: "glibc" and "driver" (the oldest that its ready-made build runs with) and "arm64" (why it
// cannot be installed on an arm64 processor) are checked before anything is downloaded, and said when they do not fit.
// An install whose steps fetch a release knows its version: {version} and {tag} are that release's. "copy" in
// install.auto ("{dir}/{version}") is the new copy's own folder: it is marked as RoundHouse's, checked like an update and
// kept for "Use previous version", so the "Old engine versions" setting may remove it once another replaces it.
// A model step that names {model} (or {model_dir}, {model_file}, {model_base}) is run for one chosen model only ("Set up
// this model"), never in a whole install, with {exe} the program RoundHouse starts that engine with.
// "install.auto.models" lists the steps that set up one model (run after the install, and again from the engine's card).
// For a plug-in with "modelSetup" (spec section 23) its window takes no "expect" and is never soft: the settings files
// are read before the window opens and again after the steps, and the job ends saying which model the file it wrote is
// for (verifySetup), or why it is for none.
// A step with "soft": true that fails leaves a warning instead of failing the install. A "git" step may name
// "branch": "latest-release" for the newest release's tag. {library} is the first model folder.
// Any step may have "say" (the sentence shown for it) and "when": "nvidia" | "no-nvidia" | "nvidia<7.5" (NVIDIA cards, all
// older than that) | "amd" (an AMD card and no NVIDIA one) | "nvidia>=8.0" (an NVIDIA card
// of at least that compute capability, as nvidia-smi reports it; a card that reports none does not count). "exe" in install.auto is the
// program RoundHouse uses afterwards ({dir}, {venv}, {runtime}, {home}, %VARS% are filled in); without it the plug-in's
// own search finds the program. After the steps, the plug-in's own check ("detect") must pass, or the install failed.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isBatch, batchProblem } = require('../../platform');
const LX = require('../../linux');
const { unpack, isArchive } = require('../../unpack');
const { MAC_KINDS, kindOf } = require('../../oneclick');
const MACH = require('../../mac');
const MEDIA = require('../../media');
const { spawn, execFile } = require('child_process');
const MS = require('../../modelsetup');

const NEEDS = require('../../needs');
const { putBack } = require('./repair');

module.exports = ({ ctx, platform, fail, gh, download, expected, end, DIR, runtimeDir, switchTo, distro, linux = {}, note = () => {}, prove = null, windows = {} }) => {
  // (a Mac without a "mac" block of its own takes a plug-in's "linux" block, whose steps may not be for it)
  const recipeOf = m => (m && m.install && typeof m.install === 'object' && m.install.auto && Array.isArray(m.install.auto.steps) && (!MAC || m.install.auto.steps.every(s => MAC_KINDS.has(kindOf(s)))) ? m.install.auto : null);
  const WIN = platform.WIN;
  // Linux: the processor, glibc, and how packages and root are found (tests give their own, so a plan does not depend on
  // the computer it is made on)
  const MAC = !WIN && platform.OS === 'mac'; const mac = linux.mac || {};      // tests: { macos, tools, has, brew } instead of this Mac's
  const arch = linux.arch || MACH.arch(); const glibc = () => (linux.glibc !== undefined ? linux.glibc : LX.glibc());
  const OS = LX({ onPath: linux.onPath || platform.onPath, who: linux.who, has: linux.has, distro: linux.distro });
  const pyIn = env => (WIN ? path.join(env, 'Scripts', 'python.exe') : path.join(env, 'bin', 'python'));
  // a downloaded installer gets what an engine gets (lib/envpolicy.js), not RoundHouse's whole environment, and is told
  // nobody can answer it
  const quietEnv = more => ({ ...require('../../envpolicy').engineEnv(null), DEBIAN_FRONTEND: 'noninteractive', CI: '1', ...(more || {}) });
  const setupSpec = m => MS.specOf(m);
  // the program whose folder a model's settings files are found from: the one the plan installs, else the one in use
  const setupExe = (j, m) => (j.plan && j.plan.exe) || (ctx.engines.resolveExe ? ctx.engines.resolveExe(m, (ctx.config.engines || {})[m.id] || {}) : null);

  // {name} is replaced by that value when there is one ({runtime}, {dir}, {venv}, {home}, {id}, {library}, and for an
  // update {version}, {tag}, {asset}, {current}, {env}); anything else in braces is left as it is
  const sub = (s, v) => String(s).replace(/\{(\w+)\}/g, (all, k) => (v[k] != null ? String(v[k]) : all));
  const fill = (s, v) => { const r = platform.expand(sub(s, v)); return WIN && /^[A-Za-z]:[\\/]/.test(r) ? path.normalize(r) : r; };
  const needsModel = st => /\{(model|model_dir|model_file|model_base|model_wsl)\}/.test(JSON.stringify(st));
  const isWithin = (d, p) => { const a = platform.pathKey ? platform.pathKey(path.resolve(d)) : path.resolve(d).toLowerCase(), b = platform.pathKey ? platform.pathKey(path.resolve(p)) : path.resolve(p).toLowerCase(); return b === a || b.startsWith(a + path.sep); };
  const toWsl = p => { const d = String(p || '').match(/^([A-Za-z]):[\\/]?(.*)$/); return d ? `/mnt/${d[1].toLowerCase()}/${d[2].replace(/\\/g, '/')}`.replace(/\/$/, '') : String(p || '').replace(/\\/g, '/'); };
  const quote = a => (/[\s"&|<>^]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a);
  const shown = (exe, args) => [path.basename(exe).replace(/\.exe$/i, ''), ...args].map(quote).join(' ');
  // What a setup window runs (through cmd /c, which closes the window the moment the line ends). A failure waits for a
  // key so its messages can be read: || sees every non-zero code, negative ones too, where "if errorlevel 1" misses them,
  // and %errorlevel% would be filled in before the line runs. A success says so and closes by itself, because the rest
  // of the plan waits for the window; timeout is cut short by a key, and is named in full because Git's usr\bin on the
  // PATH has a different timeout. The words echoed hold no cmd special characters.
  const windowLine = (title, exe, args) => `title ${title.replace(/[&|<>^"]/g, '')} & call ${quote(exe)} ${args.map(quote).join(' ')}`
    + ' || (echo. & echo The setup ended with an error. Read the messages above to see why. & pause & exit 1)'
    + ` & echo. & echo The setup finished. This window closes by itself in about 10 seconds. & ${quote(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'timeout.exe'))} /t 10`;

  // ---- the programs the steps use ----
  // (macOS: not a stand-in of Apple's that would open a window, lib/mac.js)
  const which = name => (MAC ? Promise.resolve((linux.onPath || platform.onPath)(name)) : null) || new Promise(res => execFile(WIN ? 'where.exe' : 'which', [name], { windowsHide: true, timeout: 8000 }, (e, out) => res(e ? null : String(out).split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0] || null)));
  async function uvExe() {
    for (const p of [path.join(os.homedir(), '.local', 'bin', WIN ? 'uv.exe' : 'uv'), path.join(os.homedir(), '.cargo', 'bin', WIN ? 'uv.exe' : 'uv')]) if (fs.existsSync(p)) return p;
    return which('uv');
  }
  async function dockerExe() {
    const m = ctx.manifestOf('vllm-docker') || { executable: { candidates: ['docker'] } };
    const viaPlugin = ctx.engines.resolveExe(m, {}); if (viaPlugin && fs.existsSync(viaPlugin)) return viaPlugin;
    for (const p of ['%ProgramFiles%/Docker/Docker/resources/bin/docker.exe', '%LOCALAPPDATA%/Programs/DockerDesktop/resources/bin/docker.exe'].map(platform.expand)) if (fs.existsSync(p)) return p;
    return which('docker');
  }
  // the error Docker Desktop showed in its own window since a moment, read from its log, in plain words with what to do
  function dockerError(since) {
    let text = ''; try {
      const f = path.join(process.env.LOCALAPPDATA || '', 'Docker', 'log', 'host', 'com.docker.backend.exe.log');
      const st = fs.statSync(f); const fd = fs.openSync(f, 'r'); const len = Math.min(st.size, 256 << 10); const b = Buffer.alloc(len);
      fs.readSync(fd, b, 0, len, st.size - len); fs.closeSync(fd); text = b.toString('utf8');
    } catch { return null; }
    const hit = text.split(/\r?\n/).filter(l => /reporting error to user:/.test(l)).map(l => ({ at: Date.parse((l.match(/^\[([^\]]+)\]/) || [])[1]), msg: l.split('reporting error to user:')[1].trim() })).filter(x => x.at >= since).pop();
    if (!hit) return null;
    const stale = /run[\\/][\w.-]+\.sock[^:]*: The file cannot be accessed/i.test(hit.msg);
    return `Docker Desktop could not start, and is showing an error window. It said: ${hit.msg.slice(0, 300)}${stale
      ? ` This comes from files a crashed Docker left behind in ${path.join(process.env.LOCALAPPDATA || '%LOCALAPPDATA%', 'Docker', 'run')}. Quit Docker Desktop, delete that folder's contents (Docker makes them again), then try again.`
      : ' Fix it in Docker Desktop (or choose Reset to factory defaults there), then try again.'}`;
  }
  const dockerDesktop = () => ['%ProgramFiles%/Docker/Docker/Docker Desktop.exe', '%LOCALAPPDATA%/Programs/DockerDesktop/Docker Desktop.exe'].map(platform.expand).find(p => fs.existsSync(p)) || null;
  const quick = (exe, args, ms = 20000) => new Promise(res => execFile(exe, args, { windowsHide: true, timeout: ms, maxBuffer: 16 << 20 }, (e, out, err) => res({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, out: String(out || ''), err: String(err || '') })));
  const wslExe = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe');
  // distro, when given, answers instead of the real WSL (tests give one, so a plan does not depend on this computer)
  async function wslDistro() {
    if (distro) return distro();
    if (!WIN || !fs.existsSync(wslExe())) return null;
    const r = await new Promise(res => execFile(wslExe(), ['-l', '-q'], { windowsHide: true, timeout: 15000, encoding: 'buffer' }, (e, out) => res(e ? '' : out.toString('utf16le'))));
    return r.replace(/\0/g, '').split(/\r?\n/).map(s => s.trim()).filter(s => s && !/^docker-desktop/i.test(s))[0] || null;
  }

  // ---- running a step's command, with its output on the install's progress ----
  // alone (Linux): a session of its own without a terminal, so a script that asks on /dev/tty fails instead of waiting for
  // an answer in the terminal RoundHouse was started from; and only the environment given in env
  function stream(j, exe, args, { cwd, env, ms = 4 * 3600e3, input, alone = false } = {}) {
    return new Promise((resolve, reject) => {
      let child;
      try { child = spawn(exe, args, { cwd, env: alone ? env : env ? { ...process.env, ...env } : process.env, ...(alone ? { detached: true } : {}), windowsHide: true, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] }); }
      catch (e) { reject(new Error(`${path.basename(exe)} could not be started: ${e.message}`)); return; }
      if (input != null) { child.stdin.end(input); }
      const tail = []; let buf = '';
      const take = c => {
        buf += c.toString('utf8').replace(/\0/g, '');
        const parts = buf.split(/\r\n|\r|\n/); buf = parts.pop();
        for (const raw of parts) {
          const l = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim(); if (!l || /^[-\\|/ ]+$/.test(l)) continue;
          tail.push(l); if (tail.length > 40) tail.shift();
          j.message = l.slice(0, 220); j.lines = (j.lines || []).concat(l.slice(0, 300)).slice(-40);
        }
      };
      child.stdout.on('data', take); child.stderr.on('data', take);
      const timer = setTimeout(() => { platform.killTree ? platform.killTree(child.pid) : child.kill(); }, ms);
      const onAbort = () => { platform.killTree ? platform.killTree(child.pid) : child.kill(); };
      j.abort.signal.addEventListener('abort', onAbort, { once: true });
      child.on('error', e => { clearTimeout(timer); reject(new Error(`${path.basename(exe)} could not be started: ${e.message}`)); });
      child.on('close', code => {
        clearTimeout(timer); j.abort.signal.removeEventListener('abort', onAbort);
        if (buf.trim()) tail.push(buf.trim());
        if (j.abort.signal.aborted) return reject(new Error('cancelled'));
        if (code === 0) return resolve(tail);
        reject(Object.assign(new Error(tail.slice(-3).join(' ') || `It stopped with code ${code}.`), { code, tail }));
      });
    });
  }

  // A model's setup runs in the copy of the engine that RoundHouse starts (inUse, its program), and is checked there: the
  // folder above the program that holds the setup's own launcher ("{dir}/START-MAYA.bat"). Found nowhere: refused before
  // anything opens, saying where RoundHouse starts the engine from and how its setup is run there by hand.
  function setupHome(m, r, inUse) {
    const w = (Array.isArray(r.models) ? r.models : []).find(s => s && Array.isArray(s.window) && /^\{dir\}[\\/]/.test(String(s.window[0])));
    if (!w) return { dir: path.dirname(path.resolve(inUse)), exe: inUse };
    const rel = String(w.window[0]).replace(/^\{dir\}[\\/]+/, '').split(/[\\/]+/);
    for (let d = path.dirname(path.resolve(inUse)), i = 0; i < 10; i++) {
      if (fs.existsSync(path.join(d, ...rel))) return { dir: d, exe: inUse };
      const up = path.dirname(d); if (up === d) break; d = up;
    }
    const home = (ctx.engines.engineDir && ctx.engines.engineDir(m, inUse)) || path.dirname(inUse); const spec = setupSpec(m);
    throw fail(`RoundHouse starts ${m.name} from ${home}, and ${m.name}'s own setup (${rel[rel.length - 1]}) is not in that folder or the folders above it, so RoundHouse cannot open it there. Run ${m.name}'s setup in that folder by hand${spec && spec.how ? `: ${spec.how}` : ''}, then start the model again.`, 400);
  }

  // ---- the plan: every step in words and as the exact command ----
  // part 'install' or 'models' reads the plug-in's steps. An update passes its own: o.list (steps), o.vars (more values
  // to fill in), o.verb, o.exe (the program afterwards), o.copyDir (the new copy's own folder) and o.notes.
  async function plan(m, part = 'install', o = {}) {
    const r = o.list ? { steps: o.list } : recipeOf(m); if (!r) throw fail(`RoundHouse has no install steps for ${m.name}.`, 404);
    if (part === 'models' && !Array.isArray(r.models)) throw fail(`${m.name} has no model setup that RoundHouse can run.`, 404);
    const gpus = await ctx.gpus(); const nvidia = gpus.some(g => g.vendor !== 'apple');
    const cards = async () => { try { return ((ctx.hardware ? await ctx.hardware() : await require('../../hardware').get()).gpus || []).filter(g => g.vendor === 'nvidia'); } catch { return []; } };
    // Linux: what the ready-made builds need of this computer ("glibc", "driver", "arm64"), said before anything else
    if (MAC && !o.list && part === 'install') { const why = MACH.whyNot(m.name, r, { arch, macos: mac.macos !== undefined ? mac.macos : MACH.version() }); if (why) throw fail(why, 409); }
    if (!WIN && !MAC && !o.list && part === 'install') {
      const card = r.driver && nvidia ? (await cards())[0] : null;
      const why = LX.whyNot(m.name, r, { arch, glibc: glibc(), nvidia, driver: card ? parseInt(card.driver, 10) || 0 : 0 }); if (why) throw fail(why, 409);
    }
    // Windows: the driver a ready-made build needs, before anything is downloaded; what it needs of Windows itself is a
    // step of its own, first ("needs", lib/needs.js)
    if (WIN && !o.list && part === 'install') { const card = r.driver && nvidia ? (await cards())[0] : null; const why = NEEDS.whyNot(m.name, r, { nvidia, driver: card ? parseInt(card.driver, 10) || 0 : 0 }); if (why) throw fail(why, 409); }
    // the compute capability of the NVIDIA cards, read only when a step asks for one
    let computes = null;
    const amdOnly = async () => { if (nvidia) return false; try { return ((ctx.hardware ? await ctx.hardware() : await require('../../hardware').get()).gpus || []).some(g => g.vendor === 'amd' && !g.shared); } catch { return false; } };
    const computeOk = async (min, below = false) => { if (computes == null) { let h = null; try { h = ctx.hardware ? await ctx.hardware() : await require('../../hardware').get(); } catch { h = null; }
      computes = ((h && h.gpus) || []).filter(g => g.vendor === 'nvidia' && g.compute).map(g => parseFloat(g.compute)).filter(Number.isFinite); } return below ? computes.length > 0 && computes.every(c => c < min) : computes.some(c => c >= min); };
    const library = (ctx.config.roots || [])[0] || path.join(runtimeDir(), 'models');
    const { dir, exe: inUse } = part === 'models' && o.inUse ? setupHome(m, r, o.inUse) : { dir: path.join(runtimeDir(), m.id), exe: null };
    const v = { runtime: runtimeDir(), dir, venv: path.join(dir, '.venv'), home: os.homedir(), id: m.id, library, library_wsl: toWsl(library), ...(o.vars || {}) };
    // a model step for one chosen model: its paths, and the program that starts the engine
    if (o.model && o.model.file) Object.assign(v, ctx.engines.modelVars ? ctx.engines.modelVars(o.model) : {}, { exe: inUse || o.inUse || '' });
    const steps = []; const notes = []; const asks = [];
    const all = part === 'models' ? r.models : [...r.steps, ...(Array.isArray(r.models) ? r.models : [])];
    const modelSteps = new Set(Array.isArray(r.models) && !o.list ? r.models : []);
    const forModel = !!(o.model && o.model.file);
    if (part === 'models' && !forModel && r.models.some(needsModel)) throw fail(`${m.name}'s setup is made for one model at a time: use Set up this model on the model you want to run with ${m.name}.`, 400);
    const want = [];
    for (const s of all) {
      if (needsModel(s) && !forModel) continue;               // a step for one chosen model, and none was chosen
      const cc = typeof s.when === 'string' && /^nvidia(>=|<)(\d+(?:\.\d+)?)$/.exec(s.when);
      if (!s.when || (s.when === 'nvidia' ? nvidia : s.when === 'no-nvidia' ? !nvidia : s.when === 'amd' ? await amdOnly() : cc ? nvidia && await computeOk(parseFloat(cc[2]), cc[1] === '<') : true)) want.push(s);
    }
    // the release the install's "fetch" steps take: read once, so every fetch takes the same one and {version} is known
    const releases = new Map();
    // the release being installed: the one asked for ({tag}), else with "tag" (a pattern of release tags, pre-releases
    // included: an engine whose builds are all pre-releases, such as llama.cpp's) the newest whose tag fits and that has
    // the file, else the latest release
    const releaseOf = async (repo, pattern, re) => {
      const key = v.tag || !pattern ? repo : `${repo}|${pattern}|${re}`;
      if (!releases.has(key)) {
        if (v.tag || !pattern) releases.set(key, await gh(v.tag ? `repos/${repo}/releases/tags/${encodeURIComponent(v.tag)}` : `repos/${repo}/releases/latest`));
        else { const tagRe = new RegExp(pattern); releases.set(key, ((await gh(`repos/${repo}/releases?per_page=30`)) || []).find(r => !r.draft && tagRe.test(r.tag_name) && (!re || (r.assets || []).some(x => re.test(x.name)))) || null); }
      }
      return releases.get(key);
    };
    // the pattern of a fetch's file: one for every computer, or one for each processor ({ "x64": …, "arm64": … })
    const assetOf = f => {
      const pattern = f.asset && typeof f.asset === 'object' ? f.asset[arch] : f.asset;
      if (!pattern) throw fail(`${m.name} publishes no download for this computer's processor (${arch}).`, 404);
      return new RegExp(pattern, 'i');
    };
    const firstFetch = want.find(s => s.fetch);
    if (firstFetch && !v.version) { const rel = await releaseOf(firstFetch.fetch.repo, firstFetch.fetch.tag, firstFetch.fetch.source ? null : assetOf(firstFetch.fetch)); if (rel && rel.tag_name) Object.assign(v, { tag: rel.tag_name, version: String(rel.tag_name).replace(/^v/i, '') }); }
    let dockerReady = false, uvReady = false, wslChecked = false, terminal = null;
    if (WIN && !o.list && part === 'install') for (const s of windows.vc ? NEEDS.steps(m.name, r, want, { vc: windows.vc() }) : []) steps.push(s);
    for (const s of want) {
      if (s.docker) {
        if (!dockerReady) {
          dockerReady = true;
          const exe = await dockerExe();
          if (!exe) {
            if (MAC) throw fail(`${m.name} runs in Docker, which is not on this Mac. Install Docker Desktop from docker.com (its app asks you to accept its terms, so RoundHouse cannot do it for you), open it once, then try again.`);
            if (!WIN) throw fail(`${m.name} runs in Docker, which is not installed. Install Docker Engine and, for the graphics card, the NVIDIA Container Toolkit, as How to get it says (that needs sudo, so RoundHouse cannot do it for you), then try again.`);
            steps.push({ say: 'Install Docker Desktop with winget. Windows asks for permission, and Docker may ask you to sign out and in again before it works.', cmd: 'winget install -e --id Docker.DockerDesktop', kind: 'winget', id: 'Docker.DockerDesktop' });
            notes.push('After Docker Desktop is installed, it has to be started once and its terms accepted in its own window before images can be downloaded.');
          }
          steps.push({ say: WIN ? 'Start Docker Desktop if it is not running, and wait for it.' : 'Check that Docker is running and that you may use it.', cmd: 'docker info', kind: 'docker-up' });
        }
        if (s.docker === 'pull') steps.push({ say: s.say || `Download the Docker image ${s.image}.`, cmd: `docker pull ${s.image}`, kind: 'docker-pull', image: s.image });
        else if (s.docker === 'create') steps.push({ say: s.say || `Create the ${s.name} container (stopped; RoundHouse starts it when it is needed).`, cmd: `docker create --name ${s.name} ${s.args.join(' ')}`, kind: 'docker-create', name: s.name, args: s.args });
        else if (s.docker === 'cli') steps.push({ say: s.say || `Run docker ${s.args.map(x => fill(x, v)).join(' ')}.`, cmd: `docker ${s.args.map(x => quote(fill(x, v))).join(' ')}`, kind: 'docker-cli', args: s.args.map(x => fill(x, v)) });
      } else if (s.winget) {
        if (!WIN) throw fail(`${m.name} is installed with winget, which is only on Windows.`);
        steps.push({ say: s.say || `Install ${s.winget} with winget, Windows' package manager. This accepts the package's license.`, cmd: `winget install -e --id ${s.winget}${s.override ? ` --override "${s.override}"` : ''}`, kind: 'winget', id: s.winget, override: s.override || null });
      } else if (s.packages) {
        if (WIN) throw fail(`${m.name}'s install uses a Linux package manager, so RoundHouse can only run it on Linux.`);
        const p = MAC ? MACH.packages(m.name, s.packages, { ...(mac.tools !== undefined ? { tools: mac.tools } : {}), has: n => !!(linux.onPath || platform.onPath)(n) }) : await OS.packages(m.name, s.packages);
        if (p && p.why) throw fail(p.why, 409);
        if (p && p.terminal) terminal = { say: p.say, cmd: p.terminal };
        else if (p && MAC) steps.push({ say: p.say, cmd: p.cmd, kind: 'mac-tools', line: p.names.join(' ') });
        else if (p) steps.push({ say: p.say, cmd: p.cmd, kind: 'packages', way: p.way, exe: p.exe, args: p.args, line: p.line });
      } else if (s.sh) {
        if (WIN) throw fail(`${m.name}'s installer is a Linux shell script, so RoundHouse can only run it on Linux.`);
        const url = fill(s.sh, v); if (!/^https:\/\//i.test(url)) throw fail(`${m.name}'s installer is not on an https address (${url}), so RoundHouse does not run it.`);
        const args = (s.args || []).map(x => fill(x, v)); const env = s.env ? Object.fromEntries(Object.entries(s.env).map(([k, x]) => [k, fill(x, v)])) : null;
        const set = env ? Object.entries(env).map(([k, x]) => `${k}=${quote(x)} `).join('') : '';
        steps.push({ say: s.say || `Run ${m.name}'s own installer script, downloaded from ${new URL(url).host}.`, cmd: `curl -fsSL ${url} | ${set}sh${args.length ? ` -s -- ${args.map(quote).join(' ')}` : ''}`, kind: 'sh', url, args, env, ms: (s.timeoutMin || 60) * 60000 });
      } else if (s.brew) {
        if (!MAC) throw fail(`${m.name} is installed with Homebrew here, which RoundHouse uses on macOS only.`);
        const exe = mac.brew !== undefined ? mac.brew : await which('brew');
        if (!exe) throw fail(`${m.name}'s own instructions install it with Homebrew, which is not on this Mac. RoundHouse does not install Homebrew: its installer asks for your password. Install it from brew.sh, then try again.`, 409);
        if (!/^[a-z0-9][\w.+@/-]*$/i.test(s.brew)) throw fail(`${m.name} asks for a Homebrew package with a name RoundHouse does not accept.`);
        steps.push({ say: s.say || `Install ${s.brew} with Homebrew, as ${m.name}'s own instructions say.`, cmd: `brew install ${s.brew}`, kind: 'brew', exe, name: s.brew });
      } else if (s.script) {
        if (!WIN) throw fail(`${m.name}'s installer is a PowerShell script, so RoundHouse can only run it on Windows.`);
        steps.push({ say: s.say || `Run ${m.name}'s own installer script, downloaded from ${new URL(s.script).host}.`, cmd: `irm ${s.script} | iex`, kind: 'script', url: s.script });
      } else if (s.setup) {
        const rel = await gh(`repos/${s.setup.repo}/releases/latest`);
        const re = new RegExp(s.setup.asset, 'i');
        const a = rel && rel.assets.find(x => re.test(x.name));
        if (!a) throw fail(`The newest ${m.name} release on GitHub has no setup program for Windows.`, 404);
        const f = { name: a.name, size: a.size, url: a.browser_download_url, sha256: a.digest && /^sha256:/.test(a.digest) ? a.digest.slice(7) : null };
        steps.push({ say: s.say || `Download ${a.name} (${(a.size / 1e6).toFixed(0)} MB) from ${m.name}'s newest release and run it. ${/\.msi$/i.test(a.name) ? 'It installs without questions.' : 'Its setup window opens: finish it there.'}`,
          cmd: /\.msi$/i.test(a.name) ? `msiexec /i ${a.name} /passive /norestart` : a.name, kind: 'setup', file: f, args: s.setup.args || [] });
      } else if (s.fetch && s.fetch.source === true) {
        const rel = await releaseOf(s.fetch.repo, s.fetch.tag, null); const tag = rel && rel.tag_name;
        if (!tag || !/^[\w.+-]+$/.test(tag)) throw fail(`No release of ${m.name} was found on GitHub.`, 404);
        const into = fill(s.fetch.into || '{dir}', v); const name = `${s.fetch.repo.split('/')[1]}-${String(tag).replace(/^v/i, '')}.zip`;
        steps.push({ say: s.say || `Download ${m.name}'s source at its release ${tag} from GitHub and unpack it into ${into}. GitHub publishes no checksum for a source archive, so there is none to check it against.`, cmd: `${name} -> ${into}`, kind: 'fetch', into, size: 0, single: false, strip: s.fetch.strip == null ? 1 : s.fetch.strip,
          file: { name, size: 0, url: `https://github.com/${s.fetch.repo}/archive/refs/tags/${tag}.zip`, sha256: null, sums: null } });
      } else if (s.fetch) {
        const re = assetOf(s.fetch);
        const rel = await releaseOf(s.fetch.repo, s.fetch.tag, re);
        const a = rel && rel.assets.find(x => re.test(x.name));
        if (!a) throw fail(`The ${v.tag ? `${m.name} ${v.version}` : `newest ${m.name}`} release on GitHub has no download for this computer.`, 404);
        const sums = rel.assets.find(x => /^sha256sums(\.txt)?$/i.test(x.name) || x.name === `${a.name}.sha256`);
        const into = fill(s.fetch.into || '{dir}', v);
        const single = !/\.(zip|tar|tgz|txz|tar\.(gz|xz|bz2|zst))$/i.test(a.name);   // one program file: put in place, not unpacked
        if (!WIN && !single && !isArchive(a.name)) throw fail(`${m.name}'s download, ${a.name}, is packed in a way RoundHouse cannot unpack on ${MAC ? 'macOS' : 'Linux'} (it reads .zip, .tar.gz and .tar.zst).`);
        steps.push({ say: sub(s.say || `Download ${a.name} ({size}) from ${m.name}'s ${rel.prerelease ? 'pre-release' : 'release'} ${rel.tag_name}, check it, and ${single ? 'put it in' : 'unpack it into'} ${into}.`, { size: `${(a.size / 1e6).toFixed(0)} MB`, asset: a.name }), cmd: `${a.name} -> ${into}`, kind: 'fetch', into, size: a.size, single, ...(s.fetch.strip ? { strip: s.fetch.strip } : {}), ...(s.fetch.as ? { as: s.fetch.as } : {}),
          file: { name: a.name, size: a.size, url: a.browser_download_url, sha256: a.digest && /^sha256:/.test(a.digest) ? a.digest.slice(7) : null, sums: sums ? sums.browser_download_url : null } });
      } else if (s.python || s['wsl-python']) {
        const p = s.python || s['wsl-python']; const inWsl = !!s['wsl-python'];
        if (inWsl && !wslChecked) { wslChecked = true; if (!await wslDistro()) throw fail(`${m.name} runs inside WSL, which has no Linux distribution here. Install one (in PowerShell: wsl --install -d Ubuntu), then try again.`); }
        if (!inWsl && !uvReady) {
          uvReady = true;
          if (!WIN) { if (!await (linux.uv || uvExe)()) steps.push(uvStep()); }
          else if (!await uvExe()) steps.push({ say: 'Install uv, the Python package manager RoundHouse uses to make environments.', cmd: 'irm https://astral.sh/uv/install.ps1 | iex', kind: 'script', url: 'https://astral.sh/uv/install.ps1' });
        }
        const env = inWsl ? p.venv : p.venv ? fill(p.venv, v) : path.join(fill(p.dir || '{dir}', v), '.venv');
        const pkgs = p.packages.map(x => fill(x, v));
        const extra = [...(p.args || []), ...(p.torch ? ['--torch-backend=auto'] : [])];
        steps.push({ say: s.say || `Make a Python ${p.version || '3.12'} environment in ${env}${inWsl ? ' inside WSL' : ''} and install ${pkgs.join(', ')} into it${p.torch ? ', with the PyTorch build that suits this graphics card' : ''}.`,
          cmd: `uv venv --python ${p.version || '3.12'} ${env} && uv pip install --python ${env}${inWsl || !WIN ? '/bin/python' : '\\Scripts\\python.exe'} ${[...pkgs, ...extra].map(quote).join(' ')}`,
          kind: inWsl ? 'wsl-python' : 'python', env, version: p.version || '3.12', pkgs, extra, pre: (p.pre || []).map(x => fill(x, v)) });
      } else if (s.git) {
        if (!await which('git') && !steps.some(x => /^(packages|mac-tools)$/.test(x.kind) && /\bgit\b/.test(x.line)) && !(terminal && /\bgit\b/.test(terminal.cmd))) throw fail(`${m.name} is installed from its source with git, which is not on this computer. Install ${WIN ? 'Git for Windows (winget install Git.Git)' : MAC ? "Apple's Command Line Tools (xcode-select --install in Terminal)" : 'git with your package manager'}, then try again.`);
        const into = fill(s.into || '{dir}', v); let branch = s.branch || null;
        if (branch === 'latest-release') { const repo = String(s.git).replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, ''); const rel = await gh(`repos/${repo}/releases/latest`).catch(() => null); branch = rel && rel.tag_name ? rel.tag_name : null; }
        steps.push({ say: s.say || `Download ${m.name}'s source${branch ? ` (${branch})` : ''} with git into ${into}.`, cmd: `git clone --depth 1${branch ? ` --branch ${branch}` : ''} ${s.git} ${into}`, kind: 'git', url: s.git, into, branch });
      } else if (s.run) {
        const [exe, ...args] = s.run.map(x => fill(x, v));
        steps.push({ say: s.say || `Run ${path.basename(exe)} once to finish the setup.`, cmd: shown(exe, args), kind: 'run', exe, args, cwd: fill(s.cwd || '{dir}', v), ms: (s.timeoutMin || 120) * 60000,
          env: s.env ? Object.fromEntries(Object.entries(s.env).map(([k, x]) => [k, fill(x, v)])) : null });
      } else if (s.window) {
        if (!WIN) throw fail(`${m.name}'s setup opens a Windows console window, so RoundHouse can only run it on Windows.`);
        const [exe, ...args] = s.window.map(x => fill(x, v));
        if (s.ask) asks.push(s.ask);
        // a window that sets up a model, for a plug-in with "modelSetup": what it wrote is checked from modelSetup's
        // settings files after the steps (verifySetup), not with "expect", and never as a soft step
        const checked = setupSpec(m) && modelSteps.has(s);
        steps.push({ say: s.say || `Open ${m.name}'s own setup in a window for you to answer.`, cmd: shown(exe, args), kind: 'window', exe, args, cwd: fill(s.cwd || path.dirname(exe), v),
          title: s.title || `${m.name} setup`, expect: s.expect && !checked ? fill(s.expect, v) : null, soft: !!s.soft && !checked, interactive: true, ...(checked ? { models: true } : {}) });
      } else if (s.file) {
        const to = fill(s.file.path, v);
        if (!isWithin(runtimeDir(), to)) throw fail(`${m.name}'s install would write ${to}, outside RoundHouse's runtime folder, so it was not planned.`);
        steps.push({ say: s.say || `Write ${path.basename(to)} into ${path.dirname(to)}.`, cmd: `write ${to}`, kind: 'file', path: to, text: String(s.file.text || '') });
      } else if (s.rescan) {
        steps.push({ say: s.say || 'Look through your model folders again, so the new model shows up.', cmd: 'rescan', kind: 'rescan', soft: !!s.soft });
      } else if (s.copy) {
        const from = fill(s.copy.from, v), to = fill(s.copy.to, v);
        steps.push({ say: s.say || `Copy the files in ${from} into ${to}.`, cmd: `copy ${from}\\* ${to}`, kind: 'copy', from, to, match: s.copy.match || '', soft: !!s.soft });
      } else if (s.wsl) {
        if (!wslChecked) { wslChecked = true; if (!await wslDistro()) throw fail(`${m.name} runs inside WSL, which has no Linux distribution here. Install one (in PowerShell: wsl --install -d Ubuntu), then try again.`); }
        const script = sub(s.wsl, v);
        steps.push({ say: s.say || `Run a setup script inside WSL${s.root ? ' as its administrator (root)' : ''}.`, cmd: script, kind: 'wsl', script, root: !!s.root });
      }
    }
    // FFmpeg, for an engine that calls it and a computer that does not have it (lib/media.js); one in WSL has a step of its own
    if (part === 'install' && steps.length && !steps.some(s => /^(wsl|docker)/.test(s.kind))) steps.push(...MEDIA.steps(m, { os: WIN ? 'windows' : MAC ? 'mac' : 'linux', arch, runtime: runtimeDir(), onPath: linux.onPath || platform.onPath }));
    // winget is not on every Windows: said now, not after the first downloads
    if (WIN && !o.list && windows.winget && steps.some(s => s.kind === 'winget') && !await windows.winget()) throw fail(`${m.name}'s install uses winget, Windows' package manager, which is not on this computer. Get "App Installer" from the Microsoft Store, then try again.`, 409);
    if (!steps.length && !terminal) throw fail(`None of ${m.name}'s install steps apply to this computer.`);
    for (const st of steps) st.say = sub(st.say, v);
    return { engine: m.id, name: m.name, how: 'recipe', verb: o.verb || (part === 'models' ? 'set up a model for' : 'install'), steps, ...(terminal ? { terminal } : {}), size: part === 'models' || o.list ? null : r.size || null, notes: [...notes, ...(o.notes || []), ...(part === 'models' || o.list ? [] : r.note ? [r.note] : [])], asks, library, modelSteps: part === 'install' && !o.list && modelSteps.size ? want.filter(s => modelSteps.has(s)).length : 0,
      exe: o.list ? (o.exe ? fill(o.exe, v) : null) : inUse || (r.exe ? fill(r.exe, v) : null), dir, running: false, link: (m.install && m.install.url) || null,
      ...(o.copyDir ? { copyDir: fill(o.copyDir, v) } : !o.list && part !== 'models' && r.copy ? { copyDir: fill(r.copy, v) } : {}), ...(v.version ? { version: v.version } : {}),
      ...(forModel ? { model: o.model.id } : {}) };
  }

  // uv's own installer for Linux and macOS, which puts it in ~/.local/bin (the script the "wsl-python" step runs inside WSL)
  const uvStep = () => ({ say: 'Install uv, the Python package manager RoundHouse uses to make environments.', cmd: 'curl -fsSL https://astral.sh/uv/install.sh | sh', kind: 'sh', url: 'https://astral.sh/uv/install.sh', args: [], env: null, ms: 600000 });

  // ---- setup windows ----
  // Opened through PowerShell's Start-Process, so the window's parent is a process that has already ended: killing
  // RoundHouse's process tree (a restart, Stop) never reaches it. Each open one is written down with the steps left
  // after it, so a restarted RoundHouse picks the wait up again (pending).
  const WINDOWS = path.join(DIR, 'windows.json');
  const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const readWins = () => { try { const a = JSON.parse(fs.readFileSync(WINDOWS, 'utf8')); return Array.isArray(a) ? a.filter(r => r && r.pid > 0 && r.engine) : []; } catch { return []; } };
  const writeWins = a => { try { if (a.length) fs.writeFileSync(WINDOWS, JSON.stringify(a, null, 1)); else fs.rmSync(WINDOWS, { force: true }); } catch { /* best effort */ } };
  const noteWin = r => writeWins([...readWins().filter(x => x.pid !== r.pid), r]);
  const forgetWin = pid => writeWins(readWins().filter(x => x.pid !== pid));
  let leaving = false;                     // RoundHouse is quitting: its waits end, the windows stay open
  const ps = (script, env, ms = 30000) => new Promise(res => execFile(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true, timeout: ms, env: { ...process.env, ...env } }, (e, out, err) => res({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, out: String(out || '').trim(), err: String(err || '').trim() })));
  async function openWindow(line, cwd) {
    const r = await ps("$p = Start-Process -FilePath $env:ComSpec -ArgumentList ('/d /s /c \"' + $env:SB_LINE + '\"') -WorkingDirectory $env:SB_CWD -PassThru; [Console]::Out.Write($p.Id)", { SB_LINE: line, SB_CWD: cwd });
    const pid = parseInt(r.out, 10);
    if (!(pid > 0)) throw new Error(`The setup window could not be opened: ${(r.err || 'Windows did not start it').split(/\r?\n/)[0]}`);
    return pid;
  }
  // Brings a setup window to the front (restored when minimized). Windows Terminal hosts consoles in its own window,
  // which owns the console's: the root owner is the window to raise. Gives whether it is in front now.
  const SHOW = `Add-Type @'
using System; using System.Runtime.InteropServices;
public static class SbWin {
  [DllImport("kernel32.dll")] public static extern bool FreeConsole();
  [DllImport("kernel32.dll")] public static extern bool AttachConsole(int pid);
  [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
}
'@
$h = [IntPtr]::Zero
[void][SbWin]::FreeConsole()
if ([SbWin]::AttachConsole([int]$env:SB_PID)) { $h = [SbWin]::GetConsoleWindow(); [void][SbWin]::FreeConsole() }
if ($h -eq [IntPtr]::Zero) { exit 2 }
$root = [SbWin]::GetAncestor($h, 3); if ($root -ne [IntPtr]::Zero) { $h = $root }
if ([SbWin]::IsIconic($h)) { [void][SbWin]::ShowWindow($h, 9) } else { [void][SbWin]::ShowWindow($h, 5) }
[SbWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [SbWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[void][SbWin]::SetForegroundWindow($h)
if ([SbWin]::GetForegroundWindow() -ne $h) { [void][SbWin]::ShowWindow($h, 6); [void][SbWin]::ShowWindow($h, 9); [void][SbWin]::SetForegroundWindow($h) }
if ([SbWin]::GetForegroundWindow() -eq $h) { exit 0 } else { exit 3 }`;
  async function showWindow(pid) {
    if (!WIN || !(pid > 0) || !platform.running(pid)) return false;
    return (await ps(SHOW, { SB_PID: String(pid) })).code === 0;
  }
  // the windows still open from before RoundHouse was restarted, each with the steps that were left after it
  function pending() { const all = readWins(); const open = all.filter(r => platform.running(r.pid)); if (open.length !== all.length) writeWins(open); return open; }

  // the ones that were closed while RoundHouse was not running: their steps go on, so what came of them is said
  function closed() { const gone = readWins().filter(r => !platform.running(r.pid)); for (const r of gone) forgetWin(r.pid); return gone; }

  // what the progress says while a setup program runs: one that was told to ask nothing opens no window
  const setupLine = s => (/\.msi$/i.test(s.file.name) || (s.args || []).some(a => /^\/(VERY)?SILENT$|^\/S$|^\/quiet$/i.test(a)) ? 'Installing…' : 'The setup window is open: finish it there.');

  // ---- running it ----
  const WINGET_OK = new Set([0, -1978335189, -1978335135]);     // installed; already installed (no newer version); no applicable upgrade
  async function step(j, s) {
    if (s.done && fs.existsSync(s.done)) { j.message = 'It is there already.'; return; }   // brought by another install meanwhile
    switch (s.kind) {
      case 'winget': {
        try { await stream(j, 'winget', ['install', '-e', '--id', s.id, '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity', ...(s.override ? ['--override', s.override] : [])], { ms: 4 * 3600e3 }); }
        catch (e) { if (!WINGET_OK.has(e.code) && !/already installed|No newer package/i.test(e.message)) throw new Error(`winget could not install ${s.id}: ${e.message}`); }
        return;
      }
      case 'docker-up': {
        const exe = await dockerExe(); if (!exe) throw new Error('Docker is still not installed. If its setup asked you to sign out or restart, do that, then try again.');
        if ((await quick(exe, ['info'], 30000)).code === 0) return;
        if (MAC) throw new Error('Docker does not answer. Open Docker Desktop from Applications and wait until it says it is running, then try again.');
        if (!WIN) throw new Error('Docker does not answer: it is not running, or you are not in the docker group. Start it (sudo systemctl start docker) and add yourself to the group (sudo usermod -aG docker $USER, then sign in again), then try again.');
        const app = dockerDesktop(); if (!app) throw new Error('Docker is not running, and Docker Desktop was not found to start it. Start Docker, then try again.');
        j.message = 'Starting Docker Desktop…';
        const since = Date.now() - 5000;
        spawn(app, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
        for (let i = 0; i < 90; i++) {
          if (j.abort.signal.aborted) throw new Error('cancelled');
          await new Promise(r => setTimeout(r, 2000));
          if ((await quick(exe, ['info'], 15000)).code === 0) return;
          const err = dockerError(since); if (err) throw new Error(err);
        }
        throw new Error('Docker Desktop did not finish starting within 3 minutes. If it is showing a window (terms, sign-in or an update), finish that, then try again.');
      }
      case 'docker-pull': {
        const exe = await dockerExe();
        if (!s.again && (await quick(exe, ['image', 'inspect', s.image])).code === 0) { j.message = `${s.image} is already downloaded.`; return; }
        try { await stream(j, exe, ['pull', s.image]); }
        catch (e) { if (e.message === 'cancelled') throw e; throw new Error(`The image ${s.image} could not be downloaded: ${e.message}${/denied|unauthorized|authentication/i.test(e.message) ? ' The registry wants a sign-in for it.' : ''}`); }
        return;
      }
      case 'docker-create': {
        const exe = await dockerExe();
        if ((await quick(exe, ['container', 'inspect', s.name])).code === 0) { j.message = `The ${s.name} container is already there.`; return; }
        await stream(j, exe, ['create', '--name', s.name, ...s.args]); return;
      }
      case 'docker-cli': { await stream(j, await dockerExe(), s.args); return; }
      // the one step that runs as root on Linux: the distribution's package manager, with packages from lib/linux.js only
      case 'packages': {
        // pkexec stays in this session, where the desktop's password window belongs
        try { await stream(j, s.exe, s.args, { ms: 3600e3, ...(s.way === 'pkexec' ? {} : { alone: true, env: quietEnv() }) }); }
        catch (e) {
          if (e.message === 'cancelled') throw e;
          if (s.way === 'pkexec' && (e.code === 126 || e.code === 127)) throw new Error(`Linux did not get your password, so nothing was installed. Try again, or run this once in a terminal and then press Install: ${s.line}`);
          throw new Error(`The packages could not be installed: ${e.message} Run this once in a terminal to see more, then press Install again: ${s.line}`);
        }
        return;
      }
      // Apple's Command Line Tools: Apple's own window asks and installs, and this waits until the tools are there
      case 'mac-tools': {
        if (MACH.toolsDir({ fresh: true })) return;
        j.message = "Waiting for Apple's window. Press Install there."; await quick(MACH.XCODE_SELECT, ['--install'], 30000);
        for (const until = Date.now() + 60 * 60000; Date.now() < until;) { if (j.abort.signal.aborted) throw new Error('cancelled'); if (MACH.toolsDir({ fresh: true })) return; await sleep(3000); }
        throw new Error("Apple's Command Line Tools are still not there. Run xcode-select --install in Terminal and finish its window, then press Install again.");
      }
      case 'brew': {
        // a repair: "install" does nothing for a package Homebrew thinks it has, whatever is missing of it
        const verb = s.again && (await quick(s.exe, ['list', '--versions', s.name], 60000)).code === 0 ? 'reinstall' : 'install';
        await stream(j, s.exe, [verb, s.name], { ms: 3600e3, alone: true, env: quietEnv({ HOMEBREW_NO_AUTO_UPDATE: '1', NONINTERACTIVE: '1' }) }); return;
      }
      // the project's own shell installer: downloaded whole first, then run from the file, with no input and no terminal
      case 'sh': {
        const tmp = path.join(DIR, 'tmp', `${j.engine}-${j.id}`); fs.mkdirSync(tmp, { recursive: true });
        const file = path.join(tmp, 'install.sh');
        await download({ name: 'its installer script', url: s.url, https: true }, file, j);
        const head = fs.readFileSync(file, 'utf8').slice(0, 400);
        if (!/^\s*(#|[A-Za-z_])/.test(head)) throw new Error(`${s.url} did not answer with a shell script, so nothing was run.`);
        await stream(j, /^#!.*\bbash\b/.test(head) ? 'bash' : '/bin/sh', [file, ...s.args], { cwd: os.homedir(), ms: s.ms, alone: true, env: quietEnv(s.env) });
        return;
      }
      case 'script': {
        const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        await stream(j, ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = 'Tls12'; irm '${s.url.replace(/'/g, "''")}' | iex`], { ms: 3600e3 });
        return;
      }
      case 'setup': {
        const tmp = path.join(DIR, 'tmp', `${j.engine}-${j.id}`); fs.mkdirSync(tmp, { recursive: true });
        const file = path.join(tmp, s.file.name);
        Object.assign(j, { step: 'downloading', file: s.file.name, bytesDone: 0, bytesTotal: s.file.size });
        const got = await download(s.file, file, j);
        const want = await expected(s.file); if (want && want !== got) throw new Error(`${s.file.name} does not match its published checksum, so it was not run.`);
        j.step = 'running'; j.message = setupLine(s);
        if (/\.msi$/i.test(file)) await stream(j, 'msiexec', ['/i', file, '/passive', '/norestart'], { ms: 1800e3 });
        else await stream(j, file, s.args, { cwd: tmp, ms: 3600e3 });
        return;
      }
      case 'python': {
        const uv = await uvExe(); if (!uv) throw new Error('uv was not found after installing it. Open a new terminal or sign in again, then try again.');
        const py = pyIn(s.env);
        // macOS: uv's own Python, always. Looking for one on the computer, uv would run Apple's stand-in, which opens a window
        const own = MAC ? { UV_PYTHON_PREFERENCE: 'only-managed' } : {};
        if (!fs.existsSync(py)) { fs.mkdirSync(path.dirname(s.env), { recursive: true }); await stream(j, uv, ['venv', '--python', s.version, '--seed', s.env], { env: own }); }
        for (const pre of s.pre) await stream(j, uv, ['pip', 'install', '--python', py, pre], { env: own });
        await stream(j, uv, ['pip', 'install', '--python', py, ...s.pkgs, ...s.extra], { env: { UV_HTTP_TIMEOUT: '300', ...own } });
        return;
      }
      case 'wsl-python': {
        const q = x => `'${String(x).replace(/'/g, "'\\''")}'`;
        const env = s.env.replace(/^~\//, '$HOME/');
        const script = ['set -e', 'export PATH="$HOME/.local/bin:$PATH"',
          'command -v uv >/dev/null 2>&1 || curl -LsSf https://astral.sh/uv/install.sh | sh',
          `[ -x "${env}/bin/python" ] || uv venv --python ${s.version} --seed "${env}"`,
          ...s.pre.map(p => `uv pip install --python "${env}/bin/python" ${q(p)}`),
          `UV_HTTP_TIMEOUT=300 uv pip install --python "${env}/bin/python" ${[...s.pkgs, ...s.extra].map(q).join(' ')}`].join('\n');
        await stream(j, wslExe(), ['-e', 'bash', '-lc', script]); return;
      }
      case 'wsl': {
        await stream(j, wslExe(), [...(s.root ? ['-u', 'root'] : []), '-e', 'bash', '-lc', `set -e\nexport DEBIAN_FRONTEND=noninteractive\n${s.script}`]); return;
      }
      case 'git': {
        const git = (MAC && await which('git')) || 'git';
        if (fs.existsSync(path.join(s.into, '.git'))) {
          // a copy taken at a release tag is on no branch, so there is nothing to pull: the wanted release is fetched and checked out
          const onBranch = /^ref:/.test(fs.readFileSync(path.join(s.into, '.git', 'HEAD'), 'utf8'));
          if (onBranch || !s.branch) { await stream(j, git, ['-C', s.into, 'pull', '--ff-only']); return; }
          await stream(j, git, ['-C', s.into, 'fetch', '--depth', '1', 'origin', s.branch]);
          await stream(j, git, ['-C', s.into, 'checkout', '--detach', 'FETCH_HEAD']); return;
        }
        fs.mkdirSync(path.dirname(s.into), { recursive: true });
        await stream(j, git, ['clone', '--depth', '1', ...(s.branch ? ['--branch', s.branch] : []), s.url, s.into]); return;
      }
      case 'file': { fs.mkdirSync(path.dirname(s.path), { recursive: true }); fs.writeFileSync(s.path, s.text); if (!WIN && s.text.startsWith('#!')) fs.chmodSync(s.path, 0o755); j.message = `Wrote ${s.path}.`; return; }
      case 'run': {
        const bat = isBatch(s.exe);
        // cmd.exe acts on these even inside quotes: a model file named "q4&calc.gguf" would run calc
        const bad = bat ? batchProblem(s.exe, s.args) : null;
        if (bad !== null) throw new Error(`${path.basename(s.exe)} is a batch file, which cannot be given "${bad}" safely: it contains one of & | < > ^ % !. Rename the file or folder without those characters.`);
        await stream(j, bat ? (process.env.ComSpec || 'cmd.exe') : s.exe, bat ? ['/d', '/c', s.exe, ...s.args] : s.args, { cwd: s.cwd, ms: s.ms, env: s.env || undefined }); return;
      }
      case 'fetch': {
        const tmp = path.join(DIR, 'tmp', `${j.engine}-${j.id}`); fs.mkdirSync(tmp, { recursive: true });
        const file = path.join(tmp, s.file.name);
        Object.assign(j, { step: 'downloading', file: s.file.name, bytesDone: 0, bytesTotal: s.file.size });
        const got = await download(s.file, file, j);
        const want = await expected(s.file); if (want && want !== got) throw new Error(`${s.file.name} does not match its published checksum, so it was not used.`);
        j.step = 'running'; j.message = `Unpacking into ${s.into}…`;
        // a repair unpacks beside it, and puts back only what is missing or damaged
        if (s.putBack && !s.single) {
          const part = path.join(tmp, 'fresh'); fs.mkdirSync(part, { recursive: true });
          if (WIN) await stream(j, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', file, '-C', part, ...(s.strip ? [`--strip-components=${s.strip}`] : [])]); else await unpack(file, part, { strip: s.strip || 0, signal: j.abort.signal });
          fs.mkdirSync(s.into, { recursive: true }); const n = putBack(part, s.into);
          if (!WIN && j.plan && j.plan.exe && isWithin(s.into, j.plan.exe) && fs.existsSync(j.plan.exe)) fs.chmodSync(j.plan.exe, 0o755);
          j.message = `Put back ${n} file${n === 1 ? '' : 's'}.`; return;
        }
        fs.mkdirSync(s.into, { recursive: true });
        if (s.single) { const to = path.join(s.into, s.as || s.file.name); if (MAC) fs.rmSync(to, { force: true }); /* a new file: macOS remembers the old one's signature */ fs.copyFileSync(file, to); if (!WIN) fs.chmodSync(to, 0o755); return; }
        if (WIN) { await stream(j, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', file, '-C', s.into, ...(s.strip ? [`--strip-components=${s.strip}`] : [])]); return; }
        await unpack(file, s.into, { strip: s.strip || 0, signal: j.abort.signal });
        // a zip made on Windows keeps no executable bit: the engine's own program gets it
        if (j.plan && j.plan.exe && isWithin(s.into, j.plan.exe) && fs.existsSync(j.plan.exe)) fs.chmodSync(j.plan.exe, 0o755);
        return;
      }
      case 'window': {
        const since = s.since || Date.now(); j.waiting = true;
        // a model's setup: the settings files as they are before the window opens, kept with the window (windows.json)
        // so a restarted RoundHouse can still tell what the setup wrote. A window opened before this was kept has no
        // snapshot (snap null): then files changed after it opened count.
        // A window written down before then (an older RoundHouse, still open after the update) is taken as a model's setup
        // too when the plug-in has "modelSetup" now: its "expect" and "soft" no longer apply.
        const sm = ctx.manifestOf(j.engine);
        if (!s.models && setupSpec(sm) && (j.purpose === 'models' || s.expect)) Object.assign(s, { models: true, expect: null, soft: false });
        if (s.models && setupSpec(sm)) {
          if (!s.pid && !s.snap) { try { s.snap = MS.snapshot(sm, setupExe(j, sm)); } catch { s.snap = null; } }
          j.setup = { snap: s.snap || null, since };
        }
        j.message = `Waiting for you in the "${s.title}" window. Answer its questions there; this carries on when the window closes.`;
        const pid = s.pid || await openWindow(windowLine(s.title, s.exe, s.args), s.cwd);
        j.windowPid = pid;
        const { pid: _p, since: _s, ...plain } = s;
        noteWin({ pid, since, engine: j.engine, purpose: j.purpose || null, model: j.model || null, step: plain, rest: (j.plan ? j.plan.steps.slice((j.stepIndex || 0) + 1) : []), exe: j.plan ? j.plan.exe || null : null });
        try {
          while (platform.running(pid)) {
            if (j.abort.signal.aborted) { if (!leaving) { await platform.killTree(pid, 3000).catch(() => {}); forgetWin(pid); } throw new Error('cancelled'); }
            await sleep(1500);
          }
        } finally { j.waiting = false; j.windowPid = null; }
        forgetWin(pid);
        if (s.expect) {
          const dir = path.dirname(s.expect); const [pre, post = ''] = path.basename(s.expect).toLowerCase().split('*');
          let fresh = false; try { fresh = fs.readdirSync(dir).some(n => { const l = n.toLowerCase(); return l.startsWith(pre) && l.endsWith(post) && fs.statSync(path.join(dir, n)).mtimeMs >= since - 2000; }); } catch { /* no folder yet */ }
          if (!fresh) throw new Error('The setup window closed before the model was set up. Use Set up a model on the engine\'s card to finish it: the setup finds the files it already has.');
        }
        return;
      }
      case 'copy': {
        if (!fs.existsSync(s.from)) throw new Error(`${s.from} is not there.`);
        const re = s.match ? new RegExp(s.match, 'i') : null; let n = 0;
        fs.mkdirSync(s.to, { recursive: true });
        for (const f of fs.readdirSync(s.from, { withFileTypes: true })) if (f.isFile() && (!re || re.test(f.name)) && !fs.existsSync(path.join(s.to, f.name))) { fs.copyFileSync(path.join(s.from, f.name), path.join(s.to, f.name)); n++; }
        j.message = `Copied ${n} file${n === 1 ? '' : 's'}.`; return;
      }
      case 'rescan': { j.message = 'Looking through your model folders…'; ctx.rescan(); return; }
      default: throw new Error(`Unknown install step ${s.kind}.`);
    }
  }

  // the steps one after the other; a soft step that fails leaves a warning. Throws on the first other failure.
  async function runSteps(j, p) {
    const warnings = []; j.plan = p;
    for (const [i, s] of p.steps.entries()) {
      if (j.abort.signal.aborted) throw new Error('cancelled');
      Object.assign(j, { step: 'running', stepIndex: i, steps: p.steps.length, say: s.say, message: null, bytesDone: 0, bytesTotal: 0 });
      try { await step(j, s); }
      catch (e) { if (!s.soft || j.abort.signal.aborted || e.message === 'cancelled') throw e; warnings.push(`${s.say.replace(/\.$/, '')}: ${e.message}`); }
    }
    return warnings;
  }

  // After a model's setup window (spec section 23): which settings file it wrote and which library model that file is
  // for. Gives { message, model, config } when it set up a model, { warning, config, details } when it finished but what
  // it wrote is for another model or for none RoundHouse knows; throws when it wrote nothing. Never a soft step: the
  // answer here is what the person is told.
  function verifySetup(j, p, m) {
    const exe = setupExe(j, m);
    const lib = ctx.lib ? ctx.lib() : { models: [] }; const models = lib.models || [];
    const model = j.model ? models.find(x => x.id === j.model) || { id: j.model, name: j.modelName || 'This model', file: '' } : null;
    const roots = ctx.config.roots || [];
    const v = MS.verify(m, exe, { snap: j.setup.snap, since: j.setup.since, model, models, roots });
    // nothing written, but the model starts already (its settings file was there before): done, and said so
    if (v.state === 'nothing' && model && model.file) {
      const r = MS.readiness(m, exe, model, { models, roots });
      if (r.state === 'ready') return { message: MS.describe({ state: 'already', config: r.config }, m, model), model: model.id, modelName: model.name, config: r.config, already: true };
    }
    if (v.state === 'nothing' || v.state === 'no-engine-dir' || v.state === 'unreadable') throw new Error(MS.describe(v, m, model));
    // product decision 2: started from a model, and exactly one file written that names no library model (nor a model
    // file of another family that is on disk): that file is this model's (data/setups.json), for as long as it names
    // what it names now. The matcher still wins over this record at every start.
    if (v.state === 'unlinked' && model && v.bind) {
      MS.bind(m.id, v.config, model.id, (v.files[0] && v.files[0].names) || []);
      return { message: MS.describe({ ...v, state: 'set-up', model }, m, model), model: model.id, modelName: model.name, config: v.config, recorded: true };
    }
    const said = MS.describe(v, m, model);
    if (v.state === 'set-up') return { message: said, model: v.model.id, modelName: v.model.name, config: v.config };
    return { warning: said, config: v.config, ...(model ? { model: model.id, modelName: model.name } : {}),
      details: { engine: m.id, looked: v.looked, files: (v.files || []).map(f => ({ file: f.file, names: f.names, for: f.for ? f.for.file : null, error: f.error })) } };
  }

  async function run(j, p, m) {
    try {
      const warnings = await runSteps(j, p);
      j.step = 'testing'; j.message = 'Checking that it is set up…'; j.say = null;
      if (p.exe) {
        if (!fs.existsSync(p.exe)) throw new Error(`The install finished, but ${p.exe} is not there.`);
        switchTo(m.id, p.exe, null); if (j.purpose !== 'models') note(m.id, p.exe);
      }
      // a model's setup on a plug-in with "modelSetup": what the window wrote decides, instead of the engine's check
      // (a whole install that also set up a model fails only on its own check: a setup that wrote nothing is a warning there)
      let checked = null;
      if (j.setup && setupSpec(m)) { try { checked = verifySetup(j, p, m); } catch (e) { if (j.purpose === 'models') throw e; checked = { warning: e.message }; } }
      if (checked && j.purpose === 'models') {
        const result = { exe: p.exe || null, warnings: checked.warning ? [...warnings, checked.warning] : warnings, model: checked.model || null, modelName: checked.modelName || null, config: checked.config || null,
          ...(checked.warning ? { warning: checked.warning, details: checked.details } : {}), ...(checked.recorded ? { recorded: true } : {}) };
        return end(j, 'done', { result, message: checked.warning || checked.message });
      }
      ctx.engines.forgetDetect(m.id);
      const ins = await ctx.installed(m, 120000);
      if (!ins.found) {
        const why = (ins.exe && await MACH.signature(ins.exe, m.name)) || ins.problem || (ins.exe ? null : `RoundHouse still cannot find ${m.name}'s program.`);
        throw new Error(`The install steps finished, but ${m.name} does not pass its check yet. ${why || ''}`.trim());
      }
      // done only when the program itself runs, with every package its own list names (spec section 38)
      if (prove && j.purpose !== 'models') {
        note(m.id, ins.exe); j.message = 'Checking that it is complete. A first run can take a few minutes…';
        const v = await prove(m, ins.exe); warnings.push(...v.warnings);
        if (!v.ok) throw new Error(`The install steps finished, but ${m.name} does not pass its check. ${v.why} ${v.unsure ? 'Press Check again on its card, or try the install again.' : 'Press Repair on its card, or try the install again.'}`);
      }
      // an install that also set up a model: the engine is installed either way, so what the setup did is said with it
      if (checked) {
        if (checked.warning) warnings.push(checked.warning);
        return end(j, 'done', { result: { exe: ins.exe, warnings, model: checked.model || null, modelName: checked.modelName || null, config: checked.config || null, ...(checked.warning ? { warning: checked.warning, details: checked.details } : {}) },
          message: checked.warning ? `${m.name} is installed and passes its check. ${checked.warning}` : `${m.name} is installed and passes its check. ${checked.message}` });
      }
      // the last message says it worked, not "Checking that it is set up…"
      end(j, 'done', { result: { exe: ins.exe, warnings }, message: j.purpose === 'models' ? `The model is set up for ${m.name}.` : `${m.name} is ${j.purpose === 'update' ? 'updated' : 'installed'} and passes its check.` });
    } catch (e) {
      const cancelled = j.abort.signal.aborted || e.message === 'cancelled';
      end(j, cancelled ? 'cancelled' : 'failed', { error: cancelled ? null : e.message });
    } finally {
      fs.rmSync(path.join(DIR, 'tmp', `${j.engine}-${j.id}`), { recursive: true, force: true });
    }
  }

  return { uvExe, uvStep, step, setupLine, recipeOf, needsModel, plan, run, runSteps, verifySetup, showWindow, pending, closed, windowLine, letGo: () => { leaving = true; } };
};
