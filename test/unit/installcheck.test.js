'use strict';
// An install proves itself complete (spec section 38, lib/installcheck.js): what a run of the installed program means,
// what is missing said in plain words, and which engines are never picked or started because of it.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const IC = require('../../lib/installcheck');
const proof = require('../../lib/proof');
const NEEDS = require('../../lib/needs');
const { putBack } = require('../../lib/features/updates/repair');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ic-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const JINJA = "Traceback (most recent call last):\n  File \"server.py\", line 12, in <module>\n    import jinja2\nModuleNotFoundError: No module named 'jinja2'";
// a program that prints this and ends so, as a plug-in: node stands in for it
const engine = (id, code, over = {}) => ({ id, name: `Test ${id}`, command: ['{exe}'], help: [['-e', code]], ...over });

test('what is missing is read from what a program printed or how it ended', () => {
  assert.deepStrictEqual([IC.missingIn(JINJA, 1).kind, IC.missingIn(JINJA, 1).name], ['package', 'jinja2']);
  assert.strictEqual(IC.missingIn("ModuleNotFoundError: No module named 'yaml.loader'").name, 'pyyaml', 'the name to install, not the one to import');
  assert.strictEqual(IC.missingIn('/env/bin/python: No module named vllm').name, 'vllm');
  assert.strictEqual(IC.missingIn('x: error while loading shared libraries: libgomp.so.1: cannot open shared object file: No such file').name, 'libgomp.so.1');
  assert.match(IC.missingIn('ImportError: DLL load failed while importing _C: The specified module could not be found.').say, /_C needs/);
  for (const code of [0xC0000135, 0xC0000135 | 0]) assert.strictEqual(IC.missingIn('', code).kind, 'library', 'signed or not');
  assert.strictEqual(IC.missingIn('error: model not found', 1), null);
  assert.strictEqual(IC.missingIn('', null), null);
});

test('a program that works is never called broken for an odd or slow answer', () => {
  assert.strictEqual(IC.judge({ code: 0, text: '' }).state, 'ok');
  assert.strictEqual(IC.judge({ code: 1, text: '  --port N\n  --host H' }, { listed: 2 }).state, 'ok', 'it lists its settings');
  assert.strictEqual(IC.judge({ code: 2, text: 'usage: x' }).state, 'unsure');
  assert.strictEqual(IC.judge({ code: -1, timedOut: true, text: JINJA }).state, 'unsure');
  assert.strictEqual(IC.judge({ code: 0xFFFFFFFF, text: '' }).state, 'unsure', 'a program that ends with -1 has not crashed: wsl.exe does when it shows how it is used'); assert.strictEqual(IC.judge({ code: 0xC0000005, text: '' }).state, 'broken');
  assert.strictEqual(IC.judge({ code: 1, text: 'failed to connect to the docker API at npipe' }).state, 'unsure');
  assert.strictEqual(IC.judge({ code: 1, text: 'ImportError: libcuda.so.1: cannot open shared object file' }).state, 'unsure', 'the graphics card, not the install');
  assert.strictEqual(IC.judge({ code: 0xC000013A, text: '' }).state, 'unsure', 'closed from outside');
  assert.strictEqual(IC.judge({ code: 1, text: JINJA }).state, 'broken');
  assert.strictEqual(IC.judge({ code: 0xC0000135, text: '' }).state, 'broken');
});

test('a check that only looks for files, or asks whether a module could be found, is refused', () => {
  const py = s => ['{exe}', '-c', s];
  assert.ok(IC.looksOnly(py("import os, sys; sys.exit(0 if os.path.isfile('x') else 1)")));
  assert.ok(IC.looksOnly(py("import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('vllm') else 1)")));
  assert.ok(IC.looksOnly(py("import os, sys; from pathlib import Path; sys.exit(0 if Path('server.py').is_file() else 1)")), "PolyStrata's");
  assert.ok(IC.looksOnly(['docker', 'image', 'inspect', 'a/b']));
  assert.ok(IC.looksOnly(['bash', '-lc', '[ -x "$HOME/x" ]']));
  assert.ok(IC.looksOnly(['bash', '-lc', 'command -v vllm']));
  assert.ok(!IC.looksOnly(py('import vllm')));
  assert.ok(!IC.looksOnly(py('from vllm.entrypoints import api')));
  assert.ok(!IC.looksOnly(['{exe}', '--version']));
  assert.strictEqual(IC.checkOf({ help: [], detect: { command: py("import os, sys; sys.exit(0)") } }), null);
  assert.strictEqual(IC.checkOf({ help: [], detect: { command: py('import vllm') } }).kind, 'detect');
  assert.deepStrictEqual(IC.checkOf({}).args, ['--help'], 'the default, with nothing to write in a plug-in');
});

