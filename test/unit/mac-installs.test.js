'use strict';
// One-click installs on macOS, as plans: what each shipped plug-in would do on a Mac, which file of a real release it
// takes (names and sizes read on 2026-12-21, test/fixtures/releases/mac.json), and what is said when a Mac cannot use
// it. The Mac is described by the test, so this runs on Windows and Linux too. Nothing is downloaded or run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const platform = require('../../lib/platform');
const OC = require('../../lib/oneclick');
const MACH = require('../../lib/mac');
const SOURCES = require('../../lib/features/updates/sources');
const { sourcesFor } = require('../../lib/features/updates').pure;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-mac-')); const runtime = path.join(tmp, 'runtime');
const ENGINES = path.join(__dirname, '..', '..', 'engines');
const raw = fs.readdirSync(ENGINES).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(ENGINES, f), 'utf8')));
const onMac = raw.filter(r => OC.systemsOf(r).includes('mac'));
const plugin = id => ({ ...OC.forSystem(raw.find(r => r.id === id), 'mac'), id });
const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'releases', 'mac.json'), 'utf8')).releases;
FIX['JustVugg/colibri'] = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'releases', 'colibri.json'), 'utf8')).releases[0];
FIX['jundot/omlx'] = { tag_name: 'v0.8.8', assets: [{ name: 'omlx-0.8.8-cp312-cp312-macosx_15_0_universal2.whl', size: 9000000 }] };
const withUrls = (repo, r) => ({ ...r, html_url: `https://github.com/${repo}/releases/tag/${r.tag_name}`, assets: r.assets.map(a => ({ ...a, browser_download_url: `https://github.com/${repo}/releases/download/${r.tag_name}/${a.name}` })) });
const fail = (msg, status) => Object.assign(new Error(msg), { status });

const mac = (o = {}) => ({ arch: 'arm64', macos: '26.1', tools: true, brew: '/opt/homebrew/bin/brew', uv: true, ...o });
const hostOf = c => ({ arch: c.arch, mac: { macos: c.macos, tools: c.tools, brew: c.brew, has: () => false }, onPath: n => (n === 'git' && c.tools ? '/usr/bin/git' : n === 'docker' ? '/usr/local/bin/docker' : null), uv: async () => (c.uv ? '/Users/user/.local/bin/uv' : null), git: async () => '/usr/bin/git', driver: async () => 0,
  who: async () => { throw new Error('nobody asks for root on a Mac'); }, has: async () => { throw new Error('no Linux package is looked up on a Mac'); }, distro: async () => { throw new Error('a Mac has no distribution'); } });
const hw = c => ({ gpus: c.arch === 'arm64' ? [{ vendor: 'apple', name: 'Apple M4' }] : [] });
const MACOS = { ...platform, WIN: false, MAC: true, OS: 'mac' };
const recipes = c => require('../../lib/features/updates/recipes')({
  ctx: { gpus: async () => [], hardware: async () => hw(c), config: { roots: [] }, engines: { resolveExe: () => null }, manifestOf: () => null },
  platform: MACOS, fail, gh: async p => { const m = p.match(/^repos\/([^/]+\/[^/]+)\/releases\/latest$/); assert.ok(m && FIX[m[1]], p); return withUrls(m[1], FIX[m[1]]); },
  download: async () => '', expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => runtime, switchTo: () => {}, linux: hostOf(c) });
