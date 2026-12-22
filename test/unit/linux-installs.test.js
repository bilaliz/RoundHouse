'use strict';
// One-click installs on Linux, as plans: what each shipped plug-in would do there, which file of a real release it takes
// (names and sizes read on 2026-12-21, test/fixtures/releases/linux.json), how root is reached, and what is said when
// this computer cannot use it. The computer is described by the test, so this runs on Windows too. Nothing is downloaded.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const platform = require('../../lib/platform');
const OC = require('../../lib/oneclick');
const LX = require('../../lib/linux');
const SOURCES = require('../../lib/features/updates/sources');
const { sourcesFor } = require('../../lib/features/updates').pure;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-linux-')); const runtime = path.join(tmp, 'runtime');
const ENGINES = path.join(__dirname, '..', '..', 'engines');
const raw = fs.readdirSync(ENGINES).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(ENGINES, f), 'utf8')));
const onLinux = raw.filter(r => OC.systemsOf(r).includes('linux'));
const plugin = id => ({ ...OC.forSystem(raw.find(r => r.id === id), 'linux'), id });
const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'releases', 'linux.json'), 'utf8')).releases;
const COLIBRI = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'releases', 'colibri.json'), 'utf8')).releases[0];
const withUrls = (repo, r) => ({ ...r, html_url: `https://github.com/${repo}/releases/tag/${r.tag_name}`, assets: r.assets.map(a => ({ ...a, browser_download_url: `https://github.com/${repo}/releases/download/${r.tag_name}/${a.name}` })) });
const RTX5090 = { vendor: 'nvidia', name: 'NVIDIA GeForce RTX 5090', compute: '12.0', driver: '590.48.01' };
const fail = (msg, status) => Object.assign(new Error(msg), { status });

// a computer, as lib/linux.js and lib/hardware.js would describe it
const pc = (o = {}) => ({ arch: 'x64', glibc: '2.39', distro: { id: 'ubuntu', like: 'debian', version: '24.04', name: 'Ubuntu 24.04' }, who: { uid: 1000, pkexec: true, display: true, session: 'wayland' }, has: () => true, managers: ['apt-get'], uv: true, card: RTX5090, ...o });
const linuxOf = c => ({ arch: c.arch, glibc: c.glibc, distro: async () => c.distro, who: async () => c.who, has: async n => c.has(n), onPath: n => (c.managers.includes(n) ? `/usr/bin/${n}` : null), uv: async () => (c.uv ? '/home/user/.local/bin/uv' : null), git: async () => '/usr/bin/git', driver: async () => (c.card ? parseInt(c.card.driver, 10) : 0) });
const hw = c => ({ gpus: [...(c.card ? [c.card] : []), ...(c.other || [])] });
const recipes = c => require('../../lib/features/updates/recipes')({
  ctx: { gpus: async () => hw(c).gpus.filter(g => g.vendor === 'nvidia'), hardware: async () => hw(c), config: { roots: [] }, engines: { resolveExe: () => null }, manifestOf: () => null },
  platform: { ...platform, WIN: false, OS: 'linux' }, fail, gh: async p => { if (p === 'repos/Comfy-Org/ComfyUI/releases/latest') return { tag_name: 'v0.49.0', assets: [] }; assert.match(p, /^repos\/JustVugg\/colibri\/releases\/latest$/); return withUrls('JustVugg/colibri', COLIBRI); },
  download: async () => '', expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => runtime, switchTo: () => {}, linux: linuxOf(c) });
