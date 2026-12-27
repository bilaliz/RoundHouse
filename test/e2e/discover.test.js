'use strict';
// Discover, in the window: an engine that is chosen stays chosen, whatever else is changed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { startHub, waitFor } = require('../harness');
const { openWindow } = require('../window');
const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake.json'), 'utf8'));

test('the engine chosen on the left is kept when the site, the format, the order or the words change', { timeout: 60000 }, async t => {
  const hub = await startHub({ engines: ['fake', { ...base, id: 'stoneworks', name: 'Stoneworks', formats: ['stone'], catalog: { community: { filter: ['stone'] } } }] }); t.after(() => hub.stop());
  await waitFor(async () => (await hub.api('engines')).engines.every(e => e.found), 30000, 'the engines');
  const W = await openWindow(hub, { view: 'models' }); t.after(() => W.close()); const main = W.doc.getElementById('main');
  // the sites, played by the window: each has a chat model for anyone, and one for Stoneworks that only its own search gives
  W.get(`window.ASKED = []; { const real = window.fetch; window.fetch = (u, o) => { if (!/hub\\/discover/.test(String(u))) return real(u, o); const q = new URL(String(u), location.href).searchParams; ASKED.push(Object.fromEntries(q));
    const one = (repo, formats, marks) => ({ source: q.get('source'), repo, downloads: 1, likes: 1, tags: [], marks, formats, task: 'text-generation', page: '' });
    const results = q.get('format') === 'onnx' ? [] : q.get('engine') === 'stoneworks' ? [one(q.get('source') + '/Granite-Stone', ['safetensors'], ['stone'])] : [one(q.get('source') + '/Plain-GGUF', ['gguf'], ['gguf'])];
    return Promise.resolve(new Response(JSON.stringify({ results, next: null, signedIn: true }), { headers: { 'Content-Type': 'application/json' } })); }; }`);
  W.get("localStorage.setItem('sb.modelsTab', 'discover'); S.modelsTab = 'discover'; go('models')");
  const names = () => main.querySelectorAll('.dsc-list .hub-row .hub-name').map(n => n.textContent.replace(/(SAFETENSORS|GGUF)$/, '')); const shows = want => W.until(() => names().length === 1 && names()[0].startsWith(want), want);
  const eng = name => main.querySelectorAll('.dsc-eng').find(b => b.querySelector('.t').textContent === name), on = () => main.querySelectorAll('.dsc-eng').filter(b => b.classList.contains('on')).map(b => b.querySelector('.t').textContent).join();
  const set = (label, v) => { const s = main.querySelectorAll('select').find(x => x.getAttribute('aria-label') === label); s.value = v; s.fire('change'); }; const last = () => W.get('ASKED[ASKED.length - 1]');
  await shows('huggingface/Plain'); assert.strictEqual(on(), 'Every engine'); assert.strictEqual(eng('Stoneworks').querySelector('.n').textContent, '', 'no "0" for one the site was not asked about');

  eng('Stoneworks').click(); await shows('huggingface/Granite'); assert.match(main.querySelector('.dsc-only').textContent, /Only models for Stoneworks/);
  set('Site', 'modelscope'); await shows('modelscope/Granite'); assert.deepStrictEqual([on(), last().engine, last().source], ['Stoneworks', 'stoneworks', 'modelscope']);
  set('Order', 'likes'); await W.until(() => last().sort === 'likes', 'the order'); await shows('modelscope/Granite'); assert.strictEqual(on(), 'Stoneworks');
  set('Format', 'onnx'); await W.until(() => /No models for Stoneworks here/.test(main.textContent), 'it to say there are none'); assert.strictEqual(on(), 'Stoneworks', 'and not to show other models instead');
  set('Format', ''); await shows('modelscope/Granite');
  // a kind it does not run
  main.querySelectorAll('.dsc-kinds button').find(b => b.textContent === 'Makes pictures').click(); await W.until(() => /Stoneworks does not run this kind of model/.test(main.textContent), 'it to say so'); assert.strictEqual(on(), 'Stoneworks');
  main.querySelectorAll('.dsc-kinds button').find(b => b.textContent === 'Chat & text').click(); await shows('modelscope/Granite');
  W.button('Show every engine', main).click(); await shows('modelscope/Plain'); assert.strictEqual(main.querySelector('.dsc-only'), null);

  // typing its name chooses it too, and emptying the box ends that
  const type = v => { const i = main.querySelector('.dsc-rail-q input'); i.value = v; i.fire('input'); }; type('stonew'); await shows('modelscope/Granite'); assert.strictEqual(on(), 'Stoneworks');
  set('Site', 'huggingface'); await shows('huggingface/Granite'); assert.strictEqual(main.querySelector('.dsc-rail-q input').value, 'stonew'); type(''); await shows('huggingface/Plain');
  assert.deepStrictEqual(W.errors, []);
});
