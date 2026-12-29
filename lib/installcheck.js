'use strict';
// An install proves itself complete (spec section 38). "The program is there" and "its own detect passed" say little
// when detect only looks for files: an engine can have its whole source and none of its Python packages. This module
// runs the installed program itself (its help, its version, or the plug-in's own "complete" command) and says one of:
//   ok      it runs
//   broken  it cannot run, and what is missing: a package, a library, or the program itself
//   unsure  the run said nothing about the install: too slow, Docker is off, the graphics card was not reachable, or an
//           exit code nobody can read. Never called broken; an install job alone treats it as "not proven"
// For a Python engine with an environment of its own, two more questions are asked, which never make it "broken" by
// themselves (a package can be left out on purpose): which packages of the project's own requirements file are missing
// ("lacking"), and what "pip check" reports ("conflicts").
// Answers are kept by the program's stamp, so pages stay quick. Nothing here loads a model or opens a window.
const fs = require('fs');
const path = require('path');
const platform = require('./platform');
const proof = require('./proof');
const MACH = require('./mac');
const MEDIA = require('./media');
const E = () => require('./engines');                        // asked for when used: engines.js is loaded with its own data folder

const FILE = path.join(platform.DATA, 'install-checks.json');
const RETRY_MS = 10 * 60000;                                 // broken and unsure answers are asked again after this
const KEEP_MS = 24 * 3600e3;                                 // a good answer with nothing to stamp it by (Docker, WSL)
const PATIENT_MS = 5 * 60000;                                // an install waits this long: a first import is slow