const steps = async (id, c = pc()) => (await recipes(c).plan(plugin(id))).steps.map(s => [s.kind, s.cmd]);
// the whole updates feature on such a computer, with GitHub answered from the fixtures
function feature(c, installed = {}) {
  const ctx = { DATA: fs.mkdtempSync(path.join(tmp, 'data-')), ROOT: tmp, platform: { ...platform, WIN: false, OS: 'linux' }, linux: linuxOf(c), config: { engines: {}, roots: [], updates: { runtimeDir: runtime } }, saveConfig() {},
    gpus: async () => hw(c).gpus.filter(g => g.vendor === 'nvidia'), hardware: async () => hw(c), manifestOf: id => (raw.some(r => r.id === id) ? plugin(id) : null),
    engines: { load: () => onLinux.map(r => plugin(r.id)), resolveExe: () => null, version: async () => installed.version || null, run: async () => ({ text: '', stdout: '' }), forgetDetect() {} },
    installed: async m => (installed.id === m.id ? { found: true, exe: installed.exe } : { found: false }), runner: { list: () => [] }, services: { forgetAddress() {} }, features: () => [], lib: () => ({ models: [] }) };
  let last; ctx.send = (res, code, o) => { last = { code, ...o }; };
  const U = require('../../lib/features/updates')(ctx);
  return async (what, body, M = 'POST') => { await U.api({ p: ['updates', what].filter(Boolean), M, body, res: null }); return last; };
}
const realFetch = globalThis.fetch;
test.before(() => {
  globalThis.fetch = async url => {
    const u = String(url); const atom = u.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\.atom$/); const tag = u.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\/tags\/(.+)$/);
    const r = FIX[(atom || tag || [])[1]];
    if (atom) return { ok: true, status: 200, headers: new Map(), text: async () => (r ? `<entry><link href="https://github.com/${atom[1]}/releases/tag/${r.tag_name}"/><title>x</title><updated>2026-12-21T00:00:00Z</updated></entry>` : '') };
    if (tag && r) return { ok: true, status: 200, headers: new Map(), json: async () => withUrls(tag[1], r) };
    return { ok: false, status: 404, headers: new Map() };
  };
});
test.after(() => { globalThis.fetch = realFetch; fs.rmSync(tmp, { recursive: true, force: true }); });

// ---- the rule ----
test('on Linux every shipped plug-in is one click or gives its own exact reason, on x86_64 and on arm64: never a shared sentence', t => {
  for (const arch of ['x64', 'arm64']) {
    const n = {}; const seen = new Map();
    for (const r of onLinux) {
      const s = OC.status(r, 'linux', arch); n[s.how] = (n[s.how] || 0) + 1;
      assert.ok(['download', 'steps', 'reason'].includes(s.how), `${r.id} on Linux ${arch}: ${s.how}`);
      if (!s.reason) continue;
      assert.strictEqual(OC.manualProblem(s.reason), null, `${r.id}: ${s.reason}`);
      assert.ok(!seen.has(s.reason), `${r.id} and ${seen.get(s.reason)} give the same reason`); seen.set(s.reason, r.id);
    }
    t.diagnostic(`Linux ${arch}: ${JSON.stringify(n)}`);
  }
  assert.strictEqual(OC.status({ id: 'mine', install: { needs: 'linux' } }, 'linux').how, 'none', 'no shared sentence on Linux any more: a plug-in without either has none');
  assert.strictEqual(OC.status({ id: 'mine', platforms: ['mac'], install: { needs: 'mac' } }, 'mac').how, 'shared', 'macOS keeps its own');
  assert.match(OC.SHARED, /On macOS it cannot yet/); assert.doesNotMatch(OC.SHARED, /Linux and macOS/);
});

test('a plug-in uses no Windows step on Linux, names only packages RoundHouse knows, and takes its installer from the project itself over https', () => {
  // where each installer script comes from: the project's own site, or its own repository
  const FROM = { strata: 'github.com/Niko1221/Strata/', 'lm-studio': 'lmstudio.ai/', localai: 'localai.io/', magnitude: 'magnitude.dev/', bigmoeonedge: 'github.com/Helldez/BigMoeOnEdge/', seppia: 'raw.githubusercontent.com/sfumato-ai/seppia/', krasis: 'krasis.ai/',
    pegainfer: 'raw.githubusercontent.com/pegainfer-project/pegainfer/', sonar: 'sonar.dphn.ai/', frink: 'raw.githubusercontent.com/antonellof/frink/' };
  const used = new Set();
  for (const r of onLinux) {
    const a = (OC.forSystem(r, 'linux').install || {}).auto; if (!a) continue;
    for (const s of [...a.steps, ...(a.models || [])]) {
      assert.ok(OC.LINUX_KINDS.has(OC.kindOf(s)), `${r.id}: ${OC.kindOf(s)} does not run on Linux`);
      for (const p of s.packages || []) assert.ok(Object.hasOwn(LX.PACKAGES, p), `${r.id}: ${p}`);
      if (s.sh) { assert.ok(FROM[r.id] && s.sh.startsWith(`https://${FROM[r.id]}`), `${r.id}: ${s.sh}`); assert.ok(!('root' in s), `${r.id}: a downloaded script never runs as root`); used.add(r.id); }
      assert.doesNotMatch(JSON.stringify(s), /Scripts[\\/]|\.exe\b|\bsudo\b/, r.id);
    }
    if (a.exe) assert.doesNotMatch(a.exe, /\\|\.exe$/, r.id);
  }
  assert.deepStrictEqual([...used].sort(), Object.keys(FROM).sort());
});