const plan = (id, c = mac()) => recipes(c).plan(plugin(id));
const steps = async (id, c) => (await plan(id, c)).steps.map(s => [s.kind, s.cmd]);
function feature(c) {
  const ctx = { DATA: fs.mkdtempSync(path.join(tmp, 'data-')), ROOT: tmp, platform: MACOS, linux: hostOf(c), config: { engines: {}, roots: [], updates: { runtimeDir: runtime } }, saveConfig() {},
    gpus: async () => [], hardware: async () => hw(c), manifestOf: id => (raw.some(r => r.id === id) ? plugin(id) : null),
    engines: { load: () => onMac.map(r => plugin(r.id)), resolveExe: () => null, version: async () => null, run: async () => ({ text: '', stdout: '' }), forgetDetect() {} },
    installed: async () => ({ found: false }), runner: { list: () => [] }, services: { forgetAddress() {} }, features: () => [], lib: () => ({ models: [] }) };
  let last; ctx.send = (res, code, o) => { last = { code, ...o }; };
  const U = require('../../lib/features/updates')(ctx);
  const call = async (what, body, M = 'POST') => { await U.api({ p: ['updates', what].filter(Boolean), M, body, res: null }); return last; };
  return Object.assign(call, { U, ctx });
}
const planOf = (id, c = mac()) => feature(c)('plan', { engine: id });
const realFetch = globalThis.fetch;
test.before(() => {
  globalThis.fetch = async url => {
    const u = String(url); const atom = u.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\.atom$/); const tag = u.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\/tags\/(.+)$/);
    const latest = u.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\/latest$/);
    const r = FIX[(atom || tag || latest || [])[1]];
    if (atom) return { ok: true, status: 200, headers: new Map(), text: async () => (r ? `<entry><link href="https://github.com/${atom[1]}/releases/tag/${r.tag_name}"/><title>x</title><updated>2026-12-21T00:00:00Z</updated></entry>` : '') };
    if (latest && r) return { ok: true, status: 200, headers: new Map(), json: async () => withUrls(latest[1], r) };
    if (tag && r) return { ok: true, status: 200, headers: new Map(), json: async () => withUrls(tag[1], r) };
    return { ok: false, status: 404, headers: new Map() };
  };
});
test.after(() => { globalThis.fetch = realFetch; fs.rmSync(tmp, { recursive: true, force: true }); });

// ---- the rule ----
test('on macOS every shipped plug-in is one click or gives its own exact reason, on Apple silicon and on Intel: never a shared sentence', t => {
  for (const arch of ['arm64', 'x64']) {
    const n = {}; const seen = new Map();
    for (const r of onMac) {
      const s = OC.status(r, 'mac', arch); n[s.how] = (n[s.how] || 0) + 1;
      assert.ok(['download', 'steps', 'reason'].includes(s.how), `${r.id} on macOS ${arch}: ${s.how}`);
      if (!s.reason) continue;
      assert.strictEqual(OC.manualProblem(s.reason), null, `${r.id}: ${s.reason}`);
      assert.ok(!seen.has(s.reason), `${r.id} and ${seen.get(s.reason)} give the same reason`); seen.set(s.reason, r.id);
    }
    t.diagnostic(`macOS ${arch}: ${JSON.stringify(n)}`);
  }
});

test('on macOS a plug-in never asks for root, names only what RoundHouse can install there, and takes its installer from the project itself', () => {
  const FROM = { strata: 'github.com/Niko1221/Strata/', 'lm-studio': 'lmstudio.ai/', localai: 'localai.io/', magnitude: 'magnitude.dev/', bigmoeonedge: 'github.com/Helldez/BigMoeOnEdge/',
    sonar: 'sonar.dphn.ai/', frink: 'raw.githubusercontent.com/antonellof/frink/', inferssd: 'github.com/wici-ai/inferssd/' };
  const used = new Set();
  for (const r of onMac) {
    const m = OC.forSystem(r, 'mac'); const a = (m.install || {}).auto; if (!a) continue;
    for (const s of [...a.steps, ...(a.models || [])]) {
      assert.ok(OC.MAC_KINDS.has(OC.kindOf(s)), `${r.id}: ${OC.kindOf(s)} does not run on macOS`);
      for (const p of s.packages || []) assert.ok(Object.hasOwn(MACH.PACKAGES, p), `${r.id}: ${p}`);
      if (s.sh) { assert.ok(FROM[r.id] && s.sh.startsWith(`https://${FROM[r.id]}`), `${r.id}: ${s.sh}`); used.add(r.id); }
      assert.doesNotMatch(JSON.stringify(s), /\bsudo\b|xattr|quarantine|spctl|readlink -f|\/proc\/|Scripts[\\/]|\.exe\b/, r.id);
      assert.ok(!('root' in s), r.id);
    }
  }
  assert.deepStrictEqual([...used].sort(), Object.keys(FROM).sort());
});

test('every install on macOS ends with the program being run: "version" or "detect" is there', () => {
  for (const r of onMac) {
    const m = OC.forSystem(r, 'mac'); if (!['download', 'steps'].includes(OC.status(r, 'mac', 'arm64').how)) continue;
    assert.ok((m.version && m.version.length) || (m.detect && m.detect.command), `${r.id} has nothing that runs it`);
  }
});

