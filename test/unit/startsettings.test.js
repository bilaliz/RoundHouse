'use strict';
// Which value a start setting gets (spec section 26): given > this model on this engine > the model's shared load
// settings > the engine's startup settings > the engine's own. An older config.json carries on as it was.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../../lib/startsettings');
const roles = require('../../lib/roles');

const opts = [
  { flag: '--ctx-size', aliases: ['-c'], type: 'number' }, { flag: '--threads', type: 'number' }, { flag: '--n-gpu-layers', type: 'number' },
  { flag: '--parallel', type: 'number' }, { flag: '--temp', type: 'number' }, { flag: '--flash-attn', type: 'bool' },
  { flag: '--cache-type-k', type: 'enum', choices: ['f16', 'q8_0', 'q4_0'] }, { flag: '--cache-type-v', type: 'enum', choices: ['f16', 'q8_0', 'q4_0'] },
];
const m = { id: 'e', name: 'Engine E', featured: [], roles: {} };
const resolved = roles.resolve(m, opts); const o = { options: opts };
const start = (config, given = null) => { const r = S.settle({ config, engine: 'e', model: 'x', resolved, loads: config.loads && config.loads.x, given, o }); return { values: r.values, extra: r.extra }; };
const kept = (config, values, extra = '', more = {}) => S.keep({ config, engine: 'e', model: 'x', values, extra, resolved, at: 1, o, ...more });

// the rule as it was before this module (server.js and lib/roles.js at e36a6db), for the old-config proof below
const before = c => { const last = c.launches && c.launches['e::x']; const def = c.defaults && c.defaults.e;
  const l = last || def || { values: {}, extra: '' };
  const p = roles.prepare({ resolved, loads: c.loads && c.loads.x, last: { values: roles.expand(resolved, l.values || {}), extra: l.extra || '' } }); return { values: p.values, extra: p.extra }; };

test('config.json files from an older RoundHouse give the same settings, in the same order, until something is changed', () => {
  const launches = [undefined, { 'e::x': { values: { '--threads': '4', '--ctx-size': '8192', '--flash-attn': true }, extra: '--mlock', at: 3 } }, { 'e::x': { values: { '--temp': '0.5' }, extra: '', at: 3 } }, { 'e::x': { values: {}, extra: '' } }, { 'e::x': { values: { '--ctx-size': '0', '-c': '99' }, extra: '-t 3' } }];
  const defaults = [undefined, { e: { values: { '--parallel': '4', '--ctx-size': '2048' }, extra: '--no-mmap' } }, { e: { values: {}, extra: '' } }, { e: { values: { '--temp': '0.5', '--threads': '4' }, extra: '--mlock' } }];
  const loads = [undefined, { x: { context: 32768 } }, { x: { context: 32768, threads: 6, kvType: 'q8_0' } }, { x: {} }];
  let n = 0;
  for (const l of launches) for (const d of defaults) for (const s of loads) {
    const c = JSON.parse(JSON.stringify({ launches: l, defaults: d, loads: s })); const was = JSON.stringify(c);
    const now = start(c); const old = before(c);
    assert.deepStrictEqual(Object.entries(now.values), Object.entries(old.values), was); assert.strictEqual(now.extra, old.extra, was);
    assert.strictEqual(JSON.stringify(c), was, 'looking changes nothing'); n++;
  }
  assert.strictEqual(n, 80);
});

test('an engine\'s startup setting saved later reaches a model started before, without losing the model\'s own', () => {
  const c = { launches: { 'e::x': { values: { '--threads': '4' }, extra: '', at: 1 } }, defaults: {} };
  S.saveEngine(c, 'e', { values: { '--threads': '8', '--parallel': '2' }, extra: '--mlock' });
  assert.deepStrictEqual(start(c), { values: { '--threads': '4', '--parallel': '2' }, extra: '--mlock' });
  S.saveEngine(c, 'e', { values: { '--parallel': '6' }, extra: '' });
  assert.deepStrictEqual(start(c), { values: { '--threads': '4', '--parallel': '6' }, extra: '' });
  S.saveEngine(c, 'e', null);
  assert.deepStrictEqual(start(c), { values: { '--threads': '4' }, extra: '' });
});

