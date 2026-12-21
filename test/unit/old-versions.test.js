'use strict';
// Old engine versions (lib/features/updates/oldcopies.js): which old copies an update removes under each choice, that
// only copies RoundHouse marked are ever removed by themselves, the folders that are never removed, the history that
// follows every removal, and the Clean up listing of copies RoundHouse did not mark. Temp folders and fake engines only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const platform = require('../../lib/platform');

const made = [];
function world(choice) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-oldv-')); made.push(root);
  const rt = path.join(root, 'runtime');
  const manifests = [{ id: 'llama-cpp', name: 'llama.cpp' }, { id: 'basalt', name: 'Basalt' }, { id: 'other', name: 'Other' }];
  const W = { root, rt, instances: [], proofs: {}, saved: 0 };
  const ctx = W.ctx = {
    DATA: path.join(root, 'data'), ROOT: path.join(root, 'app'), platform,
    config: { engines: {}, updates: choice ? { oldVersions: choice } : {}, roots: [path.join(root, 'models')] },
    saveConfig: () => { W.saved++; },
    engines: { load: () => manifests, resolveExe: (m, e) => (e && e.exe) || null },
    runner: { list: () => W.instances },
    features: () => [{ name: 'updates', oldCopies: { list: () => W.OC.older(), forget: (id, dir) => W.OC.forget(id, dir) } }, { name: 'cleanup', ...W.cleanup }],
  };
  W.cleanup = require('../../lib/features/cleanup')(ctx);
  W.OC = require('../../lib/features/updates/oldcopies')({ ctx, platform, settings: () => ctx.config.updates, runtimeDir: () => rt,
    remover: (dir, bytes) => W.cleanup.removeSafely(dir, bytes), proof: { copyReady: (id, exe) => W.proofs[platform.pathKey(exe)] || 0 },
    nameOf: id => (manifests.find(m => m.id === id) || {}).name || id });
  // a copy of an engine: its folder, its program (with some bytes), and the marker unless marked is false
  W.copy = (id, dir, { exe = 'llama-server.exe', bytes = 1000, marked = true, version = path.basename(dir) } = {}) => {
    const full = path.resolve(root, dir); const prog = path.join(full, exe);
    fs.mkdirSync(path.dirname(prog), { recursive: true }); fs.writeFileSync(prog, Buffer.alloc(bytes));
    if (marked) assert.ok(W.OC.mark(full, id, version));
    return { dir: full, exe: prog, version, size: bytes + (marked ? fs.statSync(path.join(full, W.OC.MARKER)).size : 0) };
  };
  // what an update does: the copy in use goes to the front of the history, the new one is used
  W.use = (id, c, at = Date.now()) => {
    const h = ctx.config.updates.history = ctx.config.updates.history || {};
    const now = ctx.config.engines[id] && ctx.config.engines[id].exe;
    if (now) h[id] = [{ exe: now, configured: true, version: W.versions[now] || null, at }, ...(h[id] || [])].slice(0, 5);
    ctx.config.engines[id] = { exe: c.exe }; W.versions[c.exe] = c.version;
  };
  W.versions = {};
  W.history = id => (ctx.config.updates.history[id] || []).map(e => W.versions[e.exe]);
  return W;
}
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

test('the marker says which engine, version and folder, and counts only for that engine in that very folder', () => {
  const W = world();
  const c = W.copy('llama-cpp', 'runtime/llama.cpp/b100', { version: '100' });
  const m = W.OC.readMarker(c.dir);
  assert.strictEqual(m.kind, 'roundhouse-engine-copy'); assert.strictEqual(m.engine, 'llama-cpp'); assert.strictEqual(m.version, '100');
  assert.strictEqual(m.folder, 'b100'); assert.ok(m.installedAt && m.roundhouse);
  assert.deepStrictEqual({ ...W.OC.copyOf('llama-cpp', c.exe), version: undefined }, { dir: c.dir, mine: true, version: undefined });
  assert.strictEqual(W.OC.copyOf('other', c.exe).mine, false, "another engine's marker is not this engine's");
  const moved = path.join(W.root, 'runtime', 'llama.cpp', 'b100-copy'); fs.cpSync(c.dir, moved, { recursive: true });
  assert.strictEqual(W.OC.copyOf('llama-cpp', path.join(moved, 'llama-server.exe')).mine, false, 'a marker copied into another folder names the old one');
});

