// Repair (spec section 38): an engine that is installed but not complete gets only what is missing, in place.
//   its .venv is not there at all     made from what the engine's own files pin (lib/pyenv.js), for any copy
//   its Python packages are missing   the requirements the plug-in's own "python" step installs, or the project's own
//                                     requirements file, put into the environment that is there; nothing is removed
//   a downloaded program              the release this very copy came from, downloaded again: files that are missing or
//                                     damaged are put back, settings files that are there are left as they are
//   anything else                     the plug-in's install steps again, without its setup windows and model steps
// Then the engine is checked again (lib/installcheck.js). Models and the settings files a model was set up with are never
// touched. Only a copy RoundHouse installed is changed: one inside its runtime folder, one it marked, or one it wrote
// down in installed.json. For any other copy the person gets the exact command to run themselves.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pyenv = require('../../pyenv');
const IC = require('../../installcheck');
const NEEDS = require('../../needs');
const MACH = require('../../mac');
const MEDIA = require('../../media');

// settings and notes a person may have changed: only ever put back when they are gone
const KEEP = /\.(json|ya?ml|ini|toml|cfg|conf|txt|md|env|bat|cmd|ps1|sh|kcpps|kcppt)$/i;
const MODEL = /\.(gguf|ggml|safetensors|ckpt|pt|pth|bin\.part)$/i;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const same = (a, b) => { const h = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); return h(a) === h(b); };
// Puts the files of a fresh copy into the one there is: missing ones, and program files that differ. Gives how many.
// (not on Windows: a program that lost its right to run gets it back, even when the file itself is whole)
function putBack(from, to) {
  let n = 0; const right = f => fs.statSync(f).mode & 0o111;
  for (const d of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, d.name), b = path.join(to, d.name);
    if (d.isDirectory()) { fs.mkdirSync(b, { recursive: true }); n += putBack(a, b); continue; }
    let st = null; try { st = fs.lstatSync(b); } catch { /* missing */ }
    if (d.isSymbolicLink()) { if (!st) { fs.symlinkSync(fs.readlinkSync(a), b); n++; } continue; }
    if (st && (KEEP.test(d.name) || MODEL.test(d.name) || !st.isFile() || (st.size === fs.statSync(a).size && same(a, b)))) { if (process.platform !== 'win32' && st.isFile() && right(a) & ~right(b)) { fs.chmodSync(b, st.mode | right(a)); n++; } continue; }
    // beside it first, then in its place: a power cut never leaves half a program
    fs.copyFileSync(a, `${b}.rh-new`); fs.renameSync(`${b}.rh-new`, b); n++;
  }
  return n;
}

