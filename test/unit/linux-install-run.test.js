'use strict';
// One-click installs on Linux, really run from start to end: a release and an install.sh that this test makes itself, on a
// server of its own on this computer, installed by the updates feature as the Install button does it: downloaded,
// checked, unpacked, made executable, tried and switched to. "sudo" and "apt-get" are scripts of the test, first on the
// PATH, and the home folder is a temporary one, so nothing on this computer is changed and no real engine is touched.
// Runs on Linux only (GitHub's ubuntu-latest); the same logic as plans is in linux-installs.test.js, on both systems.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const { tar, zip, gz, zst } = require('../archives');

const skip = process.platform === 'linux' ? false : 'installs for Linux run only on Linux: the fake engine and installer are shell scripts';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-install-')); const home = path.join(tmp, 'home'), bin = path.join(tmp, 'bin'), log = path.join(tmp, 'log');
const ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';
const engine = says => `#!/bin/sh\n# a fake engine\ncase "$1" in --version) echo "${says}";; *) echo "usage: engine --model FILE";; esac\n`;
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const served = new Map(); const asked = []; let server, base; const realFetch = globalThis.fetch;
const releases = {};                                           // repo -> { tag, assets: { name: Buffer }, wrong? }
function script(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); fs.chmodSync(file, 0o755); }

let platform, E, OC;
test.before(async () => {
  if (skip) return;
  fs.mkdirSync(home, { recursive: true }); process.env.HOME = home; process.env.PATH = `${bin}:${process.env.PATH}`; process.env.ROUNDHOUSE_DATA = path.join(tmp, 'rh-data'); process.env.FAKE_LOG = log;
  delete process.env.XDG_DATA_HOME; delete process.env.DISPLAY; delete process.env.WAYLAND_DISPLAY;
  process.env.MY_SECRET_TOKEN = 'must-not-reach-a-downloaded-script';
  // a sudo that needs no password, and an apt-get that only writes down what it was asked
  script(path.join(bin, 'sudo'), `#!/bin/sh\necho "sudo $*" >> "${log}"\n[ "$1" = -n ] && shift; [ "$1" = -- ] && shift\nexec "$@"\n`);
  script(path.join(bin, 'apt-get'), `#!/bin/sh\necho "apt-get $* ($DEBIAN_FRONTEND)" >> "${log}"\n`);
  // this computer has FFmpeg, so an engine that needs it downloads none; the test below takes it away
  for (const n of ['ffmpeg', 'ffprobe']) script(path.join(bin, n), '#!/bin/sh\necho own\n');
  platform = require('../../lib/platform'); E = require('../../lib/engines'); OC = require('../../lib/oneclick');
  server = http.createServer((q, r) => { asked.push(q.url); const b = served.get(q.url); if (!b) { r.writeHead(404); return r.end('no'); } r.writeHead(200, { 'Content-Length': b.length }); r.end(b); });
  await new Promise(res => server.listen(0, '127.0.0.1', res)); base = `http://127.0.0.1:${server.address().port}`;
  // GitHub and the projects' own sites are this server: https://github.com/x -> http://127.0.0.1:port/github.com/x
  globalThis.fetch = async (url, o) => {
    const u = new URL(url); const m = u.href.match(/^https:\/\/(?:api\.)?github\.com\/(?:repos\/)?([^/]+\/[^/]+)\/(releases\.atom|releases\/latest|releases\/tags\/.+|releases\?.*)$/);
    if (!m) return realFetch(`${base}/${u.host}${u.pathname}`, o);
    const r = releases[m[1]]; if (!r) return new Response('', { status: 404 });
    if (m[2] === 'releases.atom') return new Response(`<entry><updated>2026-12-21T00:00:00Z</updated><link href="https://github.com/${m[1]}/releases/tag/${r.tag}"/><title>x</title></entry>`);
    const rel = { tag_name: r.tag, prerelease: false, draft: false, html_url: 'https://github.com/x', assets: Object.entries(r.assets).map(([name, b]) => { const p = `/${m[1]}/releases/download/${r.tag}/${name}`; served.set(`/github.com${p}`, b); return { name, size: b.length, digest: `sha256:${r.wrong ? sha('something else') : sha(b)}`, browser_download_url: `https://github.com${p}` }; }) };
    return Response.json(m[2].startsWith('releases?') ? [rel] : rel);
  };
});
test.after(async () => { globalThis.fetch = realFetch; if (server) await new Promise(r => server.close(r)); fs.rmSync(tmp, { recursive: true, force: true }); });

