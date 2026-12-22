'use strict';
// Values offered for a setting (section 41): what is read as a limit in an engine's help and what must not be, which of
// the rules wins, how the steps are made, and what the window says about a value past a limit.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const ranges = require('../../lib/ranges');
const { parseHelp } = require('../../lib/helpparse');
const SB = require('../../public/features/settings-list.js');

const read = (value, desc, def) => { const { special, named, ...r } = ranges.fromHelp({ flag: '--x', value, desc, ...(def == null ? {} : { default: String(def) }) }); return r; };
const machine = { threads: 24, cores: 12, gpus: 1, vramMb: 24463, ramMb: 65341 };
const of = (o, ctx) => ranges.annotate([{ aliases: [], type: 'number', desc: '', ...o }], ctx)[0];
const list = o => o.typical.map(([v]) => v); const scale = o => o.typical.filter(x => x[2] !== 'special').map(([v]) => +v);

test('limits as engines write them in their help are read', () => {
  const open = { minOpen: true };
  for (const [value, desc, def, want] of [
    ['<0...100>', 'use polling level to wait for work', 50, { min: 0, max: 100 }], ['[256 to 524288]', 'Controls the context size', null, { min: 256, max: 524288 }], ['<0..1>', 'share', null, { min: 0, max: 1 }],
    ['<N>', 'request timeout (default: 2400; 0..=3600)', 2400, { min: 0, max: 3600 }], ['<N>', 'longest context (default: 40960; >= 1)', 40960, { min: 1 }], ['N', 'drafts per round (1..=16)', null, { min: 1, max: 16 }],
    ['N', 'the port (1-65535)', null, { min: 1, max: 65535 }], ['N', 'lanes (1-8; 0 = off)', null, { min: 1, max: 8 }], ['N', 'penalty (-2..2; default 0)', 0, { min: -2, max: 2 }], ['N', 'threads (default: 8, range: 1-256)', 8, { min: 1, max: 256 }],
    ['F', 'threshold (0.0-1.0)', null, { min: 0, max: 1 }], ['F', 'sampling rate (0.0, 1.0]', null, { min: 0, max: 1, ...open }], ['N', 'penalty window (at most 4096)', null, { max: 4096 }], ['N', 'keep N cells in VRAM (min 20480) and the rest in RAM', null, { min: 20480 }],
    ['F', 'target (valid range 0.0 to 1.0; negative = disabled) (default: -1.0)', -1, { min: 0, max: 1 }], ['F', 'which can range from 0 to 1. More text', null, { min: 0, max: 1 }], ['N', 'must be in the range [0, 2**32 - 1]', null, { min: 0, max: 4294967295 }],
    ['F', 'watermark, in range [0;1).', null, { min: 0, max: 1, maxOpen: true }], ['F', 'gate in [0, 1]', null, { min: 0, max: 1 }], ['N', 'Allowed values are between 512 to 2048 (higher = slower)', null, { min: 512, max: 2048 }],
    ['F', 'temperature, between 0 and 2; 0 is greedy', null, { min: 0, max: 2 }], ['F', 'share, from 0 to 1 (default 0)', 0, { min: 0, max: 1 }], ['N', 'requests at once, 1 to 64 (default 1)', 1, { min: 1, max: 64 }], ['N', 'requests, 1..64 (default 1)', 1, { min: 1, max: 64 }],
    ['F', 'cutoff 0..1 (0 or 1 = off)', null, { min: 0, max: 1 }], ['F', '0 < value <= 1', null, { min: 0, max: 1, ...open }], ['F', 'penalty, > 0 (1 = off)', null, { min: 0, ...open }], ['N', 'must be a positive number', null, { min: 0, ...open }],
    ['N', 'a nonzero multiple of 128', null, { min: 128, step: 128 }], ['N', 'a multiple of 32', null, { step: 32 }], ['N', 'must be at least 4', null, { min: 4 }], ['N', 'workers [1-64]', null, { min: 1, max: 64 }], ['N', 'cells, 1,000 to 1,048,576 (more is slower)', null, { min: 1000, max: 1048576 }],
  ]) assert.deepStrictEqual(read(value, desc, def), want, `${value} ${desc}`);
});

