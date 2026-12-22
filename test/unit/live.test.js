'use strict';
// Change settings while a model runs (engine spec section 29, "live"): the plug-in checks, the typed and range-checked
// value, the body built from the template, the engine's refusal in plain words, which rows change now and which need a
// restart, and the values a restart starts with.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const L = require('../../lib/live');
const roles = require('../../lib/roles');
const engines = require('../../lib/engines');

const plugin = id => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', `${id}.json`), 'utf8'));
const good = { http: 'POST /api/context', body: { max_context: '{value}' }, takes: 'reload', confirm: 'context' };

test('every shipped plug-in\'s "live" passes the checks, and Project Maya and PolyStrata say what their engines do', () => {
  const dir = path.join(__dirname, '..', '..', 'engines');
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (m.live != null) assert.strictEqual(L.checkPlugin(m.live, m), null, f);
  }
  const maya = plugin('project-maya');
  assert.deepStrictEqual(L.keysOf(maya.live), ['context', 'thinkingBudget']);
  assert.strictEqual(maya.live.context.takes, 'reload');
  assert.strictEqual(maya.live.thinkingBudget.takes, 'next-request');
  assert.deepStrictEqual(L.keysOf(plugin('polystrata').live), []);
  assert.match(plugin('polystrata').live.why, /next start|when it starts/);
});

test('a malformed "live" is refused with the reason, and marks the plug-in as broken', () => {
  const rb = { readback: { http: 'GET /props', context: 'n_ctx' } };
  const bad = (live, m = {}) => L.checkPlugin(live, m);
  assert.strictEqual(bad({ context: good }), null);
  assert.strictEqual(bad({ context: { ...good, confirm: undefined } }, rb), null, 'the plug-in\'s readback confirms a role');
  assert.match(bad([]), /must be an object/);
  assert.match(bad({ context: good }, { kind: 'service' }), /service has no port/);
  assert.match(bad({ context: { ...good, http: 'POST /api/context?n={value}' } }), /fixed path/);
  assert.match(bad({ context: { ...good, http: 'GET /api/context' } }), /fixed path/);
  assert.match(bad({ context: { ...good, http: 'POST http://elsewhere/x' } }), /fixed path/);
  assert.match(bad({ context: { ...good, body: { a: 1 } } }), /exactly once/);
  assert.match(bad({ context: { ...good, body: { a: '{value}', b: '{value}' } } }), /exactly once/);
  assert.match(bad({ context: { ...good, body: { a: '{value}', b: 'x{y}' } } }), /holds a brace/);
  assert.match(bad({ context: { ...good, body: { a: 'n={value}' } } }), /holds a brace/);
  assert.match(bad({ context: { ...good, takes: undefined } }), /"takes"/);
  assert.match(bad({ context: { ...good, confirm: undefined } }), /confirms the new value/);
  assert.match(bad({ context: { ...good, min: 10, max: 5 } }), /above "max"/);
  assert.match(bad({ context: { ...good, min: 1.5 } }), /whole number/);
  assert.match(bad({ context: { ...good, also: ['0'] } }), /"also"/);
  assert.match(bad({ context: { ...good, type: 'enum' } }), /"choices"/);
  assert.match(bad({ context: { ...good, type: 'enum', choices: ['a b'] } }), /"choices"/);
  assert.match(bad({ context: { ...good, url: 'x' } }), /does not know/);
  assert.match(bad({ context: { ...good, wait: { http: 'GET /x', state: 's', done: [] , failed: [] } } }), /"wait"/);
  assert.match(bad({ context: { ...good, range: { http: 'GET /x' } } }), /"range"/);
  assert.match(bad({ 'no such thing!': good }), /neither a role/);
  assert.match(bad({ '--vram-reserve': good }), /needs a "label"/);
  assert.strictEqual(bad({ '--vram-reserve': { ...good, label: 'Graphics memory left free' } }), null);
  assert.match(bad({ why: '' }), /"why"/);
  const m = { id: 'x', name: 'X', formats: ['gguf'], command: ['{exe}'] };
  assert.throws(() => engines._normalize({ ...m, live: { context: { ...good, body: {} } } }, 'x.json'), /Its "live" "context": its "body" must hold "\{value\}" exactly once/);
  assert.doesNotThrow(() => engines._normalize({ ...m, live: { context: good } }, 'x.json'));
});