test('"one" keeps the copy just replaced and removes older marked ones; the history and the freed space follow', () => {
  const W = world('one');
  const [b1, b2, b3, b4] = ['b1', 'b2', 'b3', 'b4'].map((v, i) => W.copy('llama-cpp', `runtime/llama.cpp/${v}`, { bytes: 1000 * (i + 1) }));
  for (const c of [b1, b2, b3, b4]) W.use('llama-cpp', c);
  assert.deepStrictEqual(W.history('llama-cpp'), ['b3', 'b2', 'b1']);
  const r = W.OC.apply('llama-cpp');
  assert.deepStrictEqual(r.removed.map(x => x.version).sort(), ['b1', 'b2']);
  assert.strictEqual(r.freed, b1.size + b2.size, 'the freed space is what the removed folders held');
  assert.ok(!fs.existsSync(b1.dir) && !fs.existsSync(b2.dir)); assert.ok(fs.existsSync(b3.dir) && fs.existsSync(b4.dir));
  assert.deepStrictEqual(W.history('llama-cpp'), ['b3'], 'only the copy that is still there is offered');
  assert.match(W.OC.say(r), /^2 old copies were removed: \d+ MB freed\.$/);
  assert.deepStrictEqual(W.OC.apply('llama-cpp').removed, [], 'the next pass removes nothing more');
});

test('"none" keeps the replaced copy until the new one has started a model here, then removes it', () => {
  const W = world('none');
  const a = W.copy('llama-cpp', 'runtime/llama.cpp/b1'), b = W.copy('llama-cpp', 'runtime/llama.cpp/b2');
  W.use('llama-cpp', a); const at = Date.now(); W.use('llama-cpp', b, at);
  const r = W.OC.apply('llama-cpp');
  assert.deepStrictEqual(r.removed, []); assert.deepStrictEqual(r.waiting.map(x => x.version), ['b1']);
  assert.match(W.OC.say(r), /kept until the new one has started a model/);
  assert.ok(fs.existsSync(a.dir)); assert.deepStrictEqual(W.history('llama-cpp'), ['b1'], 'Use previous version still works');
  W.proofs[platform.pathKey(a.exe)] = at + 1;                        // a start on the old copy proves nothing
  assert.strictEqual(W.OC.retry({ onlyWaiting: true }), null); assert.ok(fs.existsSync(a.dir));
  W.proofs[platform.pathKey(b.exe)] = at - 1;                        // nor one from before the switch
  assert.strictEqual(W.OC.retry({ onlyWaiting: true }), null); assert.ok(fs.existsSync(a.dir));
  W.proofs[platform.pathKey(b.exe)] = at + 1;
  const later = W.OC.retry({ onlyWaiting: true });
  assert.deepStrictEqual(later.removed.map(x => x.version), ['b1']); assert.ok(!fs.existsSync(a.dir));
  assert.deepStrictEqual(W.history('llama-cpp'), []); assert.deepStrictEqual(W.OC.pending(), []);
});

test('"all" removes nothing, and a looser choice drops removals that were waiting', () => {
  const W = world('all');
  const cs = ['b1', 'b2', 'b3'].map(v => W.copy('llama-cpp', `runtime/llama.cpp/${v}`)); for (const c of cs) W.use('llama-cpp', c);
  const r = W.OC.apply('llama-cpp');
  assert.deepStrictEqual([r.removed, r.waiting], [[], []]); assert.ok(cs.every(c => fs.existsSync(c.dir)));
  W.OC.setChoice('none'); const n = W.OC.apply('llama-cpp');
  assert.deepStrictEqual([n.removed.map(x => x.version), n.waiting.map(x => x.version)], [['b1'], ['b2']]);
  W.OC.setChoice('all'); assert.deepStrictEqual(W.OC.pending(), [], 'a stricter choice made earlier is not carried out later');
  W.proofs[platform.pathKey(cs[2].exe)] = Date.now() + 1; assert.strictEqual(W.OC.retry(), null); assert.ok(fs.existsSync(cs[1].dir) && fs.existsSync(cs[2].dir));
});

test('a copy without a marker is never removed by itself, under any choice', () => {
  for (const ch of ['one', 'none']) {
    const W = world(ch);
    const cs = ['b1', 'b2', 'b3'].map(v => W.copy('llama-cpp', `runtime/llama.cpp/${v}`, { marked: false })); for (const c of cs) W.use('llama-cpp', c);
    for (const c of cs) W.proofs[platform.pathKey(c.exe)] = Date.now() + 1;
    const r = W.OC.apply('llama-cpp'); W.OC.applyAll(); W.OC.retry();
    assert.deepStrictEqual(r.removed, []); assert.ok(cs.every(c => fs.existsSync(c.dir)), ch);
    assert.deepStrictEqual(W.history('llama-cpp'), ['b2', 'b1']);
  }
});