test('numbers that merely stand in a help text are not taken for limits', () => {
  for (const [desc, def] of [["frames (4 to 768; a request's video part wins)"], ['fits a 12-16 GB card'], ['as TP1/EP8 does'], ['stops, e.g. 6-8 stops'], ['runs up to 8 at a time'], ['waits up to 10 minutes'], ['all but one on 3 to 8'],
    ['default auto: max 384 MiB or 2.5% of VRAM'], ['MTP guesses 1..7, DFlash 1..5'], ['a warning line per gap; at most 1000 lines an hour'], ['at most once a minute'], ['at most 32 for Gated DeltaNet'], ['a value >= 0 adds to --steps'], ['<= 0 represents unspecified'],
    ['needs --temp > 0'], ['N>0 for token budget'], ['>0 = wait'], ['norm (>2=p-norm)'], ['A value > 1 leaves headroom'], ['keep p >= top_a'], ['layer 1 .. the last'], ['min speech duration (0.0-1.0)', 250], ['an sm_120a build and E4M3'],
    ["Examples: '1k' -> 1,000 - '25.6k' -> 25,600"], ['see https://example.org/pull/1-65535'], ['lanes 8 to 1']]) assert.deepStrictEqual(read('N', desc, def), {}, desc);
});

test('what single values mean is read in the engine\'s own words, and kept apart from the steps', () => {
  const o = of({ flag: '--idle', desc: 'seconds until it unloads (default: 300; 0..=604800; 0 = never unloads)', default: '300' }, {});
  assert.deepStrictEqual(o.typical[0], ['0', 'never unloads', 'special']); assert.ok(o.typical.some(([v, n]) => v === '300' && n === '5 minutes (default)')); assert.strictEqual(o.typical.at(-1)[0], '604800');
  assert.deepStrictEqual(of({ flag: '--seed', desc: 'RNG seed (default: -1, use random seed for -1)', default: '-1' }, {}).typical[0], ['-1', 'random seed (default)', 'special']);
  const prio = of({ flag: '--level', desc: 'set priority : low(-1), normal(0), medium(1), high(2), realtime(3)', default: '0' }, {});
  assert.deepStrictEqual(prio.typical.map(x => x.slice(0, 2)), [['-1', 'low'], ['0', 'normal (default)'], ['1', 'medium'], ['2', 'high'], ['3', 'realtime']]); assert.strictEqual(prio.range.max, undefined, 'names are no limits');
});

test('real helps: the limits found are the ones they document', () => {
  const help = id => parseHelp(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'addengine', 'help', `${id}.txt`), 'utf8'));
  for (const [id, flag, min, max] of [['llama-cpp', '--poll', 0, 100], ['llama-cpp', '--adaptive-target', 0, 1], ['llama-cpp', '--adaptive-decay', 0, 0.99], ['llama-cpp', '--sleep-idle-seconds'], ['koboldcpp', '--contextsize', 256, 524288], ['koboldcpp', '--visionmaxres', 512, 2048],
    ['ignis', '--model-idle-unload', 0, 604800], ['ignis', '--model-max-context', 1], ['strata', '--parallel', 1, 64], ['strata', '--draft-tokens', 1, 7], ['sd-cpp', '--download-threads', 1, 256], ['tensorsharp', '--port', 1, 65535], ['basalt', '--penalty-last-n', undefined, 4096],
    ['vllm-wsl', '--max-num-batched-tokens'], ['vllm-wsl', '--watermark', 0, 1], ['vllm-wsl', '--seed', 0, 4294967295], ['vllm-windows', '--seed'], ['whisper-cpp', '--vad-min-speech-duration-ms'], ['flyx', '--vram-reserve']]) {
    const o = ranges.annotate(help(id), {}).find(x => x.flag === flag); assert.ok(o, `${id} ${flag}`); assert.deepStrictEqual([o.range.min, o.range.max], [min, max], `${id} ${flag}`);
  }
});