// the updates feature for these plug-ins, on this computer; card: an NVIDIA card it is told of
// from: an earlier hub whose engines and settings it goes on with
function hub(plugins, { card = null, from = null, ...linux } = {}) {
  const runtime = from ? from.runtime : fs.mkdtempSync(path.join(tmp, 'runtime-')); const config = from ? from.config : { engines: {}, roots: [], updates: { runtimeDir: runtime } }; const all = new Map(plugins.map(p => [p.id, p]));
  const ctx = { DATA: fs.mkdtempSync(path.join(tmp, 'data-')), ROOT: tmp, platform, config, saveConfig() {}, gpus: async () => (card ? [card] : []), hardware: async () => ({ gpus: card ? [card] : [] }), linux: { ...(card ? { driver: async () => parseInt(card.driver, 10) } : {}), ...linux },
    manifestOf: id => all.get(id) || null, engines: E, runner: { list: () => [] }, services: { forgetAddress() {} }, features: () => [], lib: () => ({ models: [] }), rescan() {},
    installed: async m => { const exe = E.resolveExe(m, config.engines[m.id] || {}); if (!exe || !fs.existsSync(exe)) return { found: false }; if (m.detect) { const d = await E.detect(m, exe, true); if (!d.ok) return { found: false, problem: 'its check did not pass' }; } return { found: true, exe }; } };
  let last; ctx.send = (r, code, o) => { last = { code, ...o }; }; const U = require('../../lib/features/updates')(ctx);
  const call = async (what, body) => { await U.api({ p: ['updates', what], M: 'POST', body, res: null }); return last; };
  return { runtime, config, call, install: async id => { const r = await call('install', { engine: id }); if (r.code !== 200) return { step: 'refused', error: r.error }; for (let i = 0; i < 600; i++) { const j = U.job(id); if (j && j.endedAt) return j; await new Promise(res => setTimeout(res, 50)); } throw new Error('the install did not end'); } };
}
const shipped = id => { const r = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', `${id}.json`), 'utf8')); return { ...E._normalize(r, `${id}.json`), executable: { candidates: [] } }; };
const own = (id, steps, more = {}) => E._normalize({ id, name: id, formats: ['gguf'], executable: { candidates: more.candidates || [] }, command: ['{exe}', '--model', '{model}', '--port', '{port}'], install: { needs: 'linux', auto: { steps, ...(more.auto || {}) } }, ...(more.top || {}) }, `${id}.json`);
const x = f => (fs.statSync(f).mode & 0o111) !== 0;

test('a release: downloaded, checked, unpacked without its top folder, made executable, tried, switched to; then updated', { skip }, async () => {
  const name = `whisper-bin-ubuntu-${ARCH}`; const body = v => gz(tar([{ name: `${name}/`, type: '5' }, { name: `${name}/whisper-server-${v}`, body: engine(v), mode: 0o755 }, { name: `${name}/whisper-server`, type: '2', link: `whisper-server-${v}` }, { name: `${name}/libwhisper.so`, body: 'lib' }]));
  releases['ggml-org/whisper.cpp'] = { tag: 'b5907', assets: { [`${name}.tar.gz`]: body('5907') } };
  const h = hub([shipped('whisper-cpp')]); const j = await h.install('whisper-cpp'); assert.strictEqual(j.error, null); assert.strictEqual(j.step, 'done');
  const at = path.join(h.runtime, 'whisper-cpp', 'b5907'); assert.strictEqual(h.config.engines['whisper-cpp'].exe, path.join(at, 'whisper-server')); assert.ok(x(path.join(at, 'whisper-server'))); assert.strictEqual(fs.readFileSync(path.join(at, 'libwhisper.so'), 'utf8'), 'lib');
  assert.strictEqual(j.result.verified, 1, 'its checksum was compared');
  releases['ggml-org/whisper.cpp'] = { tag: 'b6000', assets: { [`${name}.tar.gz`]: body('6000') } };
  assert.ok(!fs.existsSync(`${at}.partial`));
  const u = await hub([shipped('whisper-cpp')], { from: h }).install('whisper-cpp'); assert.strictEqual(u.error, null);
  assert.strictEqual(h.config.engines['whisper-cpp'].exe, path.join(h.runtime, 'whisper-cpp', 'b6000', 'whisper-server')); assert.strictEqual(h.config.updates.history['whisper-cpp'][0].exe, path.join(at, 'whisper-server'), 'the copy it replaces is kept to go back to');
});

test('llama.cpp with an NVIDIA card: its archive and the CUDA runtime, which has another top folder, end up in one folder', { skip }, async () => {
  const L = `llama-b13584-bin-ubuntu-cuda-13.5-${ARCH}`;
  releases['ggml-org/llama.cpp'] = { tag: 'b13584', assets: { [`${L}.tar.gz`]: gz(tar([{ name: 'llama-b13584/', type: '5' }, { name: 'llama-b13584/llama-server', body: engine('version: 13584 (abcdef0)'), mode: 0o755 }, { name: 'llama-b13584/libggml-cuda.so', body: 'g' }])), [`cudart-${L}.tar.gz`]: gz(tar([{ name: `cudart-${L}/libcudart.so.13`, body: 'c' }])) } };
  const h = hub([shipped('llama-cpp')], { card: { vendor: 'nvidia', name: 'RTX', compute: '12.0', driver: '590.1' } }); const j = await h.install('llama-cpp'); assert.strictEqual(j.error, null);
  assert.deepStrictEqual(fs.readdirSync(path.join(h.runtime, 'llama.cpp', 'b13584')).filter(f => !f.startsWith('.')).sort(), ['libcudart.so.13', 'libggml-cuda.so', 'llama-server']);
});

test('one program file, a .zip and a .tar.zst are installed too', { skip }, async () => {
  if (ARCH === 'x64') {
    releases['LostRuins/koboldcpp'] = { tag: 'v1.127', assets: { 'koboldcpp-linux-x64-nocuda': Buffer.from(engine('1.127')) } };
    const h = hub([shipped('koboldcpp')]); assert.strictEqual((await h.install('koboldcpp')).error, null); assert.ok(x(h.config.engines.koboldcpp.exe)); assert.strictEqual(path.basename(h.config.engines.koboldcpp.exe), 'koboldcpp-linux-x64-nocuda');
    releases['leejet/stable-diffusion.cpp'] = { tag: 'master-1281-b76a6c3', assets: { 'sd-master-b76a6c3-bin-Linux-Ubuntu-24.04-x86_64.zip': zip([{ name: 'sd-server', body: engine('unknown') }, { name: 'libstable-diffusion.so', body: 's' }]) } };
    const s = hub([shipped('sd-cpp')], { glibc: '2.39' }); assert.strictEqual((await s.install('sd-cpp')).error, null); assert.ok(x(s.config.engines['sd-cpp'].exe), 'a zip without executable bits: the program gets it');
  }
  releases['ollama/ollama'] = { tag: 'v0.40.25', assets: { [`ollama-linux-${ARCH === 'x64' ? 'amd64' : 'arm64'}.tar.zst`]: zst(tar([{ name: 'bin/ollama', body: engine('ollama version is 0.40.25'), mode: 0o755 }, { name: 'lib/ollama/libggml.so', body: 'g' }])) } };
  const o = hub([shipped('ollama')]); assert.strictEqual((await o.install('ollama')).error, null); assert.strictEqual(o.config.engines.ollama.exe, path.join(o.runtime, 'ollama', '0.40.25', 'bin', 'ollama'));
});

test('a wrong checksum, an archive that writes outside its folder, and a program that does not start are not used, and leave nothing', { skip }, async () => {
  const name = `whisper-bin-ubuntu-${ARCH}.tar.gz`; const good = { name: 'w/whisper-server', body: engine('1'), mode: 0o755 };
  const bad = async (assets, re, more = {}) => { releases['ggml-org/whisper.cpp'] = { tag: 'b5907', assets, ...more }; const h = hub([shipped('whisper-cpp')]); const j = await h.install('whisper-cpp'); assert.strictEqual(j.step, 'failed'); assert.match(j.error, re); assert.strictEqual(h.config.engines['whisper-cpp'], undefined); return h; };
  const none = h => assert.deepStrictEqual(fs.readdirSync(h.runtime, { recursive: true }).filter(f => /whisper-server|evil|partial/.test(f)), []);
  none(await bad({ [name]: gz(tar([good])) }, /does not match its published checksum/, { wrong: true }));
  none(await bad({ [name]: gz(tar([good, { name: '../../evil', body: 'evil' }])) }, /outside its own folder/));
  none(await bad({ [name]: gz(tar([good, { name: 'w/l', type: '2', link: '/etc' }, { name: 'w/l/evil', body: 'evil' }])) }, /outside its own folder/));
  assert.ok(!fs.existsSync(path.join(tmp, 'evil')));
  await bad({ [name]: gz(tar([{ ...good, body: '#!/bin/sh\nexit 1\n' }])) }, /did not start/);
});

test("a project's own install.sh: run as this user with its arguments, without a terminal, and without RoundHouse's own environment", { skip }, async () => {
  const ENGINE = engine('fake 1.0');
  served.set('/engine.invalid/install.sh', Buffer.from(`#!/bin/sh\nset -eu\nmkdir -p "$HOME/.local/bin"\nif read -r a; then echo "stdin answered" >&2; exit 5; fi\nif (read -r b < /dev/tty) 2>/dev/null; then echo "a terminal answered" >&2; exit 6; fi\nenv > "$HOME/env.txt"; echo "$*" > "$HOME/args.txt"; echo "Installing the fake engine"\ncat > "$HOME/.local/bin/fake-sh-engine" <<'X'\n${ENGINE}X\nchmod +x "$HOME/.local/bin/fake-sh-engine"\n`));
  const m = own('fake-sh', [{ sh: 'https://engine.invalid/install.sh', args: ['--yes', 'two words', '$(id)'], env: { FAKE_DIR: '{home}/x' } }], { candidates: ['~/.local/bin/fake-sh-engine'] });
  const h = hub([m]); const j = await h.install('fake-sh'); assert.strictEqual(j.error, null); assert.strictEqual(j.step, 'done'); assert.strictEqual(j.result.exe, path.join(home, '.local', 'bin', 'fake-sh-engine'));
  assert.strictEqual(fs.readFileSync(path.join(home, 'args.txt'), 'utf8').trim(), '--yes two words $(id)', 'arguments are given as they are');
  const env = fs.readFileSync(path.join(home, 'env.txt'), 'utf8'); assert.doesNotMatch(env, /MY_SECRET_TOKEN|must-not-reach/); assert.match(env, new RegExp(`^FAKE_DIR=${home}/x$`, 'm')); assert.match(env, /^CI=1$/m);
});

test('an install.sh that needs bash gets bash; one that asks fails instead of waiting; a page that is not a script is not run', { skip }, async () => {
  const run = async (id, body) => { served.set(`/engine.invalid/${id}.sh`, Buffer.from(body)); return hub([own(id, [{ sh: `https://engine.invalid/${id}.sh` }], { candidates: [`~/.local/bin/${id}-engine`] })]).install(id); };
  assert.strictEqual((await run('fake-bash', `#!/usr/bin/env bash\nset -euo pipefail\na=(1 2); [[ \${#a[@]} == 2 ]]\nmkdir -p ~/.local/bin; printf '#!/bin/sh\\necho hi\\n' > ~/.local/bin/fake-bash-engine; chmod +x ~/.local/bin/fake-bash-engine\n`)).error, null);
  const t0 = Date.now(); const asks = await run('fake-asks', '#!/bin/sh\nset -e\nprintf "Continue? "\nread -r a < /dev/tty\necho "went on"\n'); assert.strictEqual(asks.step, 'failed'); assert.ok(Date.now() - t0 < 15000, 'it did not wait');
  assert.match((await run('fake-html', '<!DOCTYPE html><html>Not found</html>')).error, /did not answer with a shell script, so nothing was run/);
  assert.match((await run('fake-fails', '#!/bin/sh\necho "This computer has no fake card." >&2\nexit 3\n')).error, /This computer has no fake card/);
  assert.match((await hub([own('fake-404', [{ sh: 'https://engine.invalid/none.sh' }])]).install('fake-404')).error, /engine\.invalid answered 404/);
});

test('missing packages: through sudo without a password (or as root), the list read again first, only the names RoundHouse has', { skip }, async () => {
  fs.rmSync(log, { force: true }); served.set('/engine.invalid/p.sh', Buffer.from(`#!/bin/sh\nmkdir -p ~/.local/bin; printf '#!/bin/sh\\necho hi\\n' > ~/.local/bin/fake-p-engine; chmod +x ~/.local/bin/fake-p-engine\n`));
  const h = hub([own('fake-p', [{ packages: ['git-lfs', 'curl'] }, { sh: 'https://engine.invalid/p.sh' }], { candidates: ['~/.local/bin/fake-p-engine'] })], { has: async n => n !== 'git-lfs' });
  const j = await h.install('fake-p'); assert.strictEqual(j.error, null);
  const said = fs.readFileSync(log, 'utf8').split('\n').filter(l => l.startsWith('apt-get')); assert.deepStrictEqual(said, ['apt-get update -qq (noninteractive)', 'apt-get install -y -qq -- git-lfs (noninteractive)']);
});

test('a Python environment: uv from its own installer, then bin/python; and a launcher that can be run', { skip }, async () => {
  // a uv that makes a folder and writes down what it was asked, in place of the real one
  const uv = `#!/bin/sh\necho "uv $*" >> "${log}"\ncase "$1" in venv) for d; do :; done; mkdir -p "$d/bin"; printf '#!/bin/sh\\necho "Python 3.12"\\n' > "$d/bin/python"; chmod +x "$d/bin/python";; esac\n`;
  served.set('/astral.sh/uv/install.sh', Buffer.from(`#!/bin/sh\nmkdir -p ~/.local/bin\ncat > ~/.local/bin/uv <<'X'\n${uv}X\nchmod +x ~/.local/bin/uv\n`)); fs.rmSync(log, { force: true });
  const h = hub([own('fake-py', [{ python: { version: '3.12', packages: ['fake-engine[server]'], args: ['--prerelease=allow'] } }, { file: { path: '{dir}/run-it', text: '#!/bin/sh\nexec "$(dirname "$0")/.venv/bin/python" "$@"\n' } }], { auto: { exe: '{dir}/run-it' } })], { uv: async () => null });
  const j = await h.install('fake-py'); assert.strictEqual(j.error, null); const env = path.join(h.runtime, 'fake-py', '.venv');
  assert.deepStrictEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), [`uv venv --python 3.12 --seed ${env}`, `uv pip install --python ${env}/bin/python fake-engine[server] --prerelease=allow`]);
  assert.strictEqual(h.config.engines['fake-py'].exe, path.join(h.runtime, 'fake-py', 'run-it')); assert.ok(x(h.config.engines['fake-py'].exe));
});

