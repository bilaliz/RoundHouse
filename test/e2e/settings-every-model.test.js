'use strict';
// Every kind of model in the library (chat, embedding, speech, picture, projector, and the ones a service holds) reaches
// its full settings the same way from its Models row, its last runs, its own page, its Settings and Home (spec section
// 26); where nothing can be set, it says exactly why. Checked through the window's own script.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { spawn } = require('child_process');
const { startHub, waitFor, freePort, tinyGguf } = require('../harness');
const { openWindow } = require('../window');

const listening = child => new Promise((resolve, reject) => { child.stdout.on('data', d => { if (/listening/.test(String(d))) resolve(); }); child.once('exit', c => reject(new Error(`a stand-in service ended (${c})`))); });

test('every kind of model reaches every setting from every place it is shown', { timeout: 240000 }, async t => {
  const comfyPort = await freePort();
  const comfy = spawn(process.execPath, [path.join(__dirname, '..', 'fake-comfyui.js'), '--port', String(comfyPort), '--gguf'], { stdio: ['ignore', 'pipe', 'pipe'] }); t.after(() => comfy.kill());
  await listening(comfy); const svcPort = await freePort();       // asked for once the first one is taken, so they differ
  const svc = spawn(process.execPath, [path.join(__dirname, '..', 'fake-service.js'), '--port', String(svcPort), '--preloaded', 'held:latest'], { stdio: ['ignore', 'pipe', 'pipe'] }); t.after(() => svc.kill());
  await listening(svc);
  const speech = { ...JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake-a.json'), 'utf8')), id: 'fake-speech', name: 'Fake speech engine (tests)', formats: ['bin'] };
  const hub = await startHub({ engines: ['fake-a', speech, 'fake-svc', 'comfyui'], config: { engines: { 'fake-svc': { address: `http://127.0.0.1:${svcPort}` }, comfyui: { address: `http://127.0.0.1:${comfyPort}` } } } }); t.after(() => hub.stop());
  const file = n => path.join(hub.dir, 'models', n);
  tinyGguf(file('nomic-embed-text-v1.5-Q8_0.gguf'), 'nomic embed text', 'nomic-bert'); fs.writeFileSync(file('ggml-small-q8_0.bin'), Buffer.alloc(4096, 1));   // whisper.cpp's own format
  tinyGguf(file('mmproj-tiny-f16.gguf'), 'mmproj tiny', 'clip'); tinyGguf(file('flux1-dev-Q4_K.gguf'), 'flux dev', 'flux');
  const lib = await waitFor(async () => { const l = await hub.api('library/rescan', { method: 'POST', body: {} }); return l.models.some(m => m.format === 'comfyui') && l.models.some(m => m.services && m.services['fake-svc']) && l; }, 30000, 'the services\' models');
  await waitFor(async () => (await hub.api('engines')).engines.every(e => e.found), 20000, 'the engines');
  const kinds = new Set(lib.models.map(m => m.category)); for (const k of ['chat', 'embedding', 'speech', 'media', 'projector']) assert.ok(kinds.has(k), `${k} is among ${[...kinds]}`);

  const W = await openWindow(hub, { view: 'models' }); t.after(() => W.close());
  const total = async (engine, model) => (await hub.api(`engines/${engine}/options?model=${encodeURIComponent(model)}`)).options;
  // what a sheet shows once it is open: every setting of its engine, or a reason in words
  const complete = async (from, m, engine) => {
    await W.until(() => W.sheet() && (W.sheet().querySelector('.settings-panel') || W.sheet().querySelector('.settings-why') || W.sheet().querySelector('.sheet-body .notice.warn')), `${from} of ${m.name}`);
    const panel = W.sheet().querySelector('.settings-panel');
    if (!panel) { assert.ok(W.sheet().querySelector('.sheet-body .notice').textContent.length > 25, `${from} of ${m.name} says why`); return 'why'; }
    for (const b of panel.querySelectorAll('.group-head')) if (!b.classList.contains('open')) b.click();
    const options = await total(engine, m.id);
    const shown = new Set(panel.querySelectorAll('[data-flag]').map(x => x.getAttribute('data-flag')));
    const reported = !!W.sheet().querySelector('.how-loads') && /as .* reports|Chosen where it was loaded/.test(panel.textContent);     // loaded there by another app
    if (!reported) assert.deepStrictEqual(options.filter(o => !shown.has(o.flag)).map(o => o.flag), [], `${from} of ${m.name} on ${engine}`);
    if (!options.length) assert.ok(panel.querySelector('.settings-why').textContent.length > 25, `${from} of ${m.name} says why there are none`);
    return options.length ? 'settings' : 'why';
  };
  const found = {};
  for (const m of lib.models) {
    const pick = W.get(`(pickEngine(S.lib.models.find(x => x.id === ${JSON.stringify(m.id)})) || {engine:{}}).engine.id`);
    // its row on the Models page
    W.get("S.filter = 'all'; go('models')");
    const beside = W.button(`Start ${m.name} with settings`); assert.ok(beside, `the Models row of ${m.name}`);
    beside.click(); found[m.name] = [m.category, pick || '-', await complete('the start sheet', m, pick)]; W.get('closeSheet()');
    // its last runs, opened in place
    W.get(`SBHistory.toggleModel(S.lib.models.find(x => x.id === ${JSON.stringify(m.id)}))`);
    await W.until(() => W.button('Start settings') && W.button('Settings'), `the last runs of ${m.name}`);
    // its Settings
    W.button('Settings').click(); await complete('Settings', m, pick); W.get('closeSheet()');
    // its own page
    W.get(`SBPerf.open(${JSON.stringify(m.id)})`);
    await W.until(() => W.get('S.view') === 'model' && W.button('Start settings') && W.button('Settings'), `the page of ${m.name}`);
    // Home lists the models it can run
    W.get("go('home')"); const showAll = W.button(/^Show all/); if (showAll) showAll.click();
    const run = W.doc.querySelectorAll('.home-row').find(r => r.querySelector('.c-model .t') && r.querySelector('.c-model .t').textContent === m.name);
    if (run) assert.ok(W.button(`Start ${m.name} with settings`, run), `Home, ${m.name}`);
    else assert.ok(!pick || /^(projector|media)$/.test(m.category), `${m.name} is not on Home`);
    W.get("go('models')");
  }
  const kind = c => Object.values(found).filter(([k]) => k === c).map(([, , x]) => x);
  for (const k of ['chat', 'embedding', 'speech']) assert.ok(kind(k).includes('settings'), `${k}: ${JSON.stringify(found)}`);
  assert.deepStrictEqual(W.errors.map(e => e.message), []);
});

test('Home names the engine a running model is on, not the one Run would pick', { timeout: 90000 }, async t => {
  const hub = await startHub({ engines: ['fake-a', 'fake-b'] }); t.after(() => hub.stop());
  const { models: [m] } = await hub.api('library');
  await waitFor(async () => (await hub.api('engines')).engines.every(e => e.found), 20000, 'the engines');
  const W = await openWindow(hub, { view: 'home' }); t.after(() => W.close());
  const cell = () => { const x = W.doc.querySelector('.home-row .c-model .t'); return x && x.closest('.home-row').querySelector('.c-engine'); };
  const pick = await W.until(() => cell() && W.get('(pickEngine(S.lib.models[0]) || {engine:{}}).engine.id'), 'the row');
  const name = id => W.get(`engineById(${JSON.stringify(id)}).name`), other = pick === 'fake-a' ? 'fake-b' : 'fake-a';
  assert.strictEqual(cell().textContent, name(pick));
  await hub.api('launch', { method: 'POST', body: { engine: other, model: m.id } });
  await waitFor(async () => (await hub.api('status')).instances.some(i => i.status === 'ready'), 20000, 'the model');
  await W.until(() => W.get('live().length') && cell() && cell().textContent === name(other), 'the row to name the engine it runs on');
  assert.strictEqual(cell().getAttribute('title'), 'Running on it now');
  assert.deepStrictEqual(W.errors.map(e => e.message), []);
});