test('the first rule that knows wins: the plug-in, the help, the model and this computer, the name, then common values', () => {
  const o = { flag: '--slots-x', desc: 'slots (1..=16)' };
  assert.strictEqual(of(o, { ranges: { '--slots-x': { min: 2, max: 8 } } }).range.from, 'plugin'); assert.deepStrictEqual(list(of(o, { ranges: { '--slots-x': { min: 2, max: 8 } } })), ['2', '3', '4', '5', '6', '7', '8']);
  assert.deepStrictEqual([of(o, {}).range.from, of(o, {}).range.max], ['help', 16]);
  assert.strictEqual(of({ flag: '--ctx-size' }, { model: { context: 40960 } }).range.from, 'model'); assert.strictEqual(of({ flag: '--threads' }, { machine }).range.from, 'computer');
  assert.strictEqual(of({ flag: '--top-k' }, {}).range.from, 'name'); const c = of({ flag: '--wibble', default: '12' }, {}); assert.deepStrictEqual([c.range.from, c.range.common, c.range.max], ['common', true, undefined]); assert.ok(list(c).includes('12'));
  assert.strictEqual(of({ flag: '--x', type: 'enum', choices: ['a', 'b'] }, {}).range.from, 'choices');
  for (const type of ['bool', 'path']) assert.strictEqual(of({ flag: '--threads', type }, { machine }).range, undefined);
  for (const o of [{ flag: '--name', value: 'ID', desc: 'the name clients see' }, { flag: '--kv', value: 'K', desc: 'the KV cache: auto, 8, 16, k8v4 or fp16' }, { flag: '--gpus', value: '<LIST>', desc: 'cards, such as 0,1' }]) assert.strictEqual(of(o, { machine }).range, undefined, `${o.flag} is not an amount`);
  // an end that depends on the model or the computer, worked out; unknown, its own "max" or the next rule
  const half = { '--n': { min: 1, max: { of: 'cpu.threads', times: 0.5, max: 64 } } };
  assert.strictEqual(of({ flag: '--n' }, { ranges: half, machine }).range.max, 12); assert.strictEqual(of({ flag: '--n' }, { ranges: half }).range.max, 64);
  assert.deepStrictEqual(list(of({ flag: '--n' }, { ranges: { '--n': { values: [1, 5, 9], special: { '-1': 'no limit' } } } })), ['-1', '1', '5', '9']);
});

test('the ends follow the chosen model and this computer', () => {
  const at = (context, layers) => ({ machine, model: { context, layers } });
  const ctx = c => of({ flag: '--ctx-size', default: '4096' }, at(c, 32)); assert.strictEqual(Math.max(...scale(ctx(8192))), 8192); assert.strictEqual(Math.max(...scale(ctx(131072))), 131072);
  assert.match(ctx(131072).typical.at(-1)[1], /all this model was trained for/);
  assert.strictEqual(Math.max(...scale(of({ flag: '--gpu-layers' }, at(8192, 28)))), 28); assert.strictEqual(Math.max(...scale(of({ flag: '--threads' }, at(8192, 28)))), 24);
  assert.strictEqual(Math.max(...scale(of({ flag: '--vram-budget-mib', desc: 'MiB of VRAM to use' }, at(1, 1)))), 24463);
  assert.strictEqual(of({ flag: '--spec-draft-ngl' }, at(8192, 28)).range.max, undefined, 'a draft model has its own layers'); assert.strictEqual(of({ flag: '--threads-http' }, at(1, 1)).range.max, undefined);
  // an engine that writes sizes as "32k" is offered them the same way
  assert.deepStrictEqual(list(of({ flag: '--context', suggest: ['32k', '64k'] }, at(65536, 1))).slice(-3), ['32k', '48k', '64k']);
});

test('the window puts the value set now in its place, and says when a limit is passed without refusing it', () => {
  const items = [['-1', 'no limit', 'special'], ['1', ''], ['8', 'default'], ['64', '']];
  assert.deepStrictEqual(SB.withCurrent(items, '20').map(x => x[0]), ['-1', '1', '8', '20', '64']); assert.deepStrictEqual(SB.withCurrent(items, '900').at(-1), ['900', 'set now']);
  assert.strictEqual(SB.withCurrent(items, '8'), items); assert.strictEqual(SB.withCurrent(items, ''), items); assert.deepStrictEqual(SB.withCurrent([['4K', ''], ['16K', '']], '8K').map(x => x[0]), ['4K', '8K', '16K']);
  const say = (o, ctx, v) => SB.limitNote(of(o, ctx), v, 'Engine A'); const help = { flag: '--n', desc: 'slots (1..=16; 0 = off)' };
  assert.match(say(help, {}, '40'), /highest value Engine A documents is 16\. You can still use this value/); assert.match(say(help, {}, '-3'), /lowest value Engine A documents is 1/);
  for (const v of ['0', '16', '', 'auto']) assert.strictEqual(say(help, {}, v), null, v);
  assert.match(say({ flag: '--ctx-size' }, { model: { context: 40960 } }, '65536'), /trained for up to 40,960 tokens/); assert.match(say({ flag: '--threads' }, { machine }, '64'), /has 24 threads/);
  assert.strictEqual(say({ flag: '--wibble' }, {}, '9999999'), null, 'common values are no limit');
});

