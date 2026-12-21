'use strict';
// An engine that runs a GGUF only through a folder its own import makes beside it (spec section 32, colibri's coli
// import), end to end: the library and Start say the model needs its import, "Set up this model" runs the plug-in's model
// step for that model with {model} filled in, and the next start uses the folder. The GGUF itself is left as it was.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, waitFor } = require('../harness');

test('a GGUF is imported once for an engine that runs it through a folder of its own, then started with that folder', { timeout: 90000 }, async t => {
  const hub = await startHub({ engines: ['fake', 'fake-imports'] });
  t.after(() => hub.stop());
  const gguf = path.join(hub.dir, 'models', 'tiny-test-Q4_K_M.gguf');
  const before = fs.readFileSync(gguf);
  let lib = await hub.api('library');
  const model = lib.models.find(m => /tiny-test/i.test(m.name));
  assert.ok(model.runs.includes('fake-imports'));
  assert.deepStrictEqual(model.setup, { 'fake-imports': 'needed' });

  const refused = await hub.api('launch', { method: 'POST', body: { engine: 'fake-imports', model: model.id } }).catch(e => e);
  assert.strictEqual(refused.status, 409);
  assert.deepStrictEqual(refused.body.setup, { engine: 'fake-imports', model: model.id });
  const folder = path.join(hub.dir, 'models', 'tiny-test-Q4_K_M.fakeimp');
  assert.match(refused.body.error, /runs .* once it is imported/);
  assert.ok(refused.body.error.includes(folder), refused.body.error);

  // what the window shows before the person agrees: the step, filled in for this model
  const { plan } = await hub.api('updates/models', { method: 'POST', body: { engine: 'fake-imports', model: model.id, dry: true } });
  assert.deepStrictEqual(plan.steps.map(s => s.kind), ['run', 'rescan']);
  assert.strictEqual(plan.steps[0].say, 'Import tiny-test-Q4_K_M.gguf into tiny-test-Q4_K_M.fakeimp beside it.');
  assert.deepStrictEqual(plan.steps[0].args.slice(-2), [folder, gguf]);
  // the engine's card offers no "Set up a model": its setup needs a chosen model
  assert.ok(!(await hub.api('updates')).engines['fake-imports'].modelSetup);
  // and without a model, the setup is not run
  const none = await hub.api('updates/models', { method: 'POST', body: { engine: 'fake-imports', dry: true } }).catch(e => e);
  assert.strictEqual(none.status, 400);

  await hub.api('updates/models', { method: 'POST', body: { engine: 'fake-imports', model: model.id } });
  const job = await waitFor(async () => { const j = (await hub.api('updates/jobs')).jobs.find(x => x.engine === 'fake-imports'); return j && j.endedAt ? j : null; }, 30000, 'the import to finish');
  assert.strictEqual(job.step, 'done', job.error || '');
  assert.ok(fs.existsSync(path.join(folder, 'gguf.json')));
  assert.ok(fs.readFileSync(gguf).equals(before), 'the GGUF is not changed');

  lib = await hub.api('library');
  assert.deepStrictEqual(lib.models.find(m => m.id === model.id).setup, {});
  assert.ok(lib.models.some(m => m.format === 'fakeimp' && m.file === folder), 'the folder is a model of its own too');
  assert.ok(lib.models.find(m => m.id === model.id).runs.includes('fake'), 'the GGUF is still offered to the other engines');
  const preview = await hub.api('launch', { method: 'POST', body: { engine: 'fake-imports', model: model.id, dry: true } });
  assert.ok(preview.command.includes(folder), preview.command);
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake-imports', model: model.id } });
  await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'the engine to be ready');
  const log = (await hub.api(`instances/${instance.id}/logs`)).text;
  assert.ok(log.includes(`[roundhouse] Starting with ${folder}, the folder Fake importing engine (tests)'s import made from tiny-test-Q4_K_M.gguf.`), log);
});