test('this Linux is read as it is: glibc, the distribution, how root is reached, and the packages that are there', { skip }, async () => {
  const LX = require('../../lib/linux'); assert.match(String(LX.glibc()), /^2\.\d+$/); assert.ok(LX.osRelease().id);
  const r = await LX({ onPath: platform.onPath }).packages('X', ['curl']); assert.ok(r === null || r.cmd, 'there, or a command that installs it');
  assert.strictEqual(OC.status(shipped('whisper-cpp').raw || shipped('whisper-cpp'), 'linux', process.arch).how, 'download');
});

test('FFmpeg comes with an engine that needs it: downloaded, checked, run, and on the engine\'s PATH; a second engine takes the same copy', { skip }, async () => {
  const MEDIA = require('../../lib/media'); const key = `linux-${process.arch === 'arm64' ? 'arm64' : 'x64'}`; const real = MEDIA.BUILDS[key]; const was = process.env.PATH;
  const body = Buffer.from('#!/bin/sh\necho "$0"\n'); for (const f of real.files) served.set(new URL(f.url).pathname.replace(/^/, '/github.com'), body);
  MEDIA.BUILDS[key] = { ...real, files: real.files.map(f => ({ ...f, size: body.length, sha256: sha(body) })) }; for (const n of ['ffmpeg', 'ffprobe']) fs.renameSync(path.join(bin, n), path.join(bin, `${n}.off`));
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  try {
    if (platform.onPath('ffmpeg') && platform.onPath('ffprobe')) return;     // a computer with its own in /usr/bin
    const need = id => own(id, [{ file: { path: '{dir}/srv', text: engine('1.0') } }], { candidates: [], auto: { exe: '{dir}/srv' }, top: { ffmpeg: { for: 'videos' } } });
    const a = need('needs-ff'), b = need('needs-ff-too'); const h = hub([a, b]); const j = await h.install('needs-ff'); assert.strictEqual(j.error, null); assert.strictEqual(j.steps, 6);
    const at = path.join(h.runtime, 'ffmpeg', real.version, 'bin'); assert.ok(x(path.join(at, 'ffmpeg')) && x(path.join(at, 'ffprobe')));
    assert.strictEqual(E.helperEnv(a, path.join(h.runtime, 'needs-ff', 'srv')).PATH.split(':')[0], at); assert.strictEqual((await h.install('needs-ff-too')).steps, 1);
    MEDIA.BUILDS[key].files[0].sha256 = sha('something else'); const h2 = hub([a]); assert.match((await h2.install('needs-ff')).error, /published checksum/);
  } finally { MEDIA.BUILDS[key] = real; process.env.PATH = was; for (const n of ['ffmpeg', 'ffprobe']) fs.renameSync(path.join(bin, `${n}.off`), path.join(bin, n)); }
});
