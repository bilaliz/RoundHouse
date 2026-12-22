'use strict';
// Setup windows (an engine's own setup the person answers, like Project Maya's): they are not RoundHouse's children,
// so a restart leaves them open, and a restarted RoundHouse picks the wait up again from windows.json. Also: why a
// start failed is read from the engine's own words, never from the command RoundHouse wrote at the top of the log.
// And for a plug-in with "modelSetup" (spec section 23): what a model's setup wrote decides how the job ends.
require('../setup');                                       // data/setups.json goes to a throw-away folder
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
// A stand-in for the setup window: a process that stays open until the test closes it (by ending its input), so the
// order of "the window opens, the setup writes its file, the window closes" is decided by the test, never by a timer.
function held() {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume(); process.stdin.on("end", () => process.exit(0))'], { stdio: ['pipe', 'ignore', 'ignore'] });
  child.close = () => new Promise(r => { if (child.exitCode != null) return r(); child.once('exit', r); child.stdin.end(); });
  return child;
}
// waits until the job says it is waiting for that window (it has been written down by then), with a backstop
async function waiting(j, pid, ms = 30000) {
  for (const end = Date.now() + ms; j.windowPid !== pid;) { if (Date.now() > end) throw new Error('the job never waited for the window'); await new Promise(r => setTimeout(r, 20)); }
}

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

test('a window closed while RoundHouse was away is given once, so what came of it is said', () => {
  fs.writeFileSync(WINDOWS, JSON.stringify([{ pid: 2 ** 30, engine: 'project-maya', since: 1, step: { kind: 'window', title: 'Gone' }, rest: [] }]));
  assert.deepStrictEqual(R.closed().map(w => w.engine), ['project-maya']); assert.deepStrictEqual(R.closed(), []);
  fs.rmSync(WINDOWS, { force: true });
});

test('waiting for a window again: it finishes when the window closes and the setup wrote its file', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'maya-'));
  const child = held(); const since = Date.now();
  const j = job();
  const done = R.runSteps(j, { steps: [{ kind: 'window', pid: child.pid, since, title: 'Project Maya: set up a model', expect: path.join(dir, 'maya-*.json') }], exe: null });
  await waiting(j, child.pid);
  fs.writeFileSync(path.join(dir, 'maya-glm.json'), '{}');
  await child.close(); await done;
  assert.strictEqual(j.waiting, false);
  assert.ok(!fs.existsSync(WINDOWS) || !JSON.parse(fs.readFileSync(WINDOWS, 'utf8')).some(w => w.pid === child.pid), 'the window is forgotten once closed');
});

test('a window closed before its setup finished says how to finish it', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'maya-'));
  const child = held();
  const j = job();
  const done = R.runSteps(j, { steps: [{ kind: 'window', pid: child.pid, since: Date.now(), title: 'Project Maya: set up a model', expect: path.join(dir, 'maya-*.json') }], exe: null });
  await waiting(j, child.pid); await child.close();
  await assert.rejects(done, /closed before the model was set up.*Set up a model/);
});

test('while it waits, the window is written down with the steps left after it', async () => {
  const child = held();
  const j = job();
  const p = { steps: [{ kind: 'window', pid: child.pid, since: Date.now(), title: 'T', expect: null }, { kind: 'rescan', say: 'Look again' }], exe: 'C:/maya/python.exe' };
  const done = R.runSteps(j, p);
  await waiting(j, child.pid);
  const rec = JSON.parse(fs.readFileSync(WINDOWS, 'utf8')).find(w => w.pid === child.pid);
  assert.ok(rec, 'written down');
  assert.strictEqual(rec.engine, 'project-maya');
  assert.deepStrictEqual(rec.rest.map(s => s.kind), ['rescan']);
  assert.strictEqual(rec.exe, 'C:/maya/python.exe');
  assert.ok(!('pid' in rec.step), 'the step itself is kept without the process id');
  assert.strictEqual(j.windowPid, child.pid);
  await child.close(); await done;
});

test('quitting RoundHouse leaves a waiting window open and written down', async () => {
  const child = held();
  const j = job();
  const done = R.runSteps(j, { steps: [{ kind: 'window', pid: child.pid, since: Date.now(), title: 'T', expect: null }], exe: null });
  await waiting(j, child.pid);
  R.letGo(); j.abort.abort();
  await assert.rejects(done, /cancelled/);
  assert.ok(platform.running(child.pid), 'the window is still open');
  assert.ok(JSON.parse(fs.readFileSync(WINDOWS, 'utf8')).some(w => w.pid === child.pid), 'and still written down for the next start');
  await child.close();
});

