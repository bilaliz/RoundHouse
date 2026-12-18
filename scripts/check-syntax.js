'use strict';
// node --check on every JavaScript file in the app, and a parse of every plug-in file.
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const SKIP = new Set(['node_modules', 'data', '.git', 'docs']);
let bad = 0;
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (/\.(js|mjs)$/.test(e.name)) {
      try { execFileSync(process.execPath, ['--check', p], { stdio: 'pipe' }); } catch (err) { bad++; console.log(String(err.stderr || err.message)); }
    } else if (e.name.endsWith('.json') && !p.includes('package-lock')) {
      try { JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch (err) { bad++; console.log(`${p}: ${err.message}`); }
    }
  }
})(ROOT);
if (bad) process.exit(1);
console.log('syntax: clean');
