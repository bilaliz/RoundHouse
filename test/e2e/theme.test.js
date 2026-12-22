'use strict';
// Settings, Appearance: what RoundHouse keeps, what it refuses, and the group in the window (public/features/theme.js).
const test = require('node:test');
const assert = require('node:assert');
const { startHub } = require('../harness');
const { openWindow } = require('../window');
const T = require('../../public/features/theme-core');

const post = (hub, path, body = {}, method = 'POST') => hub.api(path, { method, body });
const refused = async (p, re) => assert.rejects(p, e => re.test(e.message));

test('choices, own themes and shared themes are kept; anything else is refused', async t => {
  const hub = await startHub({ engines: [] }); t.after(() => hub.stop());
  const first = await hub.api('theme'); assert.strictEqual(first.theme, 'roundhouse'); assert.strictEqual(first.mode, 'auto'); assert.strictEqual((await hub.api('status')).features.theme.rev, first.rev);
  const a = await post(hub, 'theme', { mode: 'dark', theme: 'night', size: 'large', corners: 'square' }); assert.strictEqual(a.size, 'large'); assert.notStrictEqual(a.rev, first.rev);
  await refused(post(hub, 'theme', { size: '400%' }), /does not know/); await refused(post(hub, 'theme', { own: [] }), /does not know/); await refused(post(hub, 'theme', { theme: 'own-nothere' }), /no longer here/);

  const made = await post(hub, 'theme/own', { from: 'crimson' }); const id = made.added; assert.strictEqual(made.theme, id); assert.strictEqual(made.own[0].name, 'My Crimson and cream');
  assert.strictEqual((await post(hub, 'theme/own', { from: 'crimson' })).own[1].name, 'My Crimson and cream 2'); assert.strictEqual((await post(hub, 'theme/own', { from: id })).own[2].from, 'crimson');
  const light = { ...T.ready('crimson').light, buttons: '#114477' };
  assert.deepStrictEqual((await post(hub, `theme/own/${id}`, { name: 'Sunday best', light })).own[0].light, light);
  await refused(post(hub, `theme/own/${id}`, { light: { ...light, text: 'red}' } }), /#0f5247/); await refused(post(hub, `theme/own/${id}`, { name: ' ' }), /name/); await refused(post(hub, 'theme/own/own-nothere', { name: 'x' }), /no longer here/);

  const text = T.share((await hub.api('theme')).own[0]); const got = await post(hub, 'theme/import', { text }); assert.strictEqual(got.own.at(-1).name, 'Sunday best 2'); assert.deepStrictEqual(got.own.at(-1).light, light);
  await refused(post(hub, 'theme/import', { text: text.replace('#114477', 'url(//x)') }), /light colours/); await refused(post(hub, 'theme/import', { text: text + ' '.repeat(5000) }), /too long/); await refused(post(hub, 'theme/import', {}), /Paste/);

  await post(hub, 'theme', { theme: id }); assert.strictEqual((await post(hub, `theme/own/${id}`, undefined, 'DELETE')).theme, 'crimson', 'back to the theme it came from');
  const reset = await post(hub, 'theme/reset'); assert.deepStrictEqual([reset.mode, reset.theme, reset.size, reset.corners, reset.own.length], ['auto', 'roundhouse', 'normal', 'soft', 3]);
  for (let i = reset.own.length; i < T.MOST_OWN; i++) await post(hub, 'theme/own', { from: 'night' }); await refused(post(hub, 'theme/own', { from: 'night' }), /Delete one first/);
});

test('the group in Settings: themes, own colours with a warning and Fix it, undo, and the other window follows', async t => {
  const hub = await startHub({ engines: [] }); t.after(() => hub.stop());
  const win = await openWindow(hub, { view: 'settings' }); t.after(() => win.close());
  const box = () => win.doc.getElementById('appearance'); const key = k => box().querySelector(`[data-k="${k}"]`); const look = () => hub.api('theme');
  await win.until(() => box() && key('mode-dark'), 'the group');
  assert.strictEqual(box().querySelectorAll('.th-tile').length, T.READY.length); assert.ok(!box().querySelector('.th-editor'));
  key('mode-dark').click(); await win.until(() => key('mode-dark').getAttribute('aria-pressed') === 'true', 'dark'); while ((await look()).mode !== 'dark') await new Promise(r => setTimeout(r, 30));

  key('new').click(); await win.until(() => key('code-text'), 'the editor'); const say = p => box().querySelector(`[data-part="${p}"] .th-say`).textContent;
  key('code-text').enter('#3a4a46'); await win.until(() => /Hard to read/.test(say('text')), 'the warning'); assert.ok(box().classList.contains('safe'), 'the group stays readable');
  key('fix-text').click(); await win.until(() => !/Hard/.test(say('text')), 'the fix'); assert.ok(!box().classList.contains('safe'));
  await win.until(() => !win.w.SBAppearance.UI.dirty && !win.w.SBAppearance.UI.busy, 'it to be kept'); let own = (await look()).own[0]; assert.notStrictEqual(own.dark.text, '#3a4a46'); assert.deepStrictEqual(T.problems(own, 'dark'), []); assert.deepStrictEqual(own.light, T.READY[0].light);
  key('code-text').enter('nonsense'); key('code-text').fire('blur'); assert.match(say('text'), /six figures or letters/);
  key('back').click(); assert.strictEqual(key('code-text').value, T.READY[0].dark.text); key('undo').click(); assert.strictEqual(key('code-text').value, own.dark.text);
  key('code-sidebar').enter('#402060'); key('make').click(); assert.strictEqual(win.w.SBAppearance.UI.side, 'light', 'the made ones are shown'); await win.until(() => !win.w.SBAppearance.UI.dirty && !win.w.SBAppearance.UI.busy, 'it to be kept'); own = (await look()).own[0]; assert.deepStrictEqual(T.problems(own, 'light'), []); assert.notDeepStrictEqual(own.light, T.READY[0].light);

  await post(hub, 'theme', { theme: 'blueprint', spacing: 'compact' });                 // as another window does
  await win.until(() => win.w.SBAppearance.UI.look.theme === 'blueprint' && !box().querySelector('.th-editor'), 'this window to follow');
  assert.deepStrictEqual(win.errors, []);
});
