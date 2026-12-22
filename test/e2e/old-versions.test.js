'use strict';
// Old engine versions, end to end. On Windows (where RoundHouse downloads engines): an update of a fake engine whose
// release is served from this computer marks and records its new copy, removes the older copies RoundHouse made that
// "keep one" says to, says so in the job's result, and keeps the copy it replaced; an update that fails or is cancelled
// removes nothing. Everywhere: "Remove them now" through the API. Nothing reaches GitHub: the release list and its file
// are given.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const { startHub, waitFor } = require('../harness');
const platform = require('../../lib/platform');

const repo = 'RustingStudio/RustingStrata';
const WIN = process.platform === 'win32';
// a runtime folder with copies of the fake engine; marked ones are made the way an update makes them (marker, record of
// files, and the folder kept in the settings RoundHouse is started with)
function runtime() {
  const rt = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-e2e-rt-')));
  const S = {};
  const OC = require('../../lib/features/updates/oldcopies')({ ctx: { config: { engines: {}, roots: [] }, engines: { load: () => [] }, runner: { list: () => [] }, saveConfig: () => {} },
    platform, settings: () => S, runtimeDir: () => rt, remover: () => ({ ok: false }), proof: null });
  const copy = async (ver, marked) => {
    const dir = path.join(rt, 'rustingstrata', ver); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'rustingstrata.exe'), Buffer.alloc(2048));
    if (marked) { OC.mark(dir, 'rustingstrata', ver); assert.ok(await OC.seal(dir, 'rustingstrata', ver)); }
    return path.join(dir, 'rustingstrata.exe');
  };
  return { rt, copy, made: () => S.made || [] };
}
const history = list => list.map(([exe, version]) => ({ exe, configured: true, version, at: Date.now() - 1000 }));
function release(srv, { digest } = {}) {
  const prog = process.execPath; const sha = crypto.createHash('sha256').update(fs.readFileSync(prog)).digest('hex'); const size = fs.statSync(prog).size;
  return {
    'updates/releases.json': JSON.stringify({ [repo]: { at: Date.now(), entries: [{ tag: 'v4.0.0', title: 'v4.0.0', updated: null, url: `https://github.com/${repo}/releases/tag/v4.0.0` }] } }),
    'updates/assets.json': JSON.stringify({ [`${repo}@v4.0.0`]: { at: Date.now(), tag: 'v4.0.0', url: `https://github.com/${repo}/releases/tag/v4.0.0`,
      assets: [{ name: 'rustingstrata-windows-x86_64.exe', size, digest: `sha256:${digest || sha}`, url: `http://127.0.0.1:${srv.address().port}/rustingstrata.exe` }] } }),
  };
}
const serve = handler => new Promise(r => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });
const servingNode = (req, res) => { res.writeHead(200, { 'Content-Length': fs.statSync(process.execPath).size }); fs.createReadStream(process.execPath).pipe(res); };

test('an update marks and records its copy, removes older copies RoundHouse made under "keep one", and says what it freed', { skip: !WIN && 'RoundHouse downloads engines only on Windows', timeout: 120000 }, async t => {
  const R = runtime(); const srv = await serve(servingNode);
  const v0 = await R.copy('0.9.0', false), v1 = await R.copy('1.0.0', true), v2 = await R.copy('2.0.0', true), v3 = await R.copy('3.0.0', false);
  const hub = await startHub({ engines: ['fake-update'],
    config: { engines: { rustingstrata: { exe: v3 } }, updates: { auto: false, runtimeDir: R.rt, oldVersions: 'one', made: R.made(), history: { rustingstrata: history([[v2, '2.0.0'], [v1, '1.0.0'], [v0, '0.9.0']]) } } },
    files: release(srv) });
  t.after(async () => { await hub.stop(); srv.close(); fs.rmSync(R.rt, { recursive: true, force: true }); });

  const plan = await hub.api('updates/plan', { method: 'POST', body: { engine: 'rustingstrata' } });
  assert.strictEqual(plan.target, path.join(R.rt, 'rustingstrata', '4.0.0'));
  assert.match(plan.after, /RoundHouse did not install it, so it never removes it\. Older copies RoundHouse installed are removed, unless they hold files added since\./);
  await hub.api('updates/install', { method: 'POST', body: { engine: 'rustingstrata' } });
  const job = await waitFor(async () => { const j = (await hub.api('updates')).engines.rustingstrata.job; return j && j.endedAt ? j : null; }, 90000, 'the update to finish');
  assert.strictEqual(job.step, 'done', job.error || '');

  const marker = JSON.parse(fs.readFileSync(path.join(R.rt, 'rustingstrata', '4.0.0', '.roundhouse-copy.json'), 'utf8'));
  assert.deepStrictEqual([marker.kind, marker.engine, marker.version, marker.folder, marker.sealed, marker.count], ['roundhouse-engine-copy', 'rustingstrata', '4.0.0', '4.0.0', true, 1]);
  assert.ok(fs.existsSync(v3) && fs.existsSync(v0)); assert.ok(!fs.existsSync(v2) && !fs.existsSync(v1));
  assert.deepStrictEqual(job.result.old.removed.map(x => x.version).sort(), ['1.0.0', '2.0.0']);
  assert.match(job.result.oldSay, /^2 old copies were removed: \d+ MB freed\.$/);
  const u = (await hub.api('updates')).engines.rustingstrata;
  assert.strictEqual(path.resolve(u.exe), path.join(R.rt, 'rustingstrata', '4.0.0', 'rustingstrata.exe'));
  assert.strictEqual(u.previous.exe, v3, 'Use previous version goes back to the copy just replaced');
  const files = (await hub.api('cleanup')).files.filter(f => f.group === 'old-copy');
  assert.deepStrictEqual(files.map(f => [path.basename(f.path), f.label, f.checked, f.count]).sort(),
    [['0.9.0', 'Older copy of Fake updated engine (tests) (0.9.0)', false, 1], ['3.0.0', 'Older copy of Fake updated engine (tests) (3.0.0)', false, 1]]);
  const old = await hub.api('updates/old?fresh=1');
  assert.strictEqual(old.choice, 'one'); assert.strictEqual(old.usage.count, 2); assert.strictEqual(old.usage.marked, 0);
});

