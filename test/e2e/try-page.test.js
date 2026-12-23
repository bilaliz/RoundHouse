'use strict';
// The Try page offers a tab's form only with a running model that can do it. With none, every tab says so once and gives
// what to start or install, right there: no recorder, no form, no model that can only fail.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, waitFor } = require('../harness');
const { openWindow } = require('../window');

const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake.json'), 'utf8'));
const KINDS = { embeddings: 'feature-extraction', speech: 'automatic-speech-recognition', images: 'text-to-image', videos: 'text-to-video', speak: 'text-to-speech', music: 'text-to-music', documents: 'document-to-text' };
const able = Object.entries(KINDS).map(([tab, task]) => ({ ...base, id: `does-${tab}`, name: `Does ${tab}`, tasks: [task], envPass: ['FAKE_HEARS'] }));
const absent = Object.entries(KINDS).map(([tab, task]) => ({ id: `gets-${tab}`, name: `Gets ${tab}`, tagline: 'Can be installed', formats: ['gguf'], tasks: [task], executable: { candidates: ['no-such-program-anywhere'] },
  command: ['{exe}', '--model', '{model}', '--port', '{port}'], ready: { path: '/health' },
  install: { url: 'https://example.com', summary: 'Runs its own script.', needs: 'any', auto: { steps: [{ run: ['{node}', '-v'], say: 'Try it' }], size: '1 MB' } } }));
const wav = Buffer.alloc(3244); wav.write('RIFF', 0, 'latin1'); wav.write('WAVE', 8, 'latin1');

const open = async (t, engines) => {
  const hub = await startHub({ engines, env: { FAKE_HEARS: 'hello there' } }); t.after(() => hub.stop());
  await waitFor(async () => (await hub.api('engines')).engines.filter(e => !/^gets-/.test(e.id)).every(e => e.found), 30000, 'the engines');
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const run = async engine => { const { instance } = await hub.api('launch', { method: 'POST', body: { engine, model: model.id } }); await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === instance.id && i.status === 'ready'), 30000, `${engine} to run`); return instance; };
  return { hub, model, run };
};
const show = (W, tab) => { W.get(`S.media.tab = '${tab}'; go('try')`); return W.doc.getElementById('main'); };

test('only a chat model runs: no tab offers it or a form; each gives a model to start on an engine that can', { timeout: 180000 }, async t => {
  const { hub, model, run } = await open(t, ['fake', ...able]); const chat = await run('fake');
  const W = await openWindow(hub, { view: 'try' }); t.after(() => W.close());
  await W.until(() => W.get("S.status.instances.some(i => i.status === 'ready')"), 'the chat model');
  for (const tab of Object.keys(KINDS)) {
    const main = show(W, tab); const said = main.textContent;
    assert.ok(main.querySelector('.try-start') && !main.querySelector('.try-form') && !main.querySelector('select'), `${tab}: no form`);
    assert.match(said, /The running model cannot /, tab); assert.ok(said.includes(`Running now: ${model.name}`), `${tab}: ${said}`); assert.doesNotMatch(said, /You can still try|Record/, tab);
    if (tab === 'embeddings') continue;                   // its models are the library's embedding models, and there is none
    assert.ok(said.includes(`On Does ${tab}`), `${tab}: ${said}`); assert.ok(W.button(`Start ${model.name}`, main), tab);
  }
  // Start opens the start sheet on that engine
  const main = show(W, 'speech'); W.button(`Start ${model.name}`, main).click();
  await W.until(() => W.sheet() && /Does speech/.test(W.text()), 'the start sheet');
  assert.strictEqual(W.sheet().querySelector('.engine-opt.on').getAttribute('data-id'), 'does-speech');
  // the hub refuses too, in plain words, instead of handing audio to a chat engine
  await assert.rejects(hub.api('media/transcribe', { method: 'POST', body: { instance: chat.id, audio: wav.toString('base64') } }), /cannot turn speech into text\. Start a speech-to-text model/);
  assert.deepStrictEqual(W.errors, []);
});