// ---- a model's setup on a plug-in with "modelSetup" ----
const MS = require('../../lib/modelsetup');
function setupWorld() {
  const root = fs.mkdtempSync(path.join(tmp, 'engine-'));
  const exe = path.join(root, '.venv', 'Scripts', 'python.exe'); fs.mkdirSync(path.dirname(exe), { recursive: true }); fs.writeFileSync(exe, '');
  const lib = path.join(root, 'models');
  const A = { id: 'a', name: 'Model A', file: path.join(lib, 'A', 'a.gguf'), format: 'gguf' }, B = { id: 'b', name: 'Model B', file: path.join(lib, 'B', 'b.gguf'), format: 'gguf' };
  // an engine id of its own per world: data/setups.json may be shared with other tests (a shared ROUNDHOUSE_DATA)
  const m = { id: `test-maya-${path.basename(root)}`, name: 'Test Maya', kind: 'process', modelSetup: { configs: '{exe_dir}/../../maya-*.json', names: ['arg:--model'], setupLog: '{exe_dir}/../../maya-setup.log' } };
  const R2 = require('../../lib/features/updates/recipes')({
    ctx: { config: { roots: [lib], engines: {} }, engines: { resolveExe: () => exe, forgetDetect: () => {} }, manifestOf: id => (id === m.id ? m : null), rescan: () => {}, lib: () => ({ models: [A, B] }),
      installed: async () => ({ found: true, exe }) },
    platform, fail: msg => new Error(msg), gh: async () => null, download: async () => '', expected: async () => null,
    end: (j, step, extra = {}) => { Object.assign(j, extra, { step, endedAt: Date.now() }); }, DIR: tmp, runtimeDir: () => tmp, switchTo: () => {} });
  const write = (name, model) => fs.writeFileSync(path.join(root, name), JSON.stringify({ args: ['--model', model] }));
  // a setup window that writes what `then` writes while it is open, as the engine's own setup would
  const setup = async ({ model = null, before, then, snap = true } = {}) => {
    if (before) before();
    const p = { steps: [{ kind: 'window', models: true, title: 'Test Maya: set up a model', since: Date.now(), ...(snap ? { snap: MS.snapshot(m, exe) } : {}) }, { kind: 'rescan', say: 'Look again' }], exe };
    const child = held(); p.steps[0].pid = child.pid;
    const j = { id: String(Math.random()), engine: m.id, name: m.name, purpose: 'models', model: model && model.id, modelName: model && model.name, abort: new AbortController(), stepIndex: 0 };
    const done = R2.run(j, p, m);
    await waiting(j, child.pid);
    if (then) then();                                    // what the setup writes while its window is open
    await child.close(); await done;
    return j;
  };
  return { root, exe, m, A, B, write, setup, R2 };
}

test('a model\'s setup that wrote the file for that model ends done, naming the model and the file', async () => {
  const w = setupWorld();
  const j = await w.setup({ model: w.A, then: () => w.write('maya-a.json', w.A.file) });
  assert.strictEqual(j.step, 'done', j.error);
  assert.strictEqual(j.message, 'Model A is set up for Test Maya and starts with maya-a.json.');
  assert.deepStrictEqual([j.result.model, j.result.config, j.result.warning], ['a', path.join(w.root, 'maya-a.json'), undefined]);
});

test('a setup from the engine\'s card that wrote a file for a library model names that model', async () => {
  const w = setupWorld();
  const j = await w.setup({ then: () => w.write('maya-b.json', w.B.file) });
  assert.strictEqual(j.step, 'done');
  assert.strictEqual(j.message, 'Model B is set up for Test Maya and starts with maya-b.json.');
});

