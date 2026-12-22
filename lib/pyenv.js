'use strict';
// Making the Python environment (.venv) an engine runs from, when a release download does not include one. The
// packages come from what the release itself pins, in this order:
//   uv.lock + pyproject.toml  →  uv sync --frozen   (uv picks or downloads a matching Python itself)
//   requirements.txt          →  python -m venv .venv, then pip install -r requirements.txt
//   pyproject.toml only       →  python -m venv .venv, then pip install of its [project] dependencies
// The Python used is the one the previous copy's .venv was made with, so versions match; else uv's choice, else the
// Python launcher (py -3) or python on the PATH. On a Mac uv does all of it, with a Python of its own (macSteps).
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const platform = require('./platform');

const venvPython = dir => path.join(dir, '.venv', platform.WIN ? 'Scripts/python.exe' : 'bin/python');

// a missing path that is a .venv's interpreter: the folder the .venv belongs in, else null
function venvRootOf(missingPath) {
  const p = path.resolve(String(missingPath || ''));
  const m = p.match(/^(.*?)[\\/]\.venv[\\/](Scripts[\\/]python(\.exe)?|bin[\\/]python3?)$/i);
  return m ? m[1] : null;
}
const sourcesIn = dir => ({ lock: fs.existsSync(path.join(dir, 'uv.lock')), pyproject: fs.existsSync(path.join(dir, 'pyproject.toml')), req: fs.existsSync(path.join(dir, 'requirements.txt')) });
const canSetUp = dir => { const s = sourcesIn(dir); return s.req || s.pyproject; };

function basePython(oldRoot) {
  if (oldRoot) {
    try { const exe = (fs.readFileSync(path.join(oldRoot, '.venv', 'pyvenv.cfg'), 'utf8').match(/^executable\s*=\s*(.+)$/m) || [])[1]; if (exe && fs.existsSync(exe.trim())) return { exe: exe.trim(), args: [] }; } catch { /* none */ }
  }
  if (platform.WIN && platform.onPath('py')) return { exe: 'py', args: ['-3'] };
  const p = platform.onPath('python3') || platform.onPath('python');
  return p ? { exe: p, args: [] } : null;
}
// [project] dependencies = [ "a==1", "b" ] from a pyproject.toml, without a TOML library
function pyprojectDeps(dir) {
  const t = fs.readFileSync(path.join(dir, 'pyproject.toml'), 'utf8');
  const block = (t.match(/^\[project\][\s\S]*?^dependencies\s*=\s*\[([\s\S]*?)^\]/m) || [])[1] || '';
  return [...block.matchAll(/^\s*["']([^"']+)["']/gm)].map(x => x[1]);
}

const run = (exe, args, cwd, log, ms = 1800000) => new Promise((resolve, reject) => {
  log(`> ${[exe, ...args].join(' ')}`);
  // package installs run setup code from the internet: they get the engine list, not RoundHouse's whole environment
  const env = { ...require('./envpolicy').engineEnv(null), UV_PROJECT_ENVIRONMENT: path.join(cwd, '.venv'), ...(platform.MAC ? { UV_PYTHON_PREFERENCE: 'only-managed' } : {}), PIP_DISABLE_PIP_VERSION_CHECK: '1' };
  execFile(exe, args, { cwd, env, windowsHide: true, timeout: ms, maxBuffer: 64 << 20 }, (err, so, se) => {
    const out = `${so || ''}${se || ''}`.trim(); if (out) log(out.split(/\r?\n/).slice(-6).join('\n'));
    if (err) reject(new Error((out || err.message).split(/\r?\n/).filter(Boolean).slice(-3).join(' '))); else resolve();
  });
});

