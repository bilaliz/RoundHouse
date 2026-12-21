'use strict';
// Old engine versions, end to end on Windows (where RoundHouse downloads engines): an update of a fake engine whose
// release is served from this computer writes the marker into the new copy, removes the older marked copies "keep one"
// says to, says so in the job's result, and keeps the copy it replaced, which "Use previous version" goes back to.
// Clean up lists the unmarked copy in the history. Nothing reaches GitHub: the release list and its file are given.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const { startHub, waitFor } = require('../harness');

test('an update marks its copy, removes older marked copies under "keep one", and says what it freed', { skip: process.platform !== 'win32' && 'RoundHouse downloads engines only on Windows', timeout: 120000 }, async t => {
  const rt = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-e2e-rt-'));
  // the file the "release" holds: Node itself, which answers --help like a program that starts
  const prog = process.execPath; const sha = crypto.createHash('sha256').update(fs.readFileSync(prog)).digest('hex'); const size = fs.statSync(prog).size;
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'Content-Length': size }); fs.createReadStream(prog).pipe(res); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const copy = (ver, marked) => {
    const dir = path.join(rt, 'rustingstrata', ver); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'rustingstrata.exe'), Buffer.alloc(2048));
    if (marked) fs.writeFileSync(path.join(dir, '.roundhouse-copy.json'), JSON.stringify({ kind: 'roundhouse-engine-copy', engine: 'rustingstrata', version: ver, folder: ver, installedAt: new Date().toISOString(), roundhouse: '0.1.0' }));
    return path.join(dir, 'rustingstrata.exe');
  };
  const v0 = copy('0.9.0', false), v1 = copy('1.0.0', true), v2 = copy('2.0.0', true), v3 = copy('3.0.0', false);
  const repo = 'RustingStudio/RustingStrata';
  const hub = await startHub({ engines: ['fake-update'],
    config: { engines: { rustingstrata: { exe: v3 } },
      updates: { auto: false, runtimeDir: rt, oldVersions: 'one', history: { rustingstrata: [[v2, '2.0.0'], [v1, '1.0.0'], [v0, '0.9.0']].map(([exe, version]) => ({ exe, configured: true, version, at: Date.now() - 1000 })) } } },
    // the release list and the release's file, as RoundHouse keeps them after asking GitHub
    files: {
      'updates/releases.json': JSON.stringify({ [repo]: { at: Date.now(), entries: [{ tag: 'v4.0.0', title: 'v4.0.0', updated: null, url: `https://github.com/${repo}/releases/tag/v4.0.0` }] } }),
      'updates/assets.json': JSON.stringify({ [`${repo}@v4.0.0`]: { at: Date.now(), tag: 'v4.0.0', url: `https://github.com/${repo}/releases/tag/v4.0.0`,
        assets: [{ name: 'rustingstrata-windows-x86_64.exe', size, digest: `sha256:${sha}`, url: `http://127.0.0.1:${srv.address().port}/rustingstrata.exe` }] } }),
    } });
  t.after(async () => { await hub.stop(); srv.close(); fs.rmSync(rt, { recursive: true, force: true }); });

  const plan = await hub.api('updates/plan', { method: 'POST', body: { engine: 'rustingstrata' } });
  assert.strictEqual(plan.target, path.join(rt, 'rustingstrata', '4.0.0'));
  assert.match(plan.after, /RoundHouse did not install it, so it never removes it\. Older copies RoundHouse installed are removed\./);
  await hub.api('updates/install', { method: 'POST', body: { engine: 'rustingstrata' } });
  const job = await waitFor(async () => { const j = (await hub.api('updates')).engines.rustingstrata.job; return j && j.endedAt ? j : null; }, 90000, 'the update to finish');
  assert.strictEqual(job.step, 'done', job.error || '');

  const marker = JSON.parse(fs.readFileSync(path.join(rt, 'rustingstrata', '4.0.0', '.roundhouse-copy.json'), 'utf8'));
  assert.deepStrictEqual([marker.kind, marker.engine, marker.version, marker.folder], ['roundhouse-engine-copy', 'rustingstrata', '4.0.0', '4.0.0']);
  // 3.0.0 was replaced: kept (and unmarked anyway); 2.0.0 and 1.0.0 were marked and older: removed; 0.9.0 is unmarked: kept
  assert.ok(fs.existsSync(v3) && fs.existsSync(v0)); assert.ok(!fs.existsSync(v2) && !fs.existsSync(v1));
  assert.deepStrictEqual(job.result.old.removed.map(x => x.version).sort(), ['1.0.0', '2.0.0']);
  assert.ok(job.result.old.freed > 4096);
  assert.match(job.result.oldSay, /^2 old copies were removed: \d+ MB freed\.$/);
  const u = (await hub.api('updates')).engines.rustingstrata;
  assert.strictEqual(path.resolve(u.exe), path.join(rt, 'rustingstrata', '4.0.0', 'rustingstrata.exe'));
  assert.strictEqual(u.previous.exe, v3, 'Use previous version goes back to the copy just replaced');

  const files = (await hub.api('cleanup')).files.filter(f => f.group === 'old-copy');
  assert.deepStrictEqual(files.map(f => [path.basename(f.path), f.label, f.checked]).sort(),
    [['0.9.0', 'Older copy of Fake updated engine (tests) (0.9.0)', false], ['3.0.0', 'Older copy of Fake updated engine (tests) (3.0.0)', false]]);
  const old = await hub.api('updates/old?fresh=1');
  assert.strictEqual(old.choice, 'one'); assert.strictEqual(old.usage.count, 2); assert.strictEqual(old.usage.marked, 0);
});
