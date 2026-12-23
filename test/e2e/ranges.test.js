'use strict';
// Values offered for a setting (spec section 41) as a person meets them: an engine they just added, which nobody wrote
// anything for, offers useful values at once, other ones for another model; the drop-down in the window marks the
// default and what is set, keeps values that stand for something apart, works by keyboard, takes any typed value and
// says when a limit is passed; and Change settings and the Tests page offer values too.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), os = require('os');
const { startHub, tinyGguf, waitFor } = require('../harness');
const { openWindow } = require('../window');

const CLI = path.join(__dirname, '..', 'fake-cli.js');
const HW = { cpu: { cores: 24 }, ramMb: 65341, gpus: [{ vendor: 'nvidia', name: 'Test card', vramMb: 24463 }], gpuKnown: true };
const own = { id: 'own', name: 'Own engine (tests)', formats: ['gguf'], executable: { env: ['ROUNDHOUSE_FAKE_NODE'], candidates: [] }, command: ['{exe}', '{script}', '--model', '{model}', '--port', '{port}', '--alias', '{alias}'], managed: ['--model', '--port', '--alias'], help: [],
  options: [{ flag: '--ctx-size', type: 'number', desc: 'Size of the prompt context.', default: '4096' }, { flag: '--gpu-layers', type: 'number', desc: 'Layers in VRAM.' }, { flag: '--idle', type: 'number', desc: 'unload after N seconds (default: 300; 0..=3600; 0 = never)', default: '300' },
    { flag: '--lanes', type: 'number', desc: 'Lanes to use.', default: '4' }, { flag: '--wibble', type: 'number', desc: 'How much it wibbles.', default: '12' }, { flag: '--flash', type: 'bool', desc: 'Flash.' }, { flag: '--mode', type: 'enum', choices: ['a', 'b'], desc: 'Mode.' }],
  ranges: { '--lanes': { min: 1, max: { of: 'cpu.threads', times: 0.5 }, special: { '-1': 'as many as fit' } } }, ready: { path: '/health', timeoutSec: 20 } };

async function hubWith(t, engines) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ranges-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })); fs.writeFileSync(path.join(tmp, 'hw.json'), JSON.stringify(HW));
  const hub = await startHub({ engines, env: { ROUNDHOUSE_HARDWARE: path.join(tmp, 'hw.json') } }); t.after(() => hub.stop());
  const dir = (await hub.api('library')).roots[0];
  tinyGguf(path.join(dir, 'small-one-Q4_K_M.gguf'), 'Small One', 'llama', { context: 8192, layers: 16 }); tinyGguf(path.join(dir, 'large-one-Q4_K_M.gguf'), 'Large One', 'llama', { context: 131072, layers: 60 });
  await hub.api('library/rescan', { method: 'POST' });
  const models = await waitFor(async () => { const m = (await hub.api('library')).models; return m.some(x => /large/i.test(x.name)) && m; }, 20000, 'the models');
  return { hub, small: models.find(m => /small/i.test(m.name)), large: models.find(m => /large/i.test(m.name)) };
}

test('an engine just added, with nothing written for it, offers useful values at once, for each model its own', { timeout: 120000 }, async t => {
  const { hub, small, large } = await hubWith(t, ['fake']); const post = (p, body) => hub.api(`addengine/${p}`, { method: 'POST', body });
  const plan = await post('program/plan', { exe: process.execPath, args: [CLI, '--shape', 'plain'] }); await post('program/read', { session: plan.session, confirm: true });
  const saved = await post('program/save', { session: plan.session, answers: {}, name: 'Never seen' });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(hub.data, 'engines', `${saved.engine}.json`), 'utf8')).ranges, undefined, 'nothing was written for it');
  const opts = async m => Object.fromEntries((await hub.api(`engines/${saved.engine}/options?model=${encodeURIComponent(m.id)}`)).options.map(o => [o.flag, o]));
  const a = await opts(small), b = await opts(large); const top = o => Math.max(...o.typical.filter(x => x[2] !== 'special').map(x => +x[0]));
  assert.strictEqual(top(a['--ctx-size']), 8192); assert.strictEqual(top(b['--ctx-size']), 131072);
  for (const o of [a['--ctx-size'], a['--threads'], b['--ctx-size']]) assert.ok(o.typical.length >= 3 && o.typical.some(([v, n]) => v === '4096' && /default/.test(n)) === (o.flag === '--ctx-size'), JSON.stringify(o.typical));
  assert.ok(a['--threads'].typical.some(([v, n]) => v === '4' && /default/.test(n)));
});