test('an update that fails its checksum, or is cancelled while downloading, removes nothing', { skip: !WIN && 'RoundHouse downloads engines only on Windows', timeout: 120000 }, async t => {
  for (const how of ['failed', 'cancelled']) {
    const R = runtime();
    let stall = null;
    const srv = await serve(how === 'failed' ? servingNode : (req, res) => { res.writeHead(200, { 'Content-Length': fs.statSync(process.execPath).size }); res.write(Buffer.alloc(4096)); stall = res; });
    const v1 = await R.copy('1.0.0', true), v2 = await R.copy('2.0.0', true), v3 = await R.copy('3.0.0', true);
    const hub = await startHub({ engines: ['fake-update'],
      config: { engines: { rustingstrata: { exe: v3 } }, updates: { auto: false, runtimeDir: R.rt, oldVersions: 'none', made: R.made(), history: { rustingstrata: history([[v2, '2.0.0'], [v1, '1.0.0']]) } } },
      files: release(srv, how === 'failed' ? { digest: '0'.repeat(64) } : {}) });
    t.after(async () => { await hub.stop(); if (stall) stall.destroy(); srv.close(); fs.rmSync(R.rt, { recursive: true, force: true }); });
    const { job: started } = await hub.api('updates/install', { method: 'POST', body: { engine: 'rustingstrata' } });
    if (how === 'cancelled') { await waitFor(async () => (await hub.api('updates')).engines.rustingstrata.job.bytesDone > 0, 30000, 'the download to start'); await hub.api(`updates/jobs/${started.id}/cancel`, { method: 'POST' }); }
    const job = await waitFor(async () => { const j = (await hub.api('updates')).engines.rustingstrata.job; return j && j.endedAt ? j : null; }, 60000, 'the update to end');
    assert.strictEqual(job.step, how);
    assert.ok([v1, v2, v3].every(x => fs.existsSync(x)), how);
    assert.strictEqual(path.resolve((await hub.api('updates')).engines.rustingstrata.exe), v3, how);
    assert.ok(!fs.existsSync(path.join(R.rt, 'rustingstrata', '4.0.0')), how);
  }
});

