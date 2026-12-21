'use strict';
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const engines = require('../../lib/engines');

test('every plug-in file loads without errors', () => {
  const list = engines.load();
  const files = fs.readdirSync(path.join(__dirname, '..', '..', 'engines')).filter(f => f.endsWith('.json'));
  // plug-ins for another system are skipped; every other file must be listed
  const forHere = files.filter(f => { const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', f), 'utf8').replace(/^\uFEFF/, ''));
    return m.platforms == null || [].concat(m.platforms).map(x => String(x).toLowerCase()).includes(require('../../lib/platform').OS); });
  assert.strictEqual(list.length, forHere.length);
  const broken = list.filter(m => m.broken).map(m => `${m.fileName}: ${m.broken}`);
  assert.deepStrictEqual(broken, []);
});

test('plug-in ids are unique', () => {
  const ids = engines.load().map(m => m.id);
  assert.strictEqual(new Set(ids).size, ids.length);
});

test('every plug-in has a name and a kind', () => {
  for (const m of engines.load()) {
    assert.ok(m.name, `${m.fileName} has no name`);
    assert.ok(['process', 'service'].includes(m.kind), `${m.fileName} has kind ${m.kind}`);
  }
});

// An engine whose check just passed must never show as "not installed" (an update switching to its new copy used to
// throw that answer away, so the engine counted as missing until a slow check ran again).
test('switching to a checked program keeps its answer; forgetting without one asks again', async () => {
  const m = { id: 'check-keep', name: 'Check Keep', detect: { command: ['{exe}', '-e', 'process.exit(0)'], timeoutSec: 20 } };
  const exe = process.execPath;
  assert.strictEqual(engines.detectNow(m, exe), undefined);
  assert.strictEqual((await engines.detect(m, exe, true)).ok, true);
  engines.forgetDetect(m.id, exe);
  assert.deepStrictEqual(engines.detectNow(m, exe) && engines.detectNow(m, exe).ok, true);
  engines.forgetDetect(m.id);
  assert.strictEqual(engines.detectNow(m, exe), undefined);
});

test('a check that runs out of time says so, in plain words', async () => {
  const m = { id: 'check-slow', name: 'Check Slow', detect: { command: ['{exe}', '-e', 'setTimeout(() => {}, 8000)'], timeoutSec: 1 } };
  const d = await engines.detect(m, process.execPath, true);
  assert.strictEqual(d.ok, false);
  assert.strictEqual(d.timedOut, 1);
  assert.match(engines.detectProblem(m, d, process.execPath), /longer than 1 second, so RoundHouse could not tell/);
});

test('a failed check always has a reason, even without one in the plug-in', () => {
  const m = { id: 'check-why', name: 'Check Why', detect: { command: ['x'] } };
  assert.match(engines.detectProblem(m, { ok: false, output: '' }, 'C:\\Windows\\System32\\wsl.exe'), /not set up inside WSL/);
  assert.match(engines.detectProblem(m, { ok: false, output: 'boom' }, '/usr/bin/docker'), /Docker is not running.*It said: boom/);
  assert.strictEqual(engines.detectProblem(m, { ok: true }, 'x'), null);
});

test('"nameExcludes" keeps helper files named like the models out, and only them', () => {
  const plug = id => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', `${id}.json`), 'utf8'));
  const gguf = name => ({ name, format: 'gguf', file: `E:\\models\\${name}.gguf` });
  for (const id of ['project-maya', 'polystrata', 'speedy']) {
    const m = { ...plug(id), id };
    assert.ok(engines.runsOn(m, gguf('GLM-5.3-Flash-Maya-XS-IQ1_S')), `${id} runs the GLM model`);
    for (const helper of ['GLM-5.3-Flash-refusal-direction', 'GLM-5.3-Flash-vocab', 'mmproj-GLM-5.3-Flash-F16'])
      assert.ok(!engines.runsOn(m, gguf(helper)), `${id} does not run ${helper}`);
  }
  const m = { id: 'x', formats: ['gguf'], accepts: { gguf: { nameMatches: 'glm', nameExcludes: 'vocab' } } };
  assert.ok(engines.runsOn(m, gguf('GLM-vocabulary-big')) === false);
  assert.ok(engines.runsOn({ ...m, accepts: { gguf: { nameExcludes: '(' } } }, gguf('GLM-vocab')), 'a pattern that cannot be read hides nothing');
});
