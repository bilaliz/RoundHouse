'use strict';
// Every plug-in and every recorded help (spec section 42): each setting has something to show when nobody sets it, never
// the bare word "Default", and a value only where the setting takes it. With USUAL_REPORT=1 it prints, per engine, how
// many settings show a value, words, or that nobody says; USUAL_OPTIONS=<file> reads saved option lists instead
// ({ "<engine>": [options] }, as GET /api/engines/<id>/options gives them).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { parseHelp } = require('../../lib/helpparse');
const { withFeatured } = require('../../lib/engines');
const { problem } = require('../../lib/startsettings');
const { annotate } = require('../../lib/usual');
const { recorded } = require('../all-plugins');
const DIR = path.join(__dirname, '..', '..', 'engines');

test('no setting of any engine is without words, and none says only "Default"', () => {
  const lists = new Map(); const saved = process.env.USUAL_OPTIONS;
  if (saved) for (const [id, l] of Object.entries(JSON.parse(fs.readFileSync(saved, 'utf8')))) lists.set(id, [l, null]);
  else {
    for (const f of fs.readdirSync(DIR).filter(x => x.endsWith('.json'))) { const m = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8').replace(/^\uFEFF/, '')); const file = recorded(m.id); lists.set(m.id, [withFeatured(m, file ? parseHelp(fs.readFileSync(file, 'utf8')) : []), m]); }
    for (const d of ['help', path.join('addengine', 'help')]) for (const f of fs.readdirSync(path.join(__dirname, '..', 'fixtures', d)).filter(x => x.endsWith('.txt'))) if (!lists.has(f.slice(0, -4))) lists.set(f.slice(0, -4), [parseHelp(fs.readFileSync(path.join(__dirname, '..', 'fixtures', d, f), 'utf8')), null]);
  }
  const rows = {}; let all = 0;
  for (const [id, [options, m]] of lists) {
    const row = rows[id] = { settings: 0, value: 0, words: 0, none: 0 };
    for (const o of annotate(options, { usual: m && m.usual, name: (m && m.name) || id })) {
      const u = o.usual; const at = `${id} ${o.flag}: ${JSON.stringify(u)}`; all++; row.settings++; row[u.from === 'none' ? 'none' : u.value !== undefined ? 'value' : 'words']++;
      assert.ok(typeof u.text === 'string' && u.text.trim() && u.text.length <= 60, at); assert.ok(!/^\W*defaults?\W*$/i.test(u.text), at);
      assert.ok(['model', 'plugin', 'help', 'kind', 'none'].includes(u.from), at);
      if (u.value !== undefined) assert.ok(o.type === 'bool' ? typeof u.value === 'boolean' : typeof u.value === 'string' && !problem(o, u.value), at);
      if (u.from === 'none') assert.ok(u.value === undefined && / does not say$/.test(u.text), at);
    }
  }
  assert.ok(all > 500, `${all} settings`); if (process.env.USUAL_REPORT) console.table(rows);
});
