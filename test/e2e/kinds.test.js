'use strict';
// The buttons for what an engine or a model can do, on the Engines page and on both parts of the Models page (spec section 44).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, waitFor, tinyGguf } = require('../harness');
const { openWindow } = require('../window');
const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake.json'), 'utf8'));
const src = 'https://example.com/docs';

test('an engine and a model are under every kind they can do, and under no other', { timeout: 90000 }, async t => {
  const hub = await startHub({ engines: [
    { ...base, id: 'plainworks', name: 'Plainworks' },
    { ...base, id: 'manyworks', name: 'Manyworks', does: { chat: src, sees: src, live: { source: src, note: 'Live voice is not tried here.' } } },
    { ...base, id: 'talkworks', name: 'Talkworks', formats: ['talk'], tasks: ['any-to-any'], does: { live: src }, ownModel: { name: 'Talker 4B', note: 'It brings its model.' } },
    { ...base, id: 'badworks', name: 'Badworks', does: { dances: src } },
  ] }); t.after(() => hub.stop());
  const models = path.join(hub.dir, 'models'); tinyGguf(path.join(models, 'nomic-embed-text.gguf'), 'nomic embed');
  await hub.api('library/rescan', { method: 'POST' });
  await waitFor(async () => (await hub.api('engines')).engines.filter(e => !e.broken).every(e => e.found), 30000, 'the engines');
  const engines = (await hub.api('engines')).engines, of = id => engines.find(e => e.id === id);
  assert.deepStrictEqual([of('plainworks').kinds, of('manyworks').kinds, of('talkworks').kinds], [['chat'], ['chat', 'sees', 'live'], ['live']]);
  assert.match(of('badworks').broken, /"dances"/, 'a kind there is not');

  const W = await openWindow(hub, { view: 'engines' }); t.after(() => W.close()); const main = W.doc.getElementById('main');
  const names = () => main.querySelectorAll('.engines-tbl [data-engine]').map(x => x.getAttribute('data-engine')).filter(x => x !== 'badworks').sort().join();
  const press = async (id, want) => { main.querySelectorAll('.kinds button').find(b => b.getAttribute('data-kind') === id).click(); await W.until(() => names() === want, `${id}: ${want}`); };
  const count = id => main.querySelectorAll('.kinds button').find(b => b.getAttribute('data-kind') === id).querySelector('.n').textContent;
  await W.until(() => names() === 'manyworks,plainworks,talkworks', 'every engine');
  assert.strictEqual(main.querySelectorAll('.kinds button').length, 12, 'Everything and the eleven kinds');
  assert.deepStrictEqual([count('live'), count('sees'), count('music')], ['2', '1', '0']);
  await press('live', 'manyworks,talkworks'); assert.match(main.textContent, /You speak and it speaks back/); assert.match(main.textContent, /Live voice is not tried here/, 'what the plug-in adds, where it matters');
  await press('sees', 'manyworks'); assert.doesNotMatch(main.textContent, /Live voice is not tried here/);
  await press('music', ''); assert.match(main.textContent, /No engine[^.]*under Makes music/);
  W.button('Show every kind', main).click(); await W.until(() => names() === 'manyworks,plainworks,talkworks', 'all again');

  // the library
  W.get("S.modelsTab = 'library'; go('models')");
  const rows = () => main.querySelectorAll('.models-tbl .row-name').map(x => x.textContent.trim()).join();
  const pick = id => main.querySelectorAll('.kinds button').find(b => b.getAttribute('data-kind') === id).click();
  pick('live'); await W.until(() => /Talker 4B/.test(rows()), 'the model the engine brings'); assert.doesNotMatch(rows(), /tiny/);
  pick('chat'); await W.until(() => /tiny/.test(rows()), 'the chat model'); assert.doesNotMatch(rows(), /Talker|nomic/, 'one that only talks is not for typing to');
  pick('music'); await W.until(() => /No model here for "Makes music" yet/.test(main.textContent), 'it to say there is none');
  W.button('See the engines', main).click(); await W.until(() => W.get('S.view') === 'engines' && W.get('S.engKind') === 'music', 'the engines for it');

  // Discover has the same kinds, asks the site for the one that is pressed, and names an engine that needs no download
  W.get("window.ASKED = []; { const real = window.fetch; window.fetch = (u, o) => { if (!/hub\\/discover/.test(String(u))) return real(u, o); ASKED.push(new URL(String(u), location.href).searchParams.get('task')); return Promise.resolve(new Response(JSON.stringify({ results: [], next: null, signedIn: true }), { headers: { 'Content-Type': 'application/json' } })); }; }; findModels('live')");
  await W.until(() => W.get('ASKED[ASKED.length - 1]') === 'live', 'the search');
  const label = main.querySelectorAll('.dsc-kinds button').map(b => b.textContent); assert.strictEqual([...label].join(), W.get('SBKinds.KINDS.map(k => k.name).join()'));
  assert.match(main.querySelector('.dsc-say').textContent, /Talkworks brings its own model/);
  assert.deepStrictEqual(W.errors, []);
});
