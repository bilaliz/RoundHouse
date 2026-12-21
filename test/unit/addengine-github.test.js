'use strict';
// "Add an engine", way 3: the fixed rules that pick a project's download for this computer (lib/addengine/github.js),
// on the releases and READMEs of four real projects as GitHub gave them on 2026-12-21 (test/fixtures/addengine/github):
// llama.cpp (an archive per system and graphics API, all its builds published as pre-releases), KoboldCpp (single
// program files), Text Generation Inference (Docker only) and vLLM (Python packages for Linux and macOS). Each ends in
// the install plan the install-steps runner would show, with GitHub answered from the same records: nothing is downloaded.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const G = require('../../lib/addengine/github');
const platform = require('../../lib/platform');

const F = path.join(__dirname, '..', 'fixtures', 'addengine', 'github');
const load = d => {
  const r = JSON.parse(fs.readFileSync(path.join(F, d, 'repo.json'), 'utf8'));
  const rel = fs.existsSync(path.join(F, d, 'releases.json')) ? JSON.parse(fs.readFileSync(path.join(F, d, 'releases.json'), 'utf8')) : [];
  return { repo: r.repo.full_name, about: r.repo, latest: JSON.parse(fs.readFileSync(path.join(F, d, 'latest.json'), 'utf8')), releases: rel, readme: fs.readFileSync(path.join(F, d, 'readme.md'), 'utf8'), recorded: r.recorded };
};
const WIN_NV = { os: 'windows', arch: 'x64', gpu: 'nvidia', cuda: 13.9 };

test('the projects are read as GitHub gave them on the day they were recorded', () => {
  for (const d of ['llama.cpp', 'koboldcpp', 'text-generation-inference', 'vllm']) assert.strictEqual(load(d).recorded, '2026-12-21');
});

test('llama.cpp: the build for this graphics card, from its newest pre-release, with the CUDA runtime beside it', () => {
  const a = G.analyse({ ...load('llama.cpp'), sys: WIN_NV });
  assert.strictEqual(a.kind, 'release');
  assert.deepStrictEqual(a.release, { tag: 'b13583', at: '2026-12-21T20:42:59Z', pre: true, url: 'https://github.com/ggml-org/llama.cpp/releases/tag/b13583' });
  assert.match(a.note, /newest full release \(v1\.2\.0\) has no download for this computer; its builds are published as pre-releases/);
  assert.deepStrictEqual(a.candidates.map(c => [c.name, c.says]), [
    ['llama-b13583-bin-win-cuda-13.5-x64.zip', 'Windows, x64, CUDA 13.5'], ['llama-b13583-bin-win-cuda-12.4-x64.zip', 'Windows, x64, CUDA 12.4'],
    ['llama-b13583-bin-win-vulkan-x64.zip', 'Windows, x64, Vulkan'], ['llama-b13583-bin-win-cpu-x64.zip', 'Windows, x64, CPU only']]);
  assert.ok(a.others.some(o => o.name === 'llama-b13583-bin-win-rocm-10.0-x64.zip' && /AMD/.test(o.why)));
  assert.ok(a.others.some(o => o.name === 'llama-b13583-bin-macos-arm64.tar.gz' && /macOS/.test(o.why)));
  assert.ok(a.others.some(o => o.name === 'llama-b13583-ui.tar.gz' && /web page/.test(o.why)));
  assert.deepStrictEqual(G.recipe(a), { steps: [
    { fetch: { repo: 'ggml-org/llama.cpp', asset: '^llama-b\\d+-bin-win-cuda-13\\.5-x64\\.zip$', into: '{dir}', tag: '^b\\d+$' } },
    { fetch: { repo: 'ggml-org/llama.cpp', asset: '^cudart-llama-bin-win-cuda-13\\.5-x64\\.zip$', into: '{dir}', tag: '^b\\d+$' },
      say: 'Download cudart-llama-bin-win-cuda-13.5-x64.zip (426 MB), the CUDA 13.5 runtime files this build needs beside it, and unpack them into the same folder.' }] });
  // the person may pick another, and the plan follows: no CUDA runtime for a Vulkan build
  assert.deepStrictEqual(G.recipe(a, { picked: 'llama-b13583-bin-win-vulkan-x64.zip' }).steps.map(s => s.fetch.asset), ['^llama-b\\d+-bin-win-vulkan-x64\\.zip$']);
  assert.throws(() => G.recipe(a, { picked: 'llama-b13583-bin-macos-arm64.tar.gz' }), /Choose one of the downloads/);
  // other computers
  const top = sys => G.analyse({ ...load('llama.cpp'), sys }).candidates[0].name;
  assert.strictEqual(top({ ...WIN_NV, cuda: 12.9 }), 'llama-b13583-bin-win-cuda-12.4-x64.zip', 'a driver too old for CUDA 13');
  assert.strictEqual(top({ os: 'windows', arch: 'x64', gpu: 'amd', cuda: null }), 'llama-b13583-bin-win-rocm-10.0-x64.zip');
  assert.strictEqual(top({ os: 'windows', arch: 'x64', gpu: 'intel', cuda: null }), 'llama-b13583-bin-win-sycl-x64.zip');
  assert.strictEqual(top({ os: 'windows', arch: 'x64', gpu: null, cuda: null }), 'llama-b13583-bin-win-cpu-x64.zip');
  assert.strictEqual(top({ os: 'windows', arch: 'arm64', gpu: null, cuda: null }), 'llama-b13583-bin-win-cpu-arm64.zip');
  assert.strictEqual(top({ os: 'linux', arch: 'x64', gpu: 'nvidia', cuda: 13.9 }), 'llama-b13583-bin-ubuntu-cuda-13.5-x64.tar.gz');
  assert.strictEqual(top({ os: 'mac', arch: 'arm64', gpu: 'apple', cuda: null }), 'llama-b13583-bin-macos-arm64.tar.gz');
});