test('an engine whose program fails for a missing package is there, but blocked; the answer is kept', async () => {
  const count = path.join(tmp, 'count'); const m = engine('ic-a', `require('fs').appendFileSync(${JSON.stringify(count)}, 'x'); console.error(${JSON.stringify(JINJA)}); process.exit(1)`);
  assert.strictEqual(IC.blocked(m, process.execPath), null, 'nothing is said before it was looked at');
  const r = await IC.check(m, process.execPath); const v = IC.verdict(m, process.execPath, r);
  assert.deepStrictEqual([v.block, v.incomplete, v.problem], [true, true, 'Installed, but not complete: the package jinja2 is missing.']);
  assert.strictEqual(IC.blocked(m, process.execPath), v.problem);
  await IC.check(m, process.execPath); assert.strictEqual(fs.readFileSync(count, 'utf8'), 'x', 'the program is run once');
  assert.deepStrictEqual([(await IC.prove(m, process.execPath)).ok, (await IC.prove(m, process.execPath)).why], [false, 'The package jinja2 is missing.']);
  proof.observe([{ id: 'p1', engine: 'ic-a', status: 'ready', engineExe: process.execPath }]);
  const w = IC.verdict(m, process.execPath, r);
  assert.ok(!w.block && w.repair && /you can still start it/.test(w.warning), 'a copy a model has run on is kept usable, with a warning');
});

test('a crash of the check, a check that hangs, and an engine without one', async () => {
  const odd = engine('ic-odd', 'process.exit(3)', { version: ['-e', "console.log('1.0')"] });
  assert.strictEqual((await IC.check(odd, process.execPath)).state, 'ok', 'it answers its version');
  const slow = engine('ic-slow', 'setTimeout(() => {}, 60000)', { helpTimeoutSec: 5 });
  const v = IC.verdict(slow, process.execPath, await IC.check(slow, process.execPath));
  assert.ok(!v.block && !v.warning, 'slow is not broken, and nothing to say about it');
  assert.ok((await IC.prove({ id: 'ic-n', name: 'N', help: [] }, process.execPath)).warnings.length, 'said, not passed over');
});

test('pip check is read as remarks, never as a verdict', () => {
  const r = { code: 1, stdout: 'a 1.0 requires b, which is not installed.\nc 2 has requirement d>=2, but you have d 1.\nnoise\n', text: '' };
  assert.strictEqual(IC.readPipCheck(r).length, 2);
  assert.deepStrictEqual(IC.readPipCheck({ code: 1, stdout: '', text: 'python: No module named pip' }), []);
  const v = IC.verdict({ id: 'ic-p', name: 'P' }, 'x', { state: 'ok', conflicts: ['a'], lacking: [] }); assert.ok(!v.block);
});

test('what Windows needs is known before anything is downloaded', () => {
  assert.match(NEEDS.whyNot('X', { driver: 580 }, { nvidia: true, driver: 551 }), /driver 580 or newer, and this computer has 551/);
  assert.strictEqual(NEEDS.whyNot('X', { driver: 580 }, { nvidia: true, driver: 581 }), null);
  assert.strictEqual(NEEDS.whyNot('X', { driver: 580 }, { nvidia: true, driver: 0 }), null, 'not known is not refused');
  assert.strictEqual(NEEDS.steps('X', { needs: ['vc'] }, [], { vc: false })[0].kind, 'winget');
  assert.strictEqual(NEEDS.steps('X', {}, [{ python: { torch: true } }], { vc: false }).length, 1, 'PyTorch needs the runtime too');
  assert.strictEqual(NEEDS.steps('X', { needs: ['vc'] }, [], { vc: true }).length, 0);
});

test('a repair puts back missing and damaged program files, and leaves settings and models alone', () => {
  const from = path.join(tmp, 'fresh'), to = path.join(tmp, 'here');
  const w = (d, f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
  for (const f of ['srv.exe', 'lib/a.dll', 'lib/b.dll', 'config.json', 'new.json']) w(from, f, 'good');
  w(to, 'srv.exe', 'good'); w(to, 'lib/a.dll', 'bad!'); w(to, 'config.json', 'mine'); w(to, 'my.gguf', 'model');
  assert.strictEqual(putBack(from, to), 3);
  const read = f => fs.readFileSync(path.join(to, f), 'utf8');
  assert.deepStrictEqual(['lib/a.dll', 'lib/b.dll', 'config.json', 'new.json', 'my.gguf'].map(read), ['good', 'good', 'mine', 'good', 'model']);
});
