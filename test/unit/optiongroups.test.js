'use strict';
// Long flat option lists are grouped by meaning, and nothing is lost (spec section 26). Checked on the saved help texts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { parseHelp } = require('../../lib/helpparse');
const G = require('../../lib/optiongroups');
const DIR = path.join(__dirname, '..', 'fixtures', 'addengine', 'help');
const read = f => parseHelp(fs.readFileSync(path.join(DIR, f), 'utf8'));

test('every option of every saved help text is still there, once, in a group', () => {
  for (const f of fs.readdirSync(DIR)) {
    const a = read(f), b = G.group(a);
    assert.deepStrictEqual(b.map(x => x.flag).sort(), a.map(x => x.flag).sort(), f);
    assert.ok(b.every(x => x.section), f);
    const own = new Set(a.map(x => x.section)).size > 1;
    if (own) assert.strictEqual(b, a, `${f}: its own sections stay`);
  }
});
test('Basalt\'s flat list becomes groups a person can scan', () => {
  const b = G.group(read('basalt.txt')); const at = f => b.find(x => x.flag === f).section;
  const sizes = Object.fromEntries(G.GROUPS.map(g => [g, b.filter(x => x.section === g).length]));
  assert.ok(sizes.Other < b.length / 8, `Other holds ${sizes.Other} of ${b.length}`);
  assert.deepStrictEqual(['--kv', '--expert-cache', '--max-context', '--temperature', '--spec', '--vision', '--web-port', '--stage-timing'].map(at),
    ['Memory and cache', 'Graphics cards', 'Context and batching', 'Answers', 'Speculative decoding', 'Pictures, sound and video', 'Server and network', 'Logging and measuring']);
  assert.deepStrictEqual([...new Set(b.map(x => x.section))], G.GROUPS.filter(g => sizes[g]), 'in the groups\' order');
});
test('a short list is left as it is', () => { const o = [{ flag: '--a' }, { flag: '--b' }]; assert.strictEqual(G.group(o), o); });