// ---- release downloads ----
test('the file each download takes from a real release, on Apple silicon and on Intel', async () => {
  const S = sourcesFor('mac');
  const T = { koboldcpp: ['koboldcpp-mac-arm64'], llamafile: ['llamafile-0.10.7', 'llamafile-0.10.7'], ollama: ['ollama-darwin.tgz', 'ollama-darwin.tgz'], mistralrs: ['mistralrs-metal-aarch64-apple-darwin.tar.gz'], 'mistralrs-gguf': ['mistralrs-metal-aarch64-apple-darwin.tar.gz'],
    kinetic: ['kinetic-0.1.1-20261215-macos-arm64-metal.tar.gz'], tensorsharp: ['tensorsharp-server-2026.12.09-osx-arm64.tar.gz'], textgen: ['textgen-portable-4.9-macos-arm64.tar.gz', 'textgen-portable-4.9-macos-x86_64.tar.gz'], paddock: ['Paddock-0.1.25-macos-arm64-cli.tar.gz'],
    'sd-cpp': ['sd-master-b76a6c3-bin-Darwin-macOS-26.7.3-arm64.zip'], tensorfold: ['tensorfold-1.4.8-macos-arm64.tar.gz'], 'candle-vllm': ['candle-vllm-0.9.1-darwin-arm64-metal.tar.gz'], xinfer: ['xinfer-0.14.8-darwin-arm64-metal.tar.gz'], lemonade: ['lemonade-embeddable-2026.51.5-macos-arm64.tar.gz'],
    'llama-cpp': ['llama-b13590-bin-macos-arm64.tar.gz'] };
  const all = Object.entries(SOURCES).filter(([, s]) => s.mac && OC.DOWNLOADS.has(s.mac.how || s.how)).map(([id]) => id);
  assert.deepStrictEqual(all.sort(), Object.keys(T).sort(), 'every download for macOS is in this list');
  for (const [id, [arm, intel]] of Object.entries(T)) {
    assert.ok(S[id].tag.test(FIX[S[id].repo].tag_name), `${id}: ${FIX[S[id].repo].tag_name} counts as a release`); assert.ok(!/\.exe$/i.test(S[id].exe || ''), id); assert.strictEqual(S[id].here, true);
    const p = await planOf(id); assert.strictEqual(p.code, 200, `${id}: ${p.error}`); assert.deepStrictEqual(p.files.map(f => f.name), [arm], id); assert.strictEqual(p.checked, true, `${id} has a published checksum`);
    const x = await planOf(id, mac({ arch: 'x64' }));
    if (intel) assert.deepStrictEqual(x.files.map(f => f.name), [intel], `${id} on Intel`); else { assert.strictEqual(x.code, 409, `${id} on Intel`); assert.strictEqual(x.error, S[id].x64); }
  }
  assert.strictEqual(sourcesFor('windows').tensorfold, undefined);
});

test('a macOS that is too old is said with both versions, and what to do; the tools llamafile needs are asked for first', async () => {
  const old = await planOf('paddock', mac({ macos: '15.7' })); assert.strictEqual(old.code, 409); assert.match(old.error, /needs macOS 26 or newer, and this Mac has 15\.7\. Update it in System Settings/);
  assert.strictEqual((await planOf('paddock', mac({ macos: null }))).code, 200, 'a version that could not be read stops nothing');
  await assert.rejects(plan('tqllm', mac({ macos: '15.7' })), /needs macOS 26 or newer/);
  await assert.rejects(plan('mlx-lm', mac({ arch: 'x64' })), /MLX, whose Mac packages are for Apple silicon only/);
  const L = await planOf('llamafile', mac({ tools: false })); assert.match(JSON.stringify(L.notes), /Command Line Tools/); assert.doesNotMatch(JSON.stringify((await planOf('llamafile')).notes), /First: /);
  assert.doesNotMatch(JSON.stringify((await planOf('llamafile', mac({ tools: false, arch: 'x64' }))).notes), /First: /, 'an Intel Mac runs it as it is');
});

