'use strict';
// The settings screens as a person uses them, over a real hub (test/window.js runs the window's own script): Startup
// settings on an engine's card, a model's Settings, "Start with settings…" beside every one-click start, and Change
// settings on a running model. Each one reaches every start setting.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, waitFor } = require('../harness');
const { openWindow } = require('../window');

test('startup settings can be found, changed and saved from every place', { timeout: 180000 }, async t => {
  const hub = await startHub({ engines: ['fake-a', 'fake-b'], config: { defaults: { 'fake-b': { values: { '--gone-now': '3' }, extra: '' } } } }); t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  await waitFor(async () => (await hub.api('engines')).engines.every(e => e.found), 20000, 'both engines');
  const config = () => JSON.parse(fs.readFileSync(path.join(hub.data, 'config.json'), 'utf8'));
  const W = await openWindow(hub, { view: 'engines' }); t.after(() => W.close());

  // the engine's line: Startup settings on it, everything else once it is opened
  const card = () => W.doc.querySelectorAll('.engine-card').find(c => /Fake engine A/.test(c.textContent));
  await W.until(card, 'the engine line'); assert.ok(W.button('Startup settings', card()));
  card().querySelector('.row-name').click(); assert.strictEqual(card().querySelector('.row-name').getAttribute('aria-expanded'), 'true');
  for (const b of ['Choose…', 'Read settings again', 'Change location', 'Edit plug-in', 'Pin Fake engine A (tests) to the top', 'Remove']) assert.ok(W.button(b, card()), b);
  W.button('Startup settings', card()).click();
  await W.until(() => W.row('--flash-attn'), 'the startup settings');
  for (const f of ['--ctx-size', '--n-gpu-layers', '--parallel', '--cache-type-k', '--cache-type-v', '--flash-attn']) assert.ok(W.row(f), f);
  // search, then Changed only
  const find = W.sheet().querySelector('.settings-find input[type=search], .settings-find input'); find.enter('parallel');
  assert.deepStrictEqual(W.sheet().querySelectorAll('[data-flag]').map(x => x.getAttribute('data-flag')), ['--parallel']);
  W.row('--parallel').querySelector('input').enter('lots'); find.enter('');
  W.button('Save').click();
  await W.until(() => /--parallel takes a number/.test(W.doc.getElementById('toasts').textContent), 'the refusal');
  W.row('--parallel').querySelector('input').enter('2');
  assert.match(W.row('--parallel').querySelector('.src').textContent, /For every model started with Fake engine A/);
  const only = W.sheet().querySelector('.only input'); only.checked = true; only.fire('change');
  assert.deepStrictEqual(W.sheet().querySelectorAll('[data-flag]').map(x => x.getAttribute('data-flag')), ['--parallel']);
  only.checked = false; only.fire('change');
  await W.until(() => /--parallel 2/.test(W.sheet().textContent), 'the command');
  W.button('Save').click(); await W.until(() => !W.sheet(), 'the sheet to close');
  assert.deepStrictEqual(config().defaults['fake-a'], { values: { '--parallel': '2' }, extra: '' });

  // a setting this version of the engine no longer has: shown, not sent, and forgotten on request
  W.get("openStartup(engineById('fake-b'))"); const old = await W.until(() => W.sheet() && W.sheet().querySelector('.gone-row'), 'the setting that is gone');
  assert.match(old.textContent, /--gone-now 3/); assert.match(W.text(), /No longer offered by this version of Fake engine B/); W.button('Forget --gone-now').click();
  W.button('Save').click(); await W.until(() => !W.sheet(), 'the sheet to close'); assert.ok(!(config().defaults['fake-b'] && '--gone-now' in config().defaults['fake-b'].values));

  // Models: one click stays one click, and beside it the start sheet with every setting
  W.get("go('models')"); const beside = await W.until(() => W.button(`Start ${model.name} with settings`), 'Start with settings on the Models page');
  assert.ok(beside.closest('.model-row').querySelector('.go')); beside.click();
  await W.until(() => W.row('--parallel'), 'the start sheet');
  assert.match(W.row('--parallel').querySelector('.src').textContent, /From Fake engine A \(tests\)'s startup settings/);
  assert.strictEqual(W.row('--parallel').querySelector('input').value, '2');
  W.get('closeSheet()');
  // the last-runs panel and the model's own page, and Home
  W.doc.querySelector('.model-row').click();
  await W.until(() => W.button('Start with settings…'), 'the last-runs panel'); assert.ok(W.button('Settings'));
  W.get("SBPerf.open(S.lib.models[0].id)"); await W.until(() => W.button('Start with settings…') && W.get('S.view') === 'model', 'the model page');
  W.get("go('home')"); await W.until(() => W.button(`Start ${model.name} with settings`), 'Home');

  // a model's Settings: every setting, saved without a start; a value cleared goes back to the engine's
  W.get(`openAnswers(S.lib.models.find(m => m.id === ${JSON.stringify(model.id)}), 'fake-a')`);
  const save = () => W.sheet().querySelector('.save-bar .btn.primary');
  await W.until(() => W.row('--n-gpu-layers'), 'the model settings');
  W.row('--n-gpu-layers').querySelector('input').enter('12'); W.row('--parallel').querySelector('input').enter('5');
  assert.match(W.row('--parallel').querySelector('.src').textContent, /For this model on Fake engine A.*Back to 2/);
  save().click();
  await waitFor(() => (config().launches[`fake-a::${model.id}`] || {}).saved, 5000, 'the save');
  assert.strictEqual((await hub.api('status')).instances.length, 0, 'nothing was started');
  await W.until(() => save() && save().disabled, 'the settings to be read again');
  W.button(/^Back to 2/, W.row('--parallel')).click(); assert.strictEqual(W.row('--parallel').querySelector('input').value, '2');
  save().click(); await waitFor(async () => (await hub.api(`engines/fake-a/options?model=${model.id}`)).start.values['--parallel'] === '2', 5000, 'the cleared value');
  W.get('closeSheet()');

  // running: Change settings has the other start settings too, and a restart takes them
  const s = (await hub.api(`engines/fake-a/options?model=${model.id}`)).start;
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake-a', model: model.id, values: s.values, extra: '' } });
  await waitFor(async () => (await hub.api('status')).instances.some(i => i.id === instance.id && i.status === 'ready'), 30000, 'ready');
  W.get("go('running')"); (await W.until(() => W.button('Change settings'), 'Change settings')).click();
  await W.until(() => W.row('--flash-attn'), 'the other start settings');
  const sw = W.row('--flash-attn').querySelector('input'); sw.checked = true; sw.fire('change');
  W.button('Restart with these settings').click();
  const next = await waitFor(async () => (await hub.api('status')).instances.find(i => i.id !== instance.id && i.status === 'ready'), 30000, 'the restart');
  assert.strictEqual(next.values['--flash-attn'], true); assert.strictEqual(next.values['--n-gpu-layers'], '12');
  assert.deepStrictEqual(next.changes.map(c => c.role), ['--flash-attn']);

  assert.deepStrictEqual(W.errors.map(e => e.message), []);
});
