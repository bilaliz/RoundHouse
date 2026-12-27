'use strict';
// Words in model names the dictionary does not know, read from the pages of the model and of the one it was made from.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const names = require('../../lib/names');
const glossary = require('../../lib/glossary');

const PAGES = {
  'first-lab/Zorblat-Vex-2-8B': '---\nlicense: mit\n---\n# Zorblat Vex 2\n\n![logo](x.png)\n\n[Site](https://a.example) | [Chat](https://b.example) | [Paper](https://c.example)\n\n> [!TIP]\n> Zorblat Vex is a thing to follow us for.\n\nJoin our Discord, Zorblat Vex is a community!\n\n**Zorblat Vex 2** is an open [language model](https://a.example/m) for chat, made by First Lab. It reads long documents.\n\n| a | b |\n|---|---|\n| Zorblat Vex is a | table |\n',
  'tuner/Zorblat-Vex-2-8B-Quill': '---\nbase_model:\n- first-lab/Zorblat-Vex-2-8B\nbase_model_relation: finetune\n---\n## About\n\nThis is a version of the model for stories.\n\n- **Quill** = trained further on short stories and letters.\n',
  'packer/Zorblat-Vex-2-8B-Quill-GGUF': '---\nbase_model: "tuner/Zorblat-Vex-2-8B-Quill"\n---\nGGUF files of the model, made with llama.cpp for the home computer.\n',
  'loop/A-1': '---\nbase_model: loop/B-1\n---\nx', 'loop/B-1': '---\nbase_model: loop/A-1\n---\nx',
};
function make(t, more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-names-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const S = { asked: [], down: false, now: Date.parse('2026-06-01'), pages: { ...PAGES, ...more }, dir };
  S.make = () => names({ dir, clock: () => S.now, card: async repo => { S.asked.push(repo); if (S.down) throw new Error('offline'); return S.pages[repo] ?? null; } }); S.N = S.make(); return S;
}

test('a word is explained by the page of the model whose name it comes from', async t => {
  const { N, asked } = make(t); const ask = word => N.explain({ repo: 'packer/Zorblat-Vex-2-8B-Quill-GGUF', word });
  const first = await ask('Zorblat-Vex'); assert.deepStrictEqual([first.role, first.from.repo, first.about], ['original', 'first-lab/Zorblat-Vex-2-8B', false]);
  assert.match(first.quote, /^Zorblat Vex 2 is an open language model for chat, made by First Lab\./, 'not the notice, the invitation or the table');
  const quill = await ask('Quill'); assert.deepStrictEqual([quill.role, quill.from.repo, quill.quote], ['original', 'tuner/Zorblat-Vex-2-8B-Quill', 'Quill = trained further on short stories and letters.']);
  assert.strictEqual(asked.length, 3, 'each page is read once');
  const own = await N.explain({ repo: 'tuner/Zorblat-Vex-2-8B-Quill', word: 'Quill' }); assert.deepStrictEqual([own.role, own.made], ['own', 'first-lab/Zorblat-Vex-2-8B']);
  const none = await N.explain({ repo: 'packer/Zorblat-Vex-2-8B-Quill-GGUF', word: 'Wumpus' }); assert.deepStrictEqual([none.role, none.about], ['own', true]); assert.match(none.quote, /^GGUF files of the model/);
  assert.strictEqual((await N.explain({ repo: 'loop/A-1', word: 'A' })).quote, null, 'two that name each other end');
});

test('pages are kept, read again when the model changed, and used as they were while the site is away', async t => {
  const S = make(t), repo = 'first-lab/Zorblat-Vex-2-8B', ask = (N, more = {}) => N.explain({ repo, word: 'Zorblat-Vex', ...more }); await ask(S.N);
  await ask(S.make()); assert.strictEqual(S.asked.length, 1, 'kept in the data folder');
  S.now += 3600000; await ask(S.N, { updated: new Date(S.now).toISOString() }); assert.strictEqual(S.asked.length, 1, 'not more than twice a day');
  S.now += 86400000; S.pages[repo] = 'Zorblat Vex is a model that was described anew for this test.'; assert.match((await ask(S.N, { updated: new Date(S.now).toISOString() })).quote, /described anew/);
  S.now += 8 * 86400000; S.down = true; assert.match((await ask(S.N)).quote, /described anew/); assert.strictEqual(S.asked.length, 3);
  await assert.rejects(S.N.explain({ repo: 'never/Read-1', word: 'Read' }), /offline/); assert.strictEqual((await S.N.explain({ repo: 'never/Read-1', word: 'Read', base: repo })).lost, true);
});