// ---- release downloads ----
test('the file each download takes from a real release: NVIDIA, no NVIDIA, arm64', () => {
  const S = sourcesFor('linux'); const env = (o = {}) => ({ arch: 'x64', nvidia: true, driver: 590, card: RTX5090, distro: { id: 'ubuntu', like: 'debian', version: '24.04' }, glibc: '2.39', ...o });
  const CPU = { nvidia: false, driver: 0, card: null }; const SPARK = { arch: 'arm64', card: { compute: '12.1', driver: '580.95' }, driver: 580 }; const card = (compute, driver) => ({ card: { compute, driver }, driver: parseInt(driver, 10) });
  const pick = (id, o) => { const r = FIX[S[id].repo]; assert.ok(S[id].tag.test(r.tag_name), `${id}: ${r.tag_name} counts as a release`); return S[id].asset(r.assets, env(o)).map(a => `${a.name} ${a.size}`); };
  const T = [
    ['basalt', {}, 'basalt-v0.10.0-linux-x64.tar.gz 102612356'], ['basalt', SPARK, 'basalt-v0.10.0-linux-arm64.tar.gz 100219145'],
    ['koboldcpp', {}, 'koboldcpp-linux-x64 701212320'], ['koboldcpp', CPU, 'koboldcpp-linux-x64-nocuda 109118440'], ['koboldcpp', { current: '/opt/koboldcpp-linux-x64-oldpc' }, 'koboldcpp-linux-x64-oldpc 581968320'],
    ['rustingstrata', {}, 'rustingstrata-linux-x86_64 38749464'], ['llamafile', {}, 'llamafile-0.10.7 367091253'], ['llamafile', { arch: 'arm64' }, 'llamafile-0.10.7 367091253'],
    ['kinetic', {}, 'kinetic-0.1.1-linux-x86_64-cuda.tar.gz 81178531'], ['kinetic', CPU, 'kinetic-0.1.1-linux-x86_64-cpu.tar.gz 6465028'],
    ['tensorsharp', {}, 'tensorsharp-server-2026.12.09-linux-x64-cuda.tar.gz 875590794'], ['tensorsharp', CPU, 'tensorsharp-server-2026.12.09-linux-x64-cpu.tar.gz 104575721'], ['tensorsharp', SPARK, 'tensorsharp-server-2026.12.09-linux-arm64-cuda13-GB10.tar.gz 715675978'],
    ['ignis', {}, 'ignis-v0.12.1-x86_64-unknown-linux-gnu.tar.gz 196770168'], ['ignis', card('8.0', '580.1'), 'ignis-v0.12.1-x86_64-unknown-linux-gnu-archs-80-120a.tar.gz 196568565'], ['ignis', SPARK, 'ignis-v0.12.1-aarch64-unknown-linux-gnu.tar.gz 111171355'],
    ['paddock', {}, 'paddock-0.1.25-x86_64-linux.tar.gz 159163932'], ['paddock', SPARK, 'paddock-0.1.25-aarch64-linux.tar.gz 101373190'],
    ['textgen', {}, 'textgen-portable-4.9-linux-cuda13.1.tar.gz 866446069'], ['textgen', card('8.9', '570.1'), 'textgen-portable-4.9-linux-cuda12.4.tar.gz 936703085'], ['textgen', CPU, 'textgen-portable-4.9-linux-cpu.tar.gz 322350266'],
    ['textgen', { ...CPU, otherGpu: true }, 'textgen-portable-4.9-linux-vulkan.tar.gz 339834953'], ['textgen', SPARK, 'textgen-portable-4.9-linux-arm64-cuda13.1.tar.gz 953892229'],
    ['flyx', {}, 'flyx-0.4.1-linux-x86_64-cuda13.tar.gz 132847898'],
    ['openvino-model-server', {}, 'ovms_ubuntu24.tar.gz 190212581'], ['openvino-model-server', { distro: { id: 'ubuntu', like: 'debian', version: '26.04' } }, 'ovms_ubuntu26.tar.gz 200417499'],
    ['openvino-model-server', { distro: { id: 'fedora', like: '', version: '44' } }, 'ovms_redhat9.tar.gz 124560537'], ['openvino-model-server', { glibc: '2.36', distro: { id: 'debian', like: '', version: '12' } }, 'ovms_redhat9.tar.gz 124560537'],
    ['whisper-cpp', {}, 'whisper-bin-ubuntu-x64.tar.gz 10413708'], ['whisper-cpp', { arch: 'arm64' }, 'whisper-bin-ubuntu-arm64.tar.gz 4623550'],
    ['tensorfold', {}, 'tensorfold-1.4.7-linux-x86_64.tar.gz 162811035'], ['tensorfold', SPARK, 'tensorfold-1.4.7-linux-aarch64.tar.gz 161860724'],
    ['sd-cpp', {}, 'sd-master-b76a6c3-bin-Linux-Ubuntu-24.04-x86_64-vulkan.zip 48713322'], ['sd-cpp', CPU, 'sd-master-b76a6c3-bin-Linux-Ubuntu-24.04-x86_64.zip 35502597'],
    ['mistralrs', {}, 'mistralrs-cuda130-sm120-x86_64-unknown-linux-gnu.tar.gz 825680799'], ['mistralrs', card('8.9', '575.2'), 'mistralrs-cuda128-sm89-x86_64-unknown-linux-gnu.tar.gz 1095777871'], ['mistralrs', CPU, 'mistralrs-cpu-x86_64-unknown-linux-gnu.tar.gz 36346799'],
    ['mistralrs-gguf', SPARK, 'mistralrs-cuda130-sm121-aarch64-unknown-linux-gnu.tar.gz 988417098'], ['mistralrs-gguf', { ...CPU, arch: 'arm64' }, 'mistralrs-cpu-aarch64-unknown-linux-gnu.tar.gz 36234428'],
    ['candle-vllm', {}, 'candle-vllm-0.9.1-linux-x64-sm120.tar.gz 52306485'], ['candle-vllm', card('8.6', '535.1'), 'candle-vllm-0.9.1-linux-x64-sm80.tar.gz 34876811'], ['candle-vllm', SPARK, 'candle-vllm-0.9.1-linux-arm64-sm121.tar.gz 52432411'],
    ['xinfer', {}, 'xinfer-0.14.8-linux-x64-sm120.tar.gz 55986763'], ['xinfer', card('7.5', '535.1'), 'xinfer-0.14.8-linux-x64-sm75.tar.gz 26902213'],
    ['ollama', {}, 'ollama-linux-amd64.tar.zst 1756992961'], ['ollama', { arch: 'arm64' }, 'ollama-linux-arm64.tar.zst 1822796688'],
    ['lemonade', {}, 'lemonade-embeddable-2026.51.5-ubuntu-x64.tar.gz 9718361'], ['lemonade', { arch: 'arm64' }, 'lemonade-embeddable-2026.51.5-ubuntu-arm64.tar.gz 8779366'],
  ];
  for (const [id, o, want] of T) assert.deepStrictEqual(pick(id, o), [want], `${id} ${JSON.stringify(o)}`);
  assert.deepStrictEqual(pick('ollama', { ...CPU, amd: true }), ['ollama-linux-amd64.tar.zst 1756992961', 'ollama-linux-amd64-rocm.tar.zst 1088215264'], 'an AMD card: the ROCm part with it');
  // every download for Linux is in the list above (llama.cpp's are chosen in updates.js, tested below)
  const all = Object.entries(SOURCES).filter(([, s]) => s.linux && OC.DOWNLOADS.has(s.linux.how || s.how)).map(([id]) => id);
  assert.deepStrictEqual(all.filter(id => id !== 'llama-cpp' && !T.some(t => t[0] === id)), []);
  for (const id of all) { assert.ok(!/\.exe$/i.test(S[id].exe || ''), `${id}: ${S[id].exe}`); assert.strictEqual(S[id].here, true); if (sourcesFor('mac')[id]) assert.strictEqual(sourcesFor('mac')[id].here, false, `${id} is not downloaded on a Mac`); }
  assert.strictEqual(sourcesFor('windows').tensorfold, undefined, 'an entry for Linux only does not exist on Windows');
});