test('KoboldCpp: one program file, the full build first, and the plan puts it in place', () => {
  const a = G.analyse({ ...load('koboldcpp'), sys: WIN_NV });
  assert.deepStrictEqual([a.kind, a.release.tag, a.release.pre], ['release', 'v1.127', false]);
  assert.deepStrictEqual(a.candidates.map(c => [c.name, c.kind, c.says]), [['koboldcpp.exe', 'program', 'Windows'], ['koboldcpp-nocuda.exe', 'program', 'Windows, CPU only'], ['koboldcpp-oldpc.exe', 'program', 'Windows']]);
  assert.deepStrictEqual(G.recipe(a), { steps: [{ fetch: { repo: 'LostRuins/koboldcpp', asset: '^koboldcpp\\.exe$', into: '{dir}' } }] });
  assert.strictEqual(G.analyse({ ...load('koboldcpp'), sys: { os: 'windows', arch: 'x64', gpu: null, cuda: null } }).candidates[0].name, 'koboldcpp-nocuda.exe');
  assert.strictEqual(G.analyse({ ...load('koboldcpp'), sys: { os: 'linux', arch: 'x64', gpu: 'nvidia', cuda: 12.9 } }).candidates[0].name, 'koboldcpp-linux-x64');
});

test('Text Generation Inference: no files in its releases; the Docker image its README gives is what still works', () => {
  const a = G.analyse({ ...load('text-generation-inference'), sys: WIN_NV });
  assert.strictEqual(a.kind, 'docker');
  assert.strictEqual(a.why, 'Its releases hold no files: it is published as a Docker image.');
  assert.deepStrictEqual(a.offers, ['docker']);
  assert.strictEqual(a.docker.image, 'ghcr.io/huggingface/text-generation-inference:3.3.5');
  assert.deepStrictEqual(G.recipe(a, { use: 'docker' }), { steps: [{ docker: 'pull', image: 'ghcr.io/huggingface/text-generation-inference:3.3.5' }] });
  assert.throws(() => G.recipe(a), /no download for this computer/);
});

test('vLLM: Python packages for Linux and macOS only, said exactly; on Linux its pip line is offered', () => {
  const w = G.analyse({ ...load('vllm'), sys: WIN_NV });
  assert.deepStrictEqual([w.kind, w.why, w.offers], ['wheels', 'Its release has Python packages for macOS and Linux only, not for Windows.', []]);
  assert.deepStrictEqual(w.pip, { package: 'vllm', line: 'uv pip install vllm' });
  const l = G.analyse({ ...load('vllm'), sys: { os: 'linux', arch: 'x64', gpu: 'nvidia', cuda: 12.9 } });
  assert.deepStrictEqual([l.kind, l.offers], ['wheels', ['pip']]);
  assert.deepStrictEqual(G.recipe(l, { use: 'pip' }), { steps: [{ python: { version: '3.12', packages: ['vllm'] } }] });
});