test('threads: the real and the fast cores are named; half the threads only when they are not known', () => {
  const o = { flag: '--threads', type: 'number', value: 'N', desc: 'number of threads' }; const notes = cpu => Object.fromEntries(of(o, { machine: ranges.machineOf({ cpu, gpus: [] }) }).typical.map(([v, n]) => [v, n]));
  const mixed = notes({ cores: 24, physical: 24, fast: 8 }); assert.strictEqual(mixed[8], 'one for each fast core'); assert.strictEqual(mixed[24], 'every processor core'); assert.ok(!Object.values(mixed).some(n => /usually/.test(n)));
  const twice = notes({ cores: 28, physical: 20, fast: 8 }); assert.strictEqual(twice[20], 'one for each real core'); assert.strictEqual(twice[8], 'one for each fast core'); assert.strictEqual(twice[28], 'every processor thread');
  const unknown = notes({ cores: 24 }); assert.match(unknown[12], /usually the real cores/); assert.strictEqual(unknown[24], 'every processor thread');
  const own = { '--n': { min: 1, max: { of: 'cpu.cores' } } }; const at = cpu => of({ flag: '--n' }, { ranges: own, machine: ranges.machineOf({ cpu, gpus: [] }) });
  const known = at({ cores: 28, physical: 20 }); assert.strictEqual(known.range.max, 20); assert.strictEqual(known.typical.at(-1)[1], 'one for each real core');
  const guess = at({ cores: 28 }); assert.strictEqual(guess.range.max, 14); assert.match(guess.typical.at(-1)[1], /usually/);
});

test('ports start with the engine\'s own and leave out the one RoundHouse uses', () => {
  const p = d => of({ flag: '--port', type: 'number', value: 'PORT', desc: 'port to listen on', default: d }).typical;
  assert.deepStrictEqual(p('9931')[0], ['9931', 'default']); assert.strictEqual(p('8080')[0][0], '8080'); assert.ok(p('8080').length >= 6);
  for (const d of ['7775', '7776', '8080']) assert.ok(!p(d).some(([v]) => v === '7777'), d);
  assert.strictEqual(p('7777')[0][0], '7777', 'an engine whose own port it is still shows it');
});

test('settings that several engines share get values of their own kind', () => {
  const t = (flag, d, desc = '') => { const r = of({ flag, type: 'number', value: 'N', desc, default: d }); assert.strictEqual(r.range.from, 'name', flag); return r.typical; };
  const beta = t('--yarn-beta-fast', '-1.00', 'YaRN: low correction dim or beta'); assert.deepStrictEqual(beta[0].slice(0, 2), ['-1', 'as the model says (default)']); assert.ok(beta.some(([v, n]) => v === '32' && n === 'the usual value')); assert.strictEqual(beta.at(-1)[0], '64');
  for (const k of ['--spec-ngram-size-n', '--spec-ngram-simple-size-n', '--spec-ngram-map-k-size-n', '--spec-ngram-map-k4v-size-n']) assert.ok(t(k, '12').some(([v]) => v === '12'), k);
  assert.ok(t('--max-num-batched-tokens', null).some(([v]) => v === '65536')); assert.ok(t('--block-size', null, 'Size of a contiguous cache block in number of tokens').some(([v]) => v === '16'));
  assert.notStrictEqual(of({ flag: '--block-size', type: 'number', value: 'N', desc: 'read size', default: '4' }).range.from, 'name');
  assert.notStrictEqual(of({ flag: '--queue-timeout', type: 'number', value: 'MS', desc: 'wait in ms', default: '500' }).range.from, 'name');
});
