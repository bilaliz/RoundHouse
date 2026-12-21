'use strict';
// Unpacking a download on Linux (lib/unpack.js): what comes out, and that no archive can write outside its own folder.
// Everything here but the links really made on disk runs on Windows too.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { unpack, isArchive, merge } = require('../../lib/unpack');
const { tar, pax, zip, gz, zst } = require('../archives');

const LINKS = process.platform === 'win32' ? 'making a link needs a right that Windows does not give everyone; this runs on Linux' : false;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-unpack-')); let n = 0;
async function out(name, body, o) {
  const top = path.join(tmp, String(++n)); fs.mkdirSync(top); const file = path.join(top, name); fs.writeFileSync(file, body); const dir = path.join(top, 'in', 'engine');
  const before = () => fs.readdirSync(top, { recursive: true }).map(String).filter(x => !x.startsWith(`in${path.sep}engine`) && x !== 'in' && x !== name);
  try { const count = await unpack(file, dir, o); return { dir, count, stray: before(), read: f => fs.readFileSync(path.join(dir, f), 'utf8') }; }
  catch (e) { return { dir, error: e, stray: before() }; }
}
const refused = (r, re = /outside its own folder/) => { assert.ok(r.error, 'it must be refused'); assert.match(r.error.message, re); assert.deepStrictEqual(r.stray, [], 'nothing was written outside'); };
const engine = [{ name: './', type: '5' }, { name: './bin/', type: '5' }, { name: './bin/engine', body: '#!/bin/sh\necho hi\n', mode: 0o755 }, { name: './README', body: 'read me' }, { name: './empty', body: '' }];

test('.tar.gz, .tgz, .tar.zst, .tar and .zip are unpacked, with folders, empty files and the executable bit', async () => {
  const big = 'x'.repeat(3 << 20);
  for (const [name, body] of [['a.tar.gz', gz(tar([...engine, { name: 'big', body: big }]))], ['a.tgz', gz(tar([...engine, { name: 'big', body: big }]))], ['a.tar.zst', zst(tar([...engine, { name: 'big', body: big }]))], ['a.tar', tar([...engine, { name: 'big', body: big }])],
    ['a.zip', zip([{ name: 'bin/', mode: 0o040755 }, { name: 'bin/engine', body: '#!/bin/sh\necho hi\n', mode: 0o100755 }, { name: 'README', body: 'read me' }, { name: 'empty' }, { name: 'big', body: big }])]]) {
    const r = await out(name, body); assert.strictEqual(r.error, undefined, name);
    assert.strictEqual(r.count, 4, name); assert.strictEqual(r.read('README'), 'read me'); assert.strictEqual(r.read('empty'), ''); assert.strictEqual(r.read('big').length, big.length);
    if (process.platform !== 'win32') { assert.ok(fs.statSync(path.join(r.dir, 'bin/engine')).mode & 0o100, `${name}: the program can be run`); assert.ok(!(fs.statSync(path.join(r.dir, 'README')).mode & 0o111)); }
  }
  assert.ok(isArchive('ollama-linux-amd64.tar.zst') && !isArchive('koboldcpp-linux-x64') && !isArchive('x.tar.xz'));
});

test('long names (pax and GNU), leading folders left out, and a second archive over the first', async () => {
  const long = `${'folder/'.repeat(30)}engine`;
  const p = await out('a.tar.gz', gz(tar([pax({ path: long }), { name: 'short', body: 'pax' }, { name: '././@LongLink', type: 'L', body: `${long}2\0` }, { name: 'short', body: 'gnu' }])));
  assert.strictEqual(p.error, undefined); assert.strictEqual(p.read(long), 'pax'); assert.strictEqual(p.read(`${long}2`), 'gnu');
  const s = await out('a.tar.gz', gz(tar([{ name: 'engine-1.0/', type: '5' }, { name: 'engine-1.0/bin/engine', body: 'e' }])), { strip: 1 });
  assert.strictEqual(s.read('bin/engine'), 'e');
  const over = path.join(tmp, 'over.tar.gz'); fs.writeFileSync(over, gz(tar([{ name: 'bin/engine', body: 'newer' }, { name: 'lib/x.so', body: 'l' }])));
  await unpack(over, s.dir); assert.strictEqual(s.read('bin/engine'), 'newer'); assert.strictEqual(s.read('lib/x.so'), 'l');
  const part = path.join(tmp, 'part'); fs.mkdirSync(path.join(part, 'lib'), { recursive: true }); fs.writeFileSync(path.join(part, 'lib', 'y.so'), 'y'); fs.writeFileSync(path.join(part, 'lib', 'x.so'), 'newer');
  merge(part, s.dir); assert.deepStrictEqual([s.read('lib/x.so'), s.read('lib/y.so'), fs.existsSync(part)], ['newer', 'y', false]);
});

