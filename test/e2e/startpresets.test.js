'use strict';
// The four ready-made presets (spec section 40) as a person uses them, in all four places, with an engine nobody wrote a
// preset for (fake-a's settings under another name): chosen, saved, started, and the exact command the engine got.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), http = require('http'), os = require('os'), path = require('path');
const { startHub, waitFor, shapedGguf } = require('../harness');
const { openWindow } = require('../window');

const FIX = id => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', `${id}.json`), 'utf8'));
const made = more => ({ ...FIX('fake-a'), id: 'homemade', name: 'Homemade', ...more });
const AT = '2026-01-01T00:00:00Z';

async function setup(t, { engine = made(), config = {}, env = {}, models = [['alpha', {}], ['beta', { kvHeads: 32, ctx: 32768 }]] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ready-')); const file = path.join(dir, 'memory.json'); const lib = path.join(dir, 'lib'); fs.mkdirSync(lib);
  const free = (gb, total = 24) => fs.writeFileSync(file, JSON.stringify({ gpus: [{ name: 'Test card', totalMb: total * 1024, usedMb: (total - gb) * 1024 }], ram: { totalMb: 65536, freeMb: 49152 } }));
  free(6);
  for (const [name, o] of models) { const f = path.join(lib, o.at || `${name}-Q4_K_M.gguf`); fs.mkdirSync(path.dirname(f), { recursive: true }); shapedGguf(f, { ...o, name }); }
  const hub = await startHub({ engines: [engine], config: { roots: [lib], ...config }, env: { ROUNDHOUSE_MEMORY: file, ...env } });
  t.after(async () => { await hub.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const list = (await hub.api('library')).models; const model = n => list.find(m => new RegExp(n, 'i').test(m.name) || new RegExp(n, 'i').test(m.repo || ''));
  await waitFor(async () => (await hub.api('engines')).engines.every(e => e.found), 20000, 'the engine');
  const running = async n => (await hub.api('status')).instances.filter(i => i.model === model(n).id && i.status === 'ready').pop();
  // what the engine itself says it was started with
  const got = async n => { const i = await waitFor(() => running(n), 30000, `${n} to run`); const { argv } = await (await fetch(`http://127.0.0.1:${i.port}/debug/argv`)).json(); return argv.slice(argv.indexOf('--alias') + 2).join(' '); };
  const stop = async n => { const i = await running(n); if (i) { await hub.api(`instances/${i.id}/stop`, { method: 'POST' }); await waitFor(async () => !(await running(n)), 15000, 'it to stop'); } };
  // by its name, as an app does
  const byName = async n => { const r = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: model(n).name, max_tokens: 2, messages: [{ role: 'user', content: 'hi' }] }) }); assert.strictEqual(r.status, 200, await r.text()); };
  return { hub, model, got, stop, byName, free, running, config: () => JSON.parse(fs.readFileSync(path.join(hub.data, 'config.json'), 'utf8')) };
}
const chip = (W, id) => W.sheet() && W.sheet().querySelector(`.sp-chip[data-preset="${id}"]`);
const on = (W, id) => { const c = chip(W, id); return !!c && c.getAttribute('aria-checked') === 'true'; };
const pick = async (W, id) => { (await W.until(() => chip(W, id), `the preset ${id}`)).click(); await W.until(() => on(W, id), `${id} to be chosen`); };
const say = W => W.sheet().querySelector('.sp-say').textContent;
const field = (W, flag) => { const x = W.row(flag).querySelector('input, select'); return x.type === 'checkbox' ? x.checked : x.value; };
const MAX = '--ctx-size 131072 --n-gpu-layers 33 --cache-type-k f16 --cache-type-v f16 --flash-attn', MIN = '--ctx-size 2048 --parallel 1 --cache-type-k q4_0 --cache-type-v q4_0';
const sorted = s => s.split(/ (?=--)/).sort().join(' ');
const ctxOf = s => +/--ctx-size (\d+)/.exec(s)[1];

