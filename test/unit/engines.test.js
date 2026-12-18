'use strict';
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const engines = require('../../lib/engines');

test('every plug-in file loads without errors', () => {
  const list = engines.load();
  const files = fs.readdirSync(path.join(__dirname, '..', '..', 'engines')).filter(f => f.endsWith('.json'));
  // plug-ins for another system are skipped; every other file must be listed
  const forHere = files.filter(f => { const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'engines', f), 'utf8').replace(/^\uFEFF/, ''));
    return m.platforms == null || [].concat(m.platforms).map(x => String(x).toLowerCase()).includes(require('../../lib/platform').OS); });
  assert.strictEqual(list.length, forHere.length);
  const broken = list.filter(m => m.broken).map(m => `${m.fileName}: ${m.broken}`);
  assert.deepStrictEqual(broken, []);
});

test('plug-in ids are unique', () => {
  const ids = engines.load().map(m => m.id);
  assert.strictEqual(new Set(ids).size, ids.length);
});

test('every plug-in has a name and a kind', () => {
  for (const m of engines.load()) {
    assert.ok(m.name, `${m.fileName} has no name`);
    assert.ok(['process', 'service'].includes(m.kind), `${m.fileName} has kind ${m.kind}`);
  }
});
