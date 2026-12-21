'use strict';
// What lib/modelsetup.js shows the user must not depend on the computer it runs on. CI once passed on Windows and failed
// on Linux because a settings file's name was taken with the host's path.basename, which on Linux leaves C:\maya\x.json
// whole. So every answer here is worked out twice in the same process: by the module as loaded, and by a second copy
// whose require('path') is the other computer's (path.posix on Windows, path.win32 on Linux). The two must agree, for
// Windows-style and Linux-style inputs alike, and a shown file name is always the bare name. A source check keeps every
// use of the host's path module inside the module's one section for files on this computer.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), Module = require('module');

const FILE = require.resolve('../../lib/modelsetup');
const MS = require(FILE);
// lib/modelsetup.js again, with the other computer's path module; its own dependencies stay as loaded
function asOtherHost() {
  const other = path === path.win32 ? path.posix : path.win32;
  const kept = require.cache[FILE]; delete require.cache[FILE];
  const load = Module._load;
  Module._load = function (request, parent) {
    if ((request === 'path' || request === 'node:path') && parent && parent.filename === FILE) return other;
    return load.apply(this, arguments);
  };
  try { return require(FILE); } finally { Module._load = load; require.cache[FILE] = kept; }
}
const OTHER = asOtherHost();

const STYLES = [
  ['Windows', { root: 'C:\\project-maya', models: 'C:\\models\\rh-no-such', j: (...a) => a.join('\\') }],
  ['Linux', { root: '/opt/project-maya', models: '/mnt/models/rh-no-such', j: (...a) => a.join('/') }],
];
const spec = { configs: 'x', names: ['arg:--model', '{installer.gguf_dir}'], how: 'START-MAYA.bat --setup', warnings: [{ has: 'api_key', say: '{file} sets an API key ($&).' }] };
const maya = { id: 'project-maya', name: 'Project Maya', kind: 'process', modelSetup: spec };
const at = Date.parse('2026-12-20T12:00:00');

// Everything the user sees for one style of input, from one copy of the module.
function shown(M, S) {
  const cfg = n => S.j(S.root, `maya-${n}.json`);
  const glm = { id: 'glm', name: 'GLM', file: S.j(S.models, 'GLM', 'GLM.gguf'), format: 'gguf' };
  const ds = { id: 'ds', name: 'DS', file: S.j(S.models, 'DS', 'ds.gguf'), format: 'gguf' };
  const two = { id: 'two', name: 'Two', file: S.j(S.models, 'Shared', 'two.gguf'), format: 'gguf' };
  const three = { id: 'three', name: 'Three', file: S.j(S.models, 'Shared', 'three.gguf'), format: 'gguf' };
  const models = [glm, ds, two, three];
  const configs = [
    { file: cfg('ds'), mtime: 1, json: { args: ['--model', ds.file] } },
    { file: cfg('elsewhere'), mtime: 2, json: { args: ['--model', S.j(S.models, 'Elsewhere', 'x.gguf')] } },
    { file: cfg('shared'), mtime: 3, json: { installer: { gguf_dir: S.j(S.models, 'Shared') } } },
    { file: cfg('broken'), mtime: 4, json: null, error: 'It could not be read: Unexpected end of JSON input.' },
    { file: cfg('empty'), mtime: 5, json: { args: [] } },
    { file: cfg('glm'), mtime: 6, json: { args: ['--model', glm.file], api_key: 'k' } },
  ];
  const opts = { models, roots: [S.models], records: {}, configs };
  const strip = r => { const { looked: _l, ...rest } = r; return rest; };     // "looked" is where this computer looks
  const ready = M.readiness(maya, cfg('exe'), glm, opts);
  const needs = M.readiness(maya, cfg('exe'), two, { ...opts, configs: configs.filter(c => c.file !== cfg('glm')) });
  const looked = [{ name: 'maya-*.json', dir: S.root }];
  const results = {
    ready, 'ready (record)': { state: 'ready', via: 'record', config: cfg('glm'), recordedAt: at },
    'needs-setup': { ...needs, looked }, 'needs-setup (none)': { state: 'needs-setup', looked, found: [] },
    'no-engine-dir': { state: 'no-engine-dir', exeDir: S.j(S.root, 'bin'), marks: ['maya.py'] }, 'no-file': { state: 'no-file' },
    gone: { state: 'gone', config: cfg('old'), recordedAt: at }, 'set-up': { state: 'set-up', config: cfg('glm'), model: glm },
    already: { state: 'already', config: cfg('glm') },
    'other-model': { state: 'other-model', config: cfg('ds'), other: ds, files: [{ file: cfg('ds'), names: M.namesOf(spec, configs[0]) }] },
    unlinked: { state: 'unlinked', files: [{ file: cfg('elsewhere'), names: M.namesOf(spec, configs[1]) }] },
    unreadable: { state: 'unreadable', config: cfg('broken'), error: configs[3].error },
    nothing: { state: 'nothing', looked, since: at, log: S.j(S.root, 'maya-setup.log') },
  };
  return {
    said: Object.fromEntries(Object.entries(results).map(([k, r]) => [k, M.describe(r, maya, glm)])),
    warnings: configs.map(c => M.warningsFor(spec, c)),
    names: configs.map(c => M.namesOf(spec, c)),
    ready: strip(ready), needs: strip(needs),
  };
}

