'use strict';
// The plug-in field "ranges" (spec section 41): what it may say, and the words a mistake is explained with.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { checkPlugin } = require('../../lib/ranges');
const { recorded } = require('../all-plugins');
const { parseHelp } = require('../../lib/helpparse');

test('a "ranges" field that is right is taken', () => {
  for (const r of [
    { '--threads': { min: 1, max: { of: 'cpu.threads' } } }, { '--top-p': { min: 0, max: 1, step: 0.05, unit: 'share', special: { 1: 'off' } } },
    { '-c': { max: { of: 'model.context', times: 2, min: 2048, max: 1048576 }, unit: 'tokens', special: { '-1': 'no limit', auto: 'what fits' } } },
    { 'infer.max_batch_size=': { values: [1, 4, 8] }, ACESTEP_QUEUE_WORKERS: { min: 1 }, num_ctx: { values: ['32k', '64k'] } }, {},
  ]) assert.strictEqual(checkPlugin(r), null, JSON.stringify(r));
});

test('a mistake is explained in plain words that name the setting', () => {
  for (const [r, re] of [
    [[], /one entry per setting/], [{ '--a b': { min: 1 } }, /not a setting's name/], [{ '--x': 5 }, /must be an object/], [{ '--x': {} }, /says nothing/],
    [{ '--x': { lowest: 1 } }, /"lowest", which RoundHouse does not know/], [{ '--x': { min: '1' } }, /without quotes/], [{ '--x': { max: { of: 'gpu.memory' } } }, /one of model\.context/],
    [{ '--x': { max: { of: 'context', plus: 1 } } }, /"plus"/], [{ '--x': { max: { of: 'context', times: 0 } } }, /above 0/], [{ '--x': { min: 8, max: 8 } }, /not below/], [{ '--x': { step: 0 } }, /above 0/],
    [{ '--x': { values: [] } }, /1 to 40/], [{ '--x': { min: 1, values: [-1, 2] } }, /belongs in "special"/], [{ '--x': { unit: 'hours' } }, /tokens, GB/], [{ '--x': { special: { '-1': '' } } }, /plain words/],
  ]) assert.match(String(checkPlugin(r)), re, JSON.stringify(r));
});

test('every "ranges" a shipped plug-in has is right, and names settings the engine has', () => {
  const dir = path.join(__dirname, '..', '..', 'engines');
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const b of [m, m.windows, m.linux, m.mac]) {
      if (!b || b.ranges == null) continue;
      assert.strictEqual(checkPlugin(b.ranges), null, f);
      const help = recorded(m.id) || recorded(`${m.id.replace(/-(wsl|docker|windows)$/, '')}-wsl`) || (m.id === 'comfyui-own' ? path.join(__dirname, '..', 'fixtures', 'comfyui', 'help-from-source-0.49.0.txt') : null); const known = new Set([...(help ? parseHelp(fs.readFileSync(help, 'utf8')) : []), ...(b.options || m.options || []), ...(b.featured || m.featured || [])].flatMap(o => [o.flag, ...(o.aliases || [])]));
      for (const flag of Object.keys(b.ranges)) assert.ok(known.has(flag), `${f}: "ranges" names ${flag}, which is in neither its recorded help nor its "options" or "featured"`);
    }
  }
});