// spec section 38: the copy proves that it runs before it is used, on an update, on a switch back and after a repair
test('a new copy that does not run is not switched to, nor is an old one that is no longer whole; Repair puts back a damaged program', { skip: !WIN && 'RoundHouse downloads engines only on Windows', timeout: 180000 }, async t => {
  const R = runtime(); const srv = await serve(servingNode);
  const v3 = path.join(R.rt, 'rustingstrata', '3.0.0', 'rustingstrata.exe'); fs.mkdirSync(path.dirname(v3), { recursive: true }); fs.copyFileSync(process.execPath, v3);
  const hub = await startHub({ engines: ['fake-update'], config: { engines: { rustingstrata: { exe: v3 } }, updates: { auto: false, runtimeDir: R.rt, oldVersions: 'all' } }, files: release(srv) });
  t.after(async () => { await hub.stop(); srv.close(); fs.rmSync(R.rt, { recursive: true, force: true }); });
  const bad = path.join(hub.dir, 'bad'); const file = path.join(hub.dir, 'engines', 'fake-update.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), tagline: 'changed',
    help: [['-e', `const fs = require('fs'); const b = fs.existsSync(${JSON.stringify(bad)}) ? fs.readFileSync(${JSON.stringify(bad)}, 'utf8') : ''; if (b && process.execPath.includes(b)) { console.error("ModuleNotFoundError: No module named 'jinja2'"); process.exit(1); } console.log('  --ctx N  Context')`]] }));
  const engine = async () => (await hub.api('engines')).engines.find(e => e.id === 'rustingstrata');
  await waitFor(async () => ((await engine()) || {}).tagline === 'changed', 15000, 'the plug-in to be read again');
  const ended = async id => waitFor(async () => { const j = (await hub.api('updates')).engines.rustingstrata.job; return j && j.id !== id && j.endedAt ? j : null; }, 90000, 'the job to end');

  fs.writeFileSync(bad, '4.0.0');
  await hub.api('updates/install', { method: 'POST', body: { engine: 'rustingstrata' } });
  const failed = await ended(null); assert.strictEqual(failed.step, 'failed'); assert.match(failed.error, /did not pass its check, so RoundHouse kept using the current one\. The package jinja2 is missing/);
  assert.strictEqual(path.resolve((await engine()).exe), v3); assert.strictEqual((await engine()).found, true);

  fs.rmSync(bad);
  await hub.api('updates/install', { method: 'POST', body: { engine: 'rustingstrata' } });
  const done = await ended(failed.id); assert.strictEqual(done.step, 'done', done.error || '');
  const v4 = path.join(R.rt, 'rustingstrata', '4.0.0', 'rustingstrata.exe'); assert.strictEqual(path.resolve((await engine()).exe), v4);

  fs.writeFileSync(bad, '3.0.0');
  await assert.rejects(hub.api('updates/previous', { method: 'POST', body: { engine: 'rustingstrata' } }), /not complete any more, so RoundHouse kept using the current one/);
  assert.strictEqual(path.resolve((await engine()).exe), v4);

  // the program is damaged; a settings file beside it is the person's
  const mine = path.join(path.dirname(v4), 'settings.json'); fs.writeFileSync(mine, '{"mine":1}'); fs.writeFileSync(v4, 'not a program');
  await hub.api('engines/rustingstrata/check', { method: 'POST' });
  const broken = await waitFor(async () => { const e = await engine(); return !e.checking && !e.verifying && e; }, 30000, 'the check');
  assert.deepStrictEqual([broken.found, broken.incomplete], [false, true]); assert.match(broken.problem, /^Installed, but not complete: its program cannot be run/);
  const { plan } = await hub.api('engines/rustingstrata/repair', { method: 'POST', body: { dry: true } });
  assert.strictEqual(plan.what, 'download'); assert.match(plan.steps[0].say, /Download rustingstrata-windows-x86_64\.exe \(\d+ MB\) again/);
  await hub.api('engines/rustingstrata/repair', { method: 'POST', body: {} });
  const fixed = await ended(done.id); assert.strictEqual(fixed.step, 'done', fixed.error || '');
  assert.strictEqual((await engine()).found, true); assert.strictEqual(fs.readFileSync(mine, 'utf8'), '{"mine":1}');
});

test('"Remove them now" through the API removes what the choice says, keeps what holds added files, and says so', { timeout: 60000 }, async t => {
  const R = runtime();
  const v1 = await R.copy('1.0.0', true), v2 = await R.copy('2.0.0', true), v3 = await R.copy('3.0.0', true), v4 = await R.copy('4.0.0', true);
  fs.writeFileSync(path.join(path.dirname(v1), 'my-notes.txt'), 'mine');
  const hub = await startHub({ engines: ['fake-update'],
    config: { engines: { rustingstrata: { exe: v4 } }, updates: { auto: false, runtimeDir: R.rt, oldVersions: 'one', made: R.made(), history: { rustingstrata: history([[v3, '3.0.0'], [v2, '2.0.0'], [v1, '1.0.0']]) } } } });
  t.after(async () => { await hub.stop(); fs.rmSync(R.rt, { recursive: true, force: true }); });
  const r = await hub.api('updates/old/remove', { method: 'POST', body: {} });
  assert.deepStrictEqual(r.removed.map(x => x.version), ['2.0.0']);
  assert.deepStrictEqual(r.kept.map(x => [x.version, x.files]), [['1.0.0', ['my-notes.txt']]]);
  assert.match(r.say, /The old copy \(2\.0\.0\) was removed: \d+ MB freed\. The old copy \(1\.0\.0\) is kept because it holds files added or changed since it was installed \(my-notes\.txt\)/);
  assert.ok(!fs.existsSync(v2) && fs.existsSync(v1) && fs.existsSync(v3) && fs.existsSync(v4));
  const listed = (await hub.api('cleanup')).files.filter(f => f.group === 'old-copy');
  assert.deepStrictEqual(listed.map(f => path.basename(f.path)), ['1.0.0']); assert.match(listed[0].note, /my-notes\.txt/);
  if (WIN) assert.strictEqual((await hub.api('updates')).engines.rustingstrata.previous.exe, v3);
});