// ---- which check a plug-in gets (the plug-in as one system sees it) ----
// A command that only looks for files, or asks whether a module could be found, proves nothing about whether it runs.
const STDLIB = /^(os|sys|pathlib|importlib|json|glob|re|subprocess|shutil|platform|site|sysconfig|time)$/;
function looksOnly(command) {
  if (!Array.isArray(command) || !command.length) return true;
  // "command -v x" and "[ -x file ]" look; what is left is what runs
  const text = command.slice(1).join(' ').replace(/command -v/g, '').replace(/\[ -\w "?[^\]]*\]/g, '');
  if (/(^|\s)(--help|--version|-v|-V|version|status)\b/.test(text)) return false;
  if (/(^|\s)run --rm\b/.test(text)) return false;                       // a container that is started runs its program
  if (/\b(image|container|volume) inspect\b/.test(text)) return true;
  const plain = text.replace(/(^|[;\s'"])from \w[\w.]* import /g, '$1');   // "from pathlib import Path" imports pathlib, looked at below
  for (const [, list] of plain.matchAll(/(?:^|[;\s'"])import ([\w., ]+)/g)) if (list.split(',').some(x => { const n = x.trim().split(/[\s.]/)[0]; return n && !STDLIB.test(n); })) return false;
  if (/(^|[;\s'"])from (?!importlib|os|sys|pathlib)\w[\w.]* import /.test(text)) return false;
  return true;
}
const arr = v => Array.isArray(v) && v.length > 0;
function checkOf(m) {
  if (!m) return null;
  if (m.complete && arr(m.complete.command)) return { kind: 'complete', command: m.complete.command, container: m.complete.container || null, looksOnly: looksOnly(m.complete.container ? ['docker', ...m.complete.command] : m.complete.command) };
  if (m.service && m.service.attach === true) return { kind: 'attach' };                 // RoundHouse neither installs nor starts it
  const help = (Array.isArray(m.help) ? m.help : [['--help']]).find(arr);
  if (help) return { kind: 'help', args: help };
  if (arr(m.version)) return { kind: 'version', args: m.version };
  if (m.detect && arr(m.detect.command) && !looksOnly(m.detect.command)) return { kind: 'detect', command: m.detect.command };
  return null;
}

// ---- reading what a run printed ----
const lines = t => String(t || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
const lastLine = t => lines(t).pop() || '';
// the name to install, where it is not the name to import
const PACKAGE = { yaml: 'pyyaml', PIL: 'pillow', cv2: 'opencv-python', sklearn: 'scikit-learn', google: 'protobuf', dotenv: 'python-dotenv', attr: 'attrs', bs4: 'beautifulsoup4', zmq: 'pyzmq' };
const packageOf = mod => { const top = String(mod).split('.')[0]; return PACKAGE[top] || top; };
// Windows says these with an exit code and prints nothing (NTSTATUS, as Node reports it: signed or not)
const NT = { 0xC0000135: 'dll', 0xC0000139: 'dll', 0xC000007B: 'dll', 0xC0000142: 'dll' };
const CLOSED = 0xC000013A;                                   // closed from outside: says nothing
// What is missing, from what a program printed and how it ended: { kind: 'package'|'library', name, say } or null.
// Used for a check, for a start that failed (lib/runner.js) and for "Explain what went wrong".
function missingIn(text, code) {
  const t = String(text || '');
  let m = t.match(/(?:ModuleNotFoundError|ImportError): No module named '?([\w.]+)'?/) || t.match(/^.*python[\w.]*(?:\.exe)?: No module named ([\w.]+)/im);
  if (m) return { kind: 'package', module: m[1], name: packageOf(m[1]), say: `the package ${packageOf(m[1])} is missing` };
  m = t.match(/ImportError: DLL load failed while importing (\w+)/i);
  if (m) return { kind: 'library', name: null, say: `a library (DLL) that its part ${m[1]} needs is missing` };
  m = t.match(/(?:error while loading shared libraries: |ImportError: |OSError: )([\w.+-]+\.so[\w.]*): cannot open shared object file/i) || t.match(/Library not loaded: (?:\S*\/)?([\w.+-]+\.dylib)/);
  if (m) return { kind: 'library', name: m[1], say: `the library ${m[1]} is missing` };
  // macOS says this of a program made for a newer macOS, before it names the part it did not find (Apple's dyld, Loader.cpp)
  m = t.match(/\(built for macOS ([\d.]+) which is newer than running OS\)/);
  if (m) return { kind: 'system', name: null, say: `it is made for macOS ${m[1]}, which is newer than this Mac has` };
  m = t.match(/(?:FileNotFoundError: Could not find module|OSError: \[WinError 126\][^\n]*?loading) '?"?(?:[^'"\n]*[\\/])?([\w.+-]+\.dll)/i);
  if (m) return { kind: 'library', name: m[1], say: `the library ${m[1]} (or one it needs) is missing` };
  if (/OSError: \[WinError 126\]/.test(t)) return { kind: 'library', name: null, say: 'a library (DLL) it needs is missing' };
  m = t.match(/ImportError: cannot import name '([\w.]+)' from '([\w.]+)'/);
  if (m) return { kind: 'package', module: m[2], name: packageOf(m[2]), wrong: true, say: `the package ${packageOf(m[2])} is not the version it needs` };
  if (code != null && NT[code >>> 0]) return { kind: 'library', name: null, say: `a library (DLL) it needs is ${(code >>> 0) === 0xC0000135 ? 'missing' : 'missing or the wrong one'} (Windows code 0x${(code >>> 0).toString(16).toUpperCase()})` };
  return null;
}
// a run that failed for a reason outside the install: Docker is off, the graphics card, the network, no permission, or a
// WSL that has no such program (its detect says that)
const OUTSIDE = [
  [/failed to connect to the docker API|Cannot connect to the Docker daemon|error during connect|docker daemon is not running|dockerDesktopLinuxEngine/i, 'Docker is not running'],
  [/could not select device driver|nvidia-smi|NVML|no CUDA|CUDA (is not|driver|initialization)|no NVIDIA|GPU (is )?(not|required)|hip(ErrorNoDevice)|libcuda\.so/i, 'it could not reach the graphics card'],
  [/Temporary failure in name resolution|ConnectionError|Max retries exceeded|getaddrinfo/i, 'it wanted the internet and could not reach it'],
  [/PermissionError|permission denied|EACCES/i, 'it was not allowed to open a file'],
  [/There is no distribution|has no installed distributions|WSL.*(not|service)/i, 'WSL did not answer'],
];
// One run, judged. listed: how many settings its output lists; a program that lists them works, whatever its exit code.
function judge(r, { listed = 0, own = null } = {}) {
  if (!r) return { state: 'unsure', why: 'it could not be checked' };
  if (r.code === 0) return { state: 'ok' };
  if (r.timedOut) return { state: 'unsure', slow: true, why: 'it took too long to answer' };
  if (listed > 0) return { state: 'ok' };
  const said = lastLine(r.text).slice(0, 240);
  if (r.code != null && r.code >>> 0 === CLOSED) return { state: 'unsure', why: 'it was closed while it was being checked' };
  if (/Unable to find image .* locally|No such image/i.test(r.text || '')) return { state: 'broken', missing: { kind: 'image', name: null, say: 'its Docker image is not on this computer' }, said };
  const out = OUTSIDE.find(([re]) => re.test(r.text || ''));
  const gone = missingIn(r.text, r.code);
  if (gone && !(out && gone.kind === 'library')) return { state: 'broken', missing: gone, said, ...(own && gone.module && gone.module.split('.')[0] === own ? { absent: true } : {}) };
  if (out) return { state: 'unsure', why: out[1], said };
  if (r.code === -1 && /\b(EACCES|EPERM|EBUSY|ETXTBSY|EMFILE|EAGAIN|ENOMEM)\b/.test(r.error || '')) return { state: 'unsure', why: `${platform.WIN ? 'Windows' : 'the system'} or another program kept it from being opened just now` };
  // macOS, EBADARCH (sys/errno.h): Node has no name for it
  if (r.code === -1 && /Unknown system error -86\b|Bad CPU type in executable/i.test(`${r.error} ${r.text}`)) return { state: 'broken', missing: { kind: 'program', name: null, say: "its program is made for another kind of processor than this Mac's" }, said };
  if (r.code === -1 && r.signal) return { state: 'broken', missing: { kind: 'crash', name: null, say: `the program crashes when it is asked for its help (${r.signal})` }, said };
  if (r.code === -1) return { state: 'broken', missing: { kind: 'program', name: null, say: `its program cannot be run${lastLine(r.error) ? ` (${lastLine(r.error).slice(0, 160)})` : ''}` }, said };
  // 0xFFFFFFFF is a program's own "-1", not a crash: wsl.exe ends so when WSL itself is only just starting
  if (r.code >>> 0 >= 0xC0000000 && r.code >>> 0 !== 0xFFFFFFFF) return { state: 'broken', missing: { kind: 'crash', name: null, say: `the program crashes when it is asked for its help (Windows code 0x${(r.code >>> 0).toString(16).toUpperCase()})` }, said };
  if (/Traceback \(most recent call last\):|^\s*(SyntaxError|IndentationError):/m.test(r.text || '')) return { state: 'broken', error: true, missing: { kind: 'error', name: null, say: `its Python stops with an error: ${said}` }, said };
  return { state: 'unsure', why: `it ended with exit code ${r.code}${said ? ` and said: ${said}` : ''}`, said };
}

// ---- the engine's own Python environment ----
// The interpreter of an environment made for this engine (it has a pyvenv.cfg), never the computer's own Python: the
// program itself, the one beside it, the one its detect runs, or a .venv in the folder it was started from.
const PY = /^python(\d[\d.]*)?(\.exe)?$/i;
const inVenv = py => { try { return fs.existsSync(path.join(path.dirname(path.dirname(py)), 'pyvenv.cfg')) && fs.existsSync(py); } catch { return false; } };
function envPython(m, exe) {
  if (!exe || !/[\\/]/.test(exe) || /^(wsl|docker)(\.exe)?$/i.test(path.basename(exe))) return null;
  const e = E(); const dir = path.dirname(path.resolve(exe)); const list = [];
  if (PY.test(path.basename(exe))) list.push(path.resolve(exe));
  list.push(path.join(dir, platform.WIN ? 'python.exe' : 'python'));
  if (m && m.detect && arr(m.detect.command)) { const p = e.fill(m.detect.command[0], e.exeVars(exe, m)); if (PY.test(path.basename(p)) && /[\\/]/.test(p)) list.push(path.resolve(dir, p)); }
  list.push(path.join(dir, '.venv', platform.WIN ? 'Scripts/python.exe' : 'bin/python'), path.join(dir, 'venv', platform.WIN ? 'Scripts/python.exe' : 'bin/python'));
  return list.find(inVenv) || null;
}
// The requirements files the server is installed from: the ones the plug-in's own "python" step names, else the one
// beside the environment. {dir} is where the engine was unpacked: the first folder above the program that holds the file.
function requirementFiles(m, exe, py) {
  const found = new Set(); const up = path.resolve(exe || py);
  const steps = (m && m.install && m.install.auto && m.install.auto.steps) || [];
  for (const s of steps) {
    const p = s && s.python; if (!p || !Array.isArray(p.packages)) continue;
    p.packages.forEach((x, i) => {
      if (p.packages[i - 1] !== '-r') return;
      const rel = String(x).replace(/^\{dir\}[\\/]+/, '');
      if (path.isAbsolute(rel) || /\{/.test(rel)) return;
      for (let d = path.dirname(up), k = 0; k < 8; k++) { const f = path.join(d, ...rel.split(/[\\/]/)); if (fs.existsSync(f)) { found.add(f); break; } const n = path.dirname(d); if (n === d) break; d = n; }
    });
  }
  if (!found.size && py) {
    const root = path.dirname(path.dirname(path.dirname(py)));
    const f = path.join(root, 'requirements.txt');
    if (/^\.?venv$/i.test(path.basename(path.dirname(path.dirname(py)))) && !fs.existsSync(path.join(root, 'uv.lock')) && fs.existsSync(f)) found.add(f);
  }
  return [...found];
}
// A server that runs from its own source folder ("engineDir") and has no requirements file: the package names the
// plug-in's "python" step installs are its list. For any other engine such a name is the engine itself, which the run shows.
function requirementNames(m) {
  if (!m || !Array.isArray(m.engineDir)) return [];
  const steps = (m.install && m.install.auto && m.install.auto.steps) || [];
  return steps.flatMap(s => (s && s.python && Array.isArray(s.python.packages) && !s.python.packages.includes('-r') ? s.python.packages : [])).filter(x => /^[A-Za-z0-9][\w.-]*(\[[\w,-]+\])?([<>=!~][\w.,<>=!~*-]*)?$/.test(x));
}
// Compares requirements files with what is installed, with nothing but the standard library and pip's own copy of
// "packaging" (or an installed one). It reads package lists; it imports none of them. Without "packaging", a line with a
// condition (";") is left out rather than guessed at.
const COMPARE = `
import sys, os, re, json
from importlib import metadata
try:
    from packaging.requirements import Requirement
except Exception:
    try:
        from pip._vendor.packaging.requirements import Requirement
    except Exception:
        Requirement = None
missing, wrong, seen = [], [], set()
def have(name):
    try:
        return metadata.version(name)
    except Exception:
        return None
def read(f, depth=0, text=None):
    if text is None:
        f = os.path.abspath(f)
        if f in seen or depth > 5:
            return
        seen.add(f)
        try:
            text = open(f, encoding='utf-8-sig', errors='replace').read()
        except OSError:
            return
    for raw in re.sub(r'\\\\\\r?\\n', ' ', text).splitlines():
        line = re.sub(r'(^|\\s)#.*$', '', raw).strip()
        if not line:
            continue
        inc = re.match(r'(?:-r|--requirement)[\\s=]+(.+)$', line)
        if inc:
            read(os.path.join(os.path.dirname(f), inc.group(1).strip()), depth + 1)
            continue
        if line.startswith('-') or re.match(r'(https?|git\\+|file:|\\.)', line):
            continue
        line = re.split(r'\\s--(?:hash|config)', line)[0].strip()
        if Requirement is None:
            if ';' in line:
                continue
            m = re.match(r'[A-Za-z0-9][A-Za-z0-9._-]*', line)
            if m and have(m.group(0)) is None:
                missing.append(m.group(0))
            continue
        try:
            q = Requirement(line)
        except Exception:
            continue
        if q.marker is not None and not q.marker.evaluate({'extra': ''}):
            continue
        v = have(q.name)
        if v is None:
            missing.append(q.name)
        elif not q.url and len(q.specifier) and not q.specifier.contains(v, prereleases=True):
            wrong.append(q.name + ' ' + v + ' is installed, and it asks for ' + str(q.specifier))
for a in sys.argv[1:]:
    if a.startswith('name:'):
        read('', 1, a[5:])
    else:
        read(a)
print(json.dumps({'missing': sorted(set(missing), key=str.lower), 'wrong': wrong}))
`;
// "pip check", in words. What it cannot know: whether a package it names is ever used (many list packages for one
// platform or one feature), and what the engine itself needs that was never installed at all. So its findings are only
// said, never a verdict; the run of the program and the requirements file decide.
function readPipCheck(r) {
  if (!r || r.timedOut || r.code === 0 || /No module named pip/.test(r.text || '')) return [];
  return lines(r.stdout || r.text).filter(l => / requires .+, which is not installed\.?$| has requirement .+, but you have | is not supported on this platform$/.test(l)).slice(0, 8);
}

// ---- running a check ----
const generic = exe => (/^(wsl|docker)(\.exe)?$/i.test(path.basename(String(exe || ''))) ? RegExp.$1.toLowerCase() : null);
// the module "-m x" runs: when that very module is missing from a Python nobody made for this engine, the engine is not
// installed at all rather than half installed
const moduleRun = args => { const i = (args || []).indexOf('-m'); return i >= 0 && args[i + 1] ? String(args[i + 1]).split('.')[0] : null; };
async function runOnce(m, exe, { patient = false, wake = false, deep = false } = {}) {
  const e = E(); const c = checkOf(m); const at = Date.now();
  if (!c || c.kind === 'attach') return { state: 'ok', how: c ? 'attach' : 'none', at };
  const vars = { ...e.exeVars(exe, m), id: 'check' }; const env = e.helperEnv(m, exe); const cwd = e.cwdFor(m, exe, vars);
  const docker = generic(exe) === 'docker';
  const limit = sec => { const ms = Math.max(5, +sec || (docker ? 120 : 25)) * 1000; return patient ? Math.max(ms, PATIENT_MS) : ms; };
  let r, args, listed = 0;
  if (c.kind === 'help') {
    args = c.args.map(a => e.fill(a, { ...vars, id: 'help' }));
    r = await e.helpRun(m, exe, args, cwd, limit(m.helpTimeoutSec), env, { wake, by: patient ? 'install' : 'check' });
    listed = e.countOptions(r.text);
  } else if (c.container) {
    // a container RoundHouse starts and stops cannot be asked while it is stopped, so the image it was made from is: never
    // downloaded, with no network, and removed again right away
    const i = await e.run(exe, ['container', 'inspect', '--format', '{{.Image}}', c.container], cwd, limit(30), env, { wake });
    const image = (i.stdout || '').trim(); args = [];
    r = i.code !== 0 || !/^sha256:[0-9a-f]{64}$/.test(image) ? { ...i, code: i.code || 1 }
      : await e.run(exe, ['run', '--rm', '--pull', 'never', '--network', 'none', '--entrypoint', c.command[0], image, ...c.command.slice(1)], cwd, limit(m.complete.timeoutSec), env, { wake });
  } else {
    const cmd = (c.kind === 'version' ? ['{exe}', ...c.args] : c.command).map(a => e.fill(a, vars)); args = cmd.slice(1);
    r = await e.run(cmd[0] === exe ? exe : e.programOf(cmd[0]), args, cwd, limit(c.kind === 'version' ? 15 : (m[c.kind] && m[c.kind].timeoutSec) || 60), env, { wake });
  }
  const own = envPython(m, exe); const mod = moduleRun(args);
  let v = judge(r, { listed, own: own ? null : mod });
  // an odd answer to --help from a program that answers --version is a program that runs
  if (c.kind === 'help' && arr(m.version) && (v.error || (v.state === 'unsure' && !v.slow))) {
    const w = await e.run(exe, m.version.map(a => e.fill(a, vars)), cwd, limit(15), env, { wake });
    if (w.code === 0 && w.text.trim()) v = v.error ? { state: 'unsure', why: v.missing.say, said: v.said } : { state: 'ok', odd: true };
  }
  // macOS ends a program whose signature is missing or does not fit its file without a word: that is the reason, not a crash
  if (v.state === 'broken' && /^(crash|program)$/.test(v.missing.kind)) { const why = await MACH.signature(exe, m.name); if (why) v = { ...v, missing: { kind: 'signature', name: null, say: why } }; }
  const out = { ...v, how: c.kind, at };
  if (own && v.state !== 'unsure') Object.assign(out, await packages(m, exe, own, { patient }));
  else if (deep && generic(exe) === 'wsl') out.conflicts = await wslPipCheck(m, exe, { wake });
  // the programs of FFmpeg, run as the engine would run them (section 39); inside WSL only after an install
  if (m.ffmpeg && v.state === 'ok' && (deep || generic(exe) !== 'wsl')) out.ffmpeg = await MEDIA.lacking(m, exe, e.run, env);
  return out;
}
async function packages(m, exe, py, { patient = false } = {}) {
  const e = E(); const env = e.helperEnv(m, exe); const cwd = path.dirname(py); const ms = patient ? PATIENT_MS : 60000;
  const files = requirementFiles(m, exe, py); const out = { lacking: [], conflicts: [] };
  if (!files.length) files.push(...requirementNames(m).map(n => `name:${n}`));
  if (files.length) {
    const r = await e.run(py, ['-c', COMPARE, ...files], cwd, ms, env);
    try { const j = JSON.parse(lastLine(r.stdout)); out.lacking = j.missing.slice(0, 200); out.conflicts = j.wrong.slice(0, 8); out.from = files; } catch { /* not told */ }
  }
  out.conflicts = [...new Set([...out.conflicts, ...readPipCheck(await e.run(py, ['-m', 'pip', 'check'], cwd, ms, env))])].slice(0, 8);
  return out;
}
// the environment our own "wsl-python" step makes, asked inside WSL (only after an install: a page never wakes WSL)
async function wslPipCheck(m, exe, { wake }) {
  const s = ((m.install && m.install.auto && m.install.auto.steps) || []).find(x => x && x['wsl-python']); if (!s) return [];
  const env = String(s['wsl-python'].venv).replace(/^~\//, '$HOME/'); if (/["`]|\$\(/.test(env)) return [];
  return readPipCheck(await E().run(exe, ['-e', 'bash', '-lc', `[ -x "${env}/bin/python" ] || exit 0; exec "${env}/bin/python" -m pip check`], undefined, PATIENT_MS, null, { wake }));
}

// ---- kept answers ----
const kept = new Map(); let timer = null;
try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(FILE, 'utf8')))) if (v && typeof v.state === 'string') kept.set(k, { result: v }); } catch { /* none yet */ }
function save() {
  clearTimeout(timer);
  timer = setTimeout(() => { try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(Object.fromEntries([...kept].filter(([, c]) => c.result).slice(-300).map(([k, c]) => [k, c.result])))); fs.renameSync(`${FILE}.tmp`, FILE); } catch { /* next time */ } }, 500);
  timer.unref();
}
const keyOf = (m, exe) => `${m.id}|${platform.pathKey ? platform.pathKey(String(exe)) : exe}`;
const statOf = f => { try { const s = fs.statSync(f); return `${s.size}:${Math.round(s.mtimeMs)}`; } catch { return '-'; } };
function sitePackages(py) {
  const root = path.dirname(path.dirname(py)); if (platform.WIN) return path.join(root, 'Lib', 'site-packages');
  try { const v = fs.readdirSync(path.join(root, 'lib')).find(n => /^python\d/.test(n)); return v ? path.join(root, 'lib', v, 'site-packages') : root; } catch { return root; }
}
// what the answer is about: the program, the packages beside it and the command that asked
function stampOf(m, exe) {
  const py = envPython(m, exe); const c = checkOf(m);
  return JSON.stringify([generic(exe) ? '-' : statOf(exe), py ? statOf(sitePackages(py)) : '', c ? [c.kind, c.args || c.command] : null, py ? requirementFiles(m, exe, py).map(statOf) : null, 2, ...(m.ffmpeg ? [MEDIA.stamp(m, exe)] : [])]);
}
function good(c, stamp, now) {
  if (!c || !c.result || c.result.stamp !== stamp) return false;
  const age = now - c.result.at;
  return c.result.state === 'ok' ? age < KEEP_MS * (stamp.startsWith('["-') ? 1 : 30) : age < RETRY_MS;
}
// The last answer for this copy, without running anything: undefined when there is none for it as it is now.
function now(m, exe) {
  if (!exe) return undefined; const c = kept.get(keyOf(m, exe));
  return c && c.result && c.result.stamp === stampOf(m, exe) ? c.result : undefined;
}
function check(m, exe, { force = false, patient = false, wake = false, deep = false } = {}) {
  const key = keyOf(m, exe); const c = kept.get(key); const stamp = stampOf(m, exe);
  if (!force && good(c, stamp, Date.now())) return Promise.resolve(c.result);
  if (c && c.pending && !patient) return c.pending;
  const pending = runOnce(m, exe, { patient, wake: wake || asked.delete(m.id), deep }).catch(e => ({ state: 'unsure', why: e.message, at: Date.now() })).then(r => {
    // an answer that says nothing does not replace a good one for the very same files
    const old = c && c.result && c.result.stamp === stamp ? c.result : null;
    const result = r.state === 'unsure' && old && old.state === 'ok' && !patient ? { ...old, at: Date.now() } : { ...r, stamp: stampOf(m, exe) };
    if ((kept.get(key) || {}).pending === pending) { kept.set(key, { result }); save(); }
    return result;
  });
  kept.set(key, { result: c && c.result, pending });
  return pending;
}
const asked = new Set();                                     // engines whose next check may wake WSL: the person asked
function forget(id) { for (const k of [...kept.keys()]) if (k.startsWith(`${id}|`)) kept.delete(k); asked.add(id); save(); }

// ---- what it means for the engine ----
const list = a => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
// names, the first few and how many more
const named = a => (a.length > 6 ? `${a.slice(0, 5).join(', ')} and ${a.length - 5} more` : list(a));
// What is missing, as one plain clause: every package of the engine's own list that is not there, else what the run said.
function whatIsMissing(r) {
  const gone = r.missing || null; const lack = r.lacking || [];
  if (gone && gone.kind === 'package' && !gone.wrong && lack.length) {
    const all = [gone.name, ...lack.filter(x => x.toLowerCase().replace(/_/g, '-') !== gone.name.toLowerCase().replace(/_/g, '-'))];
    if (all.length > 1) return `the packages ${named(all)} are missing`;
  }
  return gone ? gone.say : 'it does not run';
}
const sayBroken = r => `Installed, but not complete: ${whatIsMissing(r).replace(/[.\s]+$/, '')}.`;
// A model has started on this very copy before (or on this engine, before copies were noted): whatever the check says,
// it is not kept from the person.
const provenHere = (m, exe) => proof.copyReady(m.id, exe) > 0 || (proof.of(m.id).proven && !proof.hasCopies(m.id));
// { block, problem, warning } for one answer. block: never picked or started.
function verdict(m, exe, r) {
  if (!r) return { block: false };
  if (r.state === 'broken') {
    if (r.absent) return { block: !provenHere(m, exe), absent: true, problem: `The Python RoundHouse found (${exe}) does not have ${r.missing.name} installed.` };
    if (provenHere(m, exe)) return { block: false, repair: true, warning: `Its check does not pass any more: ${whatIsMissing(r)}. A model has run on this copy before, so you can still start it.` };
    return { block: true, incomplete: true, repair: true, problem: sayBroken(r) };
  }
  const lack = r.lacking || [];
  if (lack.length) return { block: false, repair: true, warning: `It runs, but ${lack.length === 1 ? `the package ${lack[0]} from its own list is` : `${named(lack)} from its own list of packages are`} not installed. Some of what it offers may not work.` };
  if ((r.ffmpeg || []).length) return { block: false, repair: true, warning: `It runs, but ${MEDIA.say(m, r.ffmpeg)}.` };
  if (r.state === 'unsure' && !r.slow && r.why) return { block: false, warning: `RoundHouse could not tell whether it is complete: ${r.why.replace(/[.\s]+$/, '')}.` };
  return { block: false };
}
// blocked by what is already known, without running anything (load on demand, presets, the scan for copies)
const blocked = (m, exe) => { const v = verdict(m, exe, now(m, exe)); return v.block ? v.problem : null; };
// an engine whose own detect failed: when what it printed names a package or library, it is there and incomplete
function fromDetect(m, exe, d) {
  if (!d || d.ok || d.timedOut) return null;
  const gone = missingIn(d.output, d.code); if (!gone) return null;
  const own = moduleRun((m.detect.command || []).slice(1));
  if (!envPython(m, exe) && !generic(exe) && (gone.module || '').split('.')[0] === (own || importOf(m.detect.command))) return null;   // a Python without the engine at all
  return { state: 'broken', missing: gone, how: 'detect', at: Date.now(), said: lastLine(d.output) };
}
const importOf = cmd => { const m = (cmd || []).join(' ').match(/\bimport ([\w]+)/g); return m ? m[m.length - 1].replace(/^import /, '') : null; };

// ---- an install, an update or a switch back proves itself ----
// Runs the check now, patiently, whatever was known. ok only when the program answered; what the project's own
// requirements file asks for and is not there fails it too, since the steps were meant to install exactly that.
async function prove(m, exe) {
  const c = checkOf(m);
  if (!c) return { ok: true, warnings: [`${m.name}'s plug-in names no command that shows whether it runs, so only its files were looked at.`], result: null };
  const r = await check(m, exe, { force: true, patient: true, wake: true, deep: true });
  const warnings = (r.conflicts || []).map(l => `Its Python packages do not all agree, which may or may not matter: ${l}`);
  if (r.state === 'broken') return { ok: false, incomplete: true, why: `${whatIsMissing(r)[0].toUpperCase()}${whatIsMissing(r).slice(1).replace(/[.\s]+$/, '')}.`, warnings, result: r };
  if (r.state === 'unsure') return { ok: false, unsure: true, why: `RoundHouse could not tell whether it works: ${(r.why || 'it gave no answer').replace(/[.\s]+$/, '')}.`, warnings, result: r };
  if ((r.lacking || []).length) return { ok: false, incomplete: true, why: `Of its own list of packages, ${named(r.lacking)} ${r.lacking.length === 1 ? 'is' : 'are'} not installed.`, warnings, result: r };
  if ((r.ffmpeg || []).length) return { ok: false, incomplete: true, why: `${MEDIA.say(m, r.ffmpeg)[0].toUpperCase()}${MEDIA.say(m, r.ffmpeg).slice(1)}.`, warnings, result: r };
  return { ok: true, warnings, result: r };
}

module.exports = { checkOf, looksOnly, judge, missingIn, readPipCheck, envPython, requirementFiles, requirementNames, check, now, forget, verdict, blocked, fromDetect, prove, sayBroken, whatIsMissing, provenHere, COMPARE, FILE };
