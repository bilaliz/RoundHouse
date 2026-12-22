'use strict';
// Puts the shared parts into each plugin for coding tools (integrations/) and RoundHouse's version into their manifests.
// An installed plugin is copied away from the rest, so each one needs its own copy.
//   node scripts/build-integrations.js           writes what differs
//   node scripts/build-integrations.js --check   writes nothing, exits 1 when something differs
const fs = require('fs'), path = require('path');
const { VERSION } = require('../lib/version');
const ROOT = path.join(__dirname, '..'), DIR = 'integrations';
const PLUGINS = ['claude-code', 'codex', 'agent-plugin'];
const MANIFESTS = ['claude-code/.claude-plugin/plugin.json', 'codex/.codex-plugin/plugin.json', 'agent-plugin/plugin.json'];

// [what it should hold, the file], paths from the root of the repository
function plan(root = ROOT) {
  const read = p => fs.readFileSync(path.join(root, p));
  const out = [];
  for (const p of PLUGINS) {
    out.push([read(`${DIR}/shared/roundhouse-mcp.js`), `${DIR}/${p}/roundhouse-mcp.js`]);
    out.push([read(`${DIR}/shared/SKILL.md`), `${DIR}/${p}/skills/local-models/SKILL.md`]);
  }
  out.push([read('installer/icons/roundhouse-512.png'), `${DIR}/claude-code/.claude-plugin/icon.png`]);
  for (const p of ['codex', 'agent-plugin']) out.push([read('installer/icons/roundhouse-128.png'), `${DIR}/${p}/assets/icon.png`]);
  for (const m of MANIFESTS) out.push([Buffer.from(`${JSON.stringify({ ...JSON.parse(read(`${DIR}/${m}`)), version: VERSION }, null, 2)}\n`), `${DIR}/${m}`]);
  return out;
}
const differs = (root = ROOT) => plan(root).filter(([want, file]) => { try { return !fs.readFileSync(path.join(root, file)).equals(want); } catch { return true; } });

module.exports = { plan, differs, PLUGINS };
if (require.main === module) {
  const todo = differs();
  if (process.argv.includes('--check')) {
    for (const [, file] of todo) console.log(`${file} differs from its source. Run: node scripts/build-integrations.js`);
    process.exitCode = todo.length ? 1 : 0;
  } else for (const [want, file] of todo) { fs.mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true }); fs.writeFileSync(path.join(ROOT, file), want); console.log(`wrote ${file}`); }
}
