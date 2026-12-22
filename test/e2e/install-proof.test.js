'use strict';
// An install proves itself complete (spec section 38), end to end against stand-ins: an engine that is there but cannot
// run is never offered or started and says what is missing; Repair puts back only that. The Python case is the real
// one that started this: an environment with pip alone beside a requirements file that was never installed. Its
// package is a stand-in made here, installed from a folder with no package index, so nothing is downloaded.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { execFileSync } = require('child_process');
const { startHub, waitFor } = require('../harness');

const WIN = process.platform === 'win32';
const JINJA = "Traceback (most recent call last):\nModuleNotFoundError: No module named 'jinja2'";
const put = (hub, id, over) => {
  const m = { id, name: `Test ${id}`, tagline: 'A stand-in for the tests', formats: ['gguf'], executable: { env: ['ROUNDHOUSE_FAKE_NODE'], candidates: [] },
    command: ['{exe}', path.join(__dirname, '..', 'fake-engine.js'), '--model', '{model}', '--host', '{host}', '--port', '{port}', '--alias', '{alias}'], managed: ['--model', '--host', '--port', '--alias'], ready: { path: '/health', timeoutSec: 20 }, ...over };
  fs.writeFileSync(path.join(hub.dir, 'engines', `${id}.json`), JSON.stringify(m)); return m;
};
const get = async (hub, id) => (await hub.api('engines')).engines.find(e => e.id === id);
const settled = (hub, id) => waitFor(async () => { const e = await get(hub, id); return e && !e.checking && !e.verifying && e; }, 60000, `${id} to be checked`);
const job = (hub, id) => waitFor(async () => { const j = ((await hub.api('status')).features.updates.jobs || []).filter(x => x.engine === id).pop(); return j && j.endedAt && j; }, 180000, 'the job to end');
const noPython = () => { for (const [exe, args] of [['uv', ['--version']], ['uv', ['python', 'find', '--no-python-downloads', '--offline', '>=3.9']]]) try { execFileSync(exe, args, { stdio: 'ignore' }); } catch { return 'needs uv and a Python that are already here'; } return false; };

test('an engine that is there but cannot run is said to be incomplete, and is never started', async t => {
  const hub = await startHub(); t.after(() => hub.stop());
  const gone = path.join(hub.dir, 'gone');
  // detect passes, since it only looks; the program itself fails while the file "gone" is there
  put(hub, 'half', { detect: { command: ['{exe}', '-e', 'process.exit(0)'] }, help: [['-e', `if (require('fs').existsSync(${JSON.stringify(gone)})) { console.error(${JSON.stringify(JINJA)}); process.exit(1); } console.log('  --ctx N  Context')`]] });
  fs.writeFileSync(gone, '');
  await waitFor(() => get(hub, 'half'), 10000, 'half to be listed');   // the plug-in files are read again after two seconds
  await hub.api('engines/half/check', { method: 'POST' });
  const e = await settled(hub, 'half');
  assert.deepStrictEqual([e.found, e.incomplete, e.problem, e.settings.state], [false, true, 'Installed, but not complete: the package jinja2 is missing.', 'incomplete']);
  const model = (await hub.api('library')).models[0];
  await assert.rejects(hub.api('launch', { method: 'POST', body: { engine: 'half', model: model.id, values: {}, extra: '', from: 'sheet', cleared: [] } }), /not complete: the package jinja2 is missing/);
  // the person's own copy: RoundHouse says how, and changes nothing
  const { plan } = await hub.api('engines/half/repair', { method: 'POST', body: { dry: true } });
  assert.ok(plan.theirs && /does not change it/.test(plan.say));
  await assert.rejects(hub.api('engines/half/repair', { method: 'POST', body: {} }), /does not change it/);
  fs.rmSync(gone); await hub.api('engines/half/check', { method: 'POST' });
  const ok = await settled(hub, 'half'); assert.deepStrictEqual([ok.found, ok.incomplete, ok.warning], [true, false, null]);
});

test('a start that fails for a missing package says the install is incomplete, also in Explain', async t => {
  const hub = await startHub(); t.after(() => hub.stop());
  put(hub, 'late', { help: [['-e', "console.log('  --ctx N  Context')"]], command: ['{exe}', '-e', `console.error(${JSON.stringify(JINJA)}); process.exit(1)`, '{model}', '{port}'] });
  await waitFor(() => get(hub, 'late'), 10000, 'late to be listed');   // as above
  await hub.api('engines/late/check', { method: 'POST' }); await settled(hub, 'late');
  const model = (await hub.api('library')).models[0];
  await hub.api('launch', { method: 'POST', body: { engine: 'late', model: model.id, values: {}, extra: '', from: 'sheet', cleared: [] } });
  const i = await waitFor(async () => (await hub.api('status')).instances.find(x => x.engine === 'late' && x.status === 'failed'), 30000, 'the start to fail');
  assert.ok(i.incomplete); assert.match(i.reason, /install is incomplete: the package jinja2 is missing\. Press Repair/);
  const v = await waitFor(() => hub.api(`explain/run/${encodeURIComponent(i.id)}`).catch(() => null), 10000, 'the run in the history');
  assert.strictEqual((v.view || v).incomplete, 'the package jinja2 is missing');
});