test('a copy a model still runs from is skipped and removed on the next pass', () => {
  const W = world('one');
  const cs = ['b1', 'b2', 'b3'].map(v => W.copy('llama-cpp', `runtime/llama.cpp/${v}`)); for (const c of cs) W.use('llama-cpp', c);
  W.instances = [{ id: 'x', status: 'ready', engine: 'llama-cpp', engineExe: cs[0].exe, exe: cs[0].exe, args: [] }];
  const r = W.OC.apply('llama-cpp');
  assert.deepStrictEqual(r.busy.map(x => x.version), ['b1']); assert.ok(fs.existsSync(cs[0].dir));
  assert.match(W.OC.say(r), /in use, so RoundHouse removes it later/);
  assert.deepStrictEqual(W.OC.pending().map(p => path.basename(p.dir)), ['b1']);
  assert.strictEqual(W.OC.retry({ onlyWaiting: true }), null, 'the minute check only looks at copies waiting for proof');
  W.instances = [{ id: 'y', status: 'ready', engine: 'llama-cpp', exe: 'wsl.exe', args: [] }];      // from before a restart: which copy is not known
  assert.strictEqual(W.OC.retry(), null); assert.ok(fs.existsSync(cs[0].dir));
  W.instances = [{ id: 'x', status: 'stopped', engine: 'llama-cpp', engineExe: cs[0].exe }];
  assert.deepStrictEqual(W.OC.retry().removed.map(x => x.version), ['b1']); assert.ok(!fs.existsSync(cs[0].dir));
  assert.deepStrictEqual(W.history('llama-cpp'), ['b2']); assert.deepStrictEqual(W.OC.pending(), []);
});

test("another engine's marker, a folder that holds every version, and a folder holding the copy in use remove nothing", () => {
  const W = world('none');
  // another engine's marker in the old copy's folder
  const foreign = W.copy('other', 'runtime/llama.cpp/b1'); const now = W.copy('llama-cpp', 'runtime/llama.cpp/b2');
  W.use('llama-cpp', foreign); W.use('llama-cpp', now); W.proofs[platform.pathKey(now.exe)] = Date.now() + 1;
  assert.deepStrictEqual(W.OC.apply('llama-cpp').removed, []); assert.ok(fs.existsSync(foreign.dir));
  // a marker in the engine's own folder in the runtime folder, which holds every version of it
  const W2 = world('none');
  const top = W2.copy('llama-cpp', 'runtime/llama.cpp'); const cur2 = W2.copy('llama-cpp', 'runtime/llama.cpp/b9', { marked: false });
  W2.use('llama-cpp', top); W2.use('llama-cpp', cur2); W2.proofs[platform.pathKey(cur2.exe)] = Date.now() + 1;
  const r2 = W2.OC.apply('llama-cpp');
  assert.deepStrictEqual(r2.removed, []); assert.match(r2.refused[0].why, /every version|copy in use/); assert.ok(fs.existsSync(cur2.exe));
  // a marked folder whose old program is in a subfolder, beside the copy in use
  const W3 = world('none');
  const outer = W3.copy('llama-cpp', 'tools/llama', { exe: path.join('old', 'llama-server.exe') });
  const inner = W3.copy('llama-cpp', 'tools/llama/new', { marked: false });
  W3.use('llama-cpp', outer); W3.use('llama-cpp', inner); W3.proofs[platform.pathKey(inner.exe)] = Date.now() + 1;
  const r3 = W3.OC.apply('llama-cpp');
  assert.deepStrictEqual(r3.removed, []); assert.match(r3.refused[0].why, /copy in use/); assert.ok(fs.existsSync(inner.exe));
  // a folder at the top of a drive, a model folder, RoundHouse's own folders
  assert.strictEqual(W.OC.unsafe(path.join(path.parse(W.root).root, 'engines'), []), 'too near the top of the drive');
  fs.mkdirSync(path.join(W.root, 'models', 'm'), { recursive: true });
  assert.match(W.OC.unsafe(path.join(W.root, 'models', 'm'), []), /model folder/);
  assert.match(W.OC.unsafe(W.root, []), /engines are installed|own folders/);
});

