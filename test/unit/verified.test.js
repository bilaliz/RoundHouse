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
write('from-source', { command: ['{exe}', '-m', '{model}', '--port', '{port}'], verified: false });
write('per-model-false', { modelSetup: setup, verified: false });
write('not-bool', { command: ['{exe}', '-m', '{model}', '--port', '{port}'], verified: true });
write('bad-date', { modelSetup: setup, verified: { on: 'last week', version: '1', what: 'ran it' } });
write('no-what', { modelSetup: setup, verified: { on: '2026-12-20', version: '1' } });
write('service', { kind: 'service', service: { load: { method: 'POST', path: '/load' } }, engineDir: ['x'] });
write('service-false', { kind: 'service', service: { load: { method: 'POST', path: '/load' } }, verified: false });

write('wild-dir', { modelSetup: { ...setup, configs: '{exe_dir}/*/x-*.json' } });
write('bad-warn', { modelSetup: { ...setup, warnings: [{ has: 'api key', say: 'x' }] } });
write('good-warn', { modelSetup: { ...setup, warnings: [{ has: 'installer.api_key', say: '{file} sets a key.' }] } });

const find = id => engines.load().find(m => m.id === id);

test('"verified" is false, or says when, on which version and what was done; else the plug-in is broken with the reason', () => {
  assert.ok(!find('per-model-run').broken); assert.ok(!find('from-source').broken);
  for (const id of ['bad-date', 'no-what', 'not-bool']) assert.match(find(id).broken || '', /"verified" must be false .* or say when RoundHouse ran the engine/, id);
});

test('a plug-in that says "verified": false, or reads another program\'s files with no "verified", is labelled until it has run here', () => {
  const un = id => engines.unverified(find(id), false);
  assert.strictEqual(un('plain'), false, 'an ordinary plug-in is not labelled');
  assert.strictEqual(un('per-model'), true, 'modelSetup without verified');
  assert.strictEqual(un('per-model-run'), false, 'verified lifts it');
  assert.strictEqual(un('dir-only'), true, 'engineDir without verified');
  assert.strictEqual(un('from-source'), true, 'verified: false, written from the engine\'s source');
  assert.strictEqual(un('per-model-false'), true);
  assert.strictEqual(engines.unverified(find('from-source'), true), false, 'until a model has started with it here');
  assert.ok(!find('service').broken && !find('service-false').broken);
  assert.strictEqual(un('service'), false, 'a service with no "verified" is not labelled, whatever it names');
  assert.strictEqual(un('service-false'), true, 'a service that says "verified": false is labelled like any plug-in');
  assert.strictEqual(engines.unverified(find('service-false'), true), false, 'until a model has loaded with it here');
  assert.strictEqual(engines.unverified(find('per-model'), true), false, 'a successful start on this computer lifts it');
});

test('the shipped plug-ins: how many are labelled when nothing has run yet', () => {
  const dirShipped = path.join(__dirname, '..', '..', 'engines');
  const ids = fs.readdirSync(dirShipped).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(dirShipped, f), 'utf8')))
    .filter(m => engines.unverified({ ...m, kind: m.kind || 'process' }, false)).map(m => m.id).sort();
  assert.deepStrictEqual(ids, ['ace-step', 'chitu-wsl', 'colibri', 'comfyui', 'comfyui-own', 'ds4', 'ds4-wsl', 'fish-speech-docker', 'kyojin-flint-wsl', 'kyojin-qwen-wsl', 'lightx2v-docker', 'lightx2v-image-docker', 'magnitude', 'mineru', 'mlx-lm', 'omlx', 'pocket-tts', 'polystrata', 'project-maya', 'sglang-diffusion', 'sglang-diffusion-docker', 'sglang-diffusion-wsl', 'sie', 'sie-docker', 'speedy', 'vllm-omni', 'vllm-omni-docker', 'vllm-omni-wsl', 'whisperlive-docker']);
});

test('"modelSetup": a "*" only in the file name of "configs", and "warnings" as { has, say }', () => {
  assert.match(find('wild-dir').broken || '', /may have "\*" only in the file name/);
  assert.match(find('bad-warn').broken || '', /"warnings" must list/);
  assert.ok(!find('good-warn').broken);
});
