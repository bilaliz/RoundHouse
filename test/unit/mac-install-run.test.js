'use strict';
// One-click installs on macOS, really run from start to end on a Mac (GitHub's macos-latest): a release, an install.sh
// and a Homebrew that this test makes itself, on a server of its own on this computer, installed by the updates feature
// as the Install button does it. The home folder is a temporary one, "sudo" is a script that writes down that it was
// called, and no real engine is touched. The same logic as plans is in mac-installs.test.js, on every system.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const { tar, zip, gz } = require('../archives');

const skip = process.platform === 'darwin' ? false : 'installs for macOS run only on a Mac';
// its real path: a Mac's temporary folder is reached through a link (/var is /private/var)
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rh mac install '))); const home = path.join(tmp, 'home'), bin = path.join(tmp, 'bin'), log = path.join(tmp, 'log');
const ARM = process.arch === 'arm64';
const engine = says => `#!/bin/sh\n# a fake engine\ncase "$1" in --version) echo "${says}";; *) echo "usage: engine --model FILE";; esac\n`;
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const served = new Map(); let server, base; const realFetch = globalThis.fetch;
const releases = {};                                           // repo -> { tag, assets: { name: Buffer }, wrong? }
function script(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); fs.chmodSync(file, 0o755); }
const said = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);