test('the name of a first model is known afterwards for files that do not say where they came from', async t => {
  const S = make(t); assert.strictEqual(S.N.learned('Zorblat-Vex'), null); await S.N.explain({ repo: 'packer/Zorblat-Vex-2-8B-Quill-GGUF', word: 'Zorblat-Vex' }); await S.N.explain({ repo: 'tuner/Zorblat-Vex-2-8B-Quill', word: 'Quill' });
  const x = S.make().learned('zorblat_vex-Something'); assert.deepStrictEqual([x.word, x.from.repo], ['zorblat_vex', 'first-lab/Zorblat-Vex-2-8B']); assert.strictEqual(S.N.learned('Quill'), null, 'one maker\'s addition is not a family');
});

test('a page is only ever short plain text, whatever it holds', async t => {
  const { N } = make(t, { 'bad/Grue-1': '<script>alert(1)</script>Grue is a <img src=x onerror=y> model <!-- hidden --> with a \u202eturned\u200b part, see https://evil.example/x and [this](javascript:z) for the rest of it. \n\nGrue is the ' + 'very '.repeat(3000) + 'long one.', 'bad/Empty-1': '', 'bad/Zeichen-1': '# Zeichen\n\nZeichen ist ein Modell für die deutsche Sprache und wurde lange trainiert.' });
  const q = (await N.explain({ repo: 'bad/Grue-1', word: 'Grue' })).quote; assert.ok(q.length <= 400); assert.doesNotMatch(q, /[<>\u202e\u200b]|https?:|evil|javascript|hidden|alert/); assert.match(q, /^Grue is a/);
  assert.deepStrictEqual([(await N.explain({ repo: 'bad/Empty-1', word: 'Empty' })).quote, (await N.explain({ repo: 'bad/Zeichen-1', word: 'Zeichen' })).quote, (await N.explain({ repo: 'bad/Missing-1', word: 'Missing' })).quote], [null, null, null]);
  for (const repo of ['../x', 'a/..', 'a/b/c', 'a', '', 'a/b?c', null]) await assert.rejects(N.explain({ repo, word: 'x' }), /not a model address/, String(repo));
  await assert.rejects(N.explain({ repo: 'a/b', source: 'elsewhere', word: 'x' }), /not a model address/); await assert.rejects(N.explain({ repo: 'a/b', word: '--' }), /No word/);
  // a page made to be slow is read as fast as any other
  for (const x of ['a ', '[', '![', '[a](', '[[a]', '<', '<div ', '<!--', '<details>', '`', '*a', '$a', 'A. ', '| a ', '\n']) { const at = performance.now(); names.sentenceFor('Zed', names.parse(x.repeat(200000 / x.length), 'a/Zed-1'), 'Zed-1'); assert.ok(performance.now() - at < 1500, `${x}: ${Math.round(performance.now() - at)} ms`); }
});

test('no part of a name is left over: words the dictionary does not know stand together, apart from what a later maker added', () => {
  const G = glossary.reader({ engines: () => [{ id: 'basalt', name: 'Basalt', tagline: 'x', formats: ['basalt'] }] }); const show = (n, base) => G.parts(n, { repo: false, base }).filter(p => !p.sep).map(p => (p.unknown ? `?${p.text}` : p.text));
  assert.deepStrictEqual(show('Zorblat-Vex-2-8B-Quill-GGUF'), ['?Zorblat-Vex-2', '8B', '?Quill', 'GGUF']);
  assert.deepStrictEqual(show('Zorblat-Vex-Quill-Basalt', 'Zorblat-Vex'), ['?Zorblat-Vex', '?Quill', 'Basalt']);
  const m = G.parts('Mistral-5-Nano', { repo: false }).filter(p => !p.sep); assert.deepStrictEqual(m.map(p => !!p.entry), [true, true, true]); assert.match(m[1].entry.text, /generation of Mistral/);
  for (const n of ['Neutrino-2', 'x', '1', 'a.b_c', 'Qwen4-35B-A3B', '---', '']) for (const p of G.parts(n, { repo: false })) assert.ok(p.sep || p.entry || p.unknown, n);
  assert.strictEqual(G.parts('Zorblat-Vex-2-8B', { repo: false }).map(p => p.text).join(''), 'Zorblat-Vex-2-8B');
});