test('a model that can do it runs beside a chat model: only it is offered, and it does the work', { timeout: 180000 }, async t => {
  const { hub, run } = await open(t, ['fake', ...able]); const speech = await run('does-speech'); await run('fake');
  const W = await openWindow(hub, { view: 'try' }); t.after(() => W.close());
  await W.until(() => W.get("S.status.instances.filter(i => i.status === 'ready').length") === 2, 'both models');
  const main = show(W, 'speech'); const options = main.querySelector('select').querySelectorAll('option');
  assert.deepStrictEqual(options.map(o => o.value), [speech.id]); assert.ok(W.button('Record', main)); assert.ok(!main.querySelector('.try-start'));
  assert.match(show(W, 'images').textContent, /None of the running models can make images/);
  assert.strictEqual((await hub.api('media/transcribe', { method: 'POST', body: { instance: speech.id, audio: wav.toString('base64') } })).text, 'hello there');
  assert.deepStrictEqual(W.errors, []);
});

test('no engine here can do it: the page installs one, and never sends a person away to look for it', { timeout: 180000 }, async t => {
  const { hub, run } = await open(t, ['fake', ...absent]); await run('fake');
  const W = await openWindow(hub, { view: 'try' }); t.after(() => W.close());
  await W.until(() => W.get("S.status.instances.some(i => i.status === 'ready')"), 'the chat model');
  for (const tab of Object.keys(KINDS)) {
    const main = await W.until(() => { const m = show(W, tab); return W.button('Install', m) && m; }, `${tab}: Install`);
    assert.ok(main.textContent.includes(`Gets ${tab}`), tab); assert.ok(!main.querySelector('.try-form'), tab);
  }
  assert.deepStrictEqual(W.errors, []);
});

test('the tabs stand in order, and Speech holds both kinds: it opens on the one a running model can do, then on the one used last', { timeout: 120000 }, async t => {
  const { hub, run } = await open(t, ['fake', ...able]); const speak = await run('does-speak');
  const W = await openWindow(hub, { view: 'try' }); t.after(() => W.close());
  await W.until(() => W.get("S.status.instances.some(i => i.status === 'ready')"), 'the model');
  const main = W.doc.getElementById('main'); W.get("go('try')");
  const rows = () => main.querySelector('.try-bar').querySelectorAll('.seg').map(s => s.querySelectorAll('button').map(b => (b.getAttribute('aria-selected') === 'true' ? '*' : '') + b.textContent));
  const tabs = on => ['Images', 'Videos', 'Speech', 'Music', 'Documents', 'Embeddings'].map(x => (x === on ? '*' : '') + x);
  assert.deepStrictEqual(rows(), [tabs('Images')], 'Images first, and one row');
  W.button('Speech', main).click();
  assert.deepStrictEqual(rows(), [tabs('Speech'), ['Speech to text', '*Text to speech']], 'the running model reads aloud');
  assert.deepStrictEqual(main.querySelector('select').querySelectorAll('option').map(o => o.value), [speak.id]);
  W.button('Speech to text', main).click();
  assert.deepStrictEqual(rows(), [tabs('Speech'), ['*Speech to text', 'Text to speech']]); assert.match(main.textContent, /cannot turn speech into text/);
  W.button('Music', main).click(); assert.deepStrictEqual(rows(), [tabs('Music')]);
  W.button('Speech', main).click(); assert.deepStrictEqual(rows()[1], ['*Speech to text', 'Text to speech'], 'the one used last');
  // Try on the running model's card opens its own kind
  W.get("go('running')"); W.button('Try', main).click();
  assert.deepStrictEqual(rows(), [tabs('Speech'), ['Speech to text', '*Text to speech']]);
  assert.deepStrictEqual(W.errors, []);
});

test('an answer that only says the engine was lost is put in plain words, its own words after them', { timeout: 120000 }, async t => {
  const { hub, run } = await open(t, ['fake', ...able]); await run('does-images');
  const W = await openWindow(hub, { view: 'try' }); t.after(() => W.close());
  await W.until(() => W.get("S.status.instances.some(i => i.status === 'ready')"), 'the model');
  const main = show(W, 'images'); W.w.fetch = async () => ({ ok: false, status: 500, text: async () => "'utf-8' codec can't decode byte 0xa4 in position 382: invalid start byte" });
  main.querySelector('textarea').enter('a lighthouse'); W.button('Generate', main).click();
  const box = await W.until(() => main.querySelector('.try-err'), 'the reason');
  assert.match(box.textContent, /on Does images did not understand the request, so it probably cannot make images\. Try another model\./); assert.match(box.querySelector('small').textContent, /^Does images said: 'utf-8' codec/);
});