module.exports = ({ ctx, platform, R, OC, FILE, fail, runtimeDir, isWithin, newJob, end, jobView, active, currentJob, busy, download, prove, windows = {}, media = {} }) => {
  // ---- what RoundHouse installed ----
  const readAll = () => { try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } };
  function note(id, exe) { if (!exe) return; const all = readAll(); all[id] = { exe, at: Date.now() }; try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(all)); fs.renameSync(`${FILE}.tmp`, FILE); } catch { /* its folder still says it */ } }
  function ours(m, exe) {
    if (/[\\/]/.test(exe) && isWithin(runtimeDir(), exe)) return true;
    const c = OC.copyOf ? OC.copyOf(m.id, exe) : null; if (c && c.mine) return true;
    const r = readAll()[m.id]; return !!(r && r.exe && platform.samePath(r.exe, exe));
  }
  const exeOf = m => ctx.engines.resolveExe(m, (ctx.config.engines || {})[m.id] || {});

  // ---- the plan ----
  const q = a => (/[\s"&|<>^]/.test(a) ? `"${a}"` : a);
  // the plug-in's own "python" steps for the environment this copy runs from, as planned steps
  async function pythonSteps(m, exe, py) {
    const r = R.recipeOf(m); if (!r) return [];
    const list = r.steps.filter(s => s && s.python); if (!list.length) return [];
    const root = path.join(runtimeDir(), m.id); const rel = path.relative(root, exe).split(path.sep);
    const p = await R.plan(m, 'install', { list, verb: 'repair', vars: isWithin(root, exe) && rel.length > 1 && /\{version\}/.test(JSON.stringify(r)) ? { version: rel[0] } : {} });
    const mine = p.steps.filter(s => s.kind === 'python' && platform.samePath(path.dirname(path.dirname(py)), s.env));
    return mine.length ? p.steps.filter(s => s.kind !== 'python' || mine.includes(s)) : [];
  }
  // a library that is missing on a Windows without the Visual C++ runtime: that is what goes in first, whoever installed
  // the engine (it belongs to Windows, not to the copy)
  async function repairPlan(m) {
    const exe0 = exeOf(m); const known0 = exe0 ? IC.now(m, exe0) : null;
    // FFmpeg is all that is missing: it is brought for any copy, since it goes into RoundHouse's own folder (lib/media.js)
    if (known0 && known0.state === 'ok' && (known0.ffmpeg || []).length && !(known0.lacking || []).length) {
      let steps = MEDIA.steps(m, { runtime: runtimeDir(), again: true, ...media });
      if (m.ffmpeg.libraries && platform.OS === 'linux') {
        const p = await R.plan(m, 'install', { list: [{ packages: ['ffmpeg-libs'] }], verb: 'repair' });
        if (p.terminal) throw fail(`${p.terminal.say} Run this once in a terminal, then press Check again: ${p.terminal.cmd}`, 409);
        steps = p.steps;
      }
      if (steps.length) return { engine: m.id, name: m.name, exe: exe0, how: 'repair', notes: [], what: 'ffmpeg', steps };
    }
    const p = await planOf(m); const known = IC.now(m, p.exe);
    if (!platform.WIN || !known || !known.missing || known.missing.kind !== 'library' || !windows.vc || windows.vc()) return p;
    const vc = NEEDS.steps(m.name, { needs: ['vc'] }, [], { vc: false });
    if (p.theirs) return { ...p, theirs: false, command: null, what: 'vc', steps: vc };
    return { ...p, steps: [...vc, ...p.steps.filter(s => s.kind !== 'winget' || s.id !== NEEDS.VC_ID)] };
  }
  // on a Mac an environment is made and filled by uv alone (lib/pyenv.js), so uv comes first when it is not there
  const uvFirst = async () => (platform.WIN || platform.OS !== 'mac' || await R.uvExe() ? [] : [R.uvStep()]);
  async function planOf(m) {
    const exe = exeOf(m); if (!exe) throw fail(`${m.name} is not installed, so there is nothing to repair. Use Install.`, 404);
    const base = { engine: m.id, name: m.name, exe, how: 'repair', steps: [], notes: [] };
    // no environment at all: made from what the engine itself pins, beside the program, for any copy
    const lack = ctx.engines.missing(m, exe); const dir = lack && pyenv.venvRootOf(lack.path);
    if (dir && pyenv.canSetUp(dir)) return { ...base, what: 'venv', dir, steps: [...await uvFirst(), { kind: 'venv', dir, say: `Make its Python environment in ${path.join(dir, '.venv')} and install the packages ${m.name} lists into it. They are downloaded from the Python package index.`, cmd: `${path.join(dir, '.venv')} <- ${fs.existsSync(path.join(dir, 'uv.lock')) ? 'uv.lock' : fs.existsSync(path.join(dir, 'requirements.txt')) ? 'requirements.txt' : 'pyproject.toml'}` }] };
    const py = IC.envPython(m, exe); const files = py ? IC.requirementFiles(m, exe, py) : []; const known = IC.now(m, exe) || null;
    const kind = known && known.missing && known.missing.kind;
    const mine = ours(m, exe);
    if (!mine) return { ...base, theirs: true, ...theirs(m, exe, py, files) };
    const recipe = R.recipeOf(m);
    // the packages: when it has an environment of its own, that is where something is missing, unless the program itself is gone
    if (py && kind !== 'program' && kind !== 'image') {
      let steps = await pythonSteps(m, exe, py);
      if (steps.length) {
        // a package that is there on paper only (its files are gone) is put back too
        const name = kind === 'package' && known.missing.name; const again = name && SAFE_NAME.test(name) ? ['--reinstall-package', name] : [];
        steps = steps.map(s => (s.kind === 'python' ? { ...s, extra: [...s.extra, ...again], say: `Install the Python packages ${m.name} needs into the environment it has (${s.env}). Only what is missing is downloaded, from the Python package index.` } : s));
        return { ...base, what: 'packages', steps };
      }
      const root = path.dirname(path.dirname(path.dirname(py)));
      if (files.length || pyenv.canSetUp(root)) return { ...base, what: 'packages', steps: [...await uvFirst(), { kind: 'env', py, files, say: `Install the Python packages ${m.name} lists into the environment it has (${path.dirname(path.dirname(py))}). Only what is missing is downloaded, from the Python package index.`, cmd: `uv pip install --python ${q(py)} ${(files.length ? files : [path.join(root, 'requirements.txt')]).map(f => `-r ${q(f)}`).join(' ')}` }] };
    }
    if (download && download.can(m.id) && isWithin(runtimeDir(), exe)) { const d = await download.plan(m.id, exe); return { ...base, what: 'download', size: d.total, checked: d.checked, files: d.files, target: d.target, inner: d, steps: [{ kind: 'download', say: `Download ${d.files.map(f => `${f.name} (${(f.size / 1e6).toFixed(0)} MB)`).join(' and ')} again and put back the files that are missing or damaged in ${d.target}. Your settings files stay as they are.`, cmd: `${d.files.map(f => f.name).join(', ')} -> ${d.target}` }] }; }
    if (!recipe) throw fail(`RoundHouse has no steps to repair ${m.name}. Install it again as How to get it says.`, 404);
    const p = await R.plan(m); if (p.terminal) throw fail(`${p.terminal.say} Run this once in a terminal, then press Repair again: ${p.terminal.cmd}`, 409);
    const models = new Set((Array.isArray(recipe.models) ? recipe.models : []).map(s => JSON.stringify(s)));
    const steps = p.steps.slice(0, p.steps.length - (models.size ? p.modelSteps || 0 : 0)).filter(s => s.kind !== 'window' && s.kind !== 'rescan' && !(s.kind === 'git' && fs.existsSync(path.join(s.into, '.git'))))
      .map(s => (s.kind === 'fetch' ? { ...s, putBack: true } : s.kind === 'docker-pull' || s.kind === 'brew' ? { ...s, again: true } : s));
    if (!steps.length) throw fail(`None of ${m.name}'s install steps can repair it. Install it again as How to get it says.`, 409);
    return { ...base, what: 'steps', size: p.size, steps, notes: p.notes };
  }
  // a copy the person installed themselves is never changed: the command that completes it, for them to run
  function theirs(m, exe, py, files) {
    const say = `You installed this copy of ${m.name} yourself, so RoundHouse does not change it.`;
    const steps = ((R.recipeOf(m) || {}).steps || []);
    if (py) {
      const root = path.dirname(path.dirname(path.dirname(py)));
      const list = files.length ? files : fs.existsSync(path.join(root, 'requirements.txt')) ? [path.join(root, 'requirements.txt')] : [];
      const pkgs = steps.filter(s => s && s.python).flatMap(s => s.python.packages).filter(x => x !== '-r' && !/\{/.test(x));
      const what = list.length ? list.map(f => `-r ${q(f)}`).join(' ') : pkgs.map(q).join(' ');
      if (what) return { say: `${say} Run this in a terminal, then press Check again.`, command: `${platform.WIN && /\s/.test(py) ? '& ' : ''}${q(py)} -m pip install ${what}` };
    }
    const w = steps.find(s => s && s['wsl-python']);
    if (w) return { say: `${say} In your WSL terminal, run this with the environment ${m.name} is in, then press Check again.`, command: `uv pip install --python ${w['wsl-python'].venv}/bin/python ${[...w['wsl-python'].packages, ...(w['wsl-python'].args || [])].map(q).join(' ')}` };
    const d = steps.find(s => s && s.docker === 'pull');
    if (d) return { say: `${say} Run this in a terminal, then press Check again.`, command: `docker pull ${d.image}` };
    return { say: `${say} Install it again the way you did the first time, then press Check again.`, command: null };
  }

  // ---- running it ----
  async function step(j, s) {
    const log = l => { const t = String(l).split('\n').pop().slice(0, 220); j.message = t; j.lines = (j.lines || []).concat(t).slice(-40); };
    if (s.kind === 'venv') return pyenv.setUp(s.dir, { uv: await R.uvExe(), log });
    if (s.kind === 'env') return pyenv.complete(s.py, { files: s.files, uv: await R.uvExe(), log });
    if (s.kind === 'download') return undefined;
    return R.step(j, s);
  }
  async function run(j, p, m) {
    try {
      j.plan = p;
      for (const [i, s] of p.steps.entries()) {
        if (j.abort.signal.aborted) throw new Error('cancelled');
        Object.assign(j, { step: 'running', stepIndex: i, steps: p.steps.length, say: s.say, message: null, bytesDone: 0, bytesTotal: 0 });
        if (s.kind === 'download') await download.run(j, p.inner, m, putBack); else await step(j, s);
      }
      Object.assign(j, { step: 'testing', say: null, message: 'Checking that it is complete now…' });
      ctx.engines.forgetDetect(m.id); IC.forget(m.id); if (ctx.forgetVersion) ctx.forgetVersion(p.exe);
      const ins = await ctx.installed(m, 120000);
      if (!ins.found) throw new Error(`The repair finished, but ${m.name} still does not pass its check. ${(ins.exe && await MACH.signature(ins.exe, m.name)) || ins.problem || ''}`.trim());
      const v = await prove(m, ins.exe);
      if (!v.ok) throw new Error(`The repair finished, but ${m.name} still does not pass its check. ${v.why}`);
      end(j, 'done', { result: { exe: ins.exe, warnings: v.warnings }, message: `${m.name} is complete and passes its check.` });
    } catch (e) {
      const cancelled = j.abort.signal.aborted || e.message === 'cancelled'; IC.forget(m.id);
      end(j, cancelled ? 'cancelled' : 'failed', { error: cancelled ? null : e.message });
    } finally { fs.rmSync(path.join(path.dirname(FILE), 'tmp', `${j.engine}-${j.id}`), { recursive: true, force: true }); }
  }
  const planView = p => ({ engine: p.engine, name: p.name, exe: p.exe, what: p.what || null, theirs: !!p.theirs, say: p.say || null, command: p.command || null, size: p.size || null, notes: p.notes || [], steps: p.steps.map(s => ({ say: s.say, cmd: s.cmd || '' })) });
  async function repair(id, { dry = false } = {}) {
    const m = ctx.manifestOf(id); if (!m) throw fail('That engine is not in the list.', 404);
    if (active(currentJob(id))) { if (dry) throw fail(`${m.name} is being worked on already.`, 409); return { started: false, job: jobView(currentJob(id)) }; }
    const p = await repairPlan(m);
    if (dry) return { dry: true, plan: planView(p) };
    if (p.theirs) throw fail(`${p.say}${p.command ? ` ${p.command}` : ''}`, 409);
    if (busy(id)) throw fail(`A model is running on ${m.name}. Stop it first, then repair ${m.name}.`, 409);
    const j = newJob(id, m.name, 'recipe', { steps: p.steps.length, stepIndex: 0, lines: [], purpose: 'repair' });
    run(j, p, m).catch(e => end(j, 'failed', { error: e.message }));
    return { started: true, job: jobView(j) };
  }
  return { repair, repairPlan, ours, note };
};
module.exports.putBack = putBack;
