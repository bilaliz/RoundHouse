'use strict';
// What the settings sheets show (public/features/settings-list.js, spec section 26): the order, search, Changed only,
// where a value comes from and what clearing it brings back, and the reason when there is nothing to show.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../../public/features/settings-list');

const O = [{ flag: '--ctx', aliases: ['-c'], type: 'number', desc: 'Prompt size', section: 'Context' }, { flag: '--fast', type: 'bool', desc: 'Skip checks', section: 'Other' }, { flag: '--kv', type: 'text', desc: 'Cache kind', section: 'Memory' }];
const F = [{ flag: '-c', label: 'Context length', hint: 'How much it can read' }];
const flags = r => [...r.featured.map(([o]) => o.flag), ...r.groups.flatMap(g => g.options.map(o => o.flag))];

test('featured first, then the rest; a search looks through all of them, those shown elsewhere too', () => {
  assert.deepStrictEqual(flags(P.rows(O, F)), ['--ctx', '--fast', '--kv']);
  assert.deepStrictEqual(flags(P.rows(O, F, { hide: new Set(['--ctx']) })), ['--fast', '--kv']);
  assert.deepStrictEqual(flags(P.rows(O, F, { hide: new Set(['--ctx']), q: 'how much read' })), ['--ctx'], 'by the words of its label');
  assert.deepStrictEqual(flags(P.rows(O, F, { q: 'CACHE' })), ['--kv']);
  assert.deepStrictEqual(flags(P.rows(O, F, { changedOnly: true, values: { '-c': '5', '--fast': false } })), ['--ctx'], 'an alias counts, an empty value does not');
});

test('where a value comes from, and what clearing it brings back', () => {
  const at = (values, layers, more) => { const s = P.sourceOf(O[0], values, layers, { engine: 'X', ...more }); return s && [s.from, s.clear.value]; };
  const engine = { values: { '--ctx': '10' } };
  assert.strictEqual(at({}, {}), null);
  assert.deepStrictEqual(at({ '--ctx': '10' }, { engine }), ['engine', undefined]);
  assert.deepStrictEqual(at({ '--ctx': '7' }, { engine }), ['model', '10']);
  assert.deepStrictEqual(at({ '--ctx': '20' }, { engine, shared: { '--ctx': '20' } }), ['shared', '10']);
  assert.deepStrictEqual(at({ '--ctx': '7' }, { engine, shared: { '--ctx': '20' } }), ['model', '20']);
  assert.deepStrictEqual(at({}, { engine }), ['off', '10']);
  assert.deepStrictEqual(at({ '--ctx': '7' }, { engine }, { scope: 'engine' }), ['engine', undefined]);
});

test('a list without settings always says why', () => {
  const process = { name: 'X', kind: 'process' }, service = { name: 'Y', kind: 'service' };
  for (const e of [process, service]) for (const state of ['absent', 'none', 'broken', 'ok', undefined]) { const n = P.notice(e, { options: [], state: { state } }); assert.ok(n && n.title && (n.text || state === 'broken'), `${e.name} ${state}`); }
  assert.strictEqual(P.notice(process, { options: O, state: { state: 'ok' } }), null);
  assert.strictEqual(P.notice(process, { options: O, helpError: { why: 'No Python.', fix: 'Choose one.' } }).act, 'read');
  assert.match(P.notice(process, { options: O, state: { state: 'absent' } }).text, /The rest appear once it is installed/);
  for (const m of [{ category: 'projector' }, { cannot: { x: 'It needs a text encoder.' } }, { format: 'odd' }]) assert.ok(P.enginesOf(m, []).why.length > 20);
});