test('a name that leads out of the folder is refused: "..", absolute, a drive', async () => {
  for (const name of ['../evil', 'bin/../../evil', '..', '/etc/evil', 'C:/path', 'a/..']) {
    refused(await out('a.tar.gz', gz(tar([{ name: 'ok', body: '1' }, { name, body: 'evil' }]))));
    refused(await out('a.tar.gz', gz(tar([pax({ path: name }), { name: 'innocent', body: 'evil' }]))));
    refused(await out('a.zip', zip([{ name, body: 'evil' }])));
  }
  refused(await out('a.tar.gz', gz(tar([{ name: '../evil/', type: '5' }]))));
  refused(await out('a.tar.gz', gz(tar([{ name: 'x/../../evil', body: 'evil' }])), { strip: 1 }), /outside its own folder/);
  if (process.platform === 'win32') refused(await out('a.zip', zip([{ name: '..\\..\\evil', body: 'evil' }])));
});

test('a link that leads out of the folder is refused: absolute, by "..", through another name, a hard link', async () => {
  for (const link of ['/etc/passwd', '../../evil', '..//../evil', 'bin/../../../evil', 'C:/path', '']) refused(await out('a.tar.gz', gz(tar([{ name: 'l', type: '2', link }]))));
  refused(await out('a.tar.gz', gz(tar([pax({ linkpath: '../../evil' }), { name: 'l', type: '2', link: 'fine' }]))));
  refused(await out('a.zip', zip([{ name: 'l', body: '../../evil', mode: 0o120777 }])));
  for (const link of ['../evil', '/etc/passwd']) refused(await out('a.tar.gz', gz(tar([{ name: 'h', type: '1', link }]))));
  refused(await out('a.tar.gz', gz(tar([{ name: 'h', type: '1', link: 'missing' }]))), /not in it/);
  for (const type of ['3', '4', '6']) refused(await out('a.tar.gz', gz(tar([{ name: 'dev', type }]))), /neither a file, a folder nor a link/);
});

test('links inside the folder are kept, and nothing is written through one that would lead out', { skip: LINKS }, async () => {
  const r = await out('a.tar.gz', gz(tar([{ name: 'bin/python3.13', body: 'py', mode: 0o755 }, { name: 'bin/python3', type: '2', link: 'python3.13' }, { name: 'lib', type: '2', link: 'real/lib' }, { name: 'real/lib/a.so', body: 'a' }, { name: 'bin/up', type: '2', link: '../real' }, { name: 'same', type: '1', link: 'real/lib/a.so' }])));
  assert.strictEqual(r.error, undefined); assert.strictEqual(r.read('bin/python3'), 'py'); assert.strictEqual(r.read('lib/a.so'), 'a'); assert.strictEqual(r.read('bin/up/lib/a.so'), 'a'); assert.strictEqual(r.read('same'), 'a');
  // deep in name, shallow on disk: p/q/s is t, so "../../../x" from p/q/s/l is outside although the names alone say inside
  refused(await out('a.tar.gz', gz(tar([{ name: 't/', type: '5' }, { name: 'p/q/s', type: '2', link: '../../t' }, { name: 'p/q/s/l', type: '2', link: '../../../x' }]))));
  // a file already there as a link out of the folder is replaced, not written through
  const top = path.join(tmp, 'planted'), dir = path.join(top, 'in'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(top, 'mine'), 'mine'); fs.symlinkSync('../mine', path.join(dir, 'x')); fs.symlinkSync('..', path.join(dir, 'd'));
  const f = path.join(top, 'a.tar.gz'); fs.writeFileSync(f, gz(tar([{ name: 'x', body: 'new' }]))); await unpack(f, dir);
  assert.strictEqual(fs.readFileSync(path.join(top, 'mine'), 'utf8'), 'mine'); assert.strictEqual(fs.readFileSync(path.join(dir, 'x'), 'utf8'), 'new');
  fs.writeFileSync(f, gz(tar([{ name: 'd/evil', body: 'evil' }]))); await assert.rejects(unpack(f, dir), /outside its own folder/); assert.ok(!fs.existsSync(path.join(top, 'evil')));
});

test('a set-user-id program loses that bit', { skip: process.platform === 'win32' ? 'Windows has no such bit' : false }, async () => {
  const r = await out('a.tar.gz', gz(tar([{ name: 'su', body: 'x', mode: 0o4755 }]))); assert.strictEqual(fs.statSync(path.join(r.dir, 'su')).mode & 0o7777, 0o755);
});

test('a broken download says so: cut short, damaged, empty, not an archive, or cancelled', async () => {
  const whole = tar(engine);
  assert.match((await out('a.tar', whole.subarray(0, 1536 + 5))).error.message, /ends too early/);
  assert.ok((await out('a.tar.gz', gz(whole).subarray(0, 60))).error);
  const bad = Buffer.from(whole); bad[10] ^= 1; assert.match((await out('a.tar', bad)).error.message, /damaged/);
  assert.match((await out('a.tar', Buffer.alloc(1024))).error.message, /empty/);
  assert.match((await out('a.zip', Buffer.from('<html>not found</html>'))).error.message, /damaged/);
  const z = zip([{ name: 'a', body: 'hello hello hello' }]); z[33] ^= 0xff; assert.ok((await out('a.zip', z)).error);
  assert.match((await out('a.tar.xz', whole)).error.message, /not an archive RoundHouse can unpack/);
  const stop = new AbortController(); stop.abort(); assert.strictEqual((await out('a.tar', whole, { signal: stop.signal })).error.message, 'cancelled');
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
