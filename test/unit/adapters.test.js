'use strict';
// Adapters (spec section 36): the plug-in checks, the shipped engines that use one, and the small pieces they share.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const adapters = require('../../lib/adapters');
const { parts, form, base64 } = require('../../lib/adapters/call');
const { unzip } = require('../../lib/adapters/zip');
const { zip } = require('../fake-adapters');
const engines = require('../../lib/engines');
const runner = require('../../lib/runner');
const MK = require('../../public/features/media-kinds.js');
const platform = require('../../lib/platform');
const OC = require('../../lib/oneclick');

const DIR = path.join(__dirname, '..', '..', 'engines');
const shipped = fs.readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));
const NEW = ['pocket-tts', 'fish-speech-docker', 'whisperlive-docker', 'ace-step', 'mineru', 'lightx2v-docker', 'lightx2v-image-docker'];

function broken(change) {
  const f = path.join(engines.USER_DIR, 'adapter-test.json'); fs.mkdirSync(engines.USER_DIR, { recursive: true });
  engines.setClock && engines.setClock(() => Date.now() + (broken.n = (broken.n || 0) + 5000));
  fs.writeFileSync(f, JSON.stringify({ id: 'adapter-test', name: 'X', formats: ['gguf'], command: ['{exe}'], noOptions: 'None.', ...change }));
  try { return (engines.load().find(m => m.id === 'adapter-test') || {}).broken || null; } finally { fs.unlinkSync(f); }
}
test('an unknown adapter, a service with one, a malformed "ownModel" or variable setting mark the plug-in as broken', () => {
  assert.strictEqual(broken({ adapter: 'mineru' }), null);
  assert.match(broken({ adapter: 'nope' }), /names "nope", which RoundHouse does not have\. It has: .*mineru/);
  assert.match(broken({ adapter: 'constructor' }), /does not have/);
  assert.match(broken({ ownModel: { name: 'X' } }), /"ownModel" must be/);
  assert.match(broken({ options: [{ flag: '--x', place: 'env' }] }), /"place": "env"/);
});

test('each new engine is installed in full, proves itself by running, and shows its settings', () => {
  for (const id of NEW) {
    const m = shipped.find(x => x.id === id); assert.ok(m, id);
    assert.strictEqual(m.verified, false, id); assert.ok(m.detect.timeoutSec >= 120 && m.detect.why, id);
    assert.ok(m.detect.command.some(a => a === '--help' || /^import /.test(a)), `${id}: detect runs the program`);
    assert.ok(!m.detect.command.includes('inspect'), id); assert.ok(m.help.length && m.options.length, id);
    if (m.detect.command[1] === 'run') assert.strictEqual(m.detect.command[m.detect.command.indexOf('--pull') + 1], 'never', id);
    if (m.command[1] === 'run') assert.ok(m.command.some(a => a.startsWith('127.0.0.1:{port}:')) && !m.command.some(a => a === '0.0.0.0:{port}'), `${id} is reachable from this computer only`);
    if (id !== 'whisperlive-docker') assert.ok(adapters.adapterOf(m), id);
  }
  for (const m of shipped.filter(x => x.id === 'fish-speech-docker')) for (const i of [m.install, m.linux.install]) assert.match(i.summary, /Not free for commercial use/);
});

// each system's plan is made on every system: the computer is described here, and GitHub's answers are the saved ones
test('their install steps are planned with every value filled in', async t => {
  const fail = (msg, status) => Object.assign(new Error(msg), { status });
  const tmp = path.join(require('os').tmpdir(), 'rh-adapters-plan');   // only named: a plan writes nothing
  const RELEASES = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'releases', 'mac.json'), 'utf8')).releases;
  const gh = async p => { const m = p.match(/^repos\/([^/]+\/[^/]+)\/releases\/latest$/); assert.ok(m && RELEASES[m[1]], p); return RELEASES[m[1]]; };
  const planner = sys => require('../../lib/features/updates/recipes')({ ctx: { gpus: async () => [{ name: 'test' }], hardware: async () => ({ gpus: [] }), config: { roots: [] }, engines: { resolveExe: () => null }, manifestOf: () => null }, platform: { ...platform, WIN: sys === 'windows', MAC: sys === 'mac', OS: sys }, fail,
    gh, linux: { arch: 'arm64', mac: { macos: '26.1', tools: true, has: () => false } }, download: async () => '', expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => tmp, switchTo: () => {}, distro: async () => 'Ubuntu' });
  for (const sys of ['windows', 'linux', 'mac']) for (const id of NEW) {
    const raw = shipped.find(x => x.id === id); if (OC.status(raw, sys).how !== 'steps') continue;
    let p; try { p = await planner(sys).plan(OC.forSystem(raw, sys)); } catch (e) { if (/Docker|git/.test(e.message)) { t.diagnostic(`${id} on ${sys}: ${e.message}`); continue; } throw e; }
    assert.ok(p.steps.length && !/\{(runtime|dir|venv|library|home)\}/.test(JSON.stringify(p)), `${id} on ${sys}`);
  }
});

