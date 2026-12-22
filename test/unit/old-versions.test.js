'use strict';
// Old engine versions (lib/features/updates/oldcopies.js): which old copies an update removes under each choice, that
// only copies RoundHouse made, recorded and still holding only what it put there are ever removed by themselves, the
// folders that are never removed (also when reached another way: a junction, \\?\), the history that follows every
// removal, a removal that stops halfway, and the Clean up listing. Temp folders and fake engines only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const platform = require('../../lib/platform');
const OCmod = require('../../lib/features/updates/oldcopies');

const made = [];
function world(choice, { tied = () => true, jobActive = () => false, remover = null, procCheck = async () => 'free', linux = false, mac = false, table = null } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-oldv-'))); made.push(root);
  const rt = path.join(root, 'runtime');
  const manifests = [{ id: 'llama-cpp', name: 'llama.cpp' }, { id: 'basalt', name: 'Basalt' }, { id: 'other', name: 'Other' }, { id: 'svc', name: 'Service', kind: 'service' }];
  const W = { root, rt, instances: [], proofs: {}, library: [] };
  const ctx = W.ctx = {
    DATA: path.join(root, 'data'), ROOT: path.join(root, 'app'), platform,
    config: { engines: {}, updates: choice ? { oldVersions: choice } : {}, roots: [path.join(root, 'models')] },
    saveConfig: () => {},
    engines: { load: () => manifests, resolveExe: (m, e) => (e && e.exe) || null },
    runner: { list: () => W.instances },
    lib: () => ({ models: W.library }),
    features: () => [{ name: 'updates', oldCopies: { list: () => W.OC.older(), forget: (id, dir) => W.OC.forget(id, dir), removeChosen: f => W.OC.removeChosen(f) } }, { name: 'cleanup', ...W.cleanup }],
  };
  W.cleanup = require('../../lib/features/cleanup')(ctx);
  const layout = { 'llama-cpp': () => ({ parents: [path.join(rt, 'llama.cpp')], exeRels: [] }), basalt: () => ({ parents: [path.join(root, 'Basalt')], exeRels: [] }),
    other: () => ({ parents: [path.join(rt, 'other')], exeRels: ['venv/Scripts/other.exe'] }) };
  W.make = (settings = ctx.config.updates) => require('../../lib/features/updates/oldcopies')({ ctx, platform, settings: () => settings, runtimeDir: () => rt,
    remover: remover ? (dir => remover(dir, W)) : (dir => W.cleanup.removeSafely(dir)), proof: { copyReady: (id, exe) => W.proofs[platform.pathKey(exe)] || 0 },
    nameOf: id => (manifests.find(m => m.id === id) || {}).name || id, layoutOf: id => (layout[id] ? layout[id]() : null), tied, jobActive, procCheck, linux, mac, processTable: async () => table });
  W.OC = W.make();
  // a copy of an engine: its folder, its program, and (unless marked is false) the marker and the record of its files
  W.copy = async (id, dir, { exe = 'llama-server.exe', bytes = 1000, marked = true, version = path.basename(dir) } = {}) => {
    const full = path.resolve(root, dir); const prog = path.join(full, exe);
    fs.mkdirSync(path.dirname(prog), { recursive: true }); fs.writeFileSync(prog, Buffer.alloc(bytes));
    if (marked) { assert.ok(W.OC.mark(full, id, version)); assert.ok(await W.OC.seal(full, id, version)); }
    return { dir: full, exe: prog, version, size: bytes };
  };
  W.use = (id, c, at = Date.now(), extra = {}) => {
    const h = ctx.config.updates.history = ctx.config.updates.history || {};
    const now = ctx.config.engines[id] && ctx.config.engines[id].exe;
    if (now) h[id] = [{ exe: now, configured: true, version: W.versions[now] || null, at, ...extra }, ...(h[id] || [])].slice(0, 5);
    ctx.config.engines[id] = { exe: c.exe }; W.versions[c.exe] = c.version;
  };
  W.versions = {};
  W.history = id => (ctx.config.updates.history[id] || []).map(e => W.versions[e.exe]);
  W.chain = async (id, names, o = {}) => { const cs = []; for (const v of names) cs.push(await W.copy(id, `runtime/llama.cpp/${v}`, o)); for (const c of cs) W.use(id, c); return cs; };
  return W;
}
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const canLink = (() => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-link-')); try { fs.symlinkSync(d, path.join(d, 'l'), 'junction'); return true; } catch { return false; } finally { fs.rmSync(d, { recursive: true, force: true }); } })();

test('the marker and the record of files: only for that engine, in that very folder, at the place RoundHouse made it', async () => {
  const W = world();
  const c = await W.copy('llama-cpp', 'runtime/llama.cpp/b100', { version: '100' });
  const m = W.OC.readMarker(c.dir);
  assert.deepStrictEqual([m.kind, m.engine, m.version, m.folder, m.sealed, m.count], ['roundhouse-engine-copy', 'llama-cpp', '100', 'b100', true, 1]);
  assert.ok(fs.existsSync(path.join(c.dir, W.OC.LIST)));
  assert.strictEqual(W.OC.copyOf('llama-cpp', c.exe).mine, true);
  assert.strictEqual(W.OC.copyOf('other', c.exe).mine, false, "another engine's marker is not this engine's");
  const renamed = path.join(W.rt, 'llama.cpp', 'b100-copy'); fs.cpSync(c.dir, renamed, { recursive: true });
  assert.strictEqual(W.OC.copyOf('llama-cpp', path.join(renamed, 'llama-server.exe')).mine, false, 'a copy under another name');
  const elsewhere = path.join(W.root, 'MyTools', 'b100'); fs.cpSync(c.dir, elsewhere, { recursive: true });
  assert.strictEqual(W.OC.copyOf('llama-cpp', path.join(elsewhere, 'llama-server.exe')).mine, false, 'a copy under the same name elsewhere is the user\'s');
  // a marker from before files were recorded: not RoundHouse's own
  const old = await W.copy('llama-cpp', 'runtime/llama.cpp/b50', { marked: false });
  fs.writeFileSync(path.join(old.dir, W.OC.MARKER), JSON.stringify({ kind: 'roundhouse-engine-copy', engine: 'llama-cpp', version: '50', folder: 'b50' }));
  assert.strictEqual(W.OC.copyOf('llama-cpp', old.exe).mine, false);
  assert.strictEqual(await W.OC.seal(old.dir, 'other', '50'), false, "a folder with another engine's marker is not sealed");
});

test('"one" keeps the copy just replaced and removes older ones; the history and the freed space follow', async () => {
  const W = world('one');
  const cs = []; for (const [i, v] of ['b1', 'b2', 'b3', 'b4'].entries()) cs.push(await W.copy('llama-cpp', `runtime/llama.cpp/${v}`, { bytes: 1000 * (i + 1) }));
  for (const c of cs) W.use('llama-cpp', c);
  const r = await W.OC.apply('llama-cpp');
  assert.deepStrictEqual(r.removed.map(x => x.version).sort(), ['b1', 'b2']);
  assert.strictEqual(r.freed, cs[0].size + cs[1].size);
  assert.ok(!fs.existsSync(cs[0].dir) && !fs.existsSync(cs[1].dir) && fs.existsSync(cs[2].dir) && fs.existsSync(cs[3].dir));
  assert.deepStrictEqual(W.history('llama-cpp'), ['b3']);
  assert.match(W.OC.say(r), /^2 old copies were removed: \d+ MB freed\.$/);
  assert.deepStrictEqual((await W.OC.apply('llama-cpp')).removed, []);
});

test('"none" keeps the replaced copy until the new one has started a model here; a switch with no time is never proven', async () => {
  const W = world('none');
  const a = await W.copy('llama-cpp', 'runtime/llama.cpp/b1'), b = await W.copy('llama-cpp', 'runtime/llama.cpp/b2');
  W.use('llama-cpp', a); const at = Date.now(); W.use('llama-cpp', b, at);
  const r = await W.OC.apply('llama-cpp');
  assert.deepStrictEqual([r.removed, r.waiting.map(x => x.version)], [[], ['b1']]);
  W.proofs[platform.pathKey(a.exe)] = at + 1; assert.strictEqual(await W.OC.retry({ onlyWaiting: true }), null);
  W.proofs[platform.pathKey(b.exe)] = at - 1; assert.strictEqual(await W.OC.retry({ onlyWaiting: true }), null);
  W.proofs[platform.pathKey(b.exe)] = at + 1;
  assert.deepStrictEqual((await W.OC.retry({ onlyWaiting: true })).removed.map(x => x.version), ['b1']);
  assert.ok(!fs.existsSync(a.dir)); assert.deepStrictEqual(W.OC.pending(), []);
  // an entry without a time (an edited or foreign settings file): never proven, even with an old start on the same path
  const W2 = world('none');
  const c = await W2.copy('llama-cpp', 'runtime/llama.cpp/b1'), d = await W2.copy('llama-cpp', 'runtime/llama.cpp/b2');
  W2.use('llama-cpp', c); W2.use('llama-cpp', d); delete W2.ctx.config.updates.history['llama-cpp'][0].at;
  W2.proofs[platform.pathKey(d.exe)] = 5;
  assert.deepStrictEqual((await W2.OC.apply('llama-cpp')).waiting.map(x => x.version), ['b1']); assert.ok(fs.existsSync(c.dir));
  W2.proofs[platform.pathKey(d.exe)] = Date.now(); assert.strictEqual(await W2.OC.retry(), null); assert.ok(fs.existsSync(c.dir));
});

test('"none" for an engine whose starts cannot be tied to a copy (a service) works as "one", and says so', async () => {
  const W = world('none', { tied: id => id !== 'llama-cpp' });
  const cs = await W.chain('llama-cpp', ['b1', 'b2', 'b3']);
  const r = await W.OC.apply('llama-cpp');
  assert.deepStrictEqual(r.removed.map(x => x.version), ['b1']); assert.deepStrictEqual(r.waiting, []); assert.ok(fs.existsSync(cs[1].dir));
  assert.match(W.OC.say(r), /runs as a service.*Keep none works as Keep one/);
  assert.match(W.OC.planSay('llama-cpp', cs[2].exe), /Keep none works as Keep one/);
});

test('"all" removes nothing, a looser choice drops waiting removals, and a choice never removes by itself', async () => {
  const W = world('all');
  const cs = await W.chain('llama-cpp', ['b1', 'b2', 'b3']);
  assert.deepStrictEqual((await W.OC.apply('llama-cpp')).removed, []);
  W.OC.setChoice('none'); assert.ok(cs.every(c => fs.existsSync(c.dir)), 'choosing does not remove');
  const n = await W.OC.apply('llama-cpp');
  assert.deepStrictEqual([n.removed.map(x => x.version), n.waiting.map(x => x.version)], [['b1'], ['b2']]);
  W.OC.setChoice('all'); assert.deepStrictEqual(W.OC.pending(), []);
  W.proofs[platform.pathKey(cs[2].exe)] = Date.now() + 1; assert.strictEqual(await W.OC.retry(), null); assert.ok(fs.existsSync(cs[1].dir));
});

test('a copy RoundHouse did not make, record and keep track of is never removed by itself', async () => {
  for (const ch of ['one', 'none']) {
    const W = world(ch);
    const cs = await W.chain('llama-cpp', ['b1', 'b2', 'b3'], { marked: false });
    for (const c of cs) W.proofs[platform.pathKey(c.exe)] = Date.now() + 1;
    await W.OC.apply('llama-cpp'); await W.OC.applyAll(); await W.OC.retry();
    assert.ok(cs.every(c => fs.existsSync(c.dir)), ch);
  }
  // a user's copy of a marked folder, kept under the same name elsewhere and used
  const W = world('one');
  const b1 = await W.copy('llama-cpp', 'runtime/llama.cpp/b1');
  const mine = path.join(W.root, 'MyTools', 'b1'); fs.cpSync(b1.dir, mine, { recursive: true }); fs.rmSync(b1.dir, { recursive: true });
  const b2 = await W.copy('llama-cpp', 'runtime/llama.cpp/b2'), b3 = await W.copy('llama-cpp', 'runtime/llama.cpp/b3');
  for (const c of [{ exe: path.join(mine, 'llama-server.exe'), version: 'b1' }, b2, b3]) W.use('llama-cpp', c);
  await W.OC.apply('llama-cpp'); assert.ok(fs.existsSync(mine));
});

test('files added or changed since the copy was made keep it, and it is listed on Clean up with them; regenerated bytecode does not', async () => {
  const W = world('one');
  const cs = await W.chain('llama-cpp', ['b1', 'b2', 'b3', 'b4', 'b5']);
  fs.mkdirSync(path.join(cs[0].dir, 'models')); fs.writeFileSync(path.join(cs[0].dir, 'models', 'my-finetune.gguf'), 'weights');
  fs.writeFileSync(cs[1].exe, Buffer.alloc(cs[1].size + 1));                                    // a file that changed
  fs.mkdirSync(path.join(cs[2].dir, '__pycache__')); fs.writeFileSync(path.join(cs[2].dir, '__pycache__', 'x.cpython-312.pyc'), 'b'); fs.writeFileSync(path.join(cs[2].dir, 'y.pyc'), 'b');
  const r = await W.OC.apply('llama-cpp');
  assert.deepStrictEqual(r.removed.map(x => x.version), ['b3'], 'bytecode an engine writes by itself is not the user\'s');
  assert.deepStrictEqual(r.kept.map(x => x.version).sort(), ['b1', 'b2']);
  assert.deepStrictEqual(r.kept.find(x => x.version === 'b1').files, ['models/my-finetune.gguf']);
  assert.match(W.OC.say(r), /The old copy \(b1\) is kept because it holds files added or changed since it was installed \(models\/my-finetune\.gguf\)\. You can remove it on the Storage page under Clean up\./);
  assert.ok(fs.existsSync(path.join(cs[0].dir, 'models', 'my-finetune.gguf')) && fs.existsSync(cs[1].exe));
  const listed = await W.OC.older();
  assert.deepStrictEqual(listed.map(x => [path.basename(x.path), /^Kept because it holds files added or changed/.test(x.note)]).sort(), [['b1', true], ['b2', true]]);
  assert.match(listed.find(x => path.basename(x.path) === 'b1').note, /models\/my-finetune\.gguf/);
});

test('a settings file edited to the same size, with its time put back, still counts as changed', async () => {
  const W = world('one');
  const cs = await W.chain('llama-cpp', ['b1', 'b2', 'b3']);
  const f = path.join(cs[0].dir, 'settings.json'); fs.writeFileSync(f, '{"a":1}');
  // made again with the settings file in it, as an update would have
  fs.rmSync(path.join(cs[0].dir, W.OC.MARKER)); fs.rmSync(path.join(cs[0].dir, W.OC.LIST)); W.OC.mark(cs[0].dir, 'llama-cpp', 'b1'); assert.ok(await W.OC.seal(cs[0].dir, 'llama-cpp', 'b1'));
  const st = fs.statSync(f); fs.writeFileSync(f, '{"b":2}'); fs.utimesSync(f, st.atime, st.mtime);
  const r = await W.OC.apply('llama-cpp');
  assert.deepStrictEqual(r.kept.map(x => [x.version, x.files]), [['b1', ['settings.json']]]); assert.ok(fs.existsSync(f));
});

test('Windows: a program in the process table running from an old copy, or with it on its command line, keeps it', async () => {
  const t = new Map();
  const W = world('one', { table: t }); const cs = await W.chain('llama-cpp', ['b1', 'b2', 'b3', 'b4']);
  t.set(9, { exe: path.join(cs[0].dir, 'llama-server.exe'), cmd: '' });
  t.set(10, { exe: path.join(W.root, 'Python', 'python.exe'), cmd: `python "${path.join(cs[1].dir, 'serve.py')}"` });
  const r = await W.OC.apply('llama-cpp');
  assert.deepStrictEqual(r.busy.map(x => x.version).sort(), ['b1', 'b2']); assert.ok(fs.existsSync(cs[0].dir) && fs.existsSync(cs[1].dir));
});

test('an update that said the old copy has what the new one lacks, or kept Basalt settings it did not take over, keeps that copy for good', async () => {
  for (const keep of ['lacking', 'settings']) {
    const W = world('none');
    const a = await W.copy('llama-cpp', 'runtime/llama.cpp/b1'), b = await W.copy('llama-cpp', 'runtime/llama.cpp/b2'), c = await W.copy('llama-cpp', 'runtime/llama.cpp/b3');
    W.use('llama-cpp', a); W.use('llama-cpp', b, Date.now(), { keep }); W.use('llama-cpp', c);
    W.proofs[platform.pathKey(c.exe)] = Date.now() + 1000;
    const r = await W.OC.apply('llama-cpp');
    assert.deepStrictEqual(r.removed.map(x => x.version), ['b2'], keep); assert.deepStrictEqual(r.kept.map(x => x.version), ['b1'], keep);
    assert.ok(fs.existsSync(a.dir));
    assert.match((await W.OC.older()).find(x => x.path === a.dir).note, keep === 'lacking' ? /files the copy after it did not have/ : /your settings/);
  }
});

test('a copy a model still runs from is skipped and removed on the next pass; one RoundHouse cannot tie to a copy keeps all', async () => {
  const W = world('one');
  const cs = await W.chain('llama-cpp', ['b1', 'b2', 'b3']);
  W.instances = [{ id: 'x', status: 'ready', engine: 'llama-cpp', engineExe: cs[0].exe, exe: cs[0].exe, args: [] }];
  const r = await W.OC.apply('llama-cpp');
  assert.deepStrictEqual(r.busy.map(x => x.version), ['b1']); assert.ok(fs.existsSync(cs[0].dir));
  assert.strictEqual(await W.OC.retry({ onlyWaiting: true }), null);
  W.instances = [{ id: 'y', status: 'ready', engine: 'llama-cpp', exe: 'wsl.exe', args: [] }];
  assert.strictEqual(await W.OC.retry(), null); assert.ok(fs.existsSync(cs[0].dir));
  W.instances = [{ id: 'x', status: 'stopped', engine: 'llama-cpp', engineExe: cs[0].exe }];
  assert.deepStrictEqual((await W.OC.retry()).removed.map(x => x.version), ['b1']);
  // a program found running from it (the process check: /proc on Linux, the process table on Windows)
  const W2 = world('one', { linux: true, procCheck: async d => (d.endsWith('b1') ? 'in use' : 'free') });
  await W2.chain('llama-cpp', ['b1', 'b2', 'b3']);
  assert.deepStrictEqual((await W2.OC.apply('llama-cpp')).busy.map(x => x.version), ['b1']);
  const W3 = world('one', { linux: true, procCheck: async () => 'unknown' });
  await W3.chain('llama-cpp', ['b1', 'b2', 'b3']);
  assert.deepStrictEqual((await W3.OC.apply('llama-cpp')).busy.map(x => x.version), ['b1'], 'a process that cannot be read: kept');
});

test('folders that are never removed: another engine\'s, the parent of every version, the copy in use, inside it, a model, the Python it runs on', async () => {
  const W = world('none');
  const foreign = await W.copy('other', 'runtime/llama.cpp/b1'); const now = await W.copy('llama-cpp', 'runtime/llama.cpp/b2');
  W.use('llama-cpp', foreign); W.use('llama-cpp', now); W.proofs[platform.pathKey(now.exe)] = Date.now() + 1000;
  assert.deepStrictEqual((await W.OC.apply('llama-cpp')).removed, []); assert.ok(fs.existsSync(foreign.dir));
  // a marked copy nested inside the copy in use
  const W2 = world('one');
  const cur = await W2.copy('llama-cpp', 'runtime/llama.cpp/b3'); const inner = await W2.copy('llama-cpp', 'runtime/llama.cpp/b3/old', { version: 'old' });
  const b2 = await W2.copy('llama-cpp', 'runtime/llama.cpp/b2');
  W2.use('llama-cpp', inner); W2.use('llama-cpp', b2); W2.use('llama-cpp', cur);
  // the copy in use's files changed: b3 holds old now, which RoundHouse did not see as part of it
  const r2 = await W2.OC.apply('llama-cpp');
  assert.deepStrictEqual(r2.removed, []); assert.match(r2.refused[0].why, /inside the copy in use/); assert.ok(fs.existsSync(inner.exe));
  // a model the library knows, inside an old copy (not under a model folder)
  const W3 = world('one');
  const cs3 = await W3.chain('llama-cpp', ['b1', 'b2', 'b3']);
  W3.library = [{ file: path.join(cs3[0].dir, 'llama-server.exe') }];
  const r3 = await W3.OC.apply('llama-cpp'); assert.match(r3.refused[0].why, /model in your library/); assert.ok(fs.existsSync(cs3[0].dir));
  // the copy in use runs on a Python in the old one: its .venv is beside its program's folder (Basalt: <v>\.venv)
  const W4 = world('one');
  const v1 = await W4.copy('basalt', 'Basalt/v0.7.1', { exe: path.join('bin', 'basalt.exe') }), v2 = await W4.copy('basalt', 'Basalt/v0.7.2', { exe: path.join('bin', 'basalt.exe') });
  const v3 = await W4.copy('basalt', 'Basalt/v0.7.3', { exe: path.join('bin', 'basalt.exe') });
  fs.mkdirSync(path.join(v3.dir, '.venv')); fs.writeFileSync(path.join(v3.dir, '.venv', 'pyvenv.cfg'), `home = ${path.join(v1.dir, 'python')}\n`);
  for (const c of [v1, v2, v3]) W4.use('basalt', c);
  const r4 = await W4.OC.apply('basalt'); assert.match(r4.refused[0].why, /Python the copy in use runs on/); assert.ok(fs.existsSync(v1.dir));
  // the top of a drive, a model folder, RoundHouse's own folders
  assert.strictEqual(await W.OC.unsafe(path.join(path.parse(W.root).root, 'engines'), []), 'too near the top of the drive');
  fs.mkdirSync(path.join(W.root, 'models', 'm'), { recursive: true });
  assert.match(await W.OC.unsafe(path.join(W.root, 'models', 'm'), []), /model folder|not a folder/);
  assert.match(await W.OC.unsafe(W.root, []), /engines are installed|own folders/);
});

test('the copy in use reached another way (\\\\?\\ path, junction) is never removed', async () => {
  const W = world('one');
  const [b1, b2] = [await W.copy('llama-cpp', 'runtime/llama.cpp/b1'), await W.copy('llama-cpp', 'runtime/llama.cpp/b2')];
  W.ctx.config.updates.history = { 'llama-cpp': [b2, b1].map(c => ({ exe: c.exe, configured: true, at: Date.now() - 1000 })) };
  W.ctx.config.engines['llama-cpp'] = { exe: `\\\\?\\${b1.exe}` };
  const r = await W.OC.apply('llama-cpp');
  assert.deepStrictEqual(r.removed, []); assert.ok(fs.existsSync(b1.exe));
});
test('the copy in use through a junction to an old copy is never removed', { skip: !canLink && 'links cannot be made here' }, async () => {
  const W = world('all');
  const [b1, b2] = [await W.copy('llama-cpp', 'runtime/llama.cpp/b1'), await W.copy('llama-cpp', 'runtime/llama.cpp/b2')];
  const cur = path.join(W.rt, 'llama.cpp', 'current'); fs.symlinkSync(b1.dir, cur, 'junction');
  W.ctx.config.engines['llama-cpp'] = { exe: path.join(cur, 'llama-server.exe') };
  W.ctx.config.updates.history = { 'llama-cpp': [b2, b1].map(c => ({ exe: c.exe, configured: true, at: Date.now() - 1000 })) };
  W.OC.setChoice('one'); const r = await W.OC.applyAll();
  assert.deepStrictEqual(r.removed, []); assert.match(r.refused[0].why, /copy in use/); assert.ok(fs.existsSync(b1.exe));
  // a link inside an old copy is removed, never followed
  const W2 = world('one');
  const cs = await W2.chain('llama-cpp', ['b1', 'b2', 'b3']);
  const outside = path.join(W2.root, 'precious'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  fs.symlinkSync(outside, path.join(cs[0].dir, 'models'), 'junction');
  const r2 = await W2.OC.apply('llama-cpp');
  assert.deepStrictEqual(r2.kept.map(x => x.version), ['b1'], 'a link added since counts as an added file'); assert.ok(fs.existsSync(path.join(outside, 'keep.txt')));
});

test('a removal that stops halfway: the history forgets it, the message says so, Clean up lists what is left, a later pass finishes it', async () => {
  let fail = true;
  const W = world('one', { remover: async (dir, w) => {
    if (!fail) return w.cleanup.removeSafely(dir);
    const left = `${dir}.sbclean-4242`; fs.renameSync(dir, left); fs.rmSync(path.join(left, 'llama-server.exe')); return { ok: false, partial: true, left };
  } });
  const cs = await W.chain('llama-cpp', ['b1', 'b2', 'b3']);
  const r = await W.OC.apply('llama-cpp');
  assert.deepStrictEqual(r.partial.map(x => x.version), ['b1']); assert.deepStrictEqual(r.busy, []);
  assert.match(W.OC.say(r), /only partly removed/); assert.doesNotMatch(W.OC.say(r), /in use/);
  assert.deepStrictEqual(W.history('llama-cpp'), ['b2'], 'Use previous version never points at it');
  const left = `${cs[0].dir}.sbclean-4242`;
  const listed = await W.OC.older();
  assert.deepStrictEqual(listed.map(x => [x.path, x.kind]), [[left, 'old-leftover']]);
  fail = false;
  const later = await W.OC.retry();
  assert.deepStrictEqual(later.removed.map(x => x.dir), [left]); assert.ok(!fs.existsSync(left)); assert.deepStrictEqual(W.OC.pending(), []);
});

test('a copy that is gone leaves the history; one on a drive or mount that is not there now does not', async () => {
  const W = world('all');
  const cs = await W.chain('llama-cpp', ['b1', 'b2', 'b3']);
  fs.rmSync(cs[0].dir, { recursive: true });
  const h = W.ctx.config.updates.history['llama-cpp'];
  const away = process.platform === 'win32' ? (() => { for (const l of 'QRSTUVWXYZ') if (!fs.existsSync(`${l}:\\`)) return `${l}:\\engines\\b0\\llama-server.exe`; return null; })() : '/mnt/rh-not-mounted/b0/llama-server';
  if (away) h.push({ exe: away, configured: true, at: 1 });
  assert.strictEqual(W.OC.prune('llama-cpp'), true);
  assert.deepStrictEqual(W.ctx.config.updates.history['llama-cpp'].map(e => e.exe), [cs[1].exe, ...(away ? [away] : [])]);
});

test("Basalt's versions side by side: the replaced one stays under \"one\", an older one RoundHouse made goes, one it did not is listed", async () => {
  const W = world('one');
  const v = ver => W.copy('basalt', `Basalt/v${ver}`, { exe: path.join('bin', 'basalt.exe'), marked: ver !== '0.7.0', version: ver });
  const vs = []; for (const x of ['0.7.0', '0.7.1', '0.7.2', '0.7.3']) vs.push(await v(x));
  for (const c of vs) W.use('basalt', c);
  assert.strictEqual(W.OC.copyOf('basalt', vs[2].exe).dir, vs[2].dir);
  const r = await W.OC.apply('basalt');
  assert.deepStrictEqual(r.removed.map(x => x.version), ['0.7.1']); assert.ok(!fs.existsSync(vs[1].dir));
  assert.deepStrictEqual((await W.OC.older()).map(x => [path.basename(x.path), x.version]), [['v0.7.0', '0.7.0']]);
});

test('Clean up offers an old copy RoundHouse did not make only where an update would have put it, never a parent, never one with models or documents', async () => {
  const W = world('one');
  const u1 = await W.copy('llama-cpp', 'runtime/llama.cpp/b1', { marked: false, bytes: 5000 });
  const deep = await W.copy('llama-cpp', 'runtime/llama.cpp/build/bin/Release', { marked: false });       // not a version folder: not offered
  const outside = await W.copy('llama-cpp', 'Projects/2024', { marked: false });                          // named like one, not in the layout
  const withModel = await W.copy('llama-cpp', 'runtime/llama.cpp/b2', { marked: false }); fs.writeFileSync(path.join(withModel.dir, 'm.gguf'), 'w');
  const withDoc = await W.copy('llama-cpp', 'runtime/llama.cpp/b3', { marked: false }); fs.writeFileSync(path.join(withDoc.dir, 'thesis.docx'), 'w');
  fs.writeFileSync(path.join(u1.dir, 'README.md'), ''); fs.mkdirSync(path.join(u1.dir, 'docs')); fs.writeFileSync(path.join(u1.dir, 'docs', 'chat.md'), '');   // what a release ships
  const withNotes = await W.copy('llama-cpp', 'runtime/llama.cpp/b4', { marked: false }); fs.writeFileSync(path.join(withNotes.dir, 'my-notes.txt'), 'w');
  const venv = await W.copy('other', 'runtime/other/1.2.0', { exe: path.join('venv', 'Scripts', 'other.exe'), marked: false });   // a plug-in's update layout
  const cur = await W.copy('llama-cpp', 'runtime/llama.cpp/b9', { marked: false });
  for (const c of [deep, u1, withModel, withDoc, withNotes, cur]) W.use('llama-cpp', c); W.ctx.config.updates.history['llama-cpp'].push({ exe: outside.exe, configured: true, at: 1 });
  W.use('other', venv); W.use('other', await W.copy('other', 'runtime/other/1.3.0', { exe: path.join('venv', 'Scripts', 'other.exe'), marked: false }));
  const s = await W.cleanup.scan();
  const old = s.files.filter(f => f.group === 'old-copy');
  assert.deepStrictEqual(old.map(f => path.relative(W.root, f.path)).sort(), [path.join('runtime', 'llama.cpp', 'b1'), path.join('runtime', 'other', '1.2.0')]);
  const one = old.find(f => f.path === u1.dir);
  assert.deepStrictEqual([one.checked, one.bytes, one.count, one.label], [false, 5000, 3, 'Older copy of llama.cpp (b1)']);
  const r = await W.cleanup.clean([one.key]);
  assert.strictEqual(r.done, 1); assert.strictEqual(r.freed, 5000); assert.ok(!fs.existsSync(u1.dir));
  assert.ok(!W.history('llama-cpp').includes('b1'));
  assert.ok([deep, outside, withModel, withDoc, withNotes, cur].every(c => fs.existsSync(c.exe)));
});

test('"Remove them now" skips an engine whose update is running, and a fresh start picks up what was waiting', async () => {
  let busyId = 'llama-cpp';
  const W = world('one', { jobActive: id => id === busyId });
  const cs = await W.chain('llama-cpp', ['b1', 'b2', 'b3']);
  assert.deepStrictEqual((await W.OC.applyAll()).removed, []); assert.ok(fs.existsSync(cs[0].dir));
  busyId = null; assert.deepStrictEqual((await W.OC.applyAll()).removed.map(x => x.version), ['b1']);
  // waiting for proof, then RoundHouse restarts: the next module reads the same settings and proof
  const W2 = world('none');
  const ds = await W2.chain('llama-cpp', ['b1', 'b2']);
  const at = W2.ctx.config.updates.history['llama-cpp'][0].at;
  assert.deepStrictEqual((await W2.OC.apply('llama-cpp')).waiting.map(x => x.version), ['b1']);
  const saved = JSON.parse(JSON.stringify(W2.ctx.config.updates));
  const fresh = W2.make(saved);
  assert.strictEqual(await fresh.retry({ onlyWaiting: true }), null, 'no start yet after the restart');
  W2.proofs[platform.pathKey(ds[1].exe)] = at + 1;
  assert.deepStrictEqual((await fresh.retry({ onlyWaiting: true })).removed.map(x => x.version), ['b1']);
});

test("what an update's confirmation says about the copy in use", async () => {
  const W = world('one');
  const a = await W.copy('llama-cpp', 'runtime/llama.cpp/b1'), b = await W.copy('llama-cpp', 'runtime/llama.cpp/b2', { marked: false });
  assert.match(W.OC.planSay('llama-cpp', a.exe), /^Your current copy stays, so you can switch back\.$/);
  assert.match(W.OC.planSay('llama-cpp', b.exe), /RoundHouse did not install it, so it never removes it/);
  W.OC.setChoice('none'); assert.match(W.OC.planSay('llama-cpp', a.exe), /removed once the new one has started a model, unless it holds files added since/);
  W.OC.setChoice('all'); assert.strictEqual(W.OC.planSay('llama-cpp', a.exe), null);
  assert.throws(() => W.OC.setChoice('some'), /Choose all, one or none/);
});

// a /proc for procUsers: { pid: { exe, maps, status, cmdline, owner } }, where a value that is an Error is thrown
function fakeProc(procs, ownStatus = 'Uid:\t1000\t1000\t1000\t1000\nCapPrm:\t0000000000000000\n') {
  const err = code => Object.assign(new Error(code), { code });
  const val = v => { if (v instanceof Error) throw v; if (v === undefined) throw err('ENOENT'); return v; };
  const part = p => p.split('/').filter(Boolean);
  return {
    readdir: async () => Object.keys(procs).concat(['self', 'sys']),
    readlink: async p => { const [, pid] = part(p); return val((procs[pid] || {}).exe); },
    readFile: async p => { const [, pid, n] = part(p); if (pid === 'self') return ownStatus; return val((procs[pid] || {})[n]); },
    lstat: async p => { const [, pid] = part(p); if (!procs[pid]) throw err('ENOENT'); return { uid: procs[pid].owner == null ? 1000 : procs[pid].owner }; },
  };
}
const st = (uid, cap = '0000000000000000') => `Name:\tx\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nCapPrm:\t${cap}\n`;
const EACCES = () => Object.assign(new Error('EACCES'), { code: 'EACCES' });

test('Linux: which processes count, read from /proc as the kernel answers it', async () => {
  const D = '/opt/rt/llama.cpp/b1'; const o = procs => ({ root: '/proc', uid: 1000, self: 1, io: fakeProc(procs) });
  const shell = { exe: '/usr/bin/bash', maps: '7f00 r-xp 0 08:01 1 /usr/lib/libc.so.6\n', status: st(1000), cmdline: 'bash\0' };
  // what WSL and Ubuntu really show: a kernel thread (uid 0, nothing readable), another user's daemon, systemd --user
  // (this user, holding a capability) and (sd-pam) (this user, its /proc files root's), a zombie, one that ended
  const kernel = { exe: EACCES(), maps: EACCES(), status: st(0, '000001ffffffffff'), owner: 0, cmdline: '' };
  const daemon = { exe: EACCES(), maps: EACCES(), status: st(991), owner: 991, cmdline: '/usr/lib/systemd/systemd-resolved\0' };
  const userManager = { exe: EACCES(), maps: EACCES(), status: st(1000, '0000000800000000'), cmdline: '/usr/lib/systemd/systemd\0--user\0' };
  const sdpam = { exe: EACCES(), maps: EACCES(), status: st(1000), owner: 0, cmdline: '(sd-pam)\0' };
  const zombie = { maps: '', status: st(1000), cmdline: '' };
  const ended = { exe: Object.assign(new Error('ESRCH'), { code: 'ESRCH' }) };
  const all = { 2: kernel, 239: daemon, 438: userManager, 439: sdpam, 500: shell, 501: zombie, 502: ended };
  assert.strictEqual(await OCmod.procUsers(D, o(all)), 'free', 'none of them has anything to do with the folder');
  assert.strictEqual(await OCmod.procUsers(D, o({ ...all, 600: { ...shell, exe: `${D}/llama-server` } })), 'in use');
  assert.strictEqual(await OCmod.procUsers(D, o({ ...all, 600: { ...shell, maps: `7f00 r-xp 0 08:01 1 ${D}/ggml.so\n` } })), 'in use');
  assert.strictEqual(await OCmod.procUsers(D, o({ ...all, 600: { ...daemon, cmdline: `${D}/llama-server\0-m\0x\0` } })), 'in use', "someone else's, by its command line");
  assert.strictEqual(await OCmod.procUsers(D, o({ ...all, 600: { ...daemon, cmdline: `python\0--dir=${D}/models\0` } })), 'in use');
  assert.strictEqual(await OCmod.procUsers(D, o({ ...all, 600: { ...daemon, cmdline: EACCES() } })), 'unknown', 'a command line that cannot be read');
  // this user's, no more privileges, and still unreadable: cannot be told, but one using the folder still says so
  const odd = { exe: EACCES(), maps: EACCES(), status: st(1000), cmdline: 'x\0' };
  assert.strictEqual(await OCmod.procUsers(D, o({ ...all, 600: odd })), 'unknown');
  assert.strictEqual(await OCmod.procUsers(D, o({ 600: odd, 700: { ...shell, exe: `${D}/llama-server` } })), 'in use');
  assert.strictEqual(await OCmod.procUsers('/opt/rt/llama.cpp/b', o({ 600: { ...shell, exe: `${D}/llama-server` } })), 'free', 'a folder whose name starts the same is another folder');
  assert.strictEqual(await OCmod.procUsers(D, { ...o({}), io: { ...fakeProc({}), readdir: async () => { throw EACCES(); } } }), 'unknown', '/proc cannot be read');
  assert.strictEqual(await OCmod.procUsers(D, { ...o(all), uid: null }), 'unknown');
});

test('macOS: a program that runs from the folder, or a script in it, keeps it; so does a list of programs that cannot be read', async () => {
  const busy = async (table, add) => { const W = world('one', { mac: true, table }); const cs = await W.chain('llama-cpp', ['b1', 'b2', 'b3']); if (add) add(cs[0]); const r = await W.OC.apply('llama-cpp'); return [r.busy.map(x => x.version), fs.existsSync(cs[0].dir)]; };
  const t = new Map([[1, { pid: 1, exe: '', cmd: '/sbin/launchd' }]]);
  assert.deepStrictEqual(await busy(t, c => t.set(9, { pid: 9, exe: c.exe, cmd: '' })), [['b1'], true]);
  const s = new Map(); assert.deepStrictEqual(await busy(s, c => s.set(9, { pid: 9, exe: '', cmd: `python3 ${path.join(c.dir, 'serve.py')} --port 1` })), [['b1'], true]);
  assert.deepStrictEqual(await busy(null), [['b1'], true], 'not readable: kept');
  assert.deepStrictEqual(await busy(new Map([[1, { pid: 1, exe: '', cmd: '/sbin/launchd' }]])), [[], false]);
});

test('Linux: a program really running from the folder is found in /proc, and not once it has ended', { skip: process.platform !== 'linux' && 'Linux only' }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-run-'))); made.push(dir);
  const sh = path.join(dir, 'shy'); fs.copyFileSync('/bin/sh', sh); fs.chmodSync(sh, 0o755);
  const free = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-free-'))); made.push(free);
  const child = cp.spawn(sh, ['-c', 'echo ready; read x'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = new Promise(r => child.once('exit', r));
  try {
    await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('error', reject); });     // it runs: it printed
    assert.strictEqual(await OCmod.procUsers(dir), 'in use');
    assert.strictEqual(await OCmod.procUsers(free), 'free', 'a folder nothing runs from');
  } finally { child.stdin.end(); }
  await exited;
  assert.strictEqual(await OCmod.procUsers(dir), 'free');
});
