'use strict';
// "verified" (spec section 25): which plug-ins are labelled "Not yet run by RoundHouse" and never picked by themselves.
require('../setup');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-verified-'));
const shipped = path.join(dir, 'shipped');
fs.mkdirSync(shipped); process.env.ROUNDHOUSE_ENGINES = shipped; process.env.ROUNDHOUSE_USER_ENGINES = path.join(dir, 'yours');
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const test = require('node:test');
const assert = require('node:assert');
const engines = require('../../lib/engines');

const base = id => ({ id, name: id, formats: ['gguf'], command: ['{exe}', '--config', '{config}', '--port', '{port}'] });
const setup = { configs: '{exe_dir}/x-*.json', names: ['arg:--model'] };
const write = (id, extra) => fs.writeFileSync(path.join(shipped, `${id}.json`), JSON.stringify({ ...base(id), ...extra }));
write('plain', { command: ['{exe}', '-m', '{model}', '--port', '{port}'] });
write('per-model', { modelSetup: setup });
write('per-model-run', { modelSetup: setup, verified: { on: '2026-12-20', version: '1.2.21', what: 'set up and started GLM-5.3-Flash Maya-XS' } });
write('dir-only', { engineDir: ['serve/server.py'], command: ['{exe}', '{engine_dir}/serve/server.py', '-m', '{model}', '--port', '{port}'] });
write('chitu-wsl', { command: ['{exe}', '-m', '{model}', '--port', '{port}'] });
write('bad-date', { modelSetup: setup, verified: { on: 'last week', version: '1', what: 'ran it' } });
write('no-what', { modelSetup: setup, verified: { on: '2026-12-20', version: '1' } });
write('service', { kind: 'service', service: { load: { method: 'POST', path: '/load' } }, engineDir: ['x'] });

const find = id => engines.load().find(m => m.id === id);

test('"verified" must say when, on which version and what was done; else the plug-in is broken with the reason', () => {
  assert.ok(!find('per-model-run').broken);
  for (const id of ['bad-date', 'no-what']) assert.match(find(id).broken || '', /"verified" must say when RoundHouse ran the engine/, id);
});

test('only plug-ins that read another program\'s files, or are on the from-source list, are labelled until verified or run here', () => {
  const un = id => engines.unverified(find(id), false);
  assert.strictEqual(un('plain'), false, 'an ordinary plug-in is not labelled');
  assert.strictEqual(un('per-model'), true, 'modelSetup without verified');
  assert.strictEqual(un('per-model-run'), false, 'verified lifts it');
  assert.strictEqual(un('dir-only'), true, 'engineDir without verified');
  assert.strictEqual(un('chitu-wsl'), true, 'written from source, on the list');
  assert.strictEqual(un('service'), false, 'a service is never labelled');
  assert.strictEqual(engines.unverified(find('per-model'), true), false, 'a successful start on this computer lifts it');
});

test('the shipped plug-ins: how many are labelled when nothing has run yet', () => {
  const dirShipped = path.join(__dirname, '..', '..', 'engines');
  const ids = fs.readdirSync(dirShipped).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(dirShipped, f), 'utf8')))
    .filter(m => engines.unverified({ ...m, kind: m.kind || 'process' }, false)).map(m => m.id).sort();
  assert.deepStrictEqual(ids, ['chitu-wsl', 'kyojin-flint-wsl', 'kyojin-qwen-wsl', 'polystrata', 'project-maya', 'speedy']);
});