test('the drop-down in the window: default, special values, what is set, keyboard, a passed limit', { timeout: 120000 }, async t => {
  const { hub, small, large } = await hubWith(t, [own, 'fake-live']);
  await waitFor(async () => (await hub.api('engines')).engines.every(e => e.found), 20000, 'the engines');
  const W = await openWindow(hub, { view: 'models' }); t.after(() => W.close());
  const open = async m => { W.get('closeSheet()'); await W.until(() => !W.sheet(), 'the sheet to close'); W.get(`openAnswers(S.lib.models.find(m => m.id === ${JSON.stringify(m.id)}), 'own')`); await W.until(() => W.row('--lanes'), 'the settings'); };
  const input = f => W.row(f).querySelector('input'); const menu = () => W.doc.querySelector('.combo-menu'); const drop = f => { W.row(f).querySelector('.combo-btn').click(); return menu(); };
  const rows = () => menu().querySelectorAll('button').map(b => [b.querySelector('.mono').textContent, (b.querySelector('small') || { textContent: '' }).textContent]);
  // the open list hears a key first and keeps it, as the page's listener does
  const press = key => { const x = W.doc.activeElement; const on = W.doc.on.keydown || []; on[on.length - 1]({ key, target: x, preventDefault() {}, stopPropagation() {} }); };

  await open(small); drop('--ctx-size'); assert.deepStrictEqual(rows().map(r => r[0]), ['512', '1024', '2048', '4096', '8192']); assert.match(rows()[3][1], /default/); press('Escape'); assert.ok(!menu());
  await open(large); drop('--ctx-size'); assert.strictEqual(rows().at(-1)[0], '131072'); press('Escape');
  for (const f of ['--ctx-size', '--gpu-layers', '--idle', '--lanes', '--wibble']) assert.ok(W.row(f) && W.row(f).querySelector('.combo-btn'), `${f} has values; the rows are ${W.sheet() && W.sheet().querySelectorAll('[data-flag]').map(x => x.getAttribute('data-flag'))}`);
  assert.ok(!W.row('--flash').querySelector('.combo-btn')); assert.ok(W.row('--mode').querySelector('select'));

  // the plug-in's own range: half of this computer's 24 threads, and its special value set apart in words
  const m = drop('--lanes'); assert.deepStrictEqual(rows()[0], ['-1', 'as many as fit']); assert.strictEqual(rows().at(-1)[0], '12'); assert.ok(rows().some(([v, n]) => v === '4' && n === 'default'));
  assert.strictEqual(m.querySelectorAll('.apart').length, 1); assert.strictEqual(m.querySelector('.apart').querySelector('.mono').textContent, '1');
  // by keyboard: arrows move over the values, the choice goes into the box
  const at0 = () => W.doc.activeElement.querySelector('.mono').textContent; assert.strictEqual(at0(), '4', 'it opens on what the box shows, the engine\'s own'); press('ArrowDown'); assert.strictEqual(at0(), '5');
  for (let i = 0; i < 9 && at0() !== '1'; i++) press('ArrowUp'); assert.strictEqual(at0(), '1'); W.doc.activeElement.click(); assert.strictEqual(input('--lanes').value, '1'); assert.ok(!menu());
  // a typed value takes its place in the list; past a limit it is kept, with a note
  const past = f => { const p = W.row(f).querySelector('.past'); return p.hidden ? '' : p.textContent; };
  input('--idle').enter('5000'); assert.match(past('--idle'), /highest value Own engine \(tests\) documents is 3,600 seconds\. You can still use this value/); assert.strictEqual(input('--idle').value, '5000');
  input('--idle').enter('450'); assert.strictEqual(past('--idle'), ''); drop('--idle'); assert.deepStrictEqual(rows()[0], ['0', 'never']); const at = rows().findIndex(([v]) => v === '450'); assert.strictEqual(rows()[at][1], 'set now'); assert.ok(+rows()[at - 1][0] < 450 && +rows()[at + 1][0] > 450); press('Escape');
  input('--ctx-size').enter('262144'); assert.match(past('--ctx-size'), /trained for up to 131,072 tokens/);
  // common values say that is what they are
  assert.match(drop('--wibble').querySelector('.combo-note').textContent, /Common values/); press('Escape');
  W.sheet().querySelector('.save-bar .btn.primary').click();
  await waitFor(() => { const l = JSON.parse(fs.readFileSync(path.join(hub.data, 'config.json'), 'utf8')).launches[`own::${large.id}`]; return l && l.values['--idle'] === '450' && l.values['--lanes'] === '1'; }, 10000, 'the values to be kept');

  // Change settings while a model runs, and the two kinds of test
  const r = await hub.api('launch', { method: 'POST', body: { engine: 'fake-live', model: large.id, values: { '--ctx-size': '8192' }, extra: '', from: 'sheet', cleared: [] } });
  await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === r.instance.id).status === 'ready', 20000, 'ready');
  const live = (await hub.api(`instances/${r.instance.id}/live`)).live; const th = live.thinkingBudget;
  assert.ok(th.typical.length > 5 && th.typical[0][0] === '0' && th.typical.at(-1)[0] === '262144', JSON.stringify(th.typical)); assert.ok(live.context.typical.length > 3);
  const c = await hub.api('compare/prompts'); assert.ok(c.lengths.length > 6); assert.strictEqual(c.lengths.at(-1)[0], '131072');
  W.get('closeSheet()'); W.get("go('tests')"); const kind = async name => { (await W.until(() => W.button(name), name)).click(); await W.until(() => W.button('Values for the longest answer, in tokens'), `the drop-down in ${name}`); };
  // the longest answer says what happens when nothing is chosen, takes a typed or picked length, and goes back when emptied
  for (const page of ['Speed', 'Quality']) {
    await kind(page); await W.until(() => W.doc.querySelector('.len-box'), `the longest answer in ${page}`);
    const box = W.doc.querySelector('.len-box'); assert.strictEqual(box.value, 'As long as the model allows');
    const say = v => { box.enter(v); return String(box.value); };
    assert.deepStrictEqual([say('32K'), say('')], ['32768', 'As long as the model allows'], page);
  }
  assert.deepStrictEqual(W.errors, []);
});
