'use strict';
// Convert: make a GGUF from a downloaded Hugging Face (safetensors) model with llama.cpp's own tools, and optionally make
// it smaller with llama-quantize. The converter is Python and ships with llama.cpp's source, not with its Windows
// release, so it is set up once, when the user asks: the converter from the same build as the installed llama.cpp, and
// a Python environment of its own beside it. One job runs at a time, in the background, with its own log.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { githubAuth } = require('../accounts');

const RAW = 'https://raw.githubusercontent.com/ggml-org/llama.cpp';
const API = 'https://api.github.com/repos/ggml-org/llama.cpp';
// what the converter writes directly, and what llama-quantize makes from it; bits per weight for the size estimate
const DIRECT = [
  { id: 'BF16', out: 'bf16', bpw: 16, text: 'Full quality. The best starting point for a smaller copy.' },
  { id: 'F16', out: 'f16', bpw: 16, text: 'Full quality, for older graphics cards without BF16.' },
  { id: 'Q8_0', out: 'q8_0', bpw: 8.5, text: 'Close to full quality at about half the size.' },
];
const SMALLER = [
  { id: 'Q6_K', bpw: 6.56, text: 'Very close to the original' },
  { id: 'Q5_K_M', bpw: 5.7, text: 'High quality' },
  { id: 'Q4_K_M', bpw: 4.85, text: 'The usual choice: good quality, small', usual: true },
  { id: 'IQ4_XS', bpw: 4.3, text: 'A little smaller than Q4_K_M' },
  { id: 'Q3_K_M', bpw: 3.9, text: 'Small, noticeably less accurate' },
];
// measured on this kind of setup: the download, and what it takes on disk once installed
const SETUP = { downloadMb: 170, diskMb: 650 };