const planOf = async (id, c) => { const p = await feature(c)('plan', { engine: id }); assert.strictEqual(p.code, 200, `${id}: ${p.error}`); return p; };
test('the plan of a download on Linux: llama.cpp takes the CUDA runtime with it, by the driver, the card and the processor', async () => {
  const names = async c => (await planOf('llama-cpp', pc(c))).files.map(f => f.name); const L = 'llama-b13584-bin-ubuntu';
  const p = await planOf('llama-cpp', pc()); assert.deepStrictEqual([p.exeName, p.target, p.checked], ['llama-server', path.join(runtime, 'llama.cpp', 'b13584'), true]);
  assert.deepStrictEqual(p.files.map(f => f.name), [`${L}-cuda-13.5-x64.tar.gz`, `cudart-${L}-cuda-13.5-x64.tar.gz`]);
  assert.deepStrictEqual(await names({ card: { ...RTX5090, compute: '8.9', driver: '570.1' } }), [`${L}-cuda-12.8-x64.tar.gz`, `cudart-${L}-cuda-12.8-x64.tar.gz`]);
  assert.deepStrictEqual(await names({ arch: 'arm64' }), [`${L}-cuda-13.5-arm64.tar.gz`, `cudart-${L}-cuda-13.5-arm64.tar.gz`]);
  assert.deepStrictEqual(await names({ arch: 'arm64', card: { ...RTX5090, driver: '570.1' } }), [`${L}-vulkan-arm64.tar.gz`], 'arm64 has CUDA 13 only');
  assert.deepStrictEqual(await names({ card: null }), [`${L}-x64.tar.gz`]);
  assert.deepStrictEqual(await names({ card: null, other: [{ vendor: 'amd', name: 'AMD Radeon' }] }), [`${L}-vulkan-x64.tar.gz`]);
});

