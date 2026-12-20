'use strict';
// Setup windows (an engine's own setup the person answers, like Project Maya's): they are not Switchboard's children,
// so a restart leaves them open, and a restarted Switchboard picks the wait up again from windows.json. Also: why a
// start failed is read from the engine's own words, never from the command Switchboard wrote at the top of the log.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const platform = require('../../lib/platform');
const { withoutHeader } = require('../../lib/runner');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-windows-'));
const R = require('../../lib/features/updates/recipes')({
  ctx: { config: { roots: [] }, engines: {}, manifestOf: () => null, rescan: () => {} }, platform, fail: m => new Error(m),
  gh: async () => null, download: async () => '', expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => tmp, switchTo: () => {} });
const WINDOWS = path.join(tmp, 'windows.json');
const job = () => ({ engine: 'project-maya', abort: new AbortController(), stepIndex: 0 });
// a stand-in for the setup window: a process that ends after a moment
const shortLived = ms => spawn(process.execPath, ['-e', `setTimeout(() => {}, ${ms})`], { stdio: 'ignore' });

test('the command at the top of a log is not taken for the engine\'s words', () => {
  const log = '> python.exe -c "import sys\nroot = None\nif root is None:\n    sys.exit(\'Project Maya was not found\')\nif not found:\n    print(\'sets an API key\')\n" C:/x model 7801 127.0.0.1\n\n'
    + 'Wrote C:/run/config.json:\n{ "a": 1 }\n\n'
    + 'This model is not set up in Project Maya yet.\n\n[switchboard] exit code: 1\n';
  const left = withoutHeader(log);
  assert.ok(left.startsWith('This model is not set up'), left);
  assert.ok(!/was not found|API key|config\.json/.test(left));
  assert.strictEqual(withoutHeader('engine says hello\n'), 'engine says hello\n', 'a log without a header is left as it is');
});

test('windows still open are picked up again; closed ones are forgotten', () => {
  fs.writeFileSync(WINDOWS, JSON.stringify([
    { pid: process.pid, engine: 'project-maya', since: 1, step: { kind: 'window', title: 'Project Maya: set up a model' }, rest: [{ kind: 'rescan' }] },
    { pid: 2 ** 30, engine: 'other', since: 1, step: { kind: 'window', title: 'Gone' }, rest: [] }]));
  const open = R.pending();
  assert.deepStrictEqual(open.map(w => w.pid), [process.pid]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(WINDOWS, 'utf8')).map(w => w.pid), [process.pid], 'the closed one is dropped from the file');
  fs.rmSync(WINDOWS, { force: true });
});

test('waiting for a window again: it finishes when the window closes and the setup wrote its file', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'maya-'));
  const child = shortLived(1200); const since = Date.now();
  setTimeout(() => fs.writeFileSync(path.join(dir, 'maya-glm.json'), '{}'), 300);
  const j = job();
  await R.runSteps(j, { steps: [{ kind: 'window', pid: child.pid, since, title: 'Project Maya: set up a model', expect: path.join(dir, 'maya-*.json') }], exe: null });
  assert.strictEqual(j.waiting, false);
  assert.ok(!fs.existsSync(WINDOWS) || !JSON.parse(fs.readFileSync(WINDOWS, 'utf8')).some(w => w.pid === child.pid), 'the window is forgotten once closed');
});

test('a window closed before its setup finished says how to finish it', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'maya-'));
  const child = shortLived(800);
  const j = job();
  await assert.rejects(R.runSteps(j, { steps: [{ kind: 'window', pid: child.pid, since: Date.now(), title: 'Project Maya: set up a model', expect: path.join(dir, 'maya-*.json') }], exe: null }),
    /closed before the model was set up.*Set up a model/);
});

test('while it waits, the window is written down with the steps left after it', async () => {
  const child = shortLived(1500);
  const j = job();
  const p = { steps: [{ kind: 'window', pid: child.pid, since: Date.now(), title: 'T', expect: null }, { kind: 'rescan', say: 'Look again' }], exe: 'C:/maya/python.exe' };
  const done = R.runSteps(j, p);
  await new Promise(r => setTimeout(r, 400));
  const rec = JSON.parse(fs.readFileSync(WINDOWS, 'utf8')).find(w => w.pid === child.pid);
  assert.ok(rec, 'written down');
  assert.strictEqual(rec.engine, 'project-maya');
  assert.deepStrictEqual(rec.rest.map(s => s.kind), ['rescan']);
  assert.strictEqual(rec.exe, 'C:/maya/python.exe');
  assert.ok(!('pid' in rec.step), 'the step itself is kept without the process id');
  assert.strictEqual(j.windowPid, child.pid);
  await done;
});

test('quitting Switchboard leaves a waiting window open and written down', async () => {
  const child = shortLived(4000);
  const j = job();
  const done = R.runSteps(j, { steps: [{ kind: 'window', pid: child.pid, since: Date.now(), title: 'T', expect: null }], exe: null });
  await new Promise(r => setTimeout(r, 300));
  R.letGo(); j.abort.abort();
  await assert.rejects(done, /cancelled/);
  assert.ok(platform.running(child.pid), 'the window is still open');
  assert.ok(JSON.parse(fs.readFileSync(WINDOWS, 'utf8')).some(w => w.pid === child.pid), 'and still written down for the next start');
  child.kill();
});