test('which Try tab they land in, and none of them is offered for chat', () => {
  const kinds = { 'pocket-tts': ['speak'], 'fish-speech-docker': ['speak'], 'whisperlive-docker': ['speech'], 'ace-step': ['music'], mineru: ['documents'], 'lightx2v-docker': ['videos'], 'lightx2v-image-docker': ['images'] };
  for (const id of NEW) { const m = shipped.find(x => x.id === id); const model = { name: 'M', format: m.formats[0], category: 'chat', meta: {} };
    assert.deepStrictEqual([...MK.kindsOf({ engine: id }, model, m)], kinds[id], id); assert.strictEqual(MK.canChat({}, model, m), false, id); }
});

test('a setting passed as a variable is not on the command line, and one left alone is not passed', () => {
  const m = { name: 'A', command: ['{exe}', '--port', '{port}'], env: { A_FIXED: '1' } }; const options = [{ flag: 'A_ONE', place: 'env', aliases: [] }, { flag: 'A_TWO', place: 'env', aliases: [] }, { flag: '--n', aliases: [] }];
  const b = runner.buildArgs(m, process.execPath, { name: 'x', file: '' }, 1, 'x', { A_ONE: true, '--n': '2' }, '', options);
  assert.deepStrictEqual([b.args, b.env], [['--port', '1', '--n', '2'], { A_FIXED: '1', A_ONE: 'true' }]);
});

test('uploads are read part by part, and base64 is checked and capped', () => {
  const f = form([{ name: 'model', value: 'm' }, { name: 'file', buf: Buffer.from('a\r\n--b\r\n\0'), filename: 'x.pdf', type: 'application/pdf' }]);
  const p = parts(f.body, f.headers['content-type']); assert.strictEqual(p.model.buf.toString(), 'm'); assert.deepStrictEqual([p.file.filename, p.file.buf.toString('latin1')], ['x.pdf', 'a\r\n--b\r\n\0']);
  assert.strictEqual(parts(Buffer.from('x'), 'text/plain'), null); assert.deepStrictEqual(Object.keys(parts(Buffer.from('junk'), 'multipart/form-data; boundary=q')), []);
  assert.strictEqual(base64('data:audio/wav;base64,YWI=', 'It', 10).toString(), 'ab');
  assert.throws(() => base64('no base64!', 'It', 10), /must be sent as base64/); assert.throws(() => base64('A'.repeat(4 << 20), 'It', 1 << 20), /at most 1 MB/);
});

test('a result ZIP is read in memory, with a limit on what it unpacks to', () => {
  const z = zip({ 'markdown.md': 'hi', 'images/a.png': 'P' }); const u = unzip(z);
  assert.deepStrictEqual(Object.entries(u).map(([k, v]) => [k, v.toString()]), [['markdown.md', 'hi'], ['images/a.png', 'P']]);
  assert.throws(() => unzip(zip({ big: 'x'.repeat(100000) }), { max: 1000 }), /too large/); assert.throws(() => unzip(Buffer.from('nothing')), /not a ZIP/);
});

test('the Music and Documents tabs and the voice sample check what they send', () => {
  const music = require('../../public/features/media-music.js'), docs = require('../../public/features/media-documents.js'), voice = require('../../public/features/media-voice.js');
  assert.deepStrictEqual(music.request('m', { prompt: ' jazz ', seconds: '30', seed: '' }), { model: 'm', prompt: 'jazz', seconds: 30, response_format: 'mp3' });
  assert.throws(() => music.request('m', { prompt: 'x', seconds: '5' }), /Length must be a whole number from 10 to 600/); assert.throws(() => music.request('m', {}), /Describe the music/);
  assert.deepStrictEqual(docs.request('m', { data: 'QQ==', name: 'a.pdf', pages: '1-3, 5', ocr: true }), { model: 'm', file: 'QQ==', name: 'a.pdf', pages: '1-3, 5', ocr: 'ocr' });
  assert.throws(() => docs.request('m', { pages: 'all of it' }), /Pages must be numbers/); assert.match(docs.problem(null), /Choose a PDF/); assert.match(docs.problem({ size: 46 << 20 }), /larger than 45 MB/);
  assert.strictEqual(docs.saveName('My: letter.v2.pdf'), 'My- letter.v2.md');
  assert.deepStrictEqual(voice.fields({ data: 'QQ==', words: ' hi ' }, { words: true }), { voice_sample: 'QQ==', voice_sample_text: 'hi' });
  assert.throws(() => voice.fields({ data: 'QQ==' }, { words: true }), /Type the words spoken/); assert.deepStrictEqual(voice.fields({ data: 'QQ==' }, null), {}); assert.match(voice.problem({ size: 16 << 20 }), /larger than 15 MB/);
});
