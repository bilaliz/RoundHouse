'use strict';
// Setup windows (an engine's own setup the person answers, like Project Maya's): they are not RoundHouse's children,
// so a restart leaves them open, and a restarted RoundHouse picks the wait up again from windows.json. Also: why a
// start failed is read from the engine's own words, never from the command RoundHouse wrote at the top of the log.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn, execFile } = require('child_process');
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
    + 'This model is not set up in Project Maya yet.\n\n[roundhouse] exit code: 1\n';
  const left = withoutHeader(log);
  assert.ok(left.startsWith('This model is not set up'), left);
  assert.ok(!/was not found|API key|config\.json/.test(left));
  assert.strictEqual(withoutHeader('engine says hello\n'), 'engine says hello\n', 'a log without a header is left as it is');
});

const FAILED = 'The setup ended with an error. Read the messages above to see why.';
const FINISHED = 'The setup finished. This window closes by itself in about 10 seconds.';

test('a setup window\'s line runs the setup, then waits on a failure and says so on a success', () => {
  assert.strictEqual(R.windowLine('Maya', 'C:/maya/python.exe', ['setup.py', '--model']),
    `title Maya & call C:/maya/python.exe setup.py --model || (echo. & echo ${FAILED} & pause & exit 1) & echo. & echo ${FINISHED} & ${path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'timeout.exe')} /t 10`);
  const line = R.windowLine('Project Maya: set up "a" model & more', 'C:/Program Files/maya/python.exe', ['set up.py', 'x']);
  assert.ok(line.startsWith('title Project Maya: set up a model  more & call "C:/Program Files/maya/python.exe" "set up.py" x || ('), line);
  for (const words of [FAILED, FINISHED]) assert.ok(!/[&|<>^%!"()]/.test(words), `no cmd special characters in "${words}"`);
});

// The line run for real through cmd, hidden and with no keyboard: pause and timeout then return at once, so none of
// these can hang. A crash gives a negative code, which || must still see.
for (const [name, code, words] of [['succeeds', 0, FINISHED], ['fails', 3, FAILED], ['crashes', -1073741819, FAILED]]) {
  test(`a setup that ${name} shows the right words in its window`, { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
    const dir = path.join(fs.mkdtempSync(path.join(tmp, 'line-')), 'set up'); fs.mkdirSync(dir);
    const bat = path.join(dir, `${name}.bat`); fs.writeFileSync(bat, `@echo off\r\necho the setup's own words\r\nexit /b ${code}\r\n`);
    const r = await new Promise(res => execFile(process.env.ComSpec || 'cmd.exe', [`/d /s /c "${R.windowLine('T', bat, [])}"`],
      { cwd: dir, windowsHide: true, windowsVerbatimArguments: true, timeout: 15000 }, (e, out, err) => res({ e, out: String(out), err: String(err) })).stdin.end());
    assert.ok(!(r.e && r.e.killed), 'it did not hang');
    assert.ok(r.out.includes('the setup\'s own words'), r.out);
    assert.ok(r.out.includes(words), r.out);
    assert.ok(!r.out.includes(words === FAILED ? FINISHED : FAILED), r.out);
    assert.ok(!/invalid time interval/.test(r.err), 'Windows\' own timeout ran, not the one in Git\'s usr\\bin');
    if (words === FAILED) assert.strictEqual(r.e && r.e.code, 1, 'a failed setup ends its window with code 1');
  });
}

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

test('quitting RoundHouse leaves a waiting window open and written down', async () => {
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
