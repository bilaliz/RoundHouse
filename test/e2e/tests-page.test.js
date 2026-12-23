'use strict';
// The Tests page: Quality and Speed, with the results of both in one list; and never two tests at once.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, waitFor } = require('../harness');
const { openWindow } = require('../window');

const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake.json'), 'utf8'));
const over = (hub, kind, id) => waitFor(async () => { const r = (await hub.api(`${kind}/runs/${id}`)).run; return r.state !== 'running' && r; }, 60000, 'the test to finish');

test('one page for both kinds: the standard speed test runs on several engines, and every result is in one list', { timeout: 180000 }, async t => {
  const hub = await startHub({ engines: ['fake', { ...base, id: 'second', name: 'Second engine' }], env: { FAKE_REPLY: 'Answer: B', FAKE_TG_TPS: '1000', FAKE_PP_TPS: '1000000' } }); t.after(() => hub.stop());
  await waitFor(async () => (await hub.api('engines')).engines.every(e => e.found), 30000, 'the engines');
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const W = await openWindow(hub, { view: 'compare' }); t.after(() => W.close()); const main = W.doc.getElementById('main'), tab = () => main.querySelectorAll('.ev-bar button').map(b => (b.getAttribute('aria-selected') === 'true' ? '*' : '') + b.textContent);
  // the Compare page's old address opens Speed; the menu has one entry
  await W.until(() => main.querySelector('.ev-bar'), 'the page'); assert.deepStrictEqual(tab(), ['Quality', '*Speed', 'Past results']);
  assert.deepStrictEqual(W.doc.getElementById('nav').querySelectorAll('button').map(b => b.getAttribute('data-id')).filter(x => /tests|compare/.test(x)), ['tests']);

  // Quality lists no speed test, and no ready-made size has one
  W.button('Quality', main).click(); assert.ok(main.querySelectorAll('.ev-suite').length > 20); assert.ok(!main.querySelectorAll('.ev-suite .name').some(x => x.textContent === 'Speed'));
  const { presets, suites } = await hub.api('evals/suites'); assert.ok(presets.every(p => !p.suites['gen-speed'])); assert.ok(suites.some(s => s.speed), 'the server still knows it');

  // Speed, the standard test, the engines' own defaults, on both engines
  W.button('Speed', main).click(); const pick = main.querySelector('.cmp-model'); pick.value = model.id; pick.fire('change');
  const std = main.querySelectorAll('.cmp-what input').find(x => x.value === 'standard'); std.checked = true; std.fire('change'); assert.ok(main.querySelector('.cmp-two').children[0].hidden, 'it has no prompt to choose');
  W.button('Engine defaults', main).click(); W.button('Compare 2 engines', main).click();
  await W.until(() => /Speed test, /.test(main.textContent), 'the test to open');
  const [{ id }] = (await hub.api('evals/runs')).runs;
  // nothing else starts while it goes
  await assert.rejects(hub.api('compare/runs', { method: 'POST', body: { pairs: [{ model: model.id, engine: 'fake' }], prompt: 'short' } }), e => e.status === 409 && /A test is running/.test(e.body.error));
  const run = await over(hub, 'evals', id);
  assert.deepStrictEqual(run.models.map(m => [m.engine, m.state, m.settings]), [['fake', 'done', 'none'], ['second', 'done', 'none']], JSON.stringify(run.models.map(m => m.error)));
  assert.ok(run.models.every(m => m.scores['gen-speed'].tg > 0));

  // one prompt, and while it goes no quality test starts
  const { run: c } = await hub.api('compare/runs', { method: 'POST', body: { pairs: [{ model: model.id, engine: 'fake' }], prompt: 'short' } });
  await assert.rejects(hub.api('evals/runs', { method: 'POST', body: { models: [{ model: model.id }], suites: [{ id: 'knowledge', n: 1 }] } }), e => e.status === 409 && /A speed test is running/.test(e.body.error));
  await over(hub, 'compare', c.id);
  const { run: q } = await hub.api('evals/runs', { method: 'POST', body: { models: [{ model: model.id, engine: 'fake' }], suites: [{ id: 'knowledge', n: 2 }] } }); await over(hub, 'evals', q.id);

  // all three in one list, newest first; each opens, and goes back to it
  W.get("go('tests')"); await W.until(() => W.button('← Past results', main), 'the way back'); W.get('S.status.features = {}');
  const page = await openWindow(hub, { view: 'tests' }); t.after(() => page.close()); const at = page.doc.getElementById('main');
  (await page.until(() => page.button('Past results', at), 'the list')).click();
  const lines = at.querySelectorAll('.ev-run'); assert.deepStrictEqual(lines.map(l => l.querySelector('.ev-rn').textContent), ['Quality2 questions', 'SpeedPrompt: Short answer', 'SpeedStandard speed test']);
  assert.match(lines[2].textContent, /On 2 engines.*tokens\/s/);
  lines[1].click(); await page.until(() => /Answers/.test(at.textContent) && page.button('Delete', at), 'the answers side by side'); page.button('← Past results', at).click(); assert.strictEqual(at.querySelectorAll('.ev-run').length, 3);
  at.querySelectorAll('.ev-run')[0].click(); await page.until(() => /Score on each test/.test(at.textContent), 'the scores');
  assert.deepStrictEqual([W.errors, page.errors], [[], []]);
});
