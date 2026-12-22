'use strict';
// The one-click installs added for the one-click rule (spec section 1): the plan each one shows before anything runs, its
// steps in order with their exact commands, on a computer with and without an NVIDIA card; and the files picked from
// real releases (test/fixtures/releases, copied from GitHub's API with the day they were read). Nothing is downloaded.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const platform = require('../../lib/platform');
const OC = require('../../lib/oneclick');
const SOURCES = require('../../lib/features/updates/sources');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-oneclick-plans-'));
const runtime = path.join(tmp, 'runtime');
const fakeDocker = path.join(tmp, 'docker'); fs.writeFileSync(fakeDocker, '');
const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'releases', name), 'utf8'));
const plugin = (id, sys = 'windows') => OC.forSystem(JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', `${id}.json`), 'utf8')), sys);
// GitHub's answers, from the fixtures (the only lookups a plan here makes)
const RELEASES = { 'repos/leejet/stable-diffusion.cpp/releases/latest': fixture('stable-diffusion.cpp-master-1281.json'),
  'repos/affifuddin-hazam/ghost-infer/releases/latest': fixture('ghost-infer-v0.6.0.json') };
// a recipes runner for a computer with (nvidia) or without an NVIDIA card, on Windows or on Linux; WSL has Ubuntu
const recipes = ({ nvidia, win = true }) => require('../../lib/features/updates/recipes')({
  ctx: { gpus: async () => (nvidia ? [{ name: 'NVIDIA GeForce RTX 5090' }] : []), config: { roots: [] }, engines: { resolveExe: () => fakeDocker }, manifestOf: () => null },
  platform: { ...platform, WIN: win, OS: win ? 'windows' : 'linux' }, fail: (msg, status) => Object.assign(new Error(msg), { status }),
  gh: async p => { const r = RELEASES[p]; if (!r) throw new Error(`no GitHub lookup expected: ${p}`); return r; }, download: async () => '', expected: async () => null, end: () => {},
  DIR: tmp, runtimeDir: () => runtime, switchTo: () => {}, distro: async () => 'Ubuntu',
  // a computer that has FFmpeg: the steps that bring it are test/unit/media-ffmpeg.test.js's
  linux: { onPath: n => (/^ff(mpeg|probe)$/.test(n) ? path.join(tmp, n) : platform.onPath(n)) } });
// the steps as the person reads them: [kind, say, cmd]. The "install uv" step appears only where uv is not on this
// computer yet, so it is taken out here (and checked to be that step).
async function stepsOf(id, o) {
  const p = await recipes(o).plan(plugin(id, o.win === false ? 'linux' : 'windows'));
  const uv = p.steps.filter(s => s.kind === 'script' && s.url === 'https://astral.sh/uv/install.ps1');
  assert.ok(uv.length <= 1);
  return { plan: p, steps: p.steps.filter(s => !uv.includes(s)).map(s => [s.kind, s.say, s.cmd]) };
}
const both = async (id, check) => { for (const nvidia of [true, false]) await check(await stepsOf(id, { nvidia }), nvidia); };

test('whisper.cpp: RoundHouse downloads the CUDA build with an NVIDIA card and the OpenBLAS CPU build without, from the b-numbered builds', () => {
  const rel = fixture('whisper.cpp-b5907.json'); const src = SOURCES['whisper-cpp'];
  assert.strictEqual(rel.read, '2026-12-21');
  const pick = nvidia => src.asset(rel.assets.map(a => ({ name: a.name, size: a.size })), { nvidia, driver: nvidia ? 590 : 0 }).map(a => [a.name, a.size]);
  assert.deepStrictEqual(pick(true), [['whisper-bin-win-cuda-12.4.0-x64.zip', 735571214]]);
  assert.deepStrictEqual(pick(false), [['whisper-blas-bin-x64.zip', 21955392]]);
  assert.ok(src.tag.test('b5907') && !src.tag.test('v1.9.6'), 'the v-releases have no files; the b-numbered ones do');
  assert.strictEqual(src.how, 'zip'); assert.strictEqual(src.exe, 'whisper-server.exe');
  assert.deepStrictEqual(OC.statusAll(JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', 'whisper-cpp.json'), 'utf8'))).windows, { how: 'download' });
});

test("Strata: its own installer from its newest release, the same with or without NVIDIA", async () => {
  assert.ok(fixture('strata-v0.2.37.json').assets.some(a => a.name === 'install.ps1'), 'the release publishes install.ps1');
  await both('strata', ({ steps, plan }) => {
    assert.deepStrictEqual(steps.map(s => [s[0], s[2]]), [['script', 'irm https://github.com/Niko1221/Strata/releases/latest/download/install.ps1 | iex']]);
    assert.match(steps[0][1], /asks nothing.*64 MB/);
    assert.strictEqual(plan.exe, null, "the plug-in's own search finds %LOCALAPPDATA%\\Strata\\terminal\\current\\python\\python.exe");
  });
});

test('Ollama: its own installer script, which runs OllamaSetup.exe without questions', async () => {
  const setup = fixture('ollama-v0.40.25.json').assets.find(a => a.name === 'OllamaSetup.exe');
  assert.strictEqual(Math.round(setup.size / 1e8) / 10, 2.1, 'about 2.1 GB');
  await both('ollama', ({ steps, plan }) => {
    assert.deepStrictEqual(steps.map(s => [s[0], s[2]]), [['script', 'irm https://ollama.com/install.ps1 | iex']]);
    assert.strictEqual(plan.size, 'about 2.1 GB');
  });
});

test("LM Studio: its own installer for the headless version, which puts lms where the plug-in looks", async () => {
  await both('lm-studio', ({ steps }) => {
    assert.deepStrictEqual(steps.map(s => [s[0], s[2]]), [['script', 'irm https://lmstudio.ai/install.ps1 | iex']]);
    assert.match(steps[0][1], /%USERPROFILE%\\\.lmstudio\\bin/);
  });
  assert.ok(plugin('lm-studio').executable.candidates.includes('%USERPROFILE%/.lmstudio/bin/lms.exe'));
});

test('vLLM for Windows: the 0.35.0 wheel from its release, in its own environment, then the CUDA DLL fix', async () => {
  const wheel = fixture('vllm-windows-v0.35.0.json').assets.find(a => a.name === 'vllm-0.35.0-cp312-cp312-win_amd64.whl');
  const env = path.join(runtime, 'vllm-windows', '0.35.0', 'venv');
  await both('vllm-windows', ({ steps, plan }) => {
    assert.deepStrictEqual(steps.map(s => [s[0], s[2]]), [
      ['python', `uv venv --python 3.12 ${env} && uv pip install --python ${env}\\Scripts\\python.exe "vllm[audio] @ ${wheel.browser_download_url}" --extra-index-url https://download.pytorch.org/whl/cu130 --index-strategy unsafe-best-match`],
      ['copy', `copy ${path.join(env, 'Lib', 'site-packages', 'nvidia', 'cu13', 'bin', 'x86_64')}\\* ${path.join(env, 'Lib', 'site-packages', 'nvidia', 'cu13', 'bin')}`]]);
    assert.strictEqual(plan.exe, path.join(env, 'Scripts', 'vllm.exe'));
    assert.ok(plan.steps.find(s => s.kind === 'copy').soft, 'a later build that needs no fix does not fail the install');
  });
  assert.ok(new RegExp(SOURCES['vllm-windows'].update.asset).test(wheel.name), 'the same file its updates pick');
});

test('vLLM in WSL: a C compiler as root, then vLLM in ~/venvs/vllm, where its check looks', async () => {
  await both('vllm-wsl', ({ steps }) => {
    assert.deepStrictEqual(steps.map(s => [s[0], s[2]]), [
      ['wsl', 'apt-get update -qq && apt-get install -y -qq build-essential'],
      ['wsl-python', 'uv venv --python 3.12 ~/venvs/vllm && uv pip install --python ~/venvs/vllm/bin/python vllm[audio] --torch-backend=auto']]);
  });
  assert.match(plugin('vllm-wsl').detect.command[4], /~\/venvs\/\*\/bin\/vllm/);
});

test('MLC LLM in WSL: compiler and git-lfs as root, then the nightly CUDA 12.8 packages from mlc.ai/wheels', async () => {
  await both('mlc-llm-wsl', ({ steps }) => {
    assert.deepStrictEqual(steps.map(s => [s[0], s[2]]), [
      ['wsl', 'apt-get update -qq && apt-get install -y -qq build-essential git-lfs'],
      ['wsl-python', 'uv venv --python 3.13 ~/venvs/mlc-llm && uv pip install --python ~/venvs/mlc-llm/bin/python mlc-llm-nightly-cu128 mlc-ai-nightly-cu128 --prerelease=allow --find-links https://mlc.ai/wheels']]);
  });
  assert.match(plugin('mlc-llm-wsl').detect.command[4], /~\/venvs\/\*\/bin\/mlc_llm/);
});

test('stable-diffusion.cpp: the CUDA 12 build and CUDA DLLs with an NVIDIA card, the Vulkan build without, unpacked into one folder', async () => {
  const dir = path.join(runtime, 'sd-cpp', 'master-1281-b76a6c3');       // a copy for each release, so a newer one can be offered
  const n = await recipes({ nvidia: true }).plan(plugin('sd-cpp'));
  assert.deepStrictEqual(n.steps.map(s => [s.kind, s.cmd, s.file.size, !!s.file.sha256]), [
    ['fetch', `sd-master-b76a6c3-bin-win-cuda12-x64.zip -> ${dir}`, 450311482, true],
    ['fetch', `cudart-sd-bin-win-cu12-x64.zip -> ${dir}`, 563452046, true]]);
  const c = await recipes({ nvidia: false }).plan(plugin('sd-cpp'));
  assert.deepStrictEqual(c.steps.map(s => [s.kind, s.cmd, s.file.size]), [['fetch', `sd-master-b76a6c3-bin-win-vulkan-x64.zip -> ${dir}`, 32809323]]);
  for (const p of [n, c]) assert.strictEqual(p.exe, path.join(dir, 'sd-server.exe'), 'the zips hold their files at the top (7z a of build\\bin\\Release\\*)');
  assert.match(n.steps[0].say, /about 450 MB/); assert.match(n.steps[1].say, /about 560 MB/); assert.match(c.steps[0].say, /about 33 MB/);
});

test('Ghost: its Inno Setup program runs without questions (/VERYSILENT), with no window to finish', async () => {
  await both('ghost-infer', ({ plan }) => {
    assert.deepStrictEqual(plan.steps.map(s => [s.kind, s.cmd, s.file.size, s.args]), [['setup', 'GhostSetup-0.6.0.exe', 20005369, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART']]]);
    assert.match(plan.steps[0].say, /without questions/); assert.doesNotMatch(plan.steps[0].say, /finish it there/);
  });
});

test('a setup program in an install is run without questions, and a window that asks something says so before the install starts', () => {
  for (const f of fs.readdirSync(path.join(__dirname, '..', '..', 'engines')).filter(x => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', f), 'utf8'));
    for (const sys of OC.systemsOf(m)) {
      const a = (OC.forSystem(m, sys).install || {}).auto; if (!a) continue;
      for (const s of [...a.steps, ...(a.models || [])]) {
        if (s.setup && !s.setup.asset.includes('.msi')) assert.ok((s.setup.args || []).some(x => /^\/(VERY)?SILENT$|^\/S$|^\/quiet$/i.test(x)), `${m.id}: its setup program must run without questions, or the plug-in needs a reason instead`);
        if (s.window) assert.ok(typeof s.ask === 'string' && s.ask.trim(), `${m.id}: a window that asks something says so before the install starts ("ask")`);
      }
    }
  }
});

test('Docker engines on Linux: the same image as on Windows, after checking that Docker answers', async () => {
  const ids = ['frink', 'infinity', 'kindi', 'lightllm', 'lmdeploy', 'lucebox', 'max', 'nim', 'qengine', 'sglang', 'sglang-diffusion', 'sie', 'tei', 'trtllm', 'vllm', 'vllm-omni'].map(x => `${x}-docker`);
  for (const id of ids) {
    const win = plugin(id, 'windows'), lin = plugin(id, 'linux');
    const p = await recipes({ nvidia: true, win: false }).plan(lin);
    assert.deepStrictEqual(p.steps.map(s => [s.kind, s.cmd]), [['docker-up', 'docker info'], ...win.install.auto.steps.map(s => ['docker-pull', `docker pull ${s.image}`])], id);
    assert.strictEqual(p.steps[0].say, 'Check that Docker is running and that you may use it.');
    assert.ok(lin.detect.command.includes(win.install.auto.steps[0].image), `${id}: its check looks for the image it pulls`);
  }
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
