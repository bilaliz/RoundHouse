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

// (a window that downloads a model, checked by the file it writes with "expect", writes no settings file: DwarfStar's)
test('every engine whose install sets up a model in a window says where the setup writes its settings files ("modelSetup")', () => {
  const missing = [];
  for (const { f, m } of plugins) for (const v of views(m)) {
    const a = v.install && v.install.auto;
    if (a && Array.isArray(a.models) && a.models.some(s => s && s.window && !s.expect) && !v.modelSetup) missing.push(f);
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

// Spec section 23, "settings": what a settings file holds, shown read-only. Every "read" is one RoundHouse can read,
// and the recorded settings files give the values the fixtures say (missing ones are left out, never guessed).
test('"modelSetup.settings": every read parses, and the recorded settings files give the values expected', () => {
  const MS = require('../../lib/modelsetup');
  for (const { f, m } of plugins) for (const v of views(m)) {
    const items = v.modelSetup && v.modelSetup.settings ? v.modelSetup.settings.items : [];
    for (const it of items) assert.ok(MS.isRead(it.read), `${f}: ${it.read}`);
  }
  let checked = 0;
  for (const engine of fs.readdirSync(CASES)) for (const name of fs.readdirSync(path.join(CASES, engine))) {
    const dir = path.join(CASES, engine, name); const c = JSON.parse(fs.readFileSync(path.join(dir, 'case.json'), 'utf8'));
    if (!c.settings) continue;
    const spec = JSON.parse(fs.readFileSync(path.join(DIR, `${engine}.json`), 'utf8')).modelSetup;
    for (const [file, want] of Object.entries(c.settings)) {
      const got = MS.settingsOf(spec, JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
      assert.deepStrictEqual(Object.fromEntries(got.items.map(x => [x.key, x.value])), want.items, `${engine}/${name}/${file}`);
      assert.deepStrictEqual(got.answers, want.answers, `${engine}/${name}/${file} answers`);
      checked++;
    }
  }
  assert.ok(checked >= 3);
  const glm = MS.settingsOf({ settings: { items: [{ key: 'context', label: 'Context length', read: 'arg:--max-context', type: 'number', unit: 'tokens' }] } },
    JSON.parse(fs.readFileSync(path.join(CASES, 'project-maya', 'real-glm-quant', 'maya-maya-xs-iq1_s.json'), 'utf8')));
  assert.deepStrictEqual(glm.items, [{ key: 'context', label: 'Context length', value: 131072, unit: 'tokens' }]);
  assert.deepStrictEqual(MS.settingsOf({ settings: { items: [{ key: 'x', label: 'X', read: 'arg:--nowhere' }, { key: 'y', label: 'Y', read: '{no.such}' }] } }, { args: [] }).items, []);
  assert.ok(!MS.isRead('{a} and {b}') && !MS.isRead('--max-context') && MS.isRead('{sampling.temperature}'));
});

test('a "modelSetup.settings" item RoundHouse cannot read marks the plug-in as broken, with the reason', () => {
  const engines = require('../../lib/engines');
  const load = settings => () => engines._normalize({ id: 'x', command: ['{exe}', '--config', '{config}', '--port', '{port}'], modelSetup: { configs: '{exe_dir}/x-*.json', names: ['arg:--model'], settings } }, 'x.json');
  assert.throws(load({ items: [{ key: 'c', label: 'C', read: '--max-context' }] }), /cannot read: "--max-context"/);
  assert.throws(load({ items: [{ answer: 'colour', read: '{sampling.x}' }] }), /answer setting RoundHouse does not have: colour/);
  assert.throws(load({ items: [{ read: 'arg:--x' }] }), /"key" and a plain "label"/);
  assert.throws(load({}), /must have "items"/);
  assert.ok(load({ items: [{ key: 'c', label: 'C', read: 'arg:--max-context', unit: 'tokens' }, { answer: 'temperature', read: '{sampling.temperature}' }] })());
});
