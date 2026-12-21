'use strict';
// What the Engines page and the start sheet are told about an engine's start settings (spec section 26).
const test = require('node:test');
const assert = require('node:assert');
const { startHub, waitFor } = require('../harness');

test('each engine reports the state of its settings; a failed read keeps the plug-in\'s featured settings', { timeout: 90000 }, async t => {
  const hub = await startHub({ engines: ['fake', 'fake-help-fails', 'fake-no-options', 'fake-absent'] });
  t.after(() => hub.stop());
  const list = await waitFor(async () => { const r = (await hub.api('engines')).engines; return r.every(e => e.settings && e.settings.state !== 'reading') && r; }, 60000, 'settings read');
  const by = Object.fromEntries(list.map(e => [e.id, e.settings]));
  assert.strictEqual(by.fake.state, 'ok');
  assert.ok(by.fake.count > 10, 'node --help lists many settings');
  assert.strictEqual(by['fake-help-fails'].state, 'failed');
  assert.strictEqual(by['fake-help-fails'].why, 'Docker is not running.');
  assert.match(by['fake-help-fails'].fix, /^Start Docker( Desktop)?, then press Read settings again\.$/);
  assert.strictEqual(by['fake-help-fails'].from, 'plugin');
  assert.strictEqual(by['fake-help-fails'].count, 1, 'the plug-in\'s own option');
  assert.deepStrictEqual(by['fake-no-options'], { state: 'none', count: 0, why: 'Its one model is always loaded, so there is nothing to set at start.' });
  assert.deepStrictEqual(by['fake-absent'], { state: 'absent', count: 0 });

  // the start sheet: the featured settings the help could not confirm, typed and marked
  const o = await hub.api('engines/fake-help-fails/options');
  assert.strictEqual(o.helpError.why, 'Docker is not running.');
  const flags = Object.fromEntries(o.options.map(x => [x.flag, x]));
  assert.deepStrictEqual(Object.keys(flags), ['--env', '--max-model-len', '--enable-auto-tool-choice', '--kv-cache-dtype']);
  assert.strictEqual(flags['--env'].unconfirmed, undefined);
  assert.deepStrictEqual(['--max-model-len', '--enable-auto-tool-choice', '--kv-cache-dtype'].map(f => [flags[f].type, flags[f].unconfirmed]), [['number', true], ['bool', true], ['enum', true]]);
  assert.ok(flags['--max-model-len'].typical.length > 5, 'typical context sizes are offered');
  // a value for one of them reaches the command
  const lib = await hub.api('library');
  const model = lib.models.find(m => /tiny-test/i.test(m.name));
  const dry = await hub.api('launch', { method: 'POST', body: { dry: true, engine: 'fake-help-fails', model: model.id, values: { '--max-model-len': '8192', '--enable-auto-tool-choice': true } } });
  assert.deepStrictEqual(dry.command.slice(-3), ['--max-model-len', '8192', '--enable-auto-tool-choice']);
  // Read settings again: still failing, still the same answer
  const again = await hub.api('engines/fake-help-fails/options', { method: 'POST' });
  assert.strictEqual(again.helpError.why, 'Docker is not running.');
});