// ---- install steps ----
test('every install with steps can be planned on a Mac, and no command in it is sudo or runs as root', async () => {
  for (const r of onMac.filter(x => OC.status(x, 'mac', 'arm64').how === 'steps')) {
    const p = await plan(r.id, mac({ tools: false, uv: false })); assert.ok(p.steps.length, r.id);
    for (const s of p.steps) { assert.ok(s.say && !/\{(dir|version|asset|venv|home|size)\}/.test(s.say), `${r.id}: ${s.say}`); assert.doesNotMatch(String(s.cmd), /\bsudo\b|pkexec|apt-get|osascript/, r.id); }
  }
});

test('Homebrew is used only when it is there, and the reason says so when it is not', async () => {
  assert.deepStrictEqual((await steps('tei')).map(s => s[0]), ['brew']);
  await assert.rejects(plan('tei', mac({ brew: null })), /Homebrew/); await assert.rejects(plan('colibri', mac({ brew: null })), /Homebrew/);
});

test('Pocket TTS, ACE-Step and MinerU: what each takes on Apple silicon, and what an Intel Mac gets', async () => {
  const p = await plan('pocket-tts'), x = await plan('pocket-tts', mac({ arch: 'x64' }));
  assert.deepStrictEqual([p.steps.length, p.steps[0].file.name, x.steps[0].file.name, p.steps[0].strip], [1, 'pocket-tts-3.3.0-aarch64-apple-darwin.tar.gz', 'pocket-tts-3.3.0-x86_64-apple-darwin.tar.gz', 1]); assert.ok(p.steps[0].file.sha256);
  await assert.rejects(plan('pocket-tts', mac({ macos: '10.15.7' })), /needs macOS 11 or newer/);
  const a = await plan('ace-step'); const F = ['fetch', 'fetch', 'run', 'run', 'file']; assert.deepStrictEqual(a.steps.map(s => s.kind), ['git', 'python', ...F], 'FFmpeg comes with it (section 39)');
  assert.deepStrictEqual(a.steps[1].pkgs, ['-e', a.dir]); assert.deepStrictEqual(a.steps[1].extra, [], 'no build for a graphics card is asked for'); assert.deepStrictEqual(a.steps.slice(2, 4).map(s => [s.file.name, s.as]), [['ffmpeg-darwin-arm64', 'ffmpeg'], ['ffprobe-darwin-arm64', 'ffprobe']]);
  const m = plugin('ace-step'); assert.strictEqual(m.env.ACESTEP_LM_BACKEND, 'mlx'); assert.strictEqual(m.env.ACESTEP_TMPDIR, '{run_dir}', 'a "mac" block replaces the whole field');
  assert.strictEqual((await plan('ace-step', mac({ tools: false }))).steps[0].cmd, 'xcode-select --install');
  assert.deepStrictEqual((await plan('mineru')).steps.map(s => s.kind), ['python']); await assert.rejects(plan('mineru', mac({ macos: '13.7' })), /needs macOS 14 or newer/);
  await assert.rejects(plan('ace-step', mac({ arch: 'x64' })), /PyTorch 2\.9\.1/); await assert.rejects(plan('mineru', mac({ arch: 'x64' })), /docvortex/);
});

test('Repair on a Mac: the same release for this processor, a Python environment and an environment, in place', async () => {
  const put = (...p) => { const f = path.join(runtime, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); return f; };
  const repair = async (id, exe, c = mac()) => { const f = feature(c); f.ctx.engines = { ...require('../../lib/engines'), resolveExe: () => exe, load: f.ctx.engines.load }; return (await f.U.repair(id, { dry: true })).plan; };
  const d = await repair('llama-cpp', put('llama.cpp', 'b13590', 'llama-server')); assert.strictEqual(d.what, 'download'); assert.match(d.steps[0].cmd, /^llama-b13590-bin-macos-arm64\.tar\.gz -> /);
  // the environment as this computer lays one out, and as a Mac does: the check looks at the first, the plan writes the second
  const env = ['mlx-lm', '.venv']; put(...env, 'pyvenv.cfg'); put(...env, 'Scripts', 'python.exe'); put(...env, 'bin', 'python');
  const y = await repair('mlx-lm', put(...env, process.platform === 'win32' ? 'Scripts' : 'bin', 'mlx_lm.server')); assert.strictEqual(y.what, 'packages'); assert.deepStrictEqual(y.steps.length, 1); assert.match(y.steps[0].cmd, /\/bin\/python mlx-lm$/);
  const p = await repair('pocket-tts', put('pocket-tts', 'pocket-tts'), mac({ arch: 'x64' })); assert.strictEqual(p.what, 'steps'); assert.match(p.steps[0].cmd, /x86_64-apple-darwin/);
  // no environment at all: uv first when it is not there, since nothing else makes one on a Mac
  const root = path.join(runtime, 'needs-env'); put('needs-env', 'requirements.txt'); const exe = put('needs-env', 'srv');
  const f = require('../../lib/features/updates/repair'); const make = uv => f({ ctx: { manifestOf: () => ({ id: 'e', name: 'E' }), config: {}, engines: { resolveExe: () => exe, missing: () => ({ path: path.join(root, '.venv', 'bin', 'python') }) } }, platform: MACOS, R: { uvExe: async () => uv, uvStep: () => ({ kind: 'sh', say: 'uv' }) }, OC: {}, FILE: path.join(tmp, 'i.json'), fail, runtimeDir: () => runtime, isWithin: () => true, active: () => false, currentJob: () => null });
  assert.deepStrictEqual((await make(null).repairPlan({ id: 'e', name: 'E' })).steps.map(s => s.kind), ['sh', 'venv']); assert.deepStrictEqual((await make('/uv').repairPlan({ id: 'e', name: 'E' })).steps.map(s => s.kind), ['venv']);
});