test('what a start took from the engine follows the engine; what was changed or left out for the model stays', () => {
  const c = { defaults: { e: { values: { '--threads': '8', '--parallel': '2', '--flash-attn': true }, extra: '' } } };
  kept(c, { '--threads': '8', '--parallel': '3' });                               // flash attention switched off for this model
  S.saveEngine(c, 'e', { values: { '--threads': '12', '--parallel': '4', '--flash-attn': true, '--temp': '0.2' }, extra: '' });
  assert.deepStrictEqual(start(c).values, { '--threads': '12', '--parallel': '3', '--temp': '0.2' });
});

test('the model\'s shared load settings stand above the engine\'s, and a value only this engine knows above them', () => {
  const c = { defaults: { e: { values: { '--ctx-size': '4096' }, extra: '' } }, loads: { x: { context: 32768 } } };
  assert.strictEqual(start(c).values['--ctx-size'], '32768');
  kept(c, { '--ctx-size': '32768' });
  assert.deepStrictEqual(c.launches['e::x'].shared, ['--ctx-size']);
  c.loads.x.context = 65536;                                                      // changed on another engine: follows here
  assert.strictEqual(start(c).values['--ctx-size'], '65536');
  delete c.loads.x.context;                                                       // cleared: back to the engine's startup setting
  assert.strictEqual(start(c).values['--ctx-size'], '4096');
  c.loads.x.context = 65536; kept(c, { '--ctx-size': '0' });
  assert.strictEqual(start(c).values['--ctx-size'], '0');
});

test('settings given for a start are used whole', () => {
  const c = { defaults: { e: { values: { '--threads': '8' }, extra: '--mlock' } }, loads: { x: { context: 32768 } } };
  assert.deepStrictEqual(start(c, { values: { '--parallel': '1' }, extra: '' }), { values: { '--parallel': '1' }, extra: '' });
});

test('a setting the engine no longer offers is shown, not sent, and kept until it is cleared', () => {
  const c = { launches: { 'e::x': { values: { '--old-thing': '1', '--threads': '4' }, extra: '', at: 1 } } };
  const r = S.settle({ config: c, engine: 'e', model: 'x', resolved, o });
  assert.deepStrictEqual(r.values, { '--threads': '4' }); assert.deepStrictEqual(r.gone, { '--old-thing': '1' });
  assert.deepStrictEqual(S.gone({ options: opts, helpError: { why: 'x' } }, { '--old-thing': '1' }), [], 'a failed reading proves nothing');
  kept(c, { '--threads': '4' }); assert.strictEqual(c.launches['e::x'].values['--old-thing'], '1');
  kept(c, { '--threads': '4' }, '', { dropped: ['--old-thing'] }); assert.strictEqual(c.launches['e::x'].values['--old-thing'], undefined);
});

test('settings saved without a start are kept as saved, and saving nothing of its own keeps no record', () => {
  const c = { defaults: { e: { values: { '--threads': '8' }, extra: '' } } };
  kept(c, { '--threads': '4' }, '', { at: 0 });
  assert.strictEqual(c.launches['e::x'].saved, true); assert.strictEqual(c.launches['e::x'].at, undefined);
  kept(c, { '--threads': '8' }, '', { at: 0 }); assert.strictEqual(c.launches['e::x'], undefined);
});

test('a value the engine would refuse is caught, in plain words', () => {
  const O = { options: [...opts, { flag: '--keep', type: 'number', desc: 'N or auto (default: auto)' }, { flag: '--name', type: 'string' }, { flag: '--ram', type: 'number', desc: 'e.g. 4GB' }] };
  const why = (k, v) => S.check(O, { [k]: v }, {}, 'Engine E').error;
  assert.match(why('--threads', 'four'), /--threads takes a number\. "four" is not one\./);
  assert.match(why('--cache-type-k', 'q9'), /takes one of f16, q8_0, q4_0/);
  assert.match(why('--nope', '1'), /Engine E has no setting called --nope/);
  assert.match(why('--name', 'a\nb'), /line break/); assert.match(why('--flash-attn', 'maybe'), /switch/); assert.match(why('--threads', true), /needs a value/);
  for (const [k, v] of [['--threads', '-1'], ['--temp', '0.7'], ['--keep', 'auto'], ['--ram', '8GB'], ['-c', '4096'], ['--flash-attn', true], ['--threads', '']]) assert.strictEqual(why(k, v), undefined, `${k} ${v}`);
  assert.deepStrictEqual(S.check(O, { '--nope': '1' }, { '--nope': '1' }).values, { '--nope': '1' }, 'one kept from before may stay');
  assert.match(S.checkExtra('a\nb'), /one line/); assert.strictEqual(S.checkExtra('--x 1'), null);
});
