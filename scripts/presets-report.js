'use strict';
// Prints what each ready-made preset sets for every engine (spec section 43), to be read for wrong or dangerous values.
//   node scripts/presets-report.js <options.json> [--lib <folder>] [--full <engine,engine>] [--model chat|picture]
// options.json: { "<engine id>": [option, …] } as GET /api/engines/<id>/options gives them, or "tests" for the plug-ins'
// own settings only. --lib: another copy of RoundHouse's folder, such as one from before a change.
const fs = require('fs'), path = require('path');
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const ROOT = path.resolve(arg('--lib') || path.join(__dirname, '..')); const HERE = path.join(__dirname, '..');
const SP = require(path.join(ROOT, 'lib', 'startpresets.js')), roles = require(path.join(ROOT, 'lib', 'roles.js')), engines = require(path.join(ROOT, 'lib', 'engines.js'));
const file = process.argv[2]; const given = file && file !== 'tests' && !file.startsWith('--') ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const full = (arg('--full') || '').split(',').filter(Boolean); const kind = arg('--model');
const model = kind === 'chat' ? { id: 'm', name: 'Some Model 8B', category: 'chat', size: 8 * 2 ** 30, meta: {} } : kind === 'picture' ? { id: 'm', name: 'Some Picture Model', category: 'media', size: 8 * 2 ** 30, meta: {} } : null;
const shape = kind === 'chat' ? { arch: 'llama', layers: 32, kvLayers: 32, heads: 32, kvHeads: 8, keyLen: 128, valLen: 128, ctxTrain: 131072 } : null;
for (const f of fs.readdirSync(path.join(HERE, 'engines')).filter(x => x.endsWith('.json')).sort()) {
  const m = JSON.parse(fs.readFileSync(path.join(HERE, 'engines', f), 'utf8')); const options = given[m.id] && given[m.id].length ? given[m.id] : file === 'tests' || !file ? engines.pluginOptions(m) : null;
  if (!options || !SP.has(options)) continue;
  const b = SP.build({ m, options, resolved: roles.resolve(m, options), model, shape, cards: [{ totalMb: 24576, freeMb: 22528 }], ram: { totalMb: 65536, freeMb: 49152 }, cpu: { real: 8, threads: 16 } });
  const n = Object.fromEntries(b.presets.map(p => [p.id, Object.keys(p.values).length]));
  console.log(`${m.id}\t${options.length}\t${n.recommended}\t${n.maximum}\t${n.minimum}\t${n.best}`);
  if (full.includes(m.id) || full.includes('all')) for (const p of b.presets) if (full.includes('all') || /^m/.test(p.id)) console.log(`   ${p.id}: ${Object.entries(p.values).map(([k, v]) => `${k} ${v}`).join('  ') || '(nothing)'}${p.depends.length ? `\n      for each model: ${p.depends.map(d => d.flag).join(' ')}` : ''}\n      "${p.say}"`);
}