test('git and make come from Apple, through Apple\'s own window, and only when they are missing', async () => {
  const none = await steps('ds4', mac({ tools: false })); assert.strictEqual(none[0][1], 'xcode-select --install'); assert.deepStrictEqual(none.slice(1).map(s => s[0]), ['git', 'run']);
  assert.deepStrictEqual((await steps('ds4')).map(s => s[0]), ['git', 'run']);
});

test('a Python engine gets all its packages in the install itself, in a Python of its own', async () => {
  for (const [id, want] of [['mlx-lm', /mlx-lm/], ['sie', /sie-server\[local\]/], ['tqllm', /tqllm\[mlx\]/], ['xinference', /xinference\[transformers\]/], ['mlc-llm', /mlc-llm-nightly-cpu/], ['llama-cpp-python', /llama-cpp-python\[server\]/], ['omlx', /omlx-0\.8\.8-cp312-cp312-macosx_15_0_universal2\.whl/]]) {
    const s = await steps(id); assert.ok(s.some(x => want.test(x[1])), `${id}: ${JSON.stringify(s)}`);
  }
});

test('ComfyUI on a Mac: the source of a release and a Python of its own on Apple silicon; what an older or Intel Mac is told', async () => {
  const p = await plan('comfyui-own'); assert.deepStrictEqual(p.steps.map(s => s.kind), ['fetch', 'python', 'rescan']);
  const [src, py] = p.steps; const root = path.join(runtime, 'comfyui-own', '0.49.0'); assert.strictEqual(src.strip, 1, "GitHub's source archive has one folder at its top"); assert.strictEqual(path.normalize(src.into), root);
  assert.strictEqual(path.normalize(p.exe), path.join(root, '.venv', 'bin', 'python')); assert.deepStrictEqual(py.pkgs.map(path.normalize), ['-r', path.join(root, 'requirements.txt')]); assert.deepStrictEqual(py.extra, [], 'the Mac build of PyTorch is the usual one');
  await assert.rejects(plan('comfyui-own', mac({ macos: '13.7' })), /needs macOS 14 or newer/); await assert.rejects(plan('comfyui-own', mac({ arch: 'x64' })), /comfy-angle/);
  assert.match(OC.status(raw.find(r => r.id === 'comfyui'), 'mac', 'arm64').reason, /you installed yourself/); assert.strictEqual(sourcesFor('mac')['comfyui-own'].update.steps.length, 3, 'and it is updated the same way');
});

test('a download and a service that need FFmpeg bring it too, and say so; one that does not need it does not', async () => {
  const p = await planOf('sd-cpp'); assert.deepStrictEqual(p.media.map(s => s.kind), ['fetch', 'fetch', 'run', 'run', 'file']); assert.match(JSON.stringify(p.notes), /Download ffmpeg 6\.1\.1 .* needs it for MP4 videos/);
  assert.strictEqual((await planOf('koboldcpp')).media, undefined); assert.ok((await steps('localai')).some(s => /^ffmpeg-darwin-arm64/.test(s[1])));
});