test('a copy that is gone leaves the history', () => {
  const W = world('all');
  const a = W.copy('llama-cpp', 'runtime/llama.cpp/b1'), b = W.copy('llama-cpp', 'runtime/llama.cpp/b2'), c = W.copy('llama-cpp', 'runtime/llama.cpp/b3');
  W.use('llama-cpp', a); W.use('llama-cpp', b); W.use('llama-cpp', c);
  fs.rmSync(a.dir, { recursive: true });
  assert.strictEqual(W.OC.prune('llama-cpp'), true); assert.deepStrictEqual(W.history('llama-cpp'), ['b2']);
});

test("Basalt's versions side by side: the replaced one stays under \"one\", an older marked one goes, an unmarked one is listed", () => {
  const W = world('one');
  const v = ver => W.copy('basalt', `Basalt/v${ver}`, { exe: path.join('bin', 'basalt.exe'), marked: ver !== '0.7.0', version: ver });
  const [v070, v071, v072, v073] = ['0.7.0', '0.7.1', '0.7.2', '0.7.3'].map(v);
  // the settings files an update carries across are in the new copy before the old one may go
  fs.writeFileSync(path.join(v073.dir, 'basalt_config.json'), '{}');
  for (const c of [v070, v071, v072, v073]) W.use('basalt', c);
  assert.deepStrictEqual(W.OC.copyOf('basalt', v072.exe).dir, v072.dir, 'the copy is the version folder, above bin');
  const r = W.OC.apply('basalt');
  assert.deepStrictEqual(r.removed.map(x => x.version), ['0.7.1']); assert.ok(!fs.existsSync(v071.dir));
  assert.ok(fs.existsSync(v072.dir) && fs.existsSync(v070.dir) && fs.existsSync(path.join(v073.dir, 'basalt_config.json')));
  assert.deepStrictEqual(W.history('basalt'), ['0.7.2', '0.7.0']);
  const listed = W.OC.older();
  assert.deepStrictEqual(listed.map(x => [path.basename(x.path), x.version]), [['v0.7.0', '0.7.0']]);
});

test('Clean up lists older copies RoundHouse did not mark, unticked, never the one in use, and removing one drops it from the history', async () => {
  const W = world('one');
  const u1 = W.copy('llama-cpp', 'runtime/llama.cpp/b1', { marked: false, bytes: 5000 });
  const u2 = W.copy('llama-cpp', 'runtime/llama.cpp/b2', { marked: false, bytes: 3000 });
  const m3 = W.copy('llama-cpp', 'runtime/llama.cpp/b3');
  const own = W.copy('llama-cpp', path.join('Downloads-like', 'llama-server-folder'), { marked: false });   // not named like a version: may be the user's own folder
  const cur = W.copy('llama-cpp', 'runtime/llama.cpp/b4', { marked: false });
  for (const c of [own, u1, u2, m3, cur]) W.use('llama-cpp', c);
  const s = await W.cleanup.scan();
  const old = s.files.filter(f => f.group === 'old-copy');
  assert.deepStrictEqual(old.map(f => path.basename(f.path)).sort(), ['b1', 'b2'], 'marked copies follow the setting; the copy in use and a folder not named like a version are not offered');
  assert.ok(old.every(f => f.checked === false && /^Older copy of llama\.cpp \(b[12]\)$/.test(f.label)));
  assert.strictEqual(old.find(f => f.path === u1.dir).bytes, 5000);
  const r = await W.cleanup.clean([old.find(f => f.path === u1.dir).key]);
  assert.strictEqual(r.done, 1); assert.strictEqual(r.freed, 5000); assert.ok(!fs.existsSync(u1.dir));
  assert.deepStrictEqual(W.history('llama-cpp'), ['b3', 'b2', 'llama-server-folder']);
  assert.ok(fs.existsSync(cur.dir) && fs.existsSync(own.dir));
});

test("what an update's confirmation says about the copy in use", () => {
  const W = world('one');
  const a = W.copy('llama-cpp', 'runtime/llama.cpp/b1'), b = W.copy('llama-cpp', 'runtime/llama.cpp/b2', { marked: false });
  assert.match(W.OC.planSay('llama-cpp', a.exe), /^Your current copy stays, so you can switch back\.$/);
  assert.match(W.OC.planSay('llama-cpp', b.exe), /RoundHouse did not install it, so it never removes it/);
  W.OC.setChoice('none'); assert.match(W.OC.planSay('llama-cpp', a.exe), /removed once the new one has started a model/);
  W.OC.setChoice('all'); assert.strictEqual(W.OC.planSay('llama-cpp', a.exe), null);
  assert.throws(() => W.OC.setChoice('some'), /Choose all, one or none/);
});
