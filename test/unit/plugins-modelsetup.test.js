'use strict';
// Checks over every shipped plug-in file, for engines that are set up once per model (spec section 23) and for what a
// start command may contain. Each plug-in is read as written, with its "windows", "linux" and "mac" blocks.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { START_VARS } = require('../../lib/runner');

const DIR = path.join(__dirname, '..', '..', 'engines');
const CASES = path.join(__dirname, '..', 'fixtures', 'setups');
const plugins = fs.readdirSync(DIR).filter(f => f.endsWith('.json')).map(f => ({ f, m: JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8').replace(/^\uFEFF/, '')) }));
// the plug-in as each system sees it: its own fields with one system's block over them
const views = m => [m, ...['windows', 'linux', 'mac'].filter(k => m[k] && typeof m[k] === 'object').map(k => ({ ...m, ...m[k] }))];

test('every engine whose install sets up a model in a window says where the setup writes its settings files ("modelSetup")', () => {
  const missing = [];
  for (const { f, m } of plugins) for (const v of views(m)) {
    const a = v.install && v.install.auto;
    if (a && Array.isArray(a.models) && a.models.some(s => s && s.window) && !v.modelSetup) missing.push(f);
  }
  assert.deepStrictEqual([...new Set(missing)], []);
});

test('a model\'s setup window is never soft and has no "expect" when the plug-in has "modelSetup"', () => {
  for (const { f, m } of plugins) for (const v of views(m)) {
    if (!v.modelSetup) continue;
    for (const s of ((v.install && v.install.auto && v.install.auto.models) || []).filter(s => s && s.window)) {
      assert.ok(!s.soft, `${f}: the setup window is soft`); assert.ok(!('expect' in s), `${f}: the setup window has "expect"`);
    }
  }
});

test('every engine with "modelSetup" has a fixture case, and starts with {config}', () => {
  for (const { f, m } of plugins) for (const v of views(m)) {
    if (!v.modelSetup) continue;
    const id = m.id || path.basename(f, '.json');
    const dir = path.join(CASES, id);
    const cases = fs.existsSync(dir) ? fs.readdirSync(dir).filter(c => fs.existsSync(path.join(dir, c, 'case.json'))) : [];
    assert.ok(cases.length, `${f} has "modelSetup" but no case in test/fixtures/setups/${id}/<case>/case.json`);
    assert.ok((v.command || []).some(c => String(c).includes('{config}')), `${f}: its command has no {config}`);
  }
});

// A start command runs the engine; finding files is RoundHouse's job (modelSetup, logFiles), where it is tested once.
// A script inside a command that looks through folders is untested code that guesses at another program's layout.
// Allowed here, with the reason, only where nothing else can do it.
const KYOJIN = 'Started through wsl.exe, so RoundHouse\'s own search cannot see the Linux folders: the script finds Kyojin\'s checkout inside WSL '
  + 'and checks that its compiled extension (exllamav3_ext*.so) is there. It picks no model and no settings file: the model is passed as {model_wsl}.';
const MAY_GLOB = new Map([['kyojin-flint-wsl', KYOJIN], ['kyojin-qwen-wsl', KYOJIN]]);
const GLOBS = /\bglob\(|\.glob\(|iterdir\(|listdir\(|scandir\(|os\.walk\(|readdirSync|Get-ChildItem|\bls\s+[^|;]*\*|\bdir\s+\/b\b|\bfind\s+\S+\s+-name\b/;
test('no shipped start command carries a script that looks through folders for files', () => {
  const found = [];
  for (const { f, m } of plugins) for (const v of views(m)) {
    const text = (v.command || []).map(String).join('\n');
    if (GLOBS.test(text) && !MAY_GLOB.has(m.id)) found.push(f);
  }
  assert.deepStrictEqual([...new Set(found)], []);
});

test('no plug-in says "not run on this computer" in its notes: "verified" (spec section 25) says it instead', () => {
  const found = [];
  for (const { f, m } of plugins) for (const v of views(m)) if (/not run on this computer/i.test(String(v.notes || ''))) found.push(f);
  assert.deepStrictEqual([...new Set(found)], []);
});

test('every placeholder in "logFiles" is one a start fills in', () => {
  const known = new Set(START_VARS);
  for (const { f, m } of plugins) for (const v of views(m)) {
    for (const p of v.logFiles || []) for (const [, k] of String(p).matchAll(/\{([\w.]+)\}/g)) assert.ok(known.has(k), `${f}: {${k}} in logFiles "${p}" is never filled`);
  }
});

test('a plug-in that uses {engine_dir} names the files that mark that folder ("engineDir"), and none uses a fixed depth for it', () => {
  for (const { f, m } of plugins) for (const v of views(m)) {
    const text = JSON.stringify({ ...v, notes: undefined, install: undefined });
    if (text.includes('{engine_dir}')) assert.ok(Array.isArray(v.engineDir) && v.engineDir.length, `${f} uses {engine_dir} without "engineDir"`);
    if (v.modelSetup) assert.ok(!text.includes('{exe_dir}/../..'), `${f}: use {engine_dir} instead of {exe_dir}/../..`);
  }
});

test('a shipped plug-in\'s "verified" is false (written from source, never run) or says when, on which version and what was run', () => {
  for (const { f, m } of plugins) for (const v of views(m)) {
    if (!('verified' in v)) continue;
    const ok = v.verified === false || (v.verified && /^\d{4}-\d{2}-\d{2}$/.test(v.verified.on) && typeof v.verified.version === 'string' && typeof v.verified.what === 'string');
    assert.ok(ok, `${f}: "verified" is neither false nor a record`);
  }
});