test('a value is typed and kept within the plug-in\'s limits and the engine\'s own range before anything is sent', () => {
  const budget = { min: 256, max: 262144, also: [0] };
  assert.deepStrictEqual(L.checkValue(budget, '4096'), { value: 4096 });
  assert.deepStrictEqual(L.checkValue(budget, 4096), { value: 4096 });
  assert.deepStrictEqual(L.checkValue(budget, '16,384'), { value: 16384 });
  assert.deepStrictEqual(L.checkValue(budget, 0), { value: 0 });
  assert.deepStrictEqual(L.checkValue(budget, '100'), { error: 'Use a whole number from 256 to 262,144, or 0.' });
  assert.deepStrictEqual(L.checkValue(budget, '300000'), { error: 'Use a whole number from 256 to 262,144, or 0.' });
  for (const x of ['', '4k', '4096; rm', '1e5', '12.5', null, true, {}, ['1']]) assert.ok(L.checkValue(budget, x).error, String(x));
  // the engine's range narrows the plug-in's own
  assert.deepStrictEqual(L.checkValue({ min: 4096 }, '200000', { min: 4096, max: 131072 }), { error: 'Use a whole number from 4,096 to 131,072.' });
  assert.deepStrictEqual(L.checkValue({ min: 4096 }, '2048', { min: 1024, max: 131072 }), { error: 'Use a whole number from 4,096 to 131,072.' });
  assert.deepStrictEqual(L.checkValue({}, '7'), { value: 7 });
  assert.deepStrictEqual(L.checkValue({ min: 10 }, '7'), { error: 'Use a whole number of at least 10.' });
  const kv = { type: 'enum', choices: ['f16', 'q8_0'] };
  assert.deepStrictEqual(L.checkValue(kv, 'q8_0'), { value: 'q8_0' });
  assert.deepStrictEqual(L.checkValue(kv, 'q4_0'), { error: 'Choose one of f16, q8_0.' });
});

test('the body is the plug-in\'s template with the checked value in its one place; a refusal is the engine\'s words', () => {
  assert.deepStrictEqual(L.buildBody({ max_context: '{value}' }, 65536), { max_context: 65536 });
  assert.deepStrictEqual(L.buildBody({ set: { 'sampling.x': '{value}', keep: [1, 'a'] }, on: true }, 'q8_0'), { set: { 'sampling.x': 'q8_0', keep: [1, 'a'] }, on: true });
  assert.strictEqual(L.engineMessage({ error: { type: 'invalid_request_error', message: 'the context must be between 4096 and 131072 tokens' } }, 400), 'the context must be between 4096 and 131072 tokens');
  assert.strictEqual(L.engineMessage({ error: 'nope' }, 400), 'nope');
  assert.strictEqual(L.engineMessage({ detail: 'not\u0007 here\nnow' }, 422), 'not here now');
  assert.strictEqual(L.engineMessage(undefined, 500), 'it answered 500');
  assert.strictEqual(L.engineMessage({ message: 'x'.repeat(400) }, 400).length, 298);
});

