'use strict';
// No box is empty and none says only "Default" (spec section 42), as a person sees it: what every kind of box shows for
// an engine nobody wrote anything for, in the start sheet, Startup settings, a model's Settings and Change settings; that
// none of it is ever sent; and that changing, emptying and Clear do what the box says.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { startHub, waitFor, shapedGguf } = require('../harness');
const { openWindow } = require('../window');

const HELP = `usage: homemade [options]

  -c, --ctx-size N          size of the prompt context (default: 4096)
  --n-gpu-layers N          layers to store in VRAM (default: as many as fit)
  --parallel N              requests at once
  --cache-type-k TYPE       KV cache data type for K, one of [f16, q8_0, q4_0] (default: f16)
  --cache-type-v TYPE       KV cache data type for V, one of [f16, q8_0, q4_0] (default: same as K)
  --flash-attn, --no-flash-attn   Flash attention (default: enabled)
  --mmap, --no-mmap         map the file
  --verbose                 print more
  --warm                    run once before it is ready (default: true)
  --steps N                 steps of a picture
  --vae FILE                file of the picture decoder
`;
const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake-a.json'), 'utf8'));
const engine = { ...base, id: 'homemade', name: 'Homemade', options: [], help: [['-e', `console.log(${JSON.stringify(HELP)})`]],
  usual: { '--steps': { value: 20, models: [{ match: 'beta', value: 8 }], source: 'https://example.com/steps' } } };

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-usual-')); const lib = path.join(dir, 'lib'); fs.mkdirSync(lib);
  for (const n of ['alpha', 'beta']) shapedGguf(path.join(lib, `${n}-Q4_K_M.gguf`), { name: n });
  const hub = await startHub({ engines: [engine], config: { roots: [lib] } }); t.after(async () => { await hub.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  await waitFor(async () => (await hub.api('engines')).engines.every(e => e.found), 20000, 'the engine');
  const list = (await hub.api('library')).models; const model = n => list.find(m => new RegExp(n, 'i').test(m.name));
  const running = async () => (await hub.api('status')).instances.filter(i => i.status === 'ready').pop();
  const got = async () => { const i = await waitFor(running, 30000, 'it to run'); const { argv } = await (await fetch(`http://127.0.0.1:${i.port}/debug/argv`)).json(); return argv.slice(argv.indexOf('--alias') + 2).join(' '); };
  const stop = async () => { const i = await running(); if (i) { await hub.api(`instances/${i.id}/stop`, { method: 'POST' }); await waitFor(async () => !(await running()), 15000, 'it to stop'); } };
  return { hub, model, got, stop, running, config: () => JSON.parse(fs.readFileSync(path.join(hub.data, 'config.json'), 'utf8')) };
}
const input = (W, f) => W.row(f).querySelector('input'); const select = (W, f) => W.row(f).querySelector('select'); const src = (W, f) => { const s = W.row(f).querySelector('.src'); return s.hidden ? '' : s.textContent; };
const shows = (W, f) => { const i = input(W, f); if (i) return (i.type || i.getAttribute('type')) === 'checkbox' ? !!i.checked : i.value || i.getAttribute('placeholder') || i.placeholder; const s = select(W, f); if (s) return s.querySelectorAll('option').find(o => o.value === s.value).textContent; const on = W.row(f).querySelector('.seg').querySelectorAll('button').filter(b => b.classList.contains('on')); return on.length === 1 ? on[0].textContent : ''; };
const isSet = (W, f) => W.row(f).classList.contains('set');
const unfold = W => { const b = W.sheet().querySelector('.all-options'); if (b && b.getAttribute('aria-expanded') === 'false') b.click(); for (const g of W.sheet().querySelectorAll('.group-head')) if (g.getAttribute('aria-expanded') === 'false') g.click(); };
const WANT = { '--ctx-size': '4096', '--n-gpu-layers': 'As many as fit', '--parallel': 'Homemade does not say', '--cache-type-k': "f16 (Homemade's default)", '--cache-type-v': 'Same as K', '--flash-attn': 'On', '--verbose': false, '--warm': true, '--steps': '20', '--vae': 'Not used' };
const check = (W, more = {}) => { for (const [f, v] of Object.entries({ ...WANT, ...more })) { assert.strictEqual(shows(W, f), v, f); assert.ok(!isSet(W, f), `${f} is not set`); }
  for (const o of W.sheet().querySelectorAll('.opt option')) assert.ok(!/^Default/.test(o.textContent), o.textContent);
  assert.strictEqual(shows(W, '--mmap'), ''); assert.strictEqual(src(W, '--mmap'), 'Homemade does not say'); assert.strictEqual(src(W, '--ctx-size'), "Homemade's default"); };

test('the start sheet: every box says what is used, an untouched start sends nothing, and what is changed is sent', { timeout: 240000 }, async t => {
  const H = await setup(t); const W = await openWindow(H.hub); t.after(() => W.close());
  const open = async n => { W.get(`openRun(S.lib.models.find(m => m.id === ${JSON.stringify(H.model(n).id)}), 'homemade')`); await W.until(() => W.sheet() && W.row('--ctx-size'), 'the settings'); unfold(W); await W.until(() => W.row('--vae'), 'all options'); };
  const start = async () => { W.sheet().querySelectorAll('button').find(b => /^Start/.test(b.textContent) && b.className.includes('primary')).click(); await W.until(() => { const b = W.doc.querySelectorAll('button').find(x => x.textContent === 'Start anyway'); if (b) b.click(); return !W.sheet(); }, 'the sheet to close'); };
  await open('alpha'); check(W);
  const link = W.row('--steps').querySelector('.src a'); assert.strictEqual(link.href || link.getAttribute('href'), 'https://example.com/steps');
  assert.ok(input(W, '--warm').disabled, 'on by itself, with nothing to turn it off');
  const only = W.sheet().querySelector('.only input'); only.checked = true; only.fire('change'); assert.match(W.sheet().textContent, /Nothing is changed/); only.checked = false; only.fire('change');
  await start(); assert.strictEqual(await H.got(), '', 'nothing extra is passed'); await H.stop();
  assert.deepStrictEqual((H.config().launches[`homemade::${H.model('alpha').id}`] || {}).values || {}, {}, 'and nothing is kept');

  await open('beta'); check(W, { '--steps': '8' }); assert.strictEqual(src(W, '--steps'), 'From the model\'s makers');
  // typing sets it; the engine's own number typed again does not; emptying brings it back when the box is left
  const box = input(W, '--ctx-size'); let picked = 0; box.select = () => { picked++; }; box.fire('focus'); assert.strictEqual(picked, 1, 'choosing the box selects what it shows');
  box.enter('8192'); assert.ok(isSet(W, '--ctx-size') && !box.classList.contains('usual')); box.enter('4096'); assert.ok(!isSet(W, '--ctx-size') && box.classList.contains('usual'));
  box.enter('8192'); box.enter(''); assert.ok(!isSet(W, '--ctx-size')); assert.strictEqual(box.value, ''); box.fire('blur'); assert.strictEqual(box.value, '4096'); box.fire('focus'); picked = 0; box.enter('2048'); box.fire('focus'); assert.strictEqual(picked, 0, 'a value of the person\'s own is not selected');
  // the drop-down of values marks it
  W.row('--ctx-size').querySelector('.combo-btn').click(); const menu = W.doc.querySelector('.combo-menu'); assert.ok(menu.querySelectorAll('button').some(b => b.querySelector('.mono').textContent === '4096' && /default/.test(b.textContent))); W.row('--ctx-size').querySelector('.combo-btn').click();
  // a switch that is on by itself: off sends the off form; a list: another entry is set, the engine's own is not
  const press = (f, x) => W.row(f).querySelector('.seg').querySelectorAll('button').find(b => b.textContent === x).click();
  press('--flash-attn', 'Off'); assert.strictEqual(shows(W, '--flash-attn'), 'Off'); assert.ok(isSet(W, '--flash-attn')); press('--flash-attn', 'On'); assert.ok(!isSet(W, '--flash-attn')); press('--flash-attn', 'Off');
  press('--mmap', 'On'); assert.strictEqual(shows(W, '--mmap'), 'On');
  select(W, '--cache-type-k').enter('q8_0'); assert.ok(isSet(W, '--cache-type-k')); select(W, '--cache-type-k').enter('f16'); assert.ok(!isSet(W, '--cache-type-k'));
  select(W, '--cache-type-v').enter('q4_0'); assert.ok(isSet(W, '--cache-type-v')); select(W, '--cache-type-v').enter(''); assert.ok(!isSet(W, '--cache-type-v'));
  await start(); assert.strictEqual((await H.got()).split(/ (?=--)/).sort().join(' '), '--ctx-size 2048 --mmap --no-flash-attn'); await H.stop();
  // Clear brings it back
  await open('beta'); assert.strictEqual(shows(W, '--ctx-size'), '2048'); W.row('--ctx-size').querySelector('.src button').click(); assert.strictEqual(shows(W, '--ctx-size'), '4096'); assert.ok(!isSet(W, '--ctx-size'));
  assert.deepStrictEqual(W.errors, []);
});

test('Startup settings and a model\'s own: the engine\'s own value is set where another would be used', { timeout: 240000 }, async t => {
  const H = await setup(t); const W = await openWindow(H.hub, { view: 'engines' }); t.after(() => W.close());
  W.get("openStartup(engineById('homemade'))"); await W.until(() => W.sheet() && W.row('--ctx-size'), 'the settings'); unfold(W); check(W);
  input(W, '--ctx-size').enter('8192'); W.button('Save').click(); await W.until(() => !W.sheet(), 'the sheet to close'); assert.deepStrictEqual(H.config().defaults.homemade.values, { '--ctx-size': '8192' });
  const id = H.model('alpha').id; W.get(`openAnswers(S.lib.models.find(m => m.id === ${JSON.stringify(id)}), 'homemade')`); await W.until(() => W.sheet() && W.row('--ctx-size'), 'the model\'s settings');
  assert.strictEqual(shows(W, '--ctx-size'), '8192'); input(W, '--ctx-size').enter('4096'); assert.ok(isSet(W, '--ctx-size'), 'said outright, since the startup settings say 8192');
  W.sheet().querySelector('.save-bar .btn.primary').click(); await waitFor(async () => String((await H.hub.api(`engines/homemade/options?model=${encodeURIComponent(id)}`)).start.values['--ctx-size']) === '4096', 10000, 'it to be kept');
  await H.hub.api('launch', { method: 'POST', body: { engine: 'homemade', model: id, values: { '--ctx-size': '4096' }, extra: '' } }); assert.match(await H.got(), /--ctx-size 4096/);

  // Change settings on the running model
  await W.get('poll()'); const run = await H.running(); W.get(`HOOKS.runningCard.map(f => f(S.status.instances.find(i => i.id === '${run.id}'))).find(b => b && b.textContent === 'Change settings').click()`);
  await W.until(() => W.sheet() && W.row('--ctx-size'), 'the running model\'s settings'); unfold(W); assert.strictEqual(shows(W, '--n-gpu-layers'), 'As many as fit'); assert.strictEqual(shows(W, '--flash-attn'), 'On'); assert.ok(!isSet(W, '--flash-attn'));
  const go = () => W.button(/^Restart with these settings/); assert.ok(go().disabled, 'nothing to restart for'); W.row('--flash-attn').querySelector('.seg').querySelectorAll('button')[1].click(); assert.ok(!go().disabled);
  W.row('--flash-attn').querySelector('.src button').click(); assert.strictEqual(shows(W, '--flash-attn'), 'On'); assert.ok(go().disabled, 'Clear takes the change back');
  assert.deepStrictEqual(W.errors, []);
});