// a wheel is a zip: the smallest one that installs a package of this name
function wheel(dir, name, version) {
  const files = [[`${name}/__init__.py`, 'ok = True\n'], [`${name}-${version}.dist-info/METADATA`, `Metadata-Version: 2.1\nName: ${name}\nVersion: ${version}\n`],
    [`${name}-${version}.dist-info/WHEEL`, 'Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n']];
  files.push([`${name}-${version}.dist-info/RECORD`, [...files.map(f => `${f[0]},,`), `${name}-${version}.dist-info/RECORD,,`].join('\n') + '\n']);
  const parts = [], central = []; let at = 0;
  for (const [n, text] of files) {
    const nb = Buffer.from(n), d = Buffer.from(text), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x21, 12); h.writeUInt32LE(zlib.crc32(d), 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(nb.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); h.copy(c, 12, 10, 28); c.writeUInt32LE(at, 42);
    parts.push(h, nb, d); central.push(c, nb); at += 30 + nb.length + d.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(at, 16);
  fs.writeFileSync(path.join(dir, `${name}-${version}-py3-none-any.whl`), Buffer.concat([...parts, cd, end]));
}

test('Repair completes an environment that has only pip, as an earlier version left PolyStrata', { skip: noPython() }, async t => {
  const hub = await startHub(); t.after(() => hub.stop());
  const runtime = path.join(hub.dir, 'runtime'), dir = path.join(runtime, 'poly'), wheels = path.join(hub.dir, 'wheels');
  await hub.api('updates/settings', { method: 'POST', body: { runtimeDir: runtime } });
  for (const d of [wheels, path.join(dir, 'terminal'), path.join(dir, 'serve')]) fs.mkdirSync(d, { recursive: true });
  for (const n of ['jinja2', 'numpy']) wheel(wheels, n, '9.9.9');
  fs.writeFileSync(path.join(dir, 'terminal', 'requirements.txt'), `--no-index\n--find-links ${wheels.replace(/\\/g, '/')}\njinja2>=3\nnumpy\nnothere; sys_platform == "never"\n`);
  fs.writeFileSync(path.join(dir, 'serve', 'server.py'), 'import jinja2\nprint("  --config FILE  Settings")\n');
  const mine = path.join(dir, 'terminal', 'strata-model.json'); fs.writeFileSync(mine, '{"mine":1}');
  execFileSync('uv', ['venv', '--seed', '--no-index', '--offline', '--no-python-downloads', path.join(dir, 'terminal', '.venv')].filter(a => !(a === '--seed' || a === '--no-index')), { stdio: 'ignore' });
  const py = path.join(dir, 'terminal', '.venv', WIN ? 'Scripts/python.exe' : 'bin/python');
  put(hub, 'poly', { executable: { env: [], candidates: [py] }, command: ['{exe}', '{engine_dir}/serve/server.py', '--config', '{model}', '--port', '{port}'], engineDir: ['serve/server.py'], help: [[path.join(dir, 'serve', 'server.py'), '--help']],
    detect: { command: ['{exe}', '-c', 'import sys; sys.exit(0)'] },
    install: { url: 'https://example.invalid', summary: 'A stand-in.', auto: { exe: `{dir}/terminal/.venv/${WIN ? 'Scripts/python.exe' : 'bin/python'}`, steps: [{ git: 'https://example.invalid/poly' }, { python: { packages: ['-r', '{dir}/terminal/requirements.txt'], venv: '{dir}/terminal/.venv' } }] } } });
  await waitFor(() => get(hub, 'poly'), 10000, 'the plug-in to be read');
  await hub.api('engines/poly/check', { method: 'POST' });
  const e = await settled(hub, 'poly');
  assert.deepStrictEqual([e.found, e.incomplete, e.problem], [false, true, 'Installed, but not complete: the packages jinja2 and numpy are missing.']);
  const { plan } = await hub.api('engines/poly/repair', { method: 'POST', body: { dry: true } });
  assert.strictEqual(plan.what, 'packages'); assert.strictEqual(plan.steps.length, 1, 'only the packages: no source again, no window'); assert.match(plan.steps[0].say, /Only what is missing is downloaded/);
  assert.ok((await hub.api('engines/poly/repair', { method: 'POST', body: {} })).started);
  const j = await job(hub, 'poly'); assert.strictEqual(j.step, 'done', j.error);
  const ok = await settled(hub, 'poly'); assert.deepStrictEqual([ok.found, ok.incomplete, ok.warning, ok.repair], [true, false, null, null]);
  assert.strictEqual(fs.readFileSync(mine, 'utf8'), '{"mine":1}');
});