test('which rows change now and which need a restart', () => {
  const maya = plugin('project-maya');
  const r = roles.resolve(maya, engines.withFeatured(maya, maya.options.map(o => ({ aliases: [], ...o }))));
  const st = L.states(r, maya.live);
  assert.strictEqual(st.context, 'now');                  // a setting of its own file at the start, changed now through its page's address
  assert.strictEqual(st.thinkingBudget, 'now');
  assert.strictEqual(st.idleUnload, 'restart');          // --idle-unload: a start option
  assert.strictEqual(st.gpuDevices, 'restart');
  assert.strictEqual(st.kvType, 'setting');              // chosen in its own setup, as in the start sheet
  assert.strictEqual(st.gpuLayers, 'none');
  const ps = plugin('polystrata');
  const rp = roles.resolve(ps, engines.withFeatured(ps, ps.options.map(o => ({ aliases: [], ...o }))));
  const sp = L.states(rp, ps.live);
  assert.strictEqual(sp.context, 'setting'); assert.strictEqual(sp.parallel, 'restart'); assert.strictEqual(sp.thinkingBudget, 'restart');
  assert.ok(!Object.values(sp).includes('now'));
  // a service's rows are never changed through a port of its own: they restart (unload, load)
  assert.strictEqual(L.states(r, maya.live, true).context, 'setting');
  assert.ok(!Object.values(L.states(r, maya.live, true)).includes('now'));
});

test('a restart starts with the instance\'s values and the changed rows; a changed flag the extra arguments give is taken out of them', () => {
  const opts = [{ flag: '--ctx-size', aliases: ['-c'], type: 'number' }, { flag: '--parallel', aliases: ['-np'], type: 'number' }, { flag: '--flash-attn', type: 'bool' }];
  const m = { id: 'a', name: 'A', featured: [{ flag: '--ctx-size', label: 'Context length' }], live: { context: good } };
  const r = roles.resolve(m, opts); const st = L.states(r, m.live);
  assert.strictEqual(st.context, 'now'); assert.strictEqual(st.parallel, 'restart');
  const values = { '--ctx-size': '8192', '--parallel': '1', '--flash-attn': true };
  // parallel changed; context is a "now" row, so a value for it here is not taken
  assert.deepStrictEqual(L.restartPlan(r, st, values, '--flash-attn -np 1 --seed 3', { '--parallel': '2', '--ctx-size': '99' }),
    { values: { '--ctx-size': '8192', '--parallel': '2', '--flash-attn': true }, extra: '--flash-attn --seed 3', roles: ['parallel'], flags: [], dropped: ['-np 1'] });
  // emptied: the engine's own default
  assert.deepStrictEqual(L.restartPlan(r, st, values, '', { '--parallel': '' }).values, { '--ctx-size': '8192', '--flash-attn': true });
  // nothing changed (the same value, or a flag of no restart row): nothing to restart, the extra arguments as they were
  assert.deepStrictEqual(L.restartPlan(r, st, values, '"a  b" -np=1', { '--parallel': '1', '--flash-attn': false }), { values, extra: '"a  b" -np=1', roles: [], flags: [], dropped: [] });
  assert.deepStrictEqual(L.restartPlan(r, st, values, '-np=4', { '--parallel': 4 }).dropped, ['-np=4']);
});

test('a role is kept for the model only when it is one kept per model and the value carries', () => {
  assert.strictEqual(L.keptFor('context', 65536), true);
  assert.strictEqual(L.keptFor('thinkingBudget', 0), false);     // 0 is "no limit" on one engine and "off" on another
  assert.strictEqual(L.keptFor('parallel', 4), false);           // requests at once stay with the engine
  assert.strictEqual(L.keptFor('kvType', 'q8'), true);
});

test('a restart takes other start settings too, and says which ones changed', () => {
  const p = L.restartPlan({}, {}, { '--threads': '4' }, '--seed 3 --verbose', { '--threads': '8', '--seed': '5' }, [{ flag: '--threads', aliases: ['-t'], type: 'number' }, { flag: '--seed', aliases: [], type: 'number' }]);
  assert.deepStrictEqual([p.values, p.extra, p.roles, p.flags], [{ '--threads': '8', '--seed': '5' }, '--verbose', [], ['--threads', '--seed']]);
});
