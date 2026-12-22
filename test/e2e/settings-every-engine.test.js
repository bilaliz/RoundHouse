'use strict';
// Every plug-in in engines/, of every kind, shows its start settings or says exactly why it has none (spec section 26):
// installed, not installed yet, installed but not complete, and with a program that cannot be read. Checked through the window's own script
// (test/window.js), so what is tested is what a person sees; a plug-in added later is walked too.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, waitFor } = require('../harness');
const { openWindow, again } = require('../window');
const { plugins, recorded, kindOf } = require('../all-plugins');
const P = require('../../public/features/settings-list');

const openGroups = W => { for (const b of W.sheet().querySelectorAll('.group-head')) if (!b.classList.contains('open')) b.click(); };

for (const mode of ['installed', 'absent', 'unreadable', 'incomplete']) test(`every plug-in, ${mode}: its settings, or exactly why not`, { timeout: 300000 }, async t => {
  const list = plugins(mode); const hub = await startHub({ engines: list }); t.after(() => hub.stop());
  const views = (await hub.api('engines')).engines; assert.strictEqual(views.length, list.length);
  assert.deepStrictEqual([...new Set(list.map(kindOf))].sort(), ['attach', 'process', 'service'], 'all three kinds are walked');
  assert.deepStrictEqual(views.filter(e => e.broken).map(e => `${e.id}: ${e.broken}`), []);
  const W = await openWindow(hub, { view: 'help' }); t.after(() => W.close());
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
    if (mode === 'unreadable' && kind === 'process' && m.help.length && !(say && say.act === 'read' && say.text.length > 25)) no(`does not say why it could not be read: ${JSON.stringify(say)}`);
    if (mode === 'incomplete' && kind === 'process' && m.help.length && !(say && say.act === 'repair' && /not complete/.test(say.title) && /jinja2/.test(say.text))) no(`does not say what is missing, or offers no Repair: ${JSON.stringify(say)}`);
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
    const why = panel.querySelector('.settings-why'); if (!!why !== !!say || (say && !why.textContent.includes(say.text)) || (say && say.act === 'repair' && !W.button('Repair…', why))) no('the sheet does not show the reason');
    W.get('closeSheet()');
  }
  // each one has the button on the Engines page, whether it is installed or not
  W.get("go('engines')");
  const cards = W.doc.getElementById('main').querySelectorAll('button').filter(b => b.textContent === 'Startup settings').length;
  if (cards < list.length) bad.push(`${cards} Startup settings buttons on the Engines page for ${list.length} engines`);
  assert.deepStrictEqual(bad, []);
  assert.deepStrictEqual(W.errors.map(e => e.message), []);
});

test('settings passed as variables, and an engine that brings its own model: same button, sheet and saved values', { timeout: 120000 }, async t => {
  const hub = await startHub({ engines: plugins('installed').filter(m => ['ace-step', 'pocket-tts', 'mineru'].includes(m.id)) }); t.after(() => hub.stop());
  await waitFor(async () => (await hub.api('engines')).engines.every(e => e.found), 20000, 'the engines');
  const lib = await waitFor(async () => { const l = await hub.api('library'); return l.models.filter(m => m.own).length === 3 && l; }, 20000, 'their own models');
  const W = await openWindow(hub, { view: 'models' }); t.after(() => W.close());
  for (const m of lib.models.filter(x => x.own)) {
    W.get("S.filter = 'all'; go('models')"); (await W.until(() => W.button(`Start ${m.name} with settings`), `the row of ${m.name}`)).click();
    const options = (await hub.api(`engines/${m.own.engine}/options?model=${m.id}`)).options; assert.ok(options.length > 3);
    await W.until(() => W.sheet().querySelector('.settings-panel'), `the start sheet of ${m.name}`);
    for (const o of options) assert.ok(W.row(o.flag) || W.button(/^All options/), `${m.name} ${o.flag}`);
    W.get(`closeSheet(); openStartup(engineById('${m.own.engine}'))`); await W.until(() => W.row(options[0].flag), `the startup settings of ${m.own.engine}`); openGroups(W);
    for (const o of options) assert.ok(W.row(o.flag), `${m.own.engine} ${o.flag}`);
    W.get('closeSheet()');
  }
  // a variable: chosen, shown beside the command and not in it, saved, and used by the engine's own model
  W.get("openStartup(engineById('ace-step'))"); await W.until(() => W.sheet() && W.sheet().querySelector('.settings-panel'), 'ACE-Step'); openGroups(W);
  W.row('ACESTEP_QUEUE_WORKERS').querySelector('input').enter('2');
  await W.until(() => W.doc.querySelector('.cmd-var'), 'the variable beside the command');
  assert.strictEqual(W.doc.querySelector('.cmd-var').textContent, 'ACESTEP_QUEUE_WORKERS=2');
  W.button('Save').click(); await W.until(() => !W.sheet(), 'the save');
  const own = lib.models.find(m => m.own && m.own.engine === 'ace-step');
  const r = await hub.api(`engines/ace-step/options?model=${own.id}`); assert.deepStrictEqual([r.start.values, r.gone], [{ ACESTEP_QUEUE_WORKERS: '2' }, {}]);
  const d = await hub.api('launch', { method: 'POST', body: { dry: true, engine: 'ace-step', model: own.id, values: r.start.values } });
  assert.deepStrictEqual(d.vars, { ACESTEP_QUEUE_WORKERS: '2' }); assert.ok(!/ACESTEP/.test(d.command.join(' ')), d.command.join(' '));
  await assert.rejects(hub.api('engines/ace-step/defaults', { method: 'POST', body: { values: { ACESTEP_QUEUE_WORKERS: 'many' } } }), e => e.status === 400 && e.body.flag === 'ACESTEP_QUEUE_WORKERS');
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