test('a download that needs a library or uv says so before it starts', async () => {
  assert.strictEqual((await planOf('koboldcpp', pc({ card: null }))).exeName, 'koboldcpp-linux-x64-nocuda');
  const o = await planOf('openvino-model-server', pc({ has: n => n !== 'libxml2' }));
  assert.deepStrictEqual([o.packages.kind, o.packages.exe, o.packages.cmd], ['packages', 'pkexec', 'pkexec apt-get update && apt-get install -y libxml2']);
  assert.match(o.notes[0], /^First: Install the library libxml2 .*Linux asks for your password in a window of its own/);
  const t = await feature(pc({ has: n => n !== 'libxml2', who: { uid: 1000 } }))('install', { engine: 'openvino-model-server' }); assert.strictEqual(t.code, 409); assert.match(t.error, /press Install again: sudo apt-get update && sudo apt-get install -y libxml2$/);
  assert.ok((await planOf('basalt', pc({ uv: false }))).notes.some(n => /astral\.sh\/uv\/install\.sh/.test(n))); assert.ok(!(await planOf('basalt', pc())).notes.some(n => /astral/.test(n)));
});

test('what this computer cannot use is said before anything is downloaded', async () => {
  const why = async (id, c) => { const r = await feature(pc(c))('plan', { engine: id }); assert.notStrictEqual(r.code, 200, id); return r.error; };
  assert.match(await why('basalt', { glibc: '2.35' }), /needs glibc 2\.38 or newer, and this Linux has 2\.35/);
  assert.match(await why('flyx', { card: { ...RTX5090, driver: '570.1' } }), /needs NVIDIA driver 580 or newer, and this computer has 570/);
  assert.match(await why('koboldcpp', { arch: 'arm64' }), /x86_64 processors only/);
  assert.match(await why('ignis', { arch: 'arm64' }), /DGX Spark/);
  assert.match(await why('candle-vllm', { card: null }), /NVIDIA cards only, and none was found/);
  assert.match(await why('candle-vllm', { card: { ...RTX5090, driver: '570.1' } }), /needs driver 580 or newer, and this computer has 570/);
  assert.match(await why('mistralrs', { card: { vendor: 'nvidia', compute: '7.5', driver: '580.1' } }), /no build for this computer's NVIDIA card \(compute capability 7\.5\)/);
  assert.match(await why('llama-cpp', { arch: 'riscv64' }), /this computer's processor \(riscv64\)/);
  assert.match(await why('seppia', { arch: 'arm64' }), /own installer stops on arm64/);
  assert.match(await why('pegainfer', { card: { ...RTX5090, driver: '570.1' } }), /needs NVIDIA driver 580 or newer, and this computer has 570/);
  assert.strictEqual(LX.whyNot('X', { glibc: '2.38' }, { arch: 'x64', glibc: '2.38' }), null); assert.strictEqual(LX.whyNot('X', { glibc: '2.4' }, { arch: 'x64', glibc: '2.38' }), null, '2.4 is older than 2.38');
});

test('an Ollama that its own installer made is left to that installer; a copy of RoundHouse is updated', async () => {
  const at = exe => feature(pc(), { id: 'ollama', exe, version: '0.40.0' })('plan', { engine: 'ollama' });
  assert.match((await at(path.join(tmp, 'usr', 'bin', 'ollama'))).error, /installed by its own installer.*curl -fsSL https:\/\/ollama\.com\/install\.sh \| sh/);
  const own = await at(path.join(runtime, 'ollama', '0.40.0', 'bin', 'ollama')); assert.deepStrictEqual([own.code, own.verb, own.target], [200, 'update', path.join(runtime, 'ollama', '0.40.25')]);
});

// ---- stable-diffusion.cpp's version (both systems) ----
test("stable-diffusion.cpp: the release RoundHouse wrote down for its copy is its version, so a newer one is offered; another copy is never offered one", async () => {
  const src = SOURCES['sd-cpp']; assert.strictEqual(src.versionOf, 'copy'); assert.strictEqual(src.showTag('master-1281-b76a6c3'), '1281');
  for (const sys of ['windows', 'linux']) {
    const made = path.join(runtime, 'sd-cpp', `master-1200-${sys === 'windows' ? 'aaaaaaa' : 'bbbbbbb'}`), exe = path.join(made, sys === 'windows' ? 'sd-server.exe' : 'sd-server'); fs.mkdirSync(made, { recursive: true }); fs.writeFileSync(exe, 'x');
    const other = path.join(tmp, `other-${sys}`, 'sd-server'); fs.mkdirSync(path.dirname(other), { recursive: true }); fs.writeFileSync(other, 'x');
    const see = async at => {
      const m = { ...OC.forSystem(raw.find(r => r.id === 'sd-cpp'), sys), id: 'sd-cpp' };
      const ctx = { DATA: fs.mkdtempSync(path.join(tmp, 'data-')), ROOT: tmp, platform: { ...platform, WIN: sys === 'windows', OS: sys }, linux: linuxOf(pc()), config: { engines: {}, roots: [], updates: { runtimeDir: runtime } }, saveConfig() {}, gpus: async () => [RTX5090], hardware: async () => hw(pc()), manifestOf: id => (id === 'sd-cpp' ? m : null),
        engines: { load: () => [m], resolveExe: () => at, version: async () => 'stable-diffusion.cpp version unknown', run: async () => ({ text: '', stdout: '' }), forgetDetect() {} }, installed: async () => ({ found: true, exe: at }), runner: { list: () => [] }, services: { forgetAddress() {} }, features: () => [], lib: () => ({ models: [] }) };
      let last; ctx.send = (r, code, o) => { last = o; }; const U = require('../../lib/features/updates')(ctx);
      if (at === exe) require('../../lib/features/updates/oldcopies')({ ctx, platform: ctx.platform, settings: () => ctx.config.updates, runtimeDir: () => runtime }).mark(made, 'sd-cpp', 'master-1200-aaaaaaa');
      await U.api({ p: ['updates', 'check'], M: 'POST', body: {}, res: null }); return last.engines['sd-cpp'];
    };
    const mine = await see(exe); assert.deepStrictEqual([mine.have, mine.latest, mine.newer, mine.canInstall], ['1200', '1281', true, true], sys);
    const theirs = await see(other); assert.deepStrictEqual([theirs.have, theirs.newer, theirs.canInstall], [null, false, false], sys);
  }
});

// ---- steps ----
test('a Python environment on Linux: bin/python, and uv from its own installer when it is not there', async () => {
  const env = path.join(runtime, 'litgpt', '.venv');
  assert.deepStrictEqual(await steps('litgpt'), [['python', `uv venv --python 3.12 ${env} && uv pip install --python ${env}/bin/python litgpt[extra] --torch-backend=auto`]]);
  assert.deepStrictEqual((await steps('litgpt', pc({ uv: false })))[0], ['sh', 'curl -fsSL https://astral.sh/uv/install.sh | sh']);
  const l = await steps('lightllm'); assert.deepStrictEqual(l.map(s => s[0]), ['git', 'python', 'python']); assert.match(l[1][1], /-r \S*requirements\.txt --torch-backend=auto$/); assert.match(l[2][1], /bin\/python -e /);
  assert.match((await steps('llama-cpp-python'))[0][1], /whl\/cu124/); assert.match((await steps('llama-cpp-python', pc({ card: null })))[0][1], /whl\/cpu/);
});

test("a project's own installer is shown with its address and arguments, and refused when it is not https", async () => {
  assert.deepStrictEqual(await steps('strata'), [['sh', 'curl -fsSL https://github.com/Niko1221/Strata/releases/latest/download/install.sh | sh']]);
  assert.match((await steps('localai'))[0][1], /^curl -fsSL https:\/\/localai\.io\/install\.sh \| INSTALL_DIR=\S+\.local\/bin LOCALAI_NO_SUDO=1 sh$/);
  assert.match((await steps('sonar'))[0][1], /\| sh -s -- --yes --channel release --venv \S+\.sonar_venv --backend cuda$/); assert.match((await steps('sonar', pc({ card: null })))[0][1], /--backend cpu$/);
  const R = recipes(pc()); const m = s => ({ id: 'x', name: 'X', install: { auto: { steps: [s] } } });
  await assert.rejects(R.plan(m({ sh: 'http://example.invalid/install.sh' })), /not on an https address/);
  for (const [s, re] of [[{ script: 'https://x.invalid/i.ps1' }, /PowerShell/], [{ winget: 'X.Y' }, /only on Windows/], [{ window: ['a.bat'] }, /Windows console window/]]) await assert.rejects(R.plan(m(s)), re);
  const W = require('../../lib/features/updates/recipes')({ ctx: { gpus: async () => [], config: {}, engines: {} }, platform: { ...platform, WIN: true, OS: 'windows' }, fail, DIR: tmp, runtimeDir: () => runtime });
  await assert.rejects(W.plan(m({ sh: 'https://x.invalid/i.sh' })), /only run it on Linux/); await assert.rejects(W.plan(m({ packages: ['git'] })), /only run it on Linux/);
});

test('colibri on Linux: its archive for this processor, its own Python, and a launcher; a copy for each version', async () => {
  const at = [runtime, 'colibri', '2.4.0'].join('/').replace(/\\/g, '/'); const fwd = s => String(s).replace(/\\/g, '/'); const p = await recipes(pc()).plan(plugin('colibri'));
  assert.deepStrictEqual(p.steps.slice(0, 3).map(s => [s.kind, s.kind === 'fetch' ? s.file.name : fwd(s.kind === 'file' ? s.path : s.env)]), [['fetch', 'colibri-v2.4.0-linux-x86_64.tar.gz'], ['python', `${at}/.venv`], ['file', `${at}/coli-roundhouse`]]);
  assert.deepStrictEqual([fwd(p.copyDir), fwd(p.exe)], [at, `${at}/coli-roundhouse`]); assert.ok(p.steps[2].text.startsWith('#!/bin/sh\n'));
  assert.strictEqual((await recipes(pc({ arch: 'arm64' })).plan(plugin('colibri'))).steps[0].file.name, 'colibri-v2.4.0-linux-aarch64.tar.gz');
  assert.deepStrictEqual(sourcesFor('linux').colibri.update.steps, plugin('colibri').install.auto.steps, 'an update runs the same steps');
});

test("a setup program that asks nothing is not said to have a window open (Ghost's, on Windows)", () => {
  const { setupLine } = recipes(pc()); const s = (name, args) => setupLine({ file: { name }, args });
  assert.strictEqual(s('GhostSetup-0.6.0.exe', ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART']), 'Installing…'); assert.strictEqual(s('OllamaSetup.exe', ['/SILENT']), 'Installing…'); assert.strictEqual(s('lemonade.msi', []), 'Installing…');
  assert.match(s('Setup.exe', []), /window is open/);
});

// ---- root ----
test("how root is reached: already root, sudo without a password, the desktop's own window, else a line for a terminal", () => {
  const way = LX.rootWay; const me = { uid: 1000 };
  assert.strictEqual(way({ uid: 0 }), 'root'); assert.strictEqual(way({ ...me, sudo: true, pkexec: true, display: true }), 'sudo');
  assert.strictEqual(way({ ...me, pkexec: true, display: true, session: 'x11' }), 'pkexec'); assert.strictEqual(way({ ...me, pkexec: true, display: true, session: '' }), 'pkexec');
  for (const w of [me, { ...me, pkexec: true }, { ...me, display: true }, { ...me, pkexec: true, display: true, session: 'tty' }]) assert.strictEqual(way(w), 'terminal', JSON.stringify(w));
});

test('a missing package: the exact command for each way and each package manager, and nothing when it is there', async () => {
  const P = o => LX(linuxOf(pc({ has: () => false, ...o }))).packages('MLC LLM', ['build-essential', 'git-lfs']); const APT = ['-c', LX.APT, 'sh', 'build-essential', 'git-lfs'];
  assert.strictEqual(await P({ has: () => true }), null);
  const root = await P({ who: { uid: 0 } }); assert.deepStrictEqual([root.exe, root.args, root.cmd], ['sh', APT, 'apt-get update && apt-get install -y build-essential git-lfs']);
  const sudo = await P({ who: { uid: 1, sudo: true } }); assert.deepStrictEqual([sudo.exe, sudo.args, sudo.cmd], ['sudo', ['-n', '--', 'sh', ...APT], 'sudo apt-get update && sudo apt-get install -y build-essential git-lfs']);
  const desk = await P({}); assert.deepStrictEqual([desk.exe, desk.args], ['pkexec', ['sh', ...APT]]); assert.match(desk.say, /Linux asks for your password in a window of its own/);
  const none = await P({ who: { uid: 1 } }); assert.deepStrictEqual([none.exe, none.terminal], [undefined, 'sudo apt-get update && sudo apt-get install -y build-essential git-lfs']); assert.match(none.say, /no desktop here to ask for it/);
  const f = await P({ who: { uid: 1, sudo: true }, managers: ['dnf'] }); assert.deepStrictEqual([f.exe, f.args], ['sudo', ['-n', '--', 'dnf', 'install', '-y', 'gcc', 'gcc-c++', 'make', 'git-lfs']]);
  const a = await P({ who: { uid: 0 }, managers: ['pacman'] }); assert.deepStrictEqual([a.exe, a.args], ['pacman', ['-S', '--needed', '--noconfirm', 'base-devel', 'git-lfs']]);
  assert.match((await P({ managers: [], distro: { id: 'nixos', like: '', version: '', name: 'NixOS' } })).why, /none of which is on NixOS/);
  assert.deepStrictEqual((await LX(linuxOf(pc({ has: () => false, distro: { id: 'ubuntu', like: '', version: '26.04' } }))).packages('X', ['libxml2'])).pkgs, ['libxml2-16']);
});

test('nothing a plug-in says reaches a command that runs as root', async () => {
  for (const bad of ['build-essential; echo evil', '--option', 'curl evil', '$(id)', '__proto__', 'constructor', 'nginx']) {
    const r = await LX(linuxOf(pc({ has: () => false }))).packages('Mine', ['git', bad]); assert.match(r.why, /not one of the packages RoundHouse installs/); assert.strictEqual(r.exe, undefined);
    await assert.rejects(recipes(pc()).plan({ id: 'x', name: 'X', install: { auto: { steps: [{ packages: [bad] }] } } }), /not one of the packages/);
  }
  assert.doesNotMatch(LX.APT.replace('"$@"', ''), /\$|`/, 'the one line that goes through a shell holds nothing from outside');
  const p = await recipes(pc({ has: () => false })).plan({ id: 'x', name: 'X; echo evil', install: { auto: { steps: [{ packages: ['git'], say: '; echo evil' }] } } });
  assert.doesNotMatch(JSON.stringify([p.steps[0].exe, p.steps[0].args, p.steps[0].cmd]), /evil/);
});

test('without a way to ask for the password the rest stays one click, and the plan has the line to run first', async () => {
  const c = pc({ has: n => n !== 'build-essential', who: { uid: 1000 } }); const m = plugin('vllm'); const p = await recipes(c).plan(m);
  assert.deepStrictEqual(p.terminal, { say: `${m.name} needs a C and C++ compiler and make. Installing that needs your password, and there is no desktop here to ask for it.`, cmd: 'sudo apt-get update && sudo apt-get install -y build-essential' });
  assert.deepStrictEqual(p.steps.map(s => s.kind), ['python']);
  const r = await feature(c)('install', { engine: 'vllm' }); assert.strictEqual(r.code, 409); assert.match(r.error, /Run this once in a terminal, then press Install again: sudo apt-get update && sudo apt-get install -y build-essential$/);
});

// ---- every plug-in ----
test('every plug-in with Linux steps has a plan with every value filled in, with and without NVIDIA, on x86_64 and arm64', async () => {
  for (const r of onLinux) {
    const a = (OC.forSystem(r, 'linux').install || {}).auto; if (!a || a.steps.some(s => s.docker)) continue;
    for (const c of [pc(), pc({ card: null }), pc({ arch: 'arm64' })]) {
      const go = recipes(c).plan(plugin(r.id));
      if (c.arch === 'arm64' && a.arm64) { await assert.rejects(go, e => e.message === a.arm64); continue; }
      const p = await go; assert.ok(p.steps.length, r.id);
      for (const s of p.steps) for (const t of [s.say, s.cmd, p.exe || '']) assert.doesNotMatch(t, /\{(dir|venv|runtime|home|version|tag|asset|size)\}|undefined/, `${r.id}: ${t}`);
    }
  }
});
