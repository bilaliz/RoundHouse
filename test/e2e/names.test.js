'use strict';
// Every part of a model's name has an explanation in the window, from the dictionary or from the model's page.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http'), fs = require('fs'), path = require('path');
const { startHub } = require('../harness');
const { openWindow } = require('../window');

test('words the dictionary does not know are explained from the page, which is read when it is needed', { timeout: 60000 }, async t => {
  const asked = []; const site = http.createServer((q, r) => { asked.push(q.url); if (/Gone/.test(q.url)) { r.statusCode = 404; return r.end(); } r.end(/Quill/.test(q.url) ? '---\nbase_model: first-lab/Zorblat-2-8B\n---\nQuill is a version of the model for stories and letters.' : 'Zorblat 2 is an open language model for chat, made by First Lab.'); });
  await new Promise(r => site.listen(0, '127.0.0.1', r)); t.after(() => site.close());
  const hub = await startHub({ env: { ROUNDHOUSE_HF_CARDS: `http://127.0.0.1:${site.address().port}` } }); t.after(() => hub.stop());
  const W = await openWindow(hub, { view: 'models' }); t.after(() => W.close()); await W.until(() => W.get('SBGlossary.ready()'), 'the dictionary');

  W.get(`window.R = { source: 'huggingface', repo: 'tuner/Zorblat-2-8B-Quill-GGUF', base: 'first-lab/Zorblat-2-8B' }; window.E = SBGlossary.name('Zorblat-2-8B-Quill-GGUF', { repo: false, of: R });`);
  assert.deepStrictEqual([...W.get("E.querySelectorAll('.gl-term')")].map(x => x.textContent), ['Zorblat-2', '8B', 'Quill', 'GGUF']); assert.strictEqual(asked.length, 0, 'nothing is read for a name nobody points at');
  W.get('SBGlossary.prepare([R])'); await W.until(() => fs.existsSync(path.join(hub.data, 'names', 'words.json')), 'the pages to be read'); assert.ok(asked.length <= 2, asked.join(' '));
  const word = (w, more = '&source=huggingface&repo=tuner/Zorblat-2-8B-Quill-GGUF') => hub.api(`names?word=${w}${more}`);
  assert.deepStrictEqual([(await word('Zorblat-2')).role, (await word('Zorblat-2')).quote], ['original', 'Zorblat 2 is an open language model for chat, made by First Lab.']); assert.match((await word('Quill')).quote, /^Quill is a version/);
  // a file that does not say where it came from: what was learned, and nothing is sent anywhere
  const n = asked.length; assert.match((await word('Zorblat', '')).quote || (await word('Zorblat-2', '')).quote, /made by First Lab/); assert.strictEqual((await word('My-Secret', '')).role, 'unknown'); assert.strictEqual(asked.length, n);
  assert.strictEqual((await word('Gone', '&repo=x/Gone-1')).quote, null); await assert.rejects(word('x', '&repo=../../etc'), e => e.status === 400);
  // the library's own names: nothing but the marks between words is left without an explanation
  W.get("go('models')"); const seen = await W.until(() => { const l = W.doc.querySelectorAll('.gl-name'); return l.length && l; }, 'the library');
  for (const n of seen) assert.deepStrictEqual([...n.childNodes].filter(c => !c.tagName && /[\p{L}\d]/u.test(c.textContent)).map(c => c.textContent), [], n.textContent);
  assert.deepStrictEqual(W.errors, []);
});