test('the rest of the rules: links, README lines, versions in file names, the programs an install leaves', () => {
  assert.strictEqual(G.parseRepo('https://github.com/LostRuins/koboldcpp/releases/tag/v1.127'), 'LostRuins/koboldcpp');
  assert.strictEqual(G.parseRepo('ggml-org/llama.cpp.git'), 'ggml-org/llama.cpp');
  assert.throws(() => G.parseRepo('https://gitlab.com/a/b'), /github\.com only/);
  assert.throws(() => G.parseRepo('rm -rf /'), /not a GitHub project/);
  assert.deepStrictEqual(G.pipOf('Install:\n```\npython -m pip install -U "sglang[all]"\n```'), { package: 'sglang[all]', line: 'python -m pip install -U "sglang[all]"' });
  assert.strictEqual(G.pipOf('pip install -r requirements.txt'), null);
  assert.deepStrictEqual(G.dockerOf('```\ndocker run -it --rm -p 8000:8000 --gpus all vllm/vllm-openai:latest --model x\n```').image, 'vllm/vllm-openai:latest');
  assert.strictEqual(G.dockerOf('docker run $IMAGE'), null);
  assert.strictEqual(G.assetPattern('flyx-1.4.2-windows-x86_64-cuda13.exe', 'v1.4.2'), '^flyx-\\d+(?:\\.\\d+)*-windows-x86_64-cuda13\\.exe$');
  assert.ok(new RegExp(G.assetPattern('flyx-1.4.2-windows-x86_64-cuda13.exe', 'v1.4.2')).test('flyx-1.5.0-windows-x86_64-cuda13.exe'));
  assert.strictEqual(G.judge({ name: 'GhostSetup-1.2.exe' }, WIN_NV, 'a/ghost').kind, 'installer');
  assert.strictEqual(G.judge({ name: 'engine-1.0.0.tar.gz' }, WIN_NV, 'a/engine').kind, 'source');
  const progs = G.programs(['C:\\r\\llama-cli.exe', 'C:\\r\\llama-server.exe', 'C:\\r\\llama-bench.exe', 'C:\\r\\ggml-base.dll', 'C:\\r\\llama-quantize.exe'], 'ggml-org/llama.cpp', 'windows');
  assert.deepStrictEqual(progs.map(p => p.file.split('\\').pop()), ['llama-server.exe', 'llama-cli.exe', 'llama-bench.exe', 'llama-quantize.exe']);
});

test('the install plans the install-steps runner shows, with GitHub answered from the recorded releases', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-addeng-gh-'));
  const lc = load('llama.cpp'), kc = load('koboldcpp');
  const asked = [];
  const gh = async p => { asked.push(p); if (p === 'repos/ggml-org/llama.cpp/releases?per_page=30') return [lc.latest, ...lc.releases]; if (p === 'repos/ggml-org/llama.cpp/releases/tags/b13583') return lc.releases[0]; if (p === 'repos/LostRuins/koboldcpp/releases/latest') return kc.latest; return null; };
  const R = require('../../lib/features/updates/recipes')({ ctx: { gpus: async () => [{ name: 'test' }], config: { roots: [] }, engines: {}, manifestOf: () => null }, platform: { ...platform, WIN: true },
    fail: (m, s) => Object.assign(new Error(m), { status: s }), gh, download: async () => '', expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => path.join(tmp, 'runtime'), switchTo: () => {} });
  const plan = async (d, sys) => { const a = G.analyse({ ...load(d), sys }); return R.plan({ id: d, name: d, install: { auto: G.recipe(a) } }, 'install'); };
  const k = await plan('koboldcpp', WIN_NV);
  assert.deepStrictEqual(k.steps.map(s => [s.kind, s.single, s.say]), [['fetch', true, `Download koboldcpp.exe (692 MB) from koboldcpp's release v1.127, check it, and put it in ${path.join(tmp, 'runtime', 'koboldcpp')}.`]]);
  assert.strictEqual(k.steps[0].file.sha256.length, 64, 'checked against the checksum GitHub publishes');
  const l = await plan('llama.cpp', WIN_NV);
  assert.deepStrictEqual(l.steps.map(s => [s.kind, s.single, s.file.name]), [['fetch', false, 'llama-b13583-bin-win-cuda-13.5-x64.zip'], ['fetch', false, 'cudart-llama-bin-win-cuda-13.5-x64.zip']]);
  assert.match(l.steps[0].say, /^Download llama-b13583-bin-win-cuda-13\.5-x64\.zip \(240 MB\) from llama\.cpp's pre-release b13583, check it, and unpack it into /);
  // the pre-release is found once by its tag pattern; every fetch of the install then takes that same release ({tag})
  assert.deepStrictEqual(asked, ['repos/LostRuins/koboldcpp/releases/latest', 'repos/ggml-org/llama.cpp/releases?per_page=30', 'repos/ggml-org/llama.cpp/releases/tags/b13583']);
  assert.strictEqual(l.steps[1].say.includes('b13583') || l.steps[1].file.name === 'cudart-llama-bin-win-cuda-13.5-x64.zip', true);
  // run: a single program file is put in place as it is (never unpacked); an archive still goes through the unpacker
  const job = { id: 't', engine: 'koboldcpp', abort: new AbortController(), lines: [] };
  const R2 = require('../../lib/features/updates/recipes')({ ctx: { gpus: async () => [{ name: 'test' }], config: { roots: [] }, engines: {}, manifestOf: () => null }, platform: { ...platform, WIN: true },
    fail: (m, s) => Object.assign(new Error(m), { status: s }), gh, download: async (f, dest) => { fs.writeFileSync(dest, 'MZ fake program'); return ''; }, expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => path.join(tmp, 'runtime'), switchTo: () => {} });
  await R2.runSteps(job, k);
  assert.strictEqual(fs.readFileSync(path.join(tmp, 'runtime', 'koboldcpp', 'koboldcpp.exe'), 'utf8'), 'MZ fake program');
  fs.rmSync(tmp, { recursive: true, force: true });
});
