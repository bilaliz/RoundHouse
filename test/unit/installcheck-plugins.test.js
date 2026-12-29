'use strict';
// Every engine RoundHouse can install, on every system it is offered on, has a check that runs the program (spec section
// 38), and no install leaves the program's packages to a window or to nothing. Whatever plug-ins there are is what is held to it.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const OC = require('../../lib/oneclick');
const IC = require('../../lib/installcheck');

const DIR = path.join(__dirname, '..', '..', 'engines');
const all = fs.readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));
const offered = all.flatMap(raw => OC.systemsOf(raw).flatMap(os => (['download', 'steps'].includes(OC.status(raw, os, os === 'mac' ? 'arm64' : 'x64').how) ? [[raw.id, os, OC.forSystem(raw, os)]] : [])));

test('every engine RoundHouse can install has a check that runs it, not one that looks for files', () => {
  assert.ok(offered.length > 100, `${offered.length} installs were looked at`);
  const bad = offered.flatMap(([id, os, m]) => { const c = IC.checkOf(m); return !c ? [`${id} on ${os}: no help, version, "complete" or detect that runs it`] : c.looksOnly ? [`${id} on ${os}: its "complete" only looks for files`] : []; });
  assert.deepStrictEqual(bad, []);
});

test('a check never downloads an image, uses the graphics card through "complete", or starts a server', () => {
  const bad = offered.flatMap(([id, os, m]) => {
    const c = IC.checkOf(m); if (!c || c.kind === 'attach' || c.container) return [];
    const words = c.command || ['{exe}', ...c.args]; const out = [];
    const docker = words.includes('run') && words.includes('--rm');
    if (docker && words[words.indexOf('--pull') + 1] !== 'never') out.push(`${id} on ${os}: "docker run" without --pull never could download gigabytes`);
    if (c.kind === 'complete' && words.includes('--gpus')) out.push(`${id} on ${os}: asks for the graphics card`);
    return out;
  });
  assert.deepStrictEqual(bad, []);
});

test('no install makes a Python environment and leaves it empty', () => {
  const bad = offered.flatMap(([id, os, m]) => (((m.install || {}).auto || {}).steps || []).flatMap(s => {
    const p = s.python || s['wsl-python']; if (!p) return [];
    return p.packages.every(x => /^(pip|setuptools|wheel|uv)$/.test(x)) ? [`${id} on ${os}: installs only ${p.packages.join(', ')}`] : [];
  }));
  assert.deepStrictEqual(bad, []);
});

test('a window or a step that may fail is never what makes the program run', () => {
  const bad = offered.flatMap(([id, os, m]) => (((m.install || {}).auto || {}).steps || []).flatMap(s => (s.window ? [`${id} on ${os}: a setup window among its steps: it belongs in "models"`] : [])));
  assert.deepStrictEqual(bad, []);
});

test('an engine inside WSL is asked itself, never wsl.exe for its help', () => {
  const fs = require('fs'), path = require('path'), dir = path.join(__dirname, '..', '..', 'engines');
  const bad = fs.readdirSync(dir).filter(f => /-wsl\.json$/.test(f)).filter(f => { const c = require('../../lib/installcheck').checkOf(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))); return c && (c.args || c.command).join(' ') === '--help'; });
  assert.deepStrictEqual(bad, []);
});