// On a Mac with uv, every step is uv's, with a Python uv brings: one found on the computer may be Apple's stand-in, or a
// Homebrew one that an update of Homebrew takes away. Without --python uv takes the version the project itself asks for.
function macSteps(dir) {
  const s = sourcesIn(dir), venv = path.join(dir, '.venv');
  const list = s.req ? ['-r', path.join(dir, 'requirements.txt')] : pyprojectDeps(dir);
  return { sync: s.lock && s.pyproject ? ['sync', '--frozen', '--no-dev'] : null, how: s.req ? 'uv pip, requirements.txt' : 'uv pip, pyproject.toml',
    pip: [['venv', '--seed', ...(s.pyproject ? [] : ['--python', '3.12']), venv], ...(list.length ? [['pip', 'install', '--python', venvPython(dir), ...list]] : [])] };
}

// Makes <dir>/.venv with the release's packages. log(line) is told each step. Throws with a plain reason.
async function setUp(dir, { oldRoot = null, uv = platform.onPath('uv'), log = () => {} } = {}) {
  const s = sourcesIn(dir);
  if (!s.req && !s.pyproject) throw new Error(`There is no requirements.txt or pyproject.toml in ${dir} to say which Python packages it needs.`);
  if (platform.MAC && uv) {
    const p = macSteps(dir);
    if (p.sync) try { await run(uv, p.sync, dir, log); if (fs.existsSync(venvPython(dir))) return { how: 'uv sync' }; } catch (e) { log(`uv sync did not work (${e.message}); trying its package list instead`); }
    fs.rmSync(path.join(dir, '.venv'), { recursive: true, force: true });
    for (const a of p.pip) await run(uv, a, dir, log);
    return { how: p.how };
  }
  const base = basePython(oldRoot);
  if (s.lock && s.pyproject && uv) {
    const args = ['sync', '--frozen', '--no-dev'];
    if (base && !base.args.length) args.push('--python', base.exe);
    try { await run(uv, args, dir, log); if (fs.existsSync(venvPython(dir))) return { how: 'uv sync' }; }
    catch (e) { log(`uv sync did not work (${e.message}); trying pip instead`); }
  }
  if (!base) throw new Error('No Python was found on this computer to make the environment with. Install Python 3 from python.org, then try again.');
  fs.rmSync(path.join(dir, '.venv'), { recursive: true, force: true });
  await run(base.exe, [...base.args, '-m', 'venv', path.join(dir, '.venv')], dir, log, 300000);
  const vpy = venvPython(dir);
  if (s.req) await run(vpy, ['-m', 'pip', 'install', '-q', '-r', path.join(dir, 'requirements.txt')], dir, log);
  else { const deps = pyprojectDeps(dir); if (deps.length) await run(vpy, ['-m', 'pip', 'install', '-q', ...deps], dir, log); }
  return { how: s.req ? 'pip, requirements.txt' : 'pip, pyproject.toml' };
}

// The packages an environment that is there already lacks, put into it: nothing in it is removed. files: the requirements
// files to install from; without them, what the folder beside the environment pins (as setUp does). uv works without pip.
async function complete(py, { files = [], uv = platform.onPath('uv'), log = () => {} } = {}) {
  const dir = path.dirname(path.dirname(path.dirname(py))); const s = sourcesIn(dir);
  const what = files.length ? files.flatMap(f => ['-r', f]) : s.req ? ['-r', path.join(dir, 'requirements.txt')] : null;
  if (!what && s.lock && s.pyproject && uv && platform.samePath(venvPython(dir), py)) { await run(uv, ['sync', '--frozen', '--no-dev', '--inexact'], dir, log); return { how: 'uv sync' }; }
  const list = what || (s.pyproject ? pyprojectDeps(dir) : []);
  if (!list.length) throw new Error(`There is no requirements.txt or pyproject.toml in ${dir} to say which Python packages it needs.`);
  if (uv) await run(uv, ['pip', 'install', '--python', py, ...list], dir, log); else await run(py, ['-m', 'pip', 'install', ...list], dir, log);
  return { how: files.length || s.req ? 'requirements.txt' : 'pyproject.toml' };
}

module.exports = { macSteps, complete, setUp, venvRootOf, venvPython, canSetUp, pyprojectDeps };