for (const [label, S] of STYLES) {
  test(`what the user is shown is the same on Windows and Linux (${label} paths)`, () => {
    const here = shown(MS, S), there = shown(OTHER, S);
    assert.deepStrictEqual(there, here, 'the module with the other computer\'s path module says something else');
    // shown file names are bare names, never the whole path, whatever the style
    assert.deepStrictEqual(here.warnings.flat(), ['maya-glm.json sets an API key ($&).']);
    const name = /maya-[a-z]+\.json/g;
    for (const [k, said] of Object.entries(here.said)) {
      assert.ok(said, `${k} says something`);
      for (const m of said.matchAll(name)) {
        const before = said.slice(0, m.index);
        if (k.startsWith('ready')) continue;                                   // "Starting with <the whole path>"
        assert.ok(!before.endsWith('\\') && !before.endsWith('/'), `${k}: ${m[0]} is shown as a bare name: "${said}"`);
      }
    }
    assert.match(here.said['needs-setup'], /found 5, none of them for this model: maya-ds\.json, for another model: .*ds\.gguf; maya-elsewhere\.json, which names .*x\.gguf, no model in your library; maya-shared\.json, which names .*Shared, in this model's folder.*; maya-broken\.json \(It could not be read: Unexpected end of JSON input\); maya-empty\.json, which names no model/);
    assert.match(here.said.nothing, /keeps its own log in maya-setup\.log\./);
    // the names a file gives, and the file a model is ready with, are paths in the input's own style
    const sep = label === 'Windows' ? '\\' : '/';
    assert.strictEqual(here.ready.state, 'ready'); assert.strictEqual(here.ready.config, S.j(S.root, 'maya-glm.json'));
    assert.deepStrictEqual(here.ready.warnings, ['maya-glm.json sets an API key ($&).']);
    for (const n of here.names.flat()) assert.ok(n.path.startsWith(S.models) && !n.path.includes(sep === '\\' ? '/' : '\\'), n.path);
    assert.strictEqual(here.needs.state, 'needs-setup'); assert.strictEqual(here.needs.found.length, 5);
  });
}

test('a name of no style is shown the same on every computer', () => {
  for (const M of [MS, OTHER]) {
    assert.deepStrictEqual(M.warningsFor(spec, { file: 'maya\\x.json', json: { api_key: 'k' } }), ['x.json sets an API key ($&).']);
    assert.deepStrictEqual(M.warningsFor(spec, { file: 'maya/x.json', json: { api_key: 'k' } }), ['x.json sets an API key ($&).']);
    assert.deepStrictEqual(M.namesOf(spec, { file: 'x.json', json: { args: ['--model', '\\models\\x.gguf'] } }), [], 'a relative file and a name of no style: nothing');
  }
});

// ---- the source check ----
// Outside the section that starts "---- this computer's own paths" and ends "---- end of this computer's own paths",
// lib/modelsetup.js may name path.win32 and path.posix, and nothing else of the host's path module: no path.<fn>, no
// bare "path" as a value, and HOST (the host's style) only to compare with. A path from anywhere but this computer's disk
// goes through styleOf / nameOf; a file on this computer through "disk".
function strays(src) {
  const lines = src.split(/\r?\n/);
  const start = lines.findIndex(l => /^\/\/ ---- this computer's own paths/.test(l)), end = lines.findIndex(l => /^\/\/ ---- end of this computer's own paths/.test(l));
  if (start < 0 || end < start) return ['the section "---- this computer\'s own paths" ... "---- end of this computer\'s own paths" is missing'];
  const out = [];
  let inBlock = false;
  lines.forEach((raw, i) => {
    if (i >= start && i <= end) return;
    let l = raw;
    if (inBlock) { const e = l.indexOf('*/'); if (e < 0) return; l = l.slice(e + 2); inBlock = false; }
    l = l.replace(/\/\*.*?\*\//g, '');
    const b = l.indexOf('/*'); if (b >= 0) { l = l.slice(0, b); inBlock = true; }
    l = l.replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/(^|\s)\/\/.*$/, '$1');       // strings and comments say "path" in words
    const bad = /(?<![\w.$])path\.(?!win32\b|posix\b)[A-Za-z_$]/.test(l) || /(?<![\w.$`])path\b(?!\.(?:win32|posix)\b)(?!\s*:(?!:))/.test(l.replace(/`[^`]*`/g, '``'))
      || /(?<![\w.$])HOST\.[A-Za-z_$]/.test(l);
    if (bad) out.push(`${i + 1}: ${raw.trim()}`);
  });
  return out;
}
test('lib/modelsetup.js uses the host\'s path module only in its section for files on this computer', () => {
  assert.deepStrictEqual(strays(fs.readFileSync(FILE, 'utf8')), [], 'use styleOf / nameOf for a path that may be of the other style, or disk.* for a file on this computer');
});
test('the source check finds a host path call, a bare host path module and a call on HOST', () => {
  const sec = "// ---- this computer's own paths\nconst path = require('path');\n// ---- end of this computer's own paths\n";
  assert.deepStrictEqual(strays(`${sec}const a = 1; // path.basename(x) in words\nconst s = 'path.join';\n`), []);
  assert.deepStrictEqual(strays(`${sec}const P = path.win32; const o = { path: 1 }; x.path.basename;\n`), []);
  assert.strictEqual(strays(`${sec}const n = path.basename(f);\n`).length, 1);
  assert.strictEqual(strays(`${sec}const P = styleOf(f) || path;\n`).length, 1);
  assert.strictEqual(strays(`${sec}const n = HOST.basename(f);\n`).length, 1);
  assert.strictEqual(strays("const path = require('path');\nconst n = path.basename(f);\n").length, 1, 'no section');
});
