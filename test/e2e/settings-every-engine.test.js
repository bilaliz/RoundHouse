'use strict';
// Every plug-in in engines/, of every kind, shows its start settings or says exactly why it has none (spec section 26):
// installed, not installed yet, and with a program that cannot be read. Checked through the window's own script
// (test/window.js), so what is tested is what a person sees; a plug-in added later is walked too.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, waitFor } = require('../harness');
const { openWindow, again } = require('../window');
const { plugins, recorded, kindOf } = require('../all-plugins');
const P = require('../../public/features/settings-list');

for (const mode of ['installed', 'absent', 'unreadable']) test(`every plug-in, ${mode}: its settings, or exactly why not`, { timeout: 300000 }, async t => {
  const list = plugins(mode); const hub = await startHub({ engines: list }); t.after(() => hub.stop());
  const views = (await hub.api('engines')).engines; assert.strictEqual(views.length, list.length);
  assert.deepStrictEqual([...new Set(list.map(kindOf))].sort(), ['attach', 'process', 'service'], 'all three kinds are walked');
  assert.deepStrictEqual(views.filter(e => e.broken).map(e => `${e.id}: ${e.broken}`), []);
  const W = await openWindow(hub, { view: 'engines' }); t.after(() => W.close());
  const bad = [];
  for (const m of list) {
    const r = await again(() => hub.api(`engines/${m.id}/options`)); const e = views.find(x => x.id === m.id);
    const n = r.options.length; const kind = kindOf(m); const say = P.notice(e, r);
    const no = why => bad.push(`${m.id} (${kind}): ${why}`);
    // the same rules the window uses: every setting has a row, or the sheet says why there is none
    const rows = P.rows(r.options, r.featured); const listed = [...rows.featured.map(([o]) => o.flag), ...rows.groups.flatMap(g => g.options.map(o => o.flag))];
    if (listed.length !== n || new Set(listed).size !== n) no(`${listed.length} rows for ${n} settings`);
    if (!n && !(say && say.text.length > 25)) no(`no settings and no reason: ${JSON.stringify(say)}`);
    if (mode === 'absent' && kind !== 'attach' && !(say && /not installed yet/.test(say.title))) no('does not say it is not installed');
    if (mode === 'unreadable' && kind === 'process' && m.help.length && !(say && say.act === 'read' && /jinja2/.test(say.text))) no(`does not say why it could not be read: ${JSON.stringify(say)}`);
    if (mode !== 'installed') { const own = (m.options || []).filter(o => !(m.managed || []).includes(o.flag)).length; if (n < own) no(`shows ${n} of the ${own} settings its plug-in lists`); }
    if (mode === 'installed' && recorded(m.id) && n < 4) no(`only ${n} settings read from its help`);
    for (const o of r.options) if (o.type === 'enum' && !(o.choices || []).length) no(`${o.flag} is a choice without choices`);
    // and in the window itself: the Startup settings sheet
    W.get(`openStartup(engineById(${JSON.stringify(m.id)}))`);
    const panel = await W.until(() => W.sheet() && W.sheet().querySelector('.settings-panel'), `the sheet of ${m.id}`);
    assert.strictEqual(panel.getAttribute('data-count'), String(n), m.id);
    // (groups fill in as they are opened)
    for (const b of panel.querySelectorAll('.group-head')) if (!b.classList.contains('open')) b.click();
    const shown = new Set(panel.querySelectorAll('[data-flag]').map(x => x.getAttribute('data-flag')));
    const missing = r.options.filter(o => !shown.has(o.flag)); if (missing.length) no(`not in the sheet: ${missing.slice(0, 5).map(o => o.flag).join(' ')} (${missing.length})`);
    const why = panel.querySelector('.settings-why'); if (!!why !== !!say || (say && !why.textContent.includes(say.text))) no('the sheet does not show the reason');
    W.get('closeSheet()');
  }
  // each one has the button on the Engines page, whether it is installed or not
  W.get("go('engines')");
  const cards = W.doc.getElementById('main').querySelectorAll('button').filter(b => b.textContent === 'Startup settings').length;
  if (cards < list.length) bad.push(`${cards} Startup settings buttons on the Engines page for ${list.length} engines`);
  assert.deepStrictEqual(bad, []);
  assert.deepStrictEqual(W.errors.map(e => e.message), []);
});

test('an engine made by Add an engine has its settings in the same places', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: ['fake'] }); t.after(() => hub.stop());
  const post = (p, body) => hub.api(`addengine/${p}`, { method: 'POST', body });
  const plan = await post('program/plan', { exe: process.execPath, args: [path.join(__dirname, '..', 'fake-cli.js'), '--shape', 'plain'] });
  await post('program/read', { session: plan.session, confirm: true });
  const s = await post('program/save', { session: plan.session, answers: {}, name: 'Made Here', unproven: true });
  const e = await waitFor(async () => (await hub.api('engines')).engines.find(x => x.id === s.engine && x.found), 20000, 'the new engine');
  const r = await hub.api(`engines/${e.id}/options`); assert.ok(r.options.length > 0);
  const W = await openWindow(hub, { view: 'engines' }); t.after(() => W.close());
  W.get(`openStartup(engineById(${JSON.stringify(e.id)}))`);
  await W.until(() => W.sheet().querySelector('.settings-panel'), 'its sheet');
  for (const o of r.options) assert.ok(W.row(o.flag), o.flag);
  W.get("closeSheet(); openAnswers(S.lib.models[0], " + JSON.stringify(e.id) + ')');
  await W.until(() => W.sheet().querySelector('.settings-panel'), 'the model\'s settings on it');
  for (const o of r.options) assert.ok(W.row(o.flag), o.flag);
  assert.deepStrictEqual(W.errors.map(x => x.message), []);
});
