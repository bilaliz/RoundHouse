'use strict';
// One-click updates for engines RoundHouse cannot download itself: every "update" in sources.js must turn into a plan
// the install-steps runner can run, with every value filled in, and the "copy" step must do what it says.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const SOURCES = require('../../lib/features/updates/sources');
const platform = require('../../lib/platform');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-upd-steps-'));
const fail = (msg, status) => Object.assign(new Error(msg), { status });
const release = { tag_name: 'v9.9.9', assets: [
  { name: 'OllamaSetup.exe', size: 2e9, browser_download_url: 'https://example.invalid/OllamaSetup.exe' },
  { name: 'GhostSetup-9.9.9.exe', size: 2e7, browser_download_url: 'https://example.invalid/GhostSetup-9.9.9.exe' },
  { name: 'sd-master-9999999-bin-win-cuda12-x64.zip', size: 4e8, browser_download_url: 'https://example.invalid/sd.zip' }, { name: 'cudart-sd-bin-win-cu12-x64.zip', size: 5e8, browser_download_url: 'https://example.invalid/cudart.zip' },
  { name: 'colibri-v9.9.9-windows-x86_64.zip', size: 2e7, browser_download_url: 'https://example.invalid/colibri-v9.9.9-windows-x86_64.zip' },
  { name: 'colibri-v9.9.9-windows-x86_64-cuda.zip', size: 9e7, browser_download_url: 'https://example.invalid/colibri-v9.9.9-windows-x86_64-cuda.zip' }] };
// distro stands in for WSL's list of Linux distributions, so the plans are the same on any computer
const recipes = distro => require('../../lib/features/updates/recipes')({
  ctx: { gpus: async () => [{ name: 'test' }], hardware: async () => ({ gpus: [{ vendor: 'nvidia', name: 'test', compute: '8.9' }] }), config: { roots: [] }, engines: {}, manifestOf: () => null }, platform: { ...platform, WIN: true }, fail,
  gh: async () => release, download: async () => '', expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => path.join(tmp, 'runtime'), switchTo: () => {}, distro });
const R = recipes(async () => 'Ubuntu');

test('every engine with update steps gets a plan with every value filled in', async () => {
  const withUpdate = Object.entries(SOURCES).filter(([, s]) => s.update);
  assert.ok(withUpdate.length >= 6, 'vLLM (Windows and WSL), mistral.rs, Ghost and Ollama at least');
  for (const [id, s] of withUpdate) {
    assert.ok(!['llama', 'basalt', 'single', 'zip'].includes(s.how), `${id} is downloaded by RoundHouse already`);
    const p = await R.plan({ id, name: id }, 'install', { list: s.update.steps, verb: 'update', exe: s.update.exe || null,
      vars: { version: '9.9.9', tag: 'v9.9.9', asset: 'https://example.invalid/x.whl', current: 'C:/old/x.exe', env: '~/venvs/vllm' } });
    assert.strictEqual(p.verb, 'update');
    for (const st of p.steps) {
      for (const t of [st.say, st.cmd, st.env || '', st.from || '', st.to || '', ...(st.pkgs || [])]) assert.ok(!/\{(version|tag|asset|current|env|runtime|dir)\}/.test(t), `${id}: unfilled value in "${t}"`);
    }
    if (s.update.exe) assert.ok(/9\.9\.9/.test(p.exe), `${id}: the new copy goes in its own folder (${p.exe})`);
    else assert.strictEqual(p.exe, null, `${id}: updated in place`);
  }
});

test('a WSL engine cannot be planned when WSL has no Linux distribution', async () => {
  await assert.rejects(recipes(async () => null).plan({ id: 'vllm-wsl', name: 'vllm-wsl' }, 'install', { list: SOURCES['vllm-wsl'].update.steps, verb: 'update' }), /has no Linux distribution here/);
});

test('the vLLM for Windows update picks the Windows wheel and the CUDA build of PyTorch', async () => {
  const u = SOURCES['vllm-windows'].update; const re = new RegExp(u.asset, 'i');
  assert.ok(re.test('vllm-0.35.0-cp312-cp312-win_amd64.whl'));
  assert.ok(!re.test('vllm-0.35.0+spark.cu134-cp314-cp314-win_arm64.whl'));
  const p = await R.plan({ id: 'vllm-windows', name: 'vLLM' }, 'install', { list: u.steps, verb: 'update', exe: u.exe, vars: { version: '0.35.0', asset: 'https://example.invalid/vllm.whl' } });
  const py = p.steps.find(x => x.kind === 'python');
  assert.deepStrictEqual(py.pkgs, ['vllm[audio] @ https://example.invalid/vllm.whl']);
  assert.ok(py.extra.includes('https://download.pytorch.org/whl/cu130'));
  assert.ok(py.env.endsWith(path.join('vllm-windows', '0.35.0', 'venv')));
  assert.ok(p.exe.startsWith(py.env), 'the program is in the new environment');
});

test('the copy step copies matching files and leaves files that are there', async () => {
  const from = path.join(tmp, 'from'), to = path.join(tmp, 'to'); fs.mkdirSync(from); fs.mkdirSync(to);
  fs.writeFileSync(path.join(from, 'a.dll'), 'new'); fs.writeFileSync(path.join(from, 'b.dll'), 'new'); fs.writeFileSync(path.join(from, 'c.txt'), 'new');
  fs.writeFileSync(path.join(to, 'b.dll'), 'kept');
  const p = await R.plan({ id: 'x', name: 'x' }, 'install', { list: [{ copy: { from, to, match: '\\.dll$' } }], verb: 'update' });
  const j = { abort: new AbortController() };
  assert.deepStrictEqual(await R.runSteps(j, p), []);
  assert.strictEqual(fs.readFileSync(path.join(to, 'a.dll'), 'utf8'), 'new');
  assert.strictEqual(fs.readFileSync(path.join(to, 'b.dll'), 'utf8'), 'kept');
  assert.ok(!fs.existsSync(path.join(to, 'c.txt')));
  const soft = await R.plan({ id: 'x', name: 'x' }, 'install', { list: [{ copy: { from: path.join(tmp, 'nope'), to }, soft: true }], verb: 'update' });
  const warn = await R.runSteps({ abort: new AbortController() }, soft);
  assert.strictEqual(warn.length, 1, 'a soft step that fails leaves a warning');
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