module.exports = ctx => {
  const WIN = ctx.platform.WIN;
  const S = () => ctx.config.convert || {};
  const JOBS = path.join(ctx.DATA, 'convert');
  // the tools' folder: <AI folder>/runtime/convert when Switchboard sits beside a runtime folder, else in its data folder
  const toolsDir = () => S().toolsDir || (fs.existsSync(path.resolve(ctx.ROOT, '..', 'runtime')) ? path.resolve(ctx.ROOT, '..', 'runtime', 'convert') : path.join(ctx.DATA, 'convert', 'tools'));
  const venvDir = () => path.join(toolsDir(), 'venv');
  const venvPy = () => path.join(venvDir(), WIN ? 'Scripts' : 'bin', WIN ? 'python.exe' : 'python');
  const exists = p => { try { fs.statSync(p); return true; } catch { return false; } };

  // ---- the installed llama.cpp: its folder (for llama-quantize) and its build number (for the matching converter) ----
  const llamaExe = () => { const m = ctx.manifestOf('llama-cpp'); return m ? ctx.engines.resolveExe(m, (ctx.config.engines || {})['llama-cpp'] || {}) : null; };
  const quantizeExe = () => { const e = llamaExe(); if (!e) return null; const q = path.join(path.dirname(e), WIN ? 'llama-quantize.exe' : 'llama-quantize'); return exists(q) ? q : (ctx.platform.onPath('llama-quantize') || null); };
  const builds = new Map();                                  // exe -> { build, commit } or null
  function buildOf(exe) {
    if (!exe) return Promise.resolve(null);
    if (builds.has(exe)) return Promise.resolve(builds.get(exe));
    return new Promise(resolve => execFile(exe, ['--version'], { windowsHide: true, timeout: 15000 }, (err, out, errOut) => {
      const m = `${out}\n${errOut}`.match(/version:\s*(\d+)\s*\(([0-9a-f]{7,40})\)/i);
      const v = m ? { build: +m[1], commit: m[2] } : null; builds.set(exe, v); resolve(v);
    }));
  }
  const scriptDir = b => path.join(toolsDir(), `llama.cpp-b${b}`);

  // ---- Python for the environment: a setting, else a uv-managed 3.12 beside Switchboard, else one on the PATH ----
  function basePython() {
    if (S().python && exists(S().python)) return S().python;
    const uv = path.resolve(ctx.ROOT, '..', '.uv-python');
    try {
      const dirs = fs.readdirSync(uv).filter(d => /^cpython-3\.(1[0-3])\.\d+/.test(d)).sort((a, b) => {
        const v = d => d.match(/cpython-3\.(\d+)\.(\d+)/).slice(1).map(Number); const [x, y] = [v(a), v(b)];
        const pref = n => (n === 12 ? 0 : n === 11 ? 1 : n === 13 ? 2 : 3); return pref(x[0]) - pref(y[0]) || y[1] - x[1]; });
      for (const d of dirs) { const p = path.join(uv, d, WIN ? 'python.exe' : 'bin/python3'); if (exists(p)) return p; }
    } catch { /* no uv Pythons */ }
    for (const n of WIN ? ['python3.12', 'python'] : ['python3.12', 'python3']) { const p = ctx.platform.onPath(n); if (p && !/WindowsApps/i.test(p)) return p; }
    return null;
  }

  // ---- what is set up ----
  async function tools() {
    const exe = llamaExe(); const b = await buildOf(exe); const q = quantizeExe();
    const dir = b ? scriptDir(b.build) : null;
    const script = dir && exists(path.join(dir, 'convert_hf_to_gguf.py'));
    let mark = null; try { mark = JSON.parse(fs.readFileSync(path.join(venvDir(), 'switchboard-ready.json'), 'utf8')); } catch { /* not set up */ }
    const python = exists(venvPy()) && mark && b && mark.build === b.build;
    return { llama: exe, build: b, quantize: q, dir: toolsDir(), scriptDir: dir, script: !!script, python: !!python, ready: !!(script && python), basePython: basePython(), setup: SETUP };
  }

  // the architectures this converter knows, from its own registry (each model class is registered by name)
  const archCache = new Map();
  function knownArchs(dir) {
    if (archCache.has(dir)) return archCache.get(dir);
    const out = new Set();
    const read = f => { try { for (const m of fs.readFileSync(f, 'utf8').matchAll(/ModelBase\.register\(([^)]*)\)/g)) for (const s of m[1].matchAll(/["']([\w.-]+)["']/g)) out.add(s[1]); } catch { /* unreadable */ } };
    try { for (const f of fs.readdirSync(path.join(dir, 'conversion'))) if (f.endsWith('.py')) read(path.join(dir, 'conversion', f)); } catch { /* older layout */ }
    read(path.join(dir, 'convert_hf_to_gguf.py'));
    archCache.set(dir, out); return out;
  }

  // ---- a model's weights: the number of parameters and how they are stored, from the safetensors headers ----
  function weightsOf(dir) {
    let params = 0, bytes = 0, tensors = 0; const types = {};
    let files = []; try { files = fs.readdirSync(dir).filter(f => /\.safetensors$/i.test(f)); } catch { return null; }
    for (const f of files) {
      let fd; try {
        const p = path.join(dir, f); fd = fs.openSync(p, 'r');
        const lenBuf = Buffer.alloc(8); fs.readSync(fd, lenBuf, 0, 8, 0); const n = Number(lenBuf.readBigUInt64LE(0));
        if (!(n > 0 && n < 200e6)) continue;
        const hb = Buffer.alloc(n); fs.readSync(fd, hb, 0, n, 8); const head = JSON.parse(hb.toString('utf8'));
        for (const [k, v] of Object.entries(head)) {
          if (k === '__metadata__' || !v || !Array.isArray(v.shape)) continue;
          const count = v.shape.reduce((a, x) => a * x, 1); params += count; tensors++; types[v.dtype] = (types[v.dtype] || 0) + count;
          if (Array.isArray(v.data_offsets)) bytes += v.data_offsets[1] - v.data_offsets[0];
        }
      } catch { /* not readable: no estimate from this file */ } finally { if (fd != null) fs.closeSync(fd); }
    }
    let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch { /* none */ }
    const main = Object.entries(types).sort((a, b) => b[1] - a[1])[0];
    return { params, bytes, tensors, dtype: main ? main[0] : null, arch: (cfg.architectures || [])[0] || null, modelType: cfg.model_type || null,
      tokenizer: ['tokenizer.json', 'tokenizer.model', 'vocab.json'].some(f => exists(path.join(dir, f))) };
  }
  // params from a GGUF's size and its type, for making a smaller copy of a GGUF
  const ggufParams = m => { const bpw = { F32: 32, F16: 16, BF16: 16, Q8_0: 8.5 }[m.quant]; return bpw ? m.size * 8 / bpw : 0; };

  // ---- where results go: <model folder>/switchboard/converted, or the folder in config.convert.outDir ----
  const outDirFor = model => S().outDir || path.join(model.root || (ctx.config.roots || [])[0] || ctx.DATA, 'switchboard', 'converted');
  function freeAt(p) {
    let at = path.resolve(p);
    for (let i = 0; i < 40 && !exists(at); i++) { const up = path.dirname(at); if (up === at) break; at = up; }
    try { const s = fs.statfsSync(at); return s.bavail * s.bsize; } catch { return null; }
  }
  const safeName = s => String(s).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'model';
  // the model's own name without a type it already carries ("Qwen3-0.6B-BF16" -> "Qwen3-0.6B")
  const baseName = m => safeName(m.name.replace(/[-_.](?:BF16|F16|F32|Q8_0|FP16|FP32)$/i, ''));

  // ---- other engines' formats: offered only where their tool is installed ----
  async function otherFormats(model) {
    const out = [];
    const mlc = ctx.manifestOf('mlc-llm');
    const mlcExe = mlc ? ctx.engines.resolveExe(mlc, (ctx.config.engines || {})['mlc-llm'] || {}) : null;
    out.push(mlcExe
      ? { id: 'mlc', name: 'MLC LLM', available: model.format === 'safetensors', exe: mlcExe, types: ['q4f16_1', 'q4f32_1', 'q0f16'], text: model.format === 'safetensors' ? 'Makes an MLC model folder with mlc_llm convert_weight and gen_config.' : 'Converts from a Hugging Face model folder only.' }
      : { id: 'mlc', name: 'MLC LLM', available: false, needs: 'MLC LLM (mlc_llm)', text: 'Needs MLC LLM installed. The Engines page says how to get it.' });
    const basalt = ctx.manifestOf('basalt');
    const bExe = basalt ? ctx.engines.resolveExe(basalt, (ctx.config.engines || {}).basalt || {}) : null;
    // Basalt's converter (tools/convert/convert.py in its source) builds a pack from a GGUF, for a few model families
    // only, and needs Python with its own packages: it is not something Switchboard can run for any model.
    let conv = null;
    if (bExe) { const base = path.resolve(path.dirname(bExe), '..', '..'); try { for (const d of fs.readdirSync(base)) { const c = path.join(base, d, 'tools', 'convert', 'convert.py'); if (/^source/i.test(d) && exists(c)) conv = c; } } catch { /* none */ } }
    out.push({ id: 'basalt', name: 'Basalt', available: false, needs: conv ? 'a Basalt pack recipe for this model' : 'Basalt\'s converter (from its source)',
      text: conv ? 'Basalt\'s own converter builds packs from a GGUF for a few model families only (DeepSeek 4.1, GLM-5 Next, Hy4-flash, Qwen4), each with its own steps. Download Basalt\'s published pack instead.' : 'Basalt packs are made with Basalt\'s own converter, which is not here.' });
    return out;
  }

  // ---- jobs ----
  const jobs = new Map(); let seq = 0;
  const view = j => j && ({ id: j.id, kind: j.kind, model: j.model, name: j.name, status: j.status, step: j.step, steps: j.steps, at: j.at, pct: Math.round(j.pct * 10) / 10,
    line: j.line, startedAt: j.startedAt, endedAt: j.endedAt, error: j.error, out: j.out, outName: j.outName, bytes: j.bytes, kept: j.kept });
  const active = () => [...jobs.values()].find(j => j.status === 'running');
  function newJob(kind, fields) {
    fs.mkdirSync(JOBS, { recursive: true });
    const id = `${Date.now().toString(36)}${(seq++).toString(36)}`;
    const j = { id, kind, status: 'running', step: 0, steps: [], at: 0, pct: 0, line: '', startedAt: Date.now(), endedAt: null, error: null, child: null, temp: [], log: path.join(JOBS, `${id}-${kind}.log`), ...fields };
    fs.writeFileSync(j.log, '');
    jobs.set(id, j);
    // old finished jobs are forgotten; their logs stay a week (Storage's "Clear old logs" does not touch them)
    for (const [k, x] of jobs) if (x.status !== 'running' && x !== j && Date.now() - (x.endedAt || 0) > 3600000) jobs.delete(k);
    return j;
  }
  const say = (j, text) => { try { fs.appendFileSync(j.log, text.endsWith('\n') ? text : `${text}\n`); } catch { /* log gone */ } };
  const setStep = (j, n, line) => { j.step = n; j.at = 0; j.line = line || ''; j.pct = j.steps.slice(0, n).reduce((a, s) => a + s.weight, 0); say(j, `\n== ${j.steps[n].label} ==`); };
  const progress = (j, frac) => { const s = j.steps[j.step]; if (!s) return; j.at = Math.max(j.at, Math.min(1, frac)); j.pct = (j.steps.slice(0, j.step).reduce((a, x) => a + x.weight, 0) + s.weight * j.at) * 100 / j.steps.reduce((a, x) => a + x.weight, 0); };

  // runs one program for a job; every line goes to the log, and to "onLine" for the progress
  function runIn(j, program, args, { cwd, env, onLine } = {}) {
    return new Promise((resolve, reject) => {
      if (j.status !== 'running') return reject(new Error('cancelled'));
      say(j, `> ${[program, ...args].map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
      const child = spawn(program, args, { cwd, env: { ...require('../envpolicy').engineEnv(null), ...(env || {}) }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: !WIN });
      j.child = child; let tail = '';
      const take = buf => {
        const text = buf.toString('utf8'); fs.appendFile(j.log, text.replace(/\r(?!\n)/g, '\n'), () => {});
        tail = (tail + text).slice(-4000);
        for (const line of text.split(/\r\n|\r|\n/)) { const l = line.trim(); if (!l) continue; j.line = l.slice(0, 200); if (onLine) { try { onLine(l); } catch { /* a bad line never stops a job */ } } }
      };
      child.stdout.on('data', take); child.stderr.on('data', take);
      child.on('error', e => { j.child = null; reject(new Error(`${path.basename(program)} could not be started: ${e.message}`)); });
      child.on('close', code => {
        j.child = null;
        if (j.status !== 'running') return reject(new Error('cancelled'));
        if (code === 0) return resolve(tail);
        const last = tail.split(/\r?\n/).map(s => s.trim()).filter(Boolean).filter(s => /error|exception|not supported|unknown|failed|cannot/i.test(s)).pop()
          || tail.split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || '';
        reject(new Error(`${path.basename(program)} stopped with code ${code}${last ? `: ${last.slice(0, 300)}` : ''}`));
      });
    });
  }
  function kill(j) {
    const c = j.child; if (!c || !c.pid) return;
    if (WIN) execFile('taskkill', ['/PID', String(c.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else { try { process.kill(-c.pid, 'SIGTERM'); } catch { try { c.kill('SIGTERM'); } catch { /* gone */ } } }
  }
  // in-between and unfinished files; one a stopped program still holds is tried again a few times
  const cleanTemp = (j, tries = 0) => {
    j.temp = j.temp.filter(t => { try { fs.rmSync(t, { recursive: true, force: true }); return false; } catch { return true; } });
    if (j.temp.length && tries < 5) setTimeout(() => cleanTemp(j, tries + 1), 2000).unref();
  };
  function finish(j, err) {
    j.endedAt = Date.now(); j.child = null;
    if (j.status === 'cancelled') { cleanTemp(j); say(j, '\nCancelled.'); return; }
    if (err) { j.status = 'failed'; j.error = err.message; cleanTemp(j); say(j, `\nFailed: ${err.message}`); return; }
    j.status = 'done'; j.pct = 100; say(j, '\nDone.');
  }
  const pyEnv = { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PYTHONNOUSERSITE: '1', PYTHONUTF8: '1', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', NO_COLOR: '1' };

  // ---- setting up the tools, once ----
  async function fetchText(url, ms = 60000) {
    const r = await fetch(url, { headers: { 'User-Agent': 'switchboard', Accept: 'application/vnd.github+json', ...githubAuth(url) }, signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status} for ${url.split('/').slice(-2).join('/')}`);
    return r;
  }
  // the requirement lines of a requirements file and the files it includes; index options and lines for other machines are left out
  function requirements(file, seen = new Set()) {
    if (seen.has(file)) return []; seen.add(file);
    const out = [];
    for (let line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      line = line.replace(/\s+#.*$/, '').trim(); if (!line || line.startsWith('#')) continue;
      const inc = line.match(/^-r\s+(.+)$/); if (inc) { out.push(...requirements(path.resolve(path.dirname(file), inc[1].trim()), seen)); continue; }
      if (line.startsWith('-')) continue;
      if (/platform_machine\s*==\s*"s390x"/.test(line)) continue;
      out.push(line);
    }
    return out;
  }
  async function setup(j) {
    const t = await tools();
    if (!t.build) throw new Error('llama.cpp\'s version could not be read, so the matching converter is not known. Check llama.cpp on the Engines page.');
    if (!t.basePython) throw new Error('No Python 3.10 to 3.13 was found to make the environment with. Set config.convert.python to a python.exe.');
    const tag = `b${t.build.build}`; const dir = scriptDir(t.build.build);
    fs.mkdirSync(toolsDir(), { recursive: true });
    // 1. the converter and its gguf library, from the same build as the installed llama.cpp
    setStep(j, 0, `Reading the file list of llama.cpp ${tag}…`);
    if (!exists(path.join(dir, 'convert_hf_to_gguf.py'))) {
      const tree = await (await fetchText(`${API}/git/trees/${tag}?recursive=1`)).json();
      const want = (tree.tree || []).filter(x => x.type === 'blob' && (x.path === 'convert_hf_to_gguf.py' || /^conversion\/[^/]+\.py$/.test(x.path)
        || (/^gguf-py\//.test(x.path) && !/^gguf-py\/(tests|examples)\//.test(x.path)) || /^requirements\/requirements-convert_[\w-]+\.txt$/.test(x.path) || x.path === 'LICENSE'));
      if (!want.some(x => x.path === 'convert_hf_to_gguf.py')) throw new Error(`llama.cpp ${tag} has no convert_hf_to_gguf.py.`);
      const tmp = `${dir}.part`; fs.rmSync(tmp, { recursive: true, force: true }); j.temp.push(tmp);
      let done = 0; const total = want.reduce((a, x) => a + (x.size || 0), 0) || 1, queue = want.slice();
      const worker = async () => { for (let x; (x = queue.shift());) {
        if (j.status !== 'running') throw new Error('cancelled');
        const r = await fetchText(`${RAW}/${tag}/${x.path}`); const b = Buffer.from(await r.arrayBuffer());
        const out = path.join(tmp, ...x.path.split('/')); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, b);
        done += x.size || b.length; progress(j, done / total); j.line = `${x.path}`;
      } };
      await Promise.all(Array.from({ length: 8 }, worker));
      say(j, `${want.length} files, ${(total / 1e6).toFixed(1)} MB, from llama.cpp ${tag} (${t.build.commit}).`);
      fs.rmSync(dir, { recursive: true, force: true }); fs.renameSync(tmp, dir); j.temp = j.temp.filter(x => x !== tmp);
    } else say(j, `The converter for ${tag} is already here: ${dir}`);
    // 2. a Python environment of its own
    setStep(j, 1, 'Making a Python environment…');
    const uv = ctx.platform.onPath('uv');
    const uvEnv = { UV_PYTHON_DOWNLOADS: 'never', UV_NO_CACHE: '1', UV_LINK_MODE: 'copy', VIRTUAL_ENV: '' };
    if (!exists(venvPy())) {
      if (uv) await runIn(j, uv, ['venv', '--python', t.basePython, '--seed', venvDir()], { env: uvEnv });
      else await runIn(j, t.basePython, ['-m', 'venv', venvDir()], { env: pyEnv });
    }
    // 3. the packages the converter imports (requirements/requirements-convert_hf_to_gguf.txt of that build)
    setStep(j, 2, 'Installing the converter\'s packages…');
    const reqs = requirements(path.join(dir, 'requirements', 'requirements-convert_hf_to_gguf.txt'));
    say(j, `Packages: ${reqs.join(', ')}`);
    let n = 0;
    const onLine = l => { if (/^(Downloading|Collecting|Prepared|Installed|Building|Resolved|Successfully)|^\s*[+]/i.test(l)) { n++; progress(j, Math.min(0.95, n / 60)); } };
    if (uv) await runIn(j, uv, ['pip', 'install', '--python', venvPy(), ...reqs], { env: uvEnv, onLine });
    else await runIn(j, venvPy(), ['-m', 'pip', 'install', '--no-cache-dir', '--disable-pip-version-check', '--progress-bar', 'off', ...reqs], { env: pyEnv, onLine });
    // 4. check that it starts
    await runIn(j, venvPy(), [path.join(dir, 'convert_hf_to_gguf.py'), '--help'], { cwd: dir, env: pyEnv });
    fs.writeFileSync(path.join(venvDir(), 'switchboard-ready.json'), JSON.stringify({ build: t.build.build, commit: t.build.commit, at: Date.now(), packages: reqs }, null, 1));
    archCache.clear();
    say(j, `Ready. Tools folder: ${toolsDir()}`);
  }

  // ---- one conversion ----
  async function convert(j, model, o, t) {
    const outDir = outDirFor(model); fs.mkdirSync(outDir, { recursive: true });
    const base = baseName(model);
    const finalType = o.smaller || o.direct;
    const final = path.join(outDir, `${base}-${finalType}.gguf`);
    const mid = o.smaller ? path.join(outDir, `${base}-${o.direct}.gguf`) : null;
    j.out = final; j.outName = path.basename(final, '.gguf');
    let source = model.file;
    if (model.format === 'safetensors') {
      setStep(j, 0, 'Reading the model…');
      const w = weightsOf(model.file) || { tensors: 0 }; let seen = 0;
      const step1 = o.smaller ? mid : final; const part = `${step1}.part`; j.temp.push(part);
      const onLine = l => {
        const wr = l.match(/^Writing:\s*(\d+(?:\.\d+)?)%/); if (wr) { progress(j, 0.15 + 0.85 * (+wr[1] / 100)); return; }
        if (/^INFO:hf-to-gguf:.*-->/.test(l) && w.tensors) { seen++; progress(j, 0.15 * Math.min(1, seen / w.tensors)); }
      };
      await runIn(j, venvPy(), [path.join(t.scriptDir, 'convert_hf_to_gguf.py'), model.file, '--outfile', part, '--outtype', DIRECT.find(x => x.id === o.direct).out], { cwd: t.scriptDir, env: pyEnv, onLine });
      fs.rmSync(step1, { force: true }); fs.renameSync(part, step1); j.temp = j.temp.filter(x => x !== part);
      if (o.smaller && !o.keep) j.temp.push(step1);
      if (o.smaller && o.keep) j.kept = step1;
      source = step1;
    }
    if (o.smaller) {
      setStep(j, j.steps.length - 1, `Making the ${o.smaller} copy…`);
      const part = `${final}.part`; j.temp.push(part);
      const args = [];
      const from = model.format === 'safetensors' ? o.direct : model.quant;
      if (/^Q8_0$/i.test(from)) args.push('--allow-requantize');
      args.push(source, part, o.smaller, String(Math.max(1, require('os').cpus().length - 2)));
      const onLine = l => { const m = l.match(/^\[\s*(\d+)\s*\/\s*(\d+)\s*\]/); if (m) progress(j, +m[1] / +m[2]); };
      await runIn(j, t.quantize, args, { cwd: path.dirname(t.quantize), onLine });
      fs.rmSync(final, { force: true }); fs.renameSync(part, final); j.temp = j.temp.filter(x => x !== part);
    }
    cleanTemp(j);                                              // the in-between file, unless it was to be kept
    try { j.bytes = fs.statSync(final).size; } catch { /* gone */ }
    say(j, `Saved ${final}`);
    try { ctx.rescan(); } catch (e) { say(j, `The library could not be scanned again: ${e.message}`); }
  }
  // MLC: convert_weight, then gen_config, into <out>/<name>-<type>-MLC (only when MLC LLM is installed)
  async function convertMlc(j, model, type, exe) {
    const outDir = path.join(outDirFor(model), `${baseName(model)}-${type}-MLC`); j.out = outDir; j.outName = path.basename(outDir);
    const part = `${outDir}.part`; fs.rmSync(part, { recursive: true, force: true }); j.temp.push(part);
    const arch = String((weightsOf(model.file) || {}).modelType || '');
    const template = /qwen/.test(arch) ? 'qwen2' : /llama/.test(arch) ? 'llama-3' : /gemma/.test(arch) ? 'gemma_instruction' : /phi/.test(arch) ? 'phi-3' : /mistral/.test(arch) ? 'mistral_default' : 'chatml';
    setStep(j, 0, 'Converting the weights…');
    await runIn(j, exe, ['convert_weight', model.file, '--quantization', type, '-o', part], { onLine: l => { const m = l.match(/(\d+)\/(\d+)/); if (m && +m[2] > 0) progress(j, +m[1] / +m[2]); } });
    setStep(j, 1, 'Writing its settings…');
    await runIn(j, exe, ['gen_config', model.file, '--quantization', type, '--conv-template', template, '-o', part]);
    fs.rmSync(outDir, { recursive: true, force: true }); fs.renameSync(part, outDir); j.temp = [];
    try { ctx.rescan(); } catch { /* next scan */ }
  }

  async function plan(model) {
    const t = await tools();
    const w = model.format === 'safetensors' ? weightsOf(model.file) : null;
    const params = w ? w.params : model.format === 'gguf' ? ggufParams(model) : 0;
    const est = bpw => (params ? Math.round(params * bpw / 8 * 1.02 + 2e6) : null);
    let problem = null;
    if (model.format === 'safetensors') {
      if (!w || !w.params) problem = 'Its weight files could not be read.';
      else if (!w.tokenizer) problem = 'It has no tokenizer files (tokenizer.json or tokenizer.model), which a GGUF needs.';
      else if (t.ready && w.arch && !knownArchs(t.scriptDir).has(w.arch)) problem = `llama.cpp's converter (build ${t.build.build}) does not know this kind of model (${w.arch}).`;
      else if (/^(F8|FP8|F8_E4M3|F8_E5M2|I8|U8|I4)/i.test(w.dtype || '') || /FP8|NVFP4|AWQ|GPTQ/i.test(model.quant || '')) problem = `Its weights are already compressed (${model.quant || w.dtype}). The converter needs the original BF16 or F16 weights.`;
    } else if (model.format === 'gguf') {
      if (!['F32', 'F16', 'BF16', 'Q8_0'].includes(model.quant)) problem = 'Only a GGUF in F32, F16, BF16 or Q8_0 can be made smaller. This one already is.';
    } else problem = 'Only Hugging Face model folders (safetensors) and full-size GGUF files can be converted.';
    if (model.category === 'media' || model.category === 'projector') problem = problem || 'Only text models can be converted here.';
    const outDir = outDirFor(model);
    return {
      model: { id: model.id, name: model.name, format: model.format, quant: model.quant, size: model.size, file: model.file, arch: w && w.arch, params, dtype: w && w.dtype },
      tools: { ready: t.ready, script: t.script, python: t.python, build: t.build, quantize: t.quantize, dir: t.dir, scriptDir: t.scriptDir, basePython: t.basePython, setup: t.setup, llama: t.llama },
      direct: model.format === 'safetensors' ? DIRECT.map(d => ({ ...d, bytes: est(d.bpw) })) : [],
      smaller: SMALLER.map(d => ({ ...d, bytes: est(d.bpw) })),
      outDir, free: freeAt(outDir), base: baseName(model), problem, others: await otherFormats(model),
      job: view(active() && active().model === model.id ? active() : null),
    };
  }

  const busy = () => { const a = active(); return a ? `${a.kind === 'setup' ? 'The conversion tools are being set up' : `${a.name} is being converted`}. Wait for it to finish, or cancel it.` : null; };

  return {
    toolsDir,
    api: async ({ p, M, body, url, res }) => {
      if (p[0] !== 'convert') return false;
      const send = (c, o) => { ctx.send(res, c, o); return true; };
      const fail = (c, m) => { ctx.fail(res, c, m); return true; };
      try {
        if (M === 'GET' && p[1] === 'plan') {
          const model = ctx.lib().models.find(x => x.id === url.searchParams.get('model'));
          if (!model) return fail(404, 'That model is no longer in the library.');
          return send(200, await plan(model));
        }
        if (M === 'GET' && p[1] === 'tools') return send(200, await tools());
        if (M === 'GET' && p[1] === 'jobs' && !p[2]) return send(200, { jobs: [...jobs.values()].map(view) });
        if (p[1] === 'jobs' && p[2]) {
          const j = jobs.get(p[2]); if (!j) return fail(404, 'That job is no longer in the list.');
          if (M === 'GET' && p[3] === 'log') {
            const from = +url.searchParams.get('from') || 0; let text = '', next = from;
            try { const size = fs.statSync(j.log).size; const at = Math.max(from, size - 200000); const fd = fs.openSync(j.log, 'r'); const b = Buffer.alloc(size - at); fs.readSync(fd, b, 0, b.length, at); fs.closeSync(fd); text = b.toString('utf8'); next = size; } catch { /* none yet */ }
            return send(200, { text, next, job: view(j) });
          }
          if (M === 'POST' && p[3] === 'cancel') { if (j.status === 'running') { j.status = 'cancelled'; kill(j); } return send(200, { job: view(j) }); }
          if (M === 'DELETE') { if (j.status !== 'running') jobs.delete(j.id); return send(200, { ok: true }); }
          if (M === 'GET') return send(200, { job: view(j) });
        }
        // set up the tools: without "confirm" it says what it would do
        if (M === 'POST' && p[1] === 'setup') {
          const t = await tools();
          if (t.ready) return send(200, { ready: true, tools: t });
          if (!body.confirm) return send(200, { ready: false, tools: t, needs: { build: t.build, python: t.basePython, dir: t.dir, ...SETUP } });
          if (busy()) return fail(409, busy());
          const j = newJob('setup', { name: 'Conversion tools', model: null });
          j.steps = [{ label: 'Download the converter', weight: 1 }, { label: 'Make a Python environment', weight: 1 }, { label: 'Install its packages', weight: 8 }];
          setup(j).then(() => finish(j), e => finish(j, e));
          return send(200, { job: view(j) });
        }
        if (M === 'POST' && p[1] === 'start') {
          const model = ctx.lib().models.find(x => x.id === body.model);
          if (!model) return fail(404, 'That model is no longer in the library.');
          if (busy()) return fail(409, busy());
          if (body.engine === 'mlc') {
            const other = (await otherFormats(model)).find(x => x.id === 'mlc');
            if (!other || !other.available) return fail(400, other ? other.text : 'MLC LLM is not installed.');
            const type = other.types.includes(body.type) ? body.type : other.types[0];
            const j = newJob('convert', { name: model.name, model: model.id });
            j.steps = [{ label: 'Convert the weights', weight: 9 }, { label: 'Write its settings', weight: 1 }];
            convertMlc(j, model, type, other.exe).then(() => finish(j), e => finish(j, e));
            return send(200, { job: view(j) });
          }
          const pl = await plan(model);
          if (pl.problem) return fail(400, pl.problem);
          const direct = model.format === 'safetensors' ? (DIRECT.find(d => d.id === body.direct) || DIRECT[0]).id : null;
          const smaller = body.smaller ? (SMALLER.find(d => d.id === body.smaller) || {}).id : null;
          if (body.smaller && !smaller) return fail(400, 'Unknown type.');
          if (model.format === 'gguf' && !smaller) return fail(400, 'Choose the smaller type to make.');
          if (model.format === 'safetensors' && !pl.tools.ready) return fail(409, 'Set up the conversion tools first.');
          if (smaller && !pl.tools.quantize) return fail(409, 'llama-quantize was not found beside llama.cpp, so a smaller copy cannot be made.');
          const need = (direct ? (pl.direct.find(d => d.id === direct) || {}).bytes || 0 : 0) + (smaller ? (pl.smaller.find(d => d.id === smaller) || {}).bytes || 0 : 0);
          if (pl.free != null && need && pl.free < need * 1.05) return fail(409, `This needs about ${(need / 1e9).toFixed(1)} GB free while it works, and only ${(pl.free / 1e9).toFixed(1)} GB is free there.`);
          const j = newJob('convert', { name: model.name, model: model.id });
          j.steps = [...(direct ? [{ label: `Convert to ${direct}`, weight: 6 }] : []), ...(smaller ? [{ label: `Make the ${smaller} copy`, weight: 4 }] : [])];
          convert(j, model, { direct, smaller, keep: !!body.keep }, pl.tools).then(() => finish(j), e => finish(j, e));
          return send(200, { job: view(j) });
        }
      } catch (e) { return fail(500, e.message); }
      return fail(404, 'Not found.');
    },
    status: () => { const a = active(); const last = [...jobs.values()].filter(j => j.status !== 'running').sort((x, y) => (y.endedAt || 0) - (x.endedAt || 0))[0]; return { active: view(a || null), last: view(last || null) }; },
    quit: async () => { for (const j of jobs.values()) if (j.status === 'running') { j.status = 'cancelled'; kill(j); cleanTemp(j); } },
  };
};