let platform, E;
test.before(async () => {
  if (skip) return;
  fs.mkdirSync(home, { recursive: true }); process.env.HOME = home; process.env.PATH = `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`; process.env.ROUNDHOUSE_DATA = path.join(tmp, 'rh-data');
  process.env.MY_SECRET_TOKEN = 'must-not-reach-a-downloaded-script';
  script(path.join(bin, 'sudo'), `#!/bin/sh\necho "sudo $*" >> "${log}"\nexit 1\n`);
  script(path.join(bin, 'brew'), `#!/bin/sh\necho "brew $*" >> "${log}"\nmkdir -p "${home}/brewed"\nprintf '#!/bin/sh\\necho "text-embeddings-router 1.9.0"\\n' > "${home}/brewed/text-embeddings-router"\nchmod +x "${home}/brewed/text-embeddings-router"\n`);
  // this computer has FFmpeg, so an engine that needs it downloads none; the test below takes it away
  for (const n of ['ffmpeg', 'ffprobe']) script(path.join(bin, n), '#!/bin/sh\necho own\n');
  platform = require('../../lib/platform'); E = require('../../lib/engines');
  server = http.createServer((q, r) => { const b = served.get(q.url); if (!b) { r.writeHead(404); return r.end('no'); } r.writeHead(200, { 'Content-Length': b.length }); r.end(b); });
  await new Promise(res => server.listen(0, '127.0.0.1', res)); base = `http://127.0.0.1:${server.address().port}`;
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

function hub(plugins) {
  const runtime = fs.mkdtempSync(path.join(tmp, 'runtime-')); const config = { engines: {}, roots: [], updates: { runtimeDir: runtime } }; const all = new Map(plugins.map(p => [p.id, p]));
  const ctx = { DATA: fs.mkdtempSync(path.join(tmp, 'data-')), ROOT: tmp, platform, config, saveConfig() {}, gpus: async () => [], hardware: async () => ({ gpus: [] }), linux: { mac: { macos: '26.1', tools: true } },
    manifestOf: id => all.get(id) || null, engines: E, runner: { list: () => [] }, services: { forgetAddress() {} }, features: () => [], lib: () => ({ models: [] }), rescan() {},
    installed: async m => { const exe = E.resolveExe(m, config.engines[m.id] || {}); if (!exe || !fs.existsSync(exe)) return { found: false }; if (m.detect) { const d = await E.detect(m, exe, true); if (!d.ok) return { found: false, exe, problem: 'its check did not pass' }; } return { found: true, exe }; } };
  let last; ctx.send = (r, code, o) => { last = { code, ...o }; }; const U = require('../../lib/features/updates')(ctx);
  return { runtime, config, repair: async id => { await U.repair(id); for (let i = 0; i < 600; i++) { const j = U.job(id); if (j && j.endedAt) return j; await new Promise(res => setTimeout(res, 50)); } throw new Error('the repair did not end'); }, install: async id => { await U.api({ p: ['updates', 'install'], M: 'POST', body: { engine: id }, res: null }); if (last.code !== 200) return { step: 'refused', error: last.error }; for (let i = 0; i < 600; i++) { const j = U.job(id); if (j && j.endedAt) return j; await new Promise(res => setTimeout(res, 50)); } throw new Error('the install did not end'); } };
}
const shipped = (id, more = {}) => ({ ...E._normalize(JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', `${id}.json`), 'utf8')), `${id}.json`), executable: { candidates: [] }, ...more });
const own = (id, steps, candidates = []) => E._normalize({ id, name: id, formats: ['gguf'], executable: { candidates }, command: ['{exe}', '--model', '{model}', '--port', '{port}'], install: { needs: 'mac', auto: { steps } } }, `${id}.json`);
const x = f => (fs.statSync(f).mode & 0o111) !== 0;

test('a release: downloaded, checked, unpacked without its top folder, made executable, tried and switched to', { skip: skip || (!ARM && 'llama.cpp has no build for this Mac') }, async () => {
  releases['ggml-org/llama.cpp'] = { tag: 'b13590', assets: { 'llama-b13590-bin-macos-arm64.tar.gz': gz(tar([{ name: 'llama-b13590/', type: '5' }, { name: 'llama-b13590/llama-server', body: engine('version: 13590 (abcdef0)'), mode: 0o755 }, { name: 'llama-b13590/libggml.0.dylib', body: 'g' }, { name: 'llama-b13590/libggml.dylib', type: '2', link: 'libggml.0.dylib' }])) } };
  const h = hub([shipped('llama-cpp')]); const j = await h.install('llama-cpp'); assert.strictEqual(j.error, null); assert.strictEqual(j.step, 'done'); assert.strictEqual(j.result.verified, 1, 'its checksum was compared');
  const at = path.join(h.runtime, 'llama.cpp', 'b13590'); assert.strictEqual(h.config.engines['llama-cpp'].exe, path.join(at, 'llama-server')); assert.ok(x(path.join(at, 'llama-server'))); assert.strictEqual(fs.readFileSync(path.join(at, 'libggml.dylib'), 'utf8'), 'g');
});

test('a .tgz, a single program file and a .zip; none of them carries a quarantine mark, and none is changed', { skip }, async () => {
  releases['ollama/ollama'] = { tag: 'v0.40.25', assets: { 'ollama-darwin.tgz': gz(tar([{ name: 'ollama', body: engine('ollama version is 0.40.25'), mode: 0o755 }, { name: 'libggml-base.dylib', body: 'g' }])) } };
  const o = hub([shipped('ollama')]); assert.strictEqual((await o.install('ollama')).error, null); const exe = o.config.engines.ollama.exe; assert.strictEqual(path.basename(exe), 'ollama'); assert.strictEqual(fs.readFileSync(exe, 'utf8'), engine('ollama version is 0.40.25'));
  assert.doesNotMatch(require('child_process').execFileSync('/usr/bin/xattr', [exe], { encoding: 'utf8' }), /com\.apple\.quarantine/);
  if (!ARM) return;
  releases['LostRuins/koboldcpp'] = { tag: 'v1.127', assets: { 'koboldcpp-mac-arm64': Buffer.from(engine('1.127')) } };
  const k = hub([shipped('koboldcpp')]); assert.strictEqual((await k.install('koboldcpp')).error, null); assert.ok(x(k.config.engines.koboldcpp.exe));
  releases['leejet/stable-diffusion.cpp'] = { tag: 'master-1281-b76a6c3', assets: { 'sd-master-b76a6c3-bin-Darwin-macOS-26.7.3-arm64.zip': zip([{ name: 'sd-server', body: engine('unknown') }, { name: 'libstable-diffusion.dylib', body: 's' }]) } };
  const s = hub([shipped('sd-cpp')]); assert.strictEqual((await s.install('sd-cpp')).error, null); assert.ok(x(s.config.engines['sd-cpp'].exe));
});

test('a wrong checksum, an archive that writes outside its folder, and a program that does not start are not used', { skip }, async () => {
  const bad = async (entries, re, more = {}) => { releases['ollama/ollama'] = { tag: 'v0.40.25', assets: { 'ollama-darwin.tgz': gz(tar(entries)) }, ...more }; const h = hub([shipped('ollama')]); const j = await h.install('ollama'); assert.strictEqual(j.step, 'failed'); assert.match(j.error, re); assert.ok(!(h.config.engines.ollama || {}).exe); };
  const good = { name: 'ollama', body: engine('ollama version is 0.40.25'), mode: 0o755 };
  await bad([good], /does not match its published checksum/, { wrong: true });
  await bad([good, { name: '../../evil', body: 'evil' }], /outside its own folder/); assert.ok(!fs.existsSync(path.join(tmp, 'evil')));
  await bad([{ ...good, body: '#!/bin/sh\nexit 1\n' }], /did not start/);
});

test('Repair of a download: what is missing comes back, a program that lost its right to run gets it back, settings stay', { skip }, async () => {
  releases['ollama/ollama'] = { tag: 'v0.40.25', assets: { 'ollama-darwin.tgz': gz(tar([{ name: 'ollama', body: engine('ollama version is 0.40.25'), mode: 0o755 }, { name: 'lib/libggml.dylib', body: 'g' }, { name: 'settings.json', body: 'theirs' }])) } };
  const h = hub([shipped('ollama')]); assert.strictEqual((await h.install('ollama')).error, null); const exe = h.config.engines.ollama.exe, dir = path.dirname(exe);
  fs.rmSync(path.join(dir, 'lib'), { recursive: true }); fs.chmodSync(exe, 0o644); fs.writeFileSync(path.join(dir, 'settings.json'), 'mine');
  const j = await h.repair('ollama'); assert.strictEqual(j.error, null); assert.ok(x(exe)); assert.strictEqual(fs.readFileSync(path.join(dir, 'lib', 'libggml.dylib'), 'utf8'), 'g'); assert.strictEqual(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), 'mine');
});

test('a real program without its signature is named as that', { skip: skip || (!ARM && 'only Apple silicon asks for one') }, async t => {
  const f = path.join(tmp, 'unsigned'); fs.copyFileSync(process.execPath, f); fs.chmodSync(f, 0o755);
  try { require('child_process').execFileSync('/usr/bin/codesign', ['--remove-signature', f], { stdio: 'ignore' }); } catch { return t.skip('codesign could not take the signature away here'); }
  assert.match(await require('../../lib/mac').signature(f, 'X'), /^X is not signed by its maker/);
});

test("a project's own install.sh: run as this user, without a terminal, and without RoundHouse's own environment", { skip }, async () => {
  served.set('/engine.invalid/install.sh', Buffer.from('#!/bin/sh\nset -eu\nmkdir -p "$HOME/.local/bin"\nif read -r a; then echo "stdin answered" >&2; exit 5; fi\nif (read -r b < /dev/tty) 2>/dev/null; then echo "a terminal answered" >&2; exit 6; fi\nprintf \'%s\\n\' "$*" > "$HOME/args.txt"\nenv > "$HOME/env.txt"\nprintf \'#!/bin/sh\\necho hi\\n\' > "$HOME/.local/bin/fake-sh-engine"\nchmod +x "$HOME/.local/bin/fake-sh-engine"\n'));
  const h = hub([own('fake-sh', [{ sh: 'https://engine.invalid/install.sh', args: ['--yes', 'two words', '$(id)'] }], ['~/.local/bin/fake-sh-engine'])]);
  const j = await h.install('fake-sh'); assert.strictEqual(j.error, null); assert.strictEqual(j.result.exe, path.join(home, '.local', 'bin', 'fake-sh-engine'));
  assert.strictEqual(fs.readFileSync(path.join(home, 'args.txt'), 'utf8').trim(), '--yes two words $(id)'); assert.doesNotMatch(fs.readFileSync(path.join(home, 'env.txt'), 'utf8'), /MY_SECRET_TOKEN|must-not-reach/);
});

test('a Python environment with everything in it: uv from its own installer, never the Python that macOS or anyone else put there', { skip }, async () => {
  const uv = `#!/bin/sh\necho "uv $* ($UV_PYTHON_PREFERENCE)" >> "${log}"\ncase "$1" in venv) for d; do :; done; mkdir -p "$d/bin"; printf '#!/bin/sh\\necho "Python 3.12"\\n' > "$d/bin/python"; chmod +x "$d/bin/python";; pip) for d; do case "$d" in */bin/python) printf '#!/bin/sh\\necho usage\\n' > "$(dirname "$d")/mlx_lm.server"; chmod +x "$(dirname "$d")/mlx_lm.server";; esac; done;; esac\n`;
  served.set('/astral.sh/uv/install.sh', Buffer.from(`#!/bin/sh\nmkdir -p ~/.local/bin\ncat > ~/.local/bin/uv <<'X'\n${uv}X\nchmod +x ~/.local/bin/uv\n`)); fs.rmSync(log, { force: true });
  if (!ARM) return;
  const h = hub([shipped('mlx-lm')]); const j = await h.install('mlx-lm'); assert.strictEqual(j.error, null); const env = path.join(h.runtime, 'mlx-lm', '.venv');
  assert.deepStrictEqual(said(), [`uv venv --python 3.12 --seed ${env} (only-managed)`, `uv pip install --python ${env}/bin/python mlx-lm (only-managed)`]);
  assert.strictEqual(h.config.engines['mlx-lm'].exe, path.join(env, 'bin', 'mlx_lm.server'));
});

test('a Homebrew package, with the Homebrew that is there; and nothing on the way asked for root', { skip }, async () => {
  fs.rmSync(log, { force: true });
  const h = hub([own('fake-brew', [{ brew: 'text-embeddings-inference' }], ['~/brewed/text-embeddings-router'])]); const j = await h.install('fake-brew'); assert.strictEqual(j.error, null);
  assert.deepStrictEqual(said(), ['brew install text-embeddings-inference']);
  // a repair: Homebrew has it ("list" ends well), so it is told to put it there again
  assert.strictEqual((await h.repair('fake-brew')).error, null); assert.deepStrictEqual(said().slice(1), ['brew list --versions text-embeddings-inference', 'brew reinstall text-embeddings-inference']);
});

test('FFmpeg comes with an engine that needs it: downloaded, checked, run, and on the engine\'s PATH; a second engine takes the same copy', { skip }, async () => {
  const MEDIA = require('../../lib/media'); const key = `mac-${process.arch === 'arm64' ? 'arm64' : 'x64'}`; const real = MEDIA.BUILDS[key]; const was = process.env.PATH;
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
