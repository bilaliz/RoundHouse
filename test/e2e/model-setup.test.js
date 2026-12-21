'use strict';
// An engine set up once per model (spec section 23), end to end: the library says which models need the setup, Start
// answers 409 with what the window needs for "Set up this model", and once the engine's settings file names the model
// the start uses it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { startHub, waitFor } = require('../harness');

test('a model that is not set up is refused with 409 and what to set up; once its settings file is there it starts with it', { timeout: 60000 }, async t => {
  const setupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-setups-'));
  const hub = await startHub({ engines: ['fake', 'fake-setup'], env: { SB_SETUP_DIR: setupDir } });
  t.after(async () => { await hub.stop(); fs.rmSync(setupDir, { recursive: true, force: true }); });

  // a vision projector beside the model: never started by itself, so never asked to be set up
  require('../harness').tinyGguf(path.join(hub.dir, 'models', 'mmproj-tiny-test-F16.gguf'), 'mmproj', 'clip');
  await hub.api('library/rescan', { method: 'POST' });
  let lib = await hub.api('library');
  const model = lib.models.find(m => /tiny-test/i.test(m.name) && m.category !== 'projector');
  assert.ok(model.runs.includes('fake-setup'));
  assert.deepStrictEqual(model.setup, { 'fake-setup': 'needed' }, 'only the engine with modelSetup needs it');
  const proj = lib.models.find(m => m.category === 'projector');
  assert.ok(proj && proj.runs.includes('fake-setup'), 'the projector is listed for the engine');
  assert.deepStrictEqual(proj.setup, {}, 'a projector is never marked as needing a setup');

  const refused = await hub.api('launch', { method: 'POST', body: { engine: 'fake-setup', model: model.id } }).catch(e => e);
  assert.strictEqual(refused.status, 409);
  assert.deepStrictEqual(refused.body.setup, { engine: 'fake-setup', model: model.id });
  assert.match(refused.body.error, /^Fake set-up engine \(tests\) needs a one-time setup for this model before it can start it\. RoundHouse looked for .*fake-\*\.json in .* and found none yet\./);
  const preview = await hub.api('launch', { method: 'POST', body: { engine: 'fake-setup', model: model.id, dry: true } });
  assert.ok(preview.command.includes('{config}'), 'the preview shows what is missing');
  assert.strictEqual(preview.setup.engine, 'fake-setup');
  // never run by RoundHouse here, and not set up for this model: labelled, and never picked when nobody chose the engine
  const engs = (await hub.api('engines')).engines;
  assert.strictEqual(engs.find(e => e.id === 'fake-setup').unverified, true);
  assert.strictEqual(engs.find(e => e.id === 'fake').unverified, false);
  await waitFor(async () => (await hub.api(`presets/plans?model=${encodeURIComponent(model.id)}`)).plans.some(p => p.engine === 'fake'), 20000, 'the fake engine to pass its check');
  assert.deepStrictEqual((await hub.api(`presets/plans?model=${encodeURIComponent(model.id)}`)).plans.map(p => p.engine), ['fake'], 'by name, only the engine that can start it');
  // an engine without modelSetup is not affected
  assert.ok(!(await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id, dry: true } })).setup);

  // the engine's own setup writes its settings file, naming the model
  const config = path.join(setupDir, 'fake-tiny.json');
  fs.writeFileSync(config, JSON.stringify({ args: ['--model', model.file] }));
  lib = await hub.api('library');
  assert.deepStrictEqual(lib.models.find(m => m.id === model.id).setup, {});
  assert.ok((await hub.api('launch', { method: 'POST', body: { engine: 'fake-setup', model: model.id, dry: true } })).command.includes(config));

  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake-setup', model: model.id } });
  await waitFor(async () => ((await hub.api('status')).instances || []).find(i => i.id === instance.id && i.status === 'ready'), 20000, 'the engine to be ready');
  const log = (await hub.api(`instances/${instance.id}/logs`)).text;
  assert.ok(log.includes(`[roundhouse] Starting with ${config}.`), log);
  const saved = JSON.parse(fs.readFileSync(path.join(hub.data, 'instances.json'), 'utf8')).find(i => i.id === instance.id);
  assert.deepStrictEqual(saved.logPatterns, [`${setupDir}/fake-*.log`], 'logFiles are filled with the start\'s values');

  // a model setup started from a model takes only a library model this engine runs
  const bad = await hub.api('updates/models', { method: 'POST', body: { engine: 'fake-setup', model: 'not-a-model' } }).catch(e => e);
  assert.strictEqual(bad.status, 400);
  assert.match(bad.body.error, /no longer in the library/);
});