test('chosen in the start sheet: each preset, and the exact command', { timeout: 240000 }, async t => {
  const H = await setup(t); const W = await openWindow(H.hub); t.after(() => W.close());
  const open = async () => { W.get(`openRun(S.lib.models.find(m => m.id === ${JSON.stringify(H.model('alpha').id)}), 'homemade')`); await W.until(() => chip(W, 'best'), 'the presets'); };
  const start = async () => { W.sheet().querySelectorAll('button').find(b => /^Start/.test(b.textContent) && b.className.includes('primary')).click(); await W.until(() => { const b = W.doc.querySelectorAll('button').find(x => x.textContent === 'Start anyway'); if (b) b.click(); return !W.sheet(); }, 'the sheet to close'); };
  await open();
  const group = W.sheet().querySelector('.sp-row'); assert.strictEqual(group.getAttribute('role'), 'radiogroup');
  assert.deepStrictEqual(group.querySelectorAll('[role=radio]').map(x => x.textContent).slice(0, 4), ["Creator's recommendation", 'Maximum', 'Minimum', 'Best for this computer']);
  assert.ok(!H.config().launches || !Object.keys(H.config().launches).length, 'opening keeps nothing');
  // by keyboard: arrows move along the row
  const first = group.querySelectorAll('.sp-chip')[0]; first.focus(); first.fire('keydown', { key: 'ArrowRight' }); assert.strictEqual(W.doc.activeElement.getAttribute('data-preset'), 'maximum'); W.doc.activeElement.fire('keydown', { key: 'End' });
  assert.ok(W.doc.activeElement.classList.contains('sp-chip'));

  await pick(W, 'maximum');
  assert.strictEqual(String(field(W, '--ctx-size')), '131072'); assert.match(W.row('--ctx-size').querySelector('.src').textContent, /Maximum/);
  assert.match(say(W), /Needs about 1[67](\.\d)? GB; 6(\.0)? GB is free\. It will probably not start\./);
  assert.ok(!Object.keys(H.config().launches || {}).length, 'choosing keeps nothing');
  await start(); assert.strictEqual(sorted(await H.got('alpha')), sorted(MAX));
  assert.strictEqual(H.config().launches[`homemade::${H.model('alpha').id}`].preset, 'maximum'); await H.stop('alpha');

  await open(); await W.until(() => on(W, 'maximum'), 'the choice to be remembered');
  await pick(W, 'minimum'); await start(); assert.strictEqual(sorted(await H.got('alpha')), sorted(MIN)); await H.stop('alpha');

  await open(); await pick(W, 'recommended'); assert.match(say(W), /knows of no settings Homemade's makers recommend/); await start(); assert.strictEqual(await H.got('alpha'), ''); await H.stop('alpha');

  await open(); await pick(W, 'best'); assert.match(say(W), /whole model fits on the graphics card/); await start();
  const a = await H.got('alpha'); assert.match(a, /--n-gpu-layers 33/); assert.ok(ctxOf(a) > 8192 && ctxOf(a) < 131072, a); await H.stop('alpha');

  // set by hand over a preset: it says so, wins, and there is a way back
  await open(); await W.until(() => on(W, 'best'), 'best'); W.row('--parallel').querySelector('input').enter('3');
  await W.until(() => on(W, 'own'), 'Your own'); assert.match(say(W), /Best for this computer, with one setting changed by hand/); assert.match(W.row('--parallel').querySelector('.src').textContent, /Best for this computer says 1/);
  W.button('Back to Best for this computer').click(); await W.until(() => on(W, 'best'), 'best again'); assert.strictEqual(String(field(W, '--parallel')), '1');
  await pick(W, 'own'); assert.strictEqual(String(field(W, '--parallel')), '3', 'what was set by hand comes back'); await start();
  assert.match(await H.got('alpha'), /--parallel 3/); await H.stop('alpha');
  assert.deepStrictEqual(H.config().launches[`homemade::${H.model('alpha').id}`].values, { '--parallel': '3' });
  // less is free now: the same choice gives other numbers when an app asks for the model, and what was set by hand stays
  H.free(3); await H.byName('alpha'); const b = await H.got('alpha'); assert.ok(ctxOf(b) < ctxOf(a), `${b} against ${a}`); assert.match(b, /--parallel 3/);
  assert.deepStrictEqual(W.errors, []);
});

test('chosen in the model\'s Settings, with a saved preset in the same row, and Reset', { timeout: 240000 }, async t => {
  const H = await setup(t); const id = H.model('alpha').id;
  await H.hub.api('presets', { method: 'POST', body: { name: 'Mine', engine: 'homemade', values: { '--ctx-size': '5000' }, extra: '' } });
  const W = await openWindow(H.hub); t.after(() => W.close());
  const open = () => { W.get(`openAnswers(S.lib.models.find(m => m.id === ${JSON.stringify(id)}), 'homemade')`); return W.until(() => chip(W, 'best'), 'the presets'); };
  const save = async () => { W.sheet().querySelector('.save-bar .btn.primary').click(); await W.until(() => /Saved for/.test(W.doc.getElementById('toasts').textContent), 'saved'); W.get('closeSheet()'); W.doc.getElementById('toasts').replaceChildren(); };
  for (const [p, want] of [['maximum', MAX], ['minimum', MIN], ['recommended', '']]) { await open(); await pick(W, p); await save(); await H.byName('alpha'); assert.strictEqual(sorted(await H.got('alpha')), sorted(want), p); await H.stop('alpha'); }
  await open(); await pick(W, 'best'); await save();
  H.free(6); await H.byName('alpha'); const a = ctxOf(await H.got('alpha')); await H.stop('alpha');
  H.free(3); await H.byName('alpha'); const b = ctxOf(await H.got('alpha')); await H.stop('alpha'); assert.ok(b < a, `${b} < ${a}`);
  // the person's own saved preset
  await open(); const mine = W.sheet().querySelectorAll('.sp-chip').find(x => /^Mine/.test(x.textContent)); assert.ok(mine); mine.click();
  await W.until(() => String(field(W, '--ctx-size')) === '5000', 'the saved preset'); await save(); await H.byName('alpha'); assert.strictEqual(await H.got('alpha'), '--ctx-size 5000'); await H.stop('alpha');
  await open(); W.button('Reset').click(); await W.until(() => !field(W, '--ctx-size'), 'Reset'); await save(); await H.byName('alpha'); assert.strictEqual(await H.got('alpha'), '');
  assert.deepStrictEqual(W.errors, []);
});

test('chosen in the engine\'s Start settings: every model gets its own numbers, and hand-set values win', { timeout: 240000 }, async t => {
  const H = await setup(t); const W = await openWindow(H.hub, { view: 'engines' }); t.after(() => W.close());
  const open = () => { W.get("openStartup(engineById('homemade'))"); return W.until(() => chip(W, 'best'), 'the presets'); };
  const save = async () => { W.button('Save').click(); await W.until(() => !W.sheet(), 'the sheet to close'); };
  for (const [p, want] of [['minimum', MIN], ['maximum', MAX], ['recommended', '']]) { await open(); await pick(W, p); if (p === 'maximum') assert.match(say(W), /depend on the model/); await save(); await H.byName('alpha'); assert.strictEqual(sorted(await H.got('alpha')), sorted(want), p); await H.stop('alpha'); }
  await open(); await pick(W, 'best'); assert.match(say(W), /Worked out for each model when it starts/); assert.match(say(W), /Context length \(as much as fits/); await save();
  assert.strictEqual(H.config().defaults.homemade.preset, 'best');
  await H.byName('alpha'); const a = await H.got('alpha'); await H.stop('alpha'); await H.byName('beta'); const b = await H.got('beta'); await H.stop('beta');
  assert.ok(ctxOf(a) !== ctxOf(b), `two models, two answers: ${a} / ${b}`);
  assert.ok(!Object.keys(H.config().launches || {}).some(k => (H.config().launches[k] || {}).preset), 'the models keep following the engine');
  H.free(3); await H.byName('alpha'); const c = await H.got('alpha'); assert.ok(ctxOf(c) < ctxOf(a)); await H.stop('alpha');
  // a comparison with "saved settings" starts it the same way
  const cmp = (await H.hub.api('compare/runs', { method: 'POST', body: { pairs: [{ model: H.model('alpha').id, engine: 'homemade', settings: 'saved' }], prompt: 'custom', text: 'hi', maxTokens: 4 } })).run;
  const over = await waitFor(async () => { const r = (await H.hub.api(`compare/runs/${cmp.id}`)).run; return r.state !== 'running' && r; }, 60000, 'the comparison');
  assert.strictEqual(over.pairs[0].values['--ctx-size'], String(ctxOf(c)), JSON.stringify(over.pairs[0]).slice(0, 300)); await H.stop('alpha');
  // set by hand beside it
  await open(); W.row('--ctx-size').querySelector('input').enter('3000'); await save(); await H.byName('alpha'); assert.match(await H.got('alpha'), /--ctx-size 3000/); await H.stop('alpha');
  const x = await H.hub.api('engines/homemade/options?model=' + encodeURIComponent(H.model('beta').id)); assert.strictEqual(x.preset.id, 'best'); assert.strictEqual(x.start.values['--ctx-size'], '3000');
  assert.deepStrictEqual(W.errors, []);
});

test('for every model: each preset changes what the boxes show, with the number of each model here', { timeout: 120000 }, async t => {
  const H = await setup(t); const W = await openWindow(H.hub, { view: 'engines' }); t.after(() => W.close());
  const box = () => W.row('--ctx-size').querySelector('input'); const shows = () => box().value || box().getAttribute('placeholder') || box().placeholder; const src = () => W.row('--ctx-size').querySelector('.src').textContent;
  W.get("openStartup(engineById('homemade'))"); await W.until(() => chip(W, 'best'), 'the presets'); const first = shows();
  await pick(W, 'maximum'); assert.strictEqual(shows(), '32,768 to 131,072'); assert.match(src(), /alpha.* 131,072/); assert.match(src(), /beta.* 32,768/); assert.match(say(W), /shows below what your models get/);
  await pick(W, 'minimum'); assert.strictEqual(shows(), '2048');
  await pick(W, 'best'); const best = shows(); assert.ok(best !== first && !/default/i.test(best), best); assert.match(src(), /alpha.* [\d,]+/);
  await pick(W, 'recommended'); assert.strictEqual(shows(), first, 'its makers recommend nothing, so the engine\'s default shows again');
  // saved, and opened again: the numbers are there without choosing anew
  await pick(W, 'maximum'); W.button('Save').click(); await W.until(() => !W.sheet(), 'the sheet to close');
  W.get("openStartup(engineById('homemade'))"); await W.until(() => chip(W, 'maximum') && shows() === '32,768 to 131,072', 'the numbers of the saved choice');
  // a model's name opens that model's own settings, where the box holds its number
  [...W.row('--ctx-size').querySelectorAll('.each button')].find(b => /alpha/i.test(b.textContent)).click(); await W.until(() => W.sheet() && /alpha/i.test(W.sheet().textContent) && W.row('--ctx-size') && field(W, '--ctx-size') === '131072', 'the model\'s own settings');
  assert.deepStrictEqual(W.errors, []);
});

test('an engine that makes video too: Maximum fills its video settings, for every model at once and in the command', { timeout: 240000 }, async t => {
  const base = made(); const n = (flag, desc, d) => ({ flag, type: 'number', desc, default: d });
  const engine = made({ options: [...base.options, n('--video-width', 'Width of the video in pixels (64-1920). Default: 832', '832'), n('--video-height', 'Height of the video in pixels (64-1088). Default: 480', '480'), n('--video-frames', 'Frames of a video. Default: 33', '33'), n('--steps', 'Denoising steps (1-50). Default: 20', '20'), n('--max-tokens', 'Longest answer, in tokens.')],
    ranges: { '--max-tokens': { min: 1, max: { of: 'model.context' } } },
    presets: { recommended: { why: 'None in general.', checked: '2026-12-21', models: [{ match: 'wan2', values: { '--steps': 4 }, source: 'https://example.com/wan' }] } } });
  const H = await setup(t, { engine, models: [['alpha', {}], ['wan2.2-t2v', {}]] }); assert.strictEqual(H.model('wan2').category, 'media');
  const W = await openWindow(H.hub, { view: 'engines' }); t.after(() => W.close());
  const all = (await H.hub.api('engines/homemade/presets')).presets; const of = id => all.find(p => p.id === id);
  assert.strictEqual(of('maximum').values['--video-width'], '1920'); assert.deepStrictEqual(of('maximum').each['--max-tokens'].map(x => [x.name.slice(0, 5), x.value]), [['alpha', '65536']]);
  assert.deepStrictEqual(of('best').each['--steps'].map(x => [x.name.slice(0, 4), x.value]), [['wan2', '4']], 'a video model gets what its makers advise');
  W.get("openStartup(engineById('homemade'))"); await pick(W, 'maximum');
  assert.strictEqual(String(field(W, '--video-width')), '1920'); assert.strictEqual(String(field(W, '--steps')), '50'); assert.match(say(W), /Sets \d+ settings; the others keep Homemade's own values\./); assert.match(say(W), /no highest value that is right for every model for video frames/);
  await pick(W, 'minimum'); assert.strictEqual(String(field(W, '--steps')), '10'); assert.strictEqual(String(field(W, '--video-height')), '256');
  await pick(W, 'maximum'); W.button('Save').click(); await W.until(() => !W.sheet(), 'the sheet to close');
  await H.byName('alpha'); const a = await H.got('alpha'); await H.stop('alpha'); assert.ok(!/--video|--steps/.test(a), a); assert.match(a, /--max-tokens 65536/);
  const wan = H.model('wan2').id; const p = (await H.hub.api('engines/homemade/presets?model=' + encodeURIComponent(wan))).presets.find(x => x.id === 'maximum');
  await H.hub.api('launch', { method: 'POST', body: { engine: 'homemade', model: wan, values: p.fill.values, preset: { id: 'maximum', shown: p.values, level: 'engine' } } }); const v = await H.got('wan2'); assert.match(v, /--video-width 1920/); assert.match(v, /--video-height 1088/); assert.match(v, /--steps 50/);
  assert.deepStrictEqual(W.errors, []);
});

// (a value left out leaves the engine's own 0 in the box, section 42)
test('a preset value that cannot stand beside a setting of the person is left out: in the sheet, at a start, by name and at a restart', { timeout: 240000 }, async t => {
  const base = made(); const engine = made({ options: [...base.options, { flag: '--conversation-cache-mib', type: 'number', desc: 'RAM budget for parked conversations (default 0 = off)', default: '0' }, { flag: '--kv-disk', aliases: ['-kd'], type: 'text', desc: 'Keep the cache on disk.' }],
    presets: { maximum: { unless: { '--conversation-cache-mib': ['-kd'] } } } });
  const H = await setup(t, { engine }); const id = H.model('alpha').id; const W = await openWindow(H.hub); t.after(() => W.close()); const KEPT = /--conversation-cache-mib 32768/;
  const open = async () => { W.get(`openRun(S.lib.models.find(m => m.id === ${JSON.stringify(id)}), 'homemade')`); await W.until(() => chip(W, 'best'), 'the presets'); };
  const start = async () => { W.sheet().querySelectorAll('button').find(b => /^Start/.test(b.textContent) && b.className.includes('primary')).click(); await W.until(() => { const b = W.doc.querySelectorAll('button').find(x => x.textContent === 'Start anyway'); if (b) b.click(); return !W.sheet(); }, 'the sheet to close'); };
  const cache = () => String(field(W, '--conversation-cache-mib')); const disk = v => W.row('--kv-disk').querySelector('input').enter(v);
  await open(); await pick(W, 'maximum'); assert.strictEqual(cache(), '32768'); assert.match(say(W), /beside that/); assert.ok(!/Leaves out/.test(say(W)));
  disk('here'); await W.until(() => cache() === '0', 'the value to go'); assert.match(say(W), /Leaves out conversation cache mib: Homemade does not take it together with --kv-disk, which is set\./); assert.match(say(W), /with one setting changed by hand/);
  disk(''); await W.until(() => cache() === '32768', 'the value to come back'); assert.ok(on(W, 'maximum')); assert.ok(!/Leaves out/.test(say(W)));
  disk('here'); await W.until(() => cache() === '0', 'the value to go again'); await start();
  const a = await H.got('alpha'); assert.match(a, /--kv-disk here/); assert.ok(!/--conversation-cache/.test(a), a); assert.match(a, /--ctx-size 131072/); await H.stop('alpha');
  const kept = H.config().launches[`homemade::${id}`]; assert.deepStrictEqual(kept.values, { '--kv-disk': 'here' }); assert.ok(!kept.left, 'not as if the person emptied it');
  await H.byName('alpha'); assert.ok(!/--conversation-cache/.test(await H.got('alpha'))); await H.stop('alpha');
  await open(); await W.until(() => /Leaves out/.test(say(W)), 'the reason when opened again'); assert.strictEqual(cache(), '0'); W.get('closeSheet()');
  // the person's setting in the extra arguments, sent by something that still shows the value
  const p = (await H.hub.api('engines/homemade/presets?model=' + encodeURIComponent(id))).presets.find(x => x.id === 'maximum'); const preset = { id: 'maximum', shown: p.values, level: 'model' };
  await H.hub.api('launch', { method: 'POST', body: { engine: 'homemade', model: id, values: p.values, extra: '-kd there', preset } }); const b = await H.got('alpha'); assert.match(b, /-kd there/); assert.ok(!/--conversation-cache/.test(b), b); await H.stop('alpha');
  // set in the engine's startup settings, for every model; and gone again
  await H.hub.api('engines/homemade/defaults', { method: 'POST', body: { values: { ...p.values, '--kv-disk': 'all' }, extra: '', preset: { ...preset, level: 'engine' } } });
  await H.byName('beta'); const c = await H.got('beta'); assert.match(c, /--kv-disk all/); assert.ok(!/--conversation-cache/.test(c), c); await H.stop('beta');
  const o = await H.hub.api('engines/homemade/options'); assert.ok(!('--conversation-cache-mib' in o.preset.values));
  await H.hub.api('engines/homemade/defaults', { method: 'POST', body: { values: p.values, extra: '', preset: { ...preset, level: 'engine' } } });
  await H.byName('beta'); assert.match(await H.got('beta'), KEPT);
  // on a running model: with the choice sent, and without it
  for (const more of [{}, { preset }]) {
    const i = await H.running('beta'); await H.hub.api(`instances/${i.id}/live/restart`, { method: 'POST', body: { values: { '--kv-disk': 'now' }, ...more } });
    await waitFor(async () => { const x = await H.running('beta'); return x && x.id !== i.id; }, 30000, 'the restarted model'); const d = await H.got('beta'); assert.match(d, /--kv-disk now/); assert.ok(!/--conversation-cache/.test(d), d);
    await H.stop('beta'); await H.hub.api('launch', { method: 'POST', body: { engine: 'homemade', model: H.model('beta').id, values: p.values, extra: '', preset } }); assert.match(await H.got('beta'), KEPT);
  }
  assert.deepStrictEqual(W.errors, []);
});

test('chosen in Change settings on a running model: its own memory counts as free, and the restart uses it', { timeout: 240000 }, async t => {
  const H = await setup(t); const W = await openWindow(H.hub, { view: 'home' }); t.after(() => W.close()); const id = H.model('alpha').id;
  await H.hub.api('launch', { method: 'POST', body: { engine: 'homemade', model: id, values: { '--ctx-size': '16384' }, extra: '' } }); await H.got('alpha');
  let last = (await H.running('alpha')).id;
  const idle = (await H.hub.api(`engines/homemade/presets?model=${encodeURIComponent(id)}`)).presets.find(p => p.id === 'best'), own = (await H.hub.api(`engines/homemade/presets?model=${encodeURIComponent(id)}&running=${last}`)).presets.find(p => p.id === 'best');
  assert.ok(+own.values['--ctx-size'] > +idle.values['--ctx-size'], 'its own memory is counted as free');
  const change = async p => {
    W.get(`poll().then(() => S.status.instances.find(i => i.id === '${last}')).then(i => { document.querySelector('.sheet') && closeSheet(); HOOKS.runningCard.map(f => f(i)).find(b => b && b.textContent === 'Change settings').click(); })`);
    await pick(W, p); W.button(/^Restart with these settings/).click(); await W.until(() => !W.sheet(), 'the restart', 30000);
    await waitFor(async () => { const i = await H.running('alpha'); return i && i.id !== last; }, 30000, 'the restarted model'); last = (await H.running('alpha')).id; return H.got('alpha');
  };
  assert.strictEqual(sorted(await change('maximum')), sorted(MAX)); assert.strictEqual(sorted(await change('minimum')), sorted(MIN));
  assert.ok(ctxOf(await change('best')) > 8192); assert.strictEqual(await change('recommended'), '');
  await waitFor(() => (H.config().launches[`homemade::${id}`] || {}).preset === 'recommended', 10000, 'the choice to be kept');
  assert.deepStrictEqual(W.errors, []);
});

test('the makers\' advice, and the start command on the model\'s own page', { timeout: 120000 }, async t => {
  const seen = []; const page = http.createServer((q, s) => { seen.push(q.url); s.end('# Gamma\n```bash\nhomemade serve gamma --parallel 6 --api-key x --host 0.0.0.0\n```\n'); });
  await new Promise(r => page.listen(0, '127.0.0.1', r)); t.after(() => page.close());
  const presets = { cardNames: ['homemade serve'], recommended: { values: { '--flash-attn': true, '--parallel': 2 }, source: 'https://example.com/docs', checked: AT.slice(0, 10), models: [{ match: 'gamma', values: { '--ctx-size': 7000 }, source: 'https://example.com/gamma', say: 'For Gamma.' }] } };
  const at = 'models--org--gamma/snapshots/abc/gamma-Q4_K_M.gguf';
  const H = await setup(t, { engine: made({ presets }), env: { ROUNDHOUSE_HF_CARDS: `http://127.0.0.1:${page.address().port}` }, models: [['alpha', {}], ['gamma', { at }]] });
  const W = await openWindow(H.hub); t.after(() => W.close());
  W.get(`openRun(S.lib.models.find(m => /gamma/i.test(m.name)), 'homemade')`); await pick(W, 'recommended');
  assert.strictEqual(String(field(W, '--parallel')), '6'); assert.strictEqual(String(field(W, '--ctx-size')), '7000');
  const link = f => W.row(f).querySelector('.src a'); assert.strictEqual(link('--parallel').textContent, 'From the model\'s page');
  assert.strictEqual(link('--parallel').href || link('--parallel').getAttribute('href'), 'https://huggingface.co/org/gamma'); assert.strictEqual(link('--ctx-size').href || link('--ctx-size').getAttribute('href'), 'https://example.com/gamma');
  assert.deepStrictEqual(seen, ['/org/gamma/raw/main/README.md'], 'read once');
  await H.hub.api(`engines/homemade/presets?model=${encodeURIComponent(H.model('gamma').id)}`); assert.strictEqual(seen.length, 1);
  assert.deepStrictEqual((await H.hub.api(`engines/homemade/presets?model=${encodeURIComponent(H.model('alpha').id)}`)).presets[0].values, { '--flash-attn': true, '--parallel': '2' });
  assert.deepStrictEqual(W.errors, []);
});

test('an engine set up once per model: the presets count the context in its own settings file', { timeout: 120000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ready-setup-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); const base = FIX('fake-setup');
  const engine = { ...base, options: [{ flag: '--parallel', type: 'number', desc: 'Requests at once.' }], modelSetup: { ...base.modelSetup, settings: { items: [{ key: 'context', label: 'Context length', read: 'arg:--max-context', type: 'number', unit: 'tokens' }] } }, presets: { best: { values: {}, offload: 'auto', disk: true, reserve: 'none' } } };
  const { hub, model } = await setup(t, { engine, env: { SB_SETUP_DIR: dir }, models: [['alpha', { ctx: 1048576 }]] });
  const best = async () => (await hub.api(`engines/fake-setup/presets?model=${encodeURIComponent(model('alpha').id)}`)).presets.find(p => p.id === 'best').memory;
  assert.match((await best()).text, /chosen when this model is set up/);
  const file = path.join(dir, 'fake-alpha.json'); const write = n => fs.writeFileSync(file, JSON.stringify({ args: ['--model', model('alpha').file, '--max-context', String(n)] }));
  write(8192); const a = await best(); write(32768); fs.utimesSync(file, new Date(), new Date(Date.now() + 5000)); const b = await best();
  assert.ok(!/set up/.test(a.text), a.text); assert.ok(b.need > a.need && b.need < 60 * 1024 ** 3, `${a.need} ${b.need}`);
});

test('Best for this computer counts with a cache type set by hand: started by name, and from the sheet', { timeout: 120000 }, async t => {
  const H = await setup(t, { models: [['alpha', {}]] }); const id = H.model('alpha').id; const conf = H.config; const kv = { '--cache-type-k': 'q4_0', '--cache-type-v': 'q4_0' };
  const start = async (values, shown) => { await H.hub.api('launch', { method: 'POST', body: { engine: 'homemade', model: id, values: { ...shown, ...values }, extra: '', preset: { id: 'best', shown, level: 'model' } } }); const a = await H.got('alpha'); await H.stop('alpha'); return a; };
  const shown = (await H.hub.api(`engines/homemade/presets?model=${id}`)).presets.find(p => p.id === 'best').values;
  const plain = await start({}, shown); const mine = await start(kv, shown);
  assert.match(mine, /--cache-type-k q4_0 --cache-type-v q4_0/); assert.ok(ctxOf(mine) > ctxOf(plain) * 1.5, `${ctxOf(mine)} against ${ctxOf(plain)}`);
  const kept = conf().launches[`homemade::${id}`]; assert.strictEqual(kept.preset, 'best'); assert.strictEqual(kept.values['--cache-type-k'], 'q4_0'); assert.ok(!('--ctx-size' in kept.values), 'the context stays the preset\'s');
  await H.byName('alpha'); const again = await H.got('alpha'); assert.strictEqual(ctxOf(again), ctxOf(mine)); assert.match(again, /--cache-type-k q4_0/);
});