test('a setup that wrote the file for another model ends with a warning naming both', async () => {
  const w = setupWorld();
  const j = await w.setup({ model: w.A, then: () => w.write('maya-b.json', w.B.file) });
  assert.strictEqual(j.step, 'done');
  assert.match(j.result.warning, /^Test Maya's setup finished, but the settings file it wrote, maya-b\.json, is for .*b\.gguf, not for Model A\. .*That model is now set up; Model A is not yet\.$/);
  assert.deepStrictEqual(j.result.warnings, [j.result.warning]);
  assert.strictEqual(j.message, j.result.warning);
});

test('a file that names no library model: recorded for the model the setup was started from, a warning from the card', async () => {
  const w = setupWorld(); const elsewhere = path.join(w.root, 'other-folder', 'x.gguf');
  const j = await w.setup({ model: w.B, then: () => w.write('maya-x.json', elsewhere) });
  assert.strictEqual(j.step, 'done');
  assert.strictEqual(j.message, 'Model B is set up for Test Maya and starts with maya-x.json.');
  assert.strictEqual(j.result.recorded, true);
  assert.deepStrictEqual(MS.recordFor(w.m.id, 'b').map(r => r.file), [path.join(w.root, 'maya-x.json')]);
  assert.strictEqual(MS.readiness(w.m, w.exe, w.B, { models: [w.A, w.B], roots: [] }).via, 'record', 'and Start then uses it');
  const k = await w.setup({ then: () => w.write('maya-y.json', elsewhere) });
  assert.strictEqual(k.step, 'done');
  assert.match(k.result.warning, /^Test Maya's setup finished and wrote maya-y\.json, but RoundHouse cannot tell which of your models it is for\. The file names: .*x\.gguf \(arg:--model\)\. .*setting it up again will not help\.$/);
  assert.strictEqual(k.result.details.engine, w.m.id);
  assert.deepStrictEqual(k.result.details.files.map(f => path.basename(f.file)), ['maya-y.json']);
});

test('a window closed without writing a settings file fails, and a file that was there before does not count', async () => {
  const w = setupWorld();
  const j = await w.setup({ model: w.A, before: () => w.write('maya-a.json', w.B.file) });
  assert.strictEqual(j.step, 'failed');
  assert.match(j.error, /^Test Maya's window closed without writing a settings file \(no maya-\*\.json in .* changed after \d{4}-\d\d-\d\d \d\d:\d\d\)\. If its setup stopped with an error, the window said why; Test Maya keeps its own log in maya-setup\.log\. Nothing was changed\.$/);
});

test('a window written down before snapshots were kept: files changed after it opened count', async () => {
  const w = setupWorld();
  const old = path.join(w.root, 'maya-old.json'); w.write('maya-old.json', w.B.file); fs.utimesSync(old, new Date(Date.now() - 3600e3), new Date(Date.now() - 3600e3));
  const j = await w.setup({ model: w.A, snap: false, then: () => w.write('maya-a.json', w.A.file) });
  assert.strictEqual(j.step, 'done', j.error);
  assert.strictEqual(j.result.config, path.join(w.root, 'maya-a.json'));
});

test('the window is written down with its model and its snapshot, so a restart can still tell what the setup wrote', async () => {
  const w = setupWorld();
  const child = held();
  const p = { steps: [{ kind: 'window', models: true, pid: child.pid, since: Date.now(), snap: MS.snapshot(w.m, w.exe), title: 'T' }], exe: w.exe };
  const j = { engine: w.m.id, purpose: 'models', model: 'a', abort: new AbortController(), stepIndex: 0 };
  const done = w.R2.runSteps(j, p);
  await waiting(j, child.pid);
  const rec = JSON.parse(fs.readFileSync(WINDOWS, 'utf8')).find(x => x.pid === child.pid);
  assert.strictEqual(rec.model, 'a');
  assert.deepStrictEqual(rec.step.snap, {});
  assert.strictEqual(rec.step.models, true);
  await child.close(); await done;
});

test('a window an older RoundHouse wrote down ("expect", "soft") is checked the new way once the plug-in has "modelSetup"', async () => {
  const w = setupWorld();
  const child = held();
  const p = { steps: [{ kind: 'window', pid: child.pid, since: Date.now(), title: 'T', expect: path.join(w.root, 'maya-*.json'), soft: true }, { kind: 'rescan', say: 'Look again' }], exe: w.exe };
  const j = { id: 'old', engine: w.m.id, name: w.m.name, purpose: 'models', abort: new AbortController(), stepIndex: 0 };
  const done = w.R2.run(j, p, w.m);
  await waiting(j, child.pid); await child.close(); await done;
  assert.strictEqual(j.step, 'failed', 'nothing was written, and the step is no longer soft');
  assert.match(j.error, /window closed without writing a settings file/);
});

test('a window that wrote nothing for a model that starts already ends done, saying so', async () => {
  const w = setupWorld();
  const j = await w.setup({ model: w.A, before: () => w.write('maya-a.json', w.A.file) });
  assert.strictEqual(j.step, 'done', j.error);
  assert.strictEqual(j.message, 'Model A was already set up for Test Maya: its window wrote nothing new, and Model A starts with maya-a.json.');
  assert.strictEqual(j.result.config, path.join(w.root, 'maya-a.json'));
});

test('no link is recorded for a file naming a model file that is on disk and not this model\'s, nor for a model gone from the library', async () => {
  const w = setupWorld(); const other = path.join(w.root, 'other-folder', 'other.gguf');
  fs.mkdirSync(path.dirname(other), { recursive: true }); fs.writeFileSync(other, '');
  const j = await w.setup({ model: w.B, then: () => w.write('maya-o.json', other) });
  assert.strictEqual(j.step, 'done'); assert.ok(!j.result.recorded);
  assert.match(j.result.warning, /cannot tell which of your models it is for/);
  assert.deepStrictEqual(MS.recordFor(w.m.id, 'b'), []);
  const gone = { id: 'gone', name: 'Gone model', file: path.join(w.root, 'models', 'G', 'g.gguf'), format: 'gguf' };
  const k = await w.setup({ model: gone, then: () => w.write('maya-g.json', path.join(w.root, 'nowhere', 'g.gguf')) });
  assert.strictEqual(k.step, 'done'); assert.ok(!k.result.recorded);
  assert.deepStrictEqual(MS.recordFor(w.m.id, 'gone'), []);
});

test('a model\'s setup runs in the copy of the engine RoundHouse starts, or is refused before anything opens', async () => {
  const top = fs.mkdtempSync(path.join(tmp, 'home-'));
  const m = { id: 'home-test', name: 'Home Test', kind: 'process', engineDir: ['serve/server.py'], modelSetup: { configs: '{engine_dir}/h-*.json', names: ['arg:--model'], how: 'START.bat --setup' },
    install: { auto: { steps: [], models: [{ window: ['{dir}/START.bat', '--setup'], title: 'Home Test: set up a model' }], exe: '{dir}/.venv/Scripts/python.exe' } } };
  const R3 = require('../../lib/features/updates/recipes')({
    ctx: { config: { roots: [], engines: {} }, engines: { engineDir: () => path.join(top, 'mine') }, manifestOf: () => m, gpus: async () => [], rescan: () => {} }, platform, fail: (msg, status) => Object.assign(new Error(msg), { status }),
    gh: async () => null, download: async () => '', expected: async () => null, end: () => {}, DIR: tmp, runtimeDir: () => path.join(top, 'runtime'), switchTo: () => {} });
  const inUse = path.join(top, 'mine', 'python', 'python.exe');
  await assert.rejects(R3.plan(m, 'models', { inUse }), e => e.status === 400 && e.message === `RoundHouse starts Home Test from ${path.join(top, 'mine')}, and Home Test's own setup (START.bat) is not in that folder or the folders above it, so RoundHouse cannot open it there. Run Home Test's setup in that folder by hand: START.bat --setup, then start the model again.`);
  if (process.platform === 'win32') {
    fs.mkdirSync(path.join(top, 'mine'), { recursive: true }); fs.writeFileSync(path.join(top, 'mine', 'START.bat'), '');
    const p = await R3.plan(m, 'models', { inUse });
    assert.strictEqual(p.dir, path.join(top, 'mine')); assert.strictEqual(p.exe, inUse, 'checked against the program that starts models');
    assert.strictEqual(p.steps[0].exe, path.join(top, 'mine', 'START.bat'));
  }
});

test('a window closed while the engine was writing its settings file fails, saying the file cannot be read', async () => {
  const w = setupWorld();
  const j = await w.setup({ model: w.A, then: () => fs.writeFileSync(path.join(w.root, 'maya-a.json'), '{ "args": ["--model", ') });
  assert.strictEqual(j.step, 'failed');
  assert.match(j.error, /^Test Maya's setup wrote maya-a\.json, but RoundHouse cannot read it \(It could not be read: .*\)\. Its window may have closed while it was writing the file: set it up again to write it whole\.$/);
});
