'use strict';
// "How it loads" for service engines (spec section 28.1): the roles of Ollama, LM Studio and Docker Model Runner read
// from their own plug-in files (no service needed), what their load request and every request carry, and a wrong
// "roles", "service.readback", "service.wide" or option "key"/"everyRequest" marking the plug-in as broken.
require('../setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const roles = require('../../lib/roles');
const engines = require('../../lib/engines');
const services = require('../../lib/services');

const DIR = path.join(__dirname, '..', '..', 'engines');
const plugin = (id, os = 'windows') => { const raw = JSON.parse(fs.readFileSync(path.join(DIR, `${id}.json`), 'utf8')); return { ...raw, ...(raw[os] && typeof raw[os] === 'object' ? raw[os] : {}) }; };
const short = e => (e.state === 'option' ? `set:${e.flags.join('+')}` : e.state === 'service' ? `service:${e.where}` : e.why ? `none:${e.why}` : undefined);
const table = m => Object.fromEntries(Object.entries(roles.resolve(m, engines.withFeatured(m, (m.options || []).map(o => ({ aliases: [], desc: '', ...o }))))).map(([k, e]) => [k, short(e)]).filter(([, v]) => v));

test('Ollama: GPU layers and unload when idle are set for each load; context, requests at once and the KV cache are its own', () => {
  for (const os of ['windows', 'linux']) {
    const m = plugin('ollama', os);
    const t = table(m);
    assert.deepStrictEqual(Object.keys(t).sort(), ['context', 'gpuLayers', 'idleUnload', 'kvType', 'parallel', 'projector', 'threads']);
    assert.strictEqual(t.gpuLayers, 'set:num_gpu');
    assert.strictEqual(t.idleUnload, 'set:keep_alive');
    assert.strictEqual(t.context, 'service:OLLAMA_CONTEXT_LENGTH');
    assert.strictEqual(t.parallel, 'service:OLLAMA_NUM_PARALLEL');
    assert.strictEqual(t.kvType, 'service:OLLAMA_KV_CACHE_TYPE');
    assert.match(t.threads, /^none:Requests through Ollama's OpenAI-style address cannot carry it/);
    assert.match(roles.resolve(m, m.options).context.why, /cannot carry a context length/);
    assert.strictEqual(roles.checkPlugin(m.roles, true), null);
    assert.strictEqual(roles.checkReadback(m.service.readback, true), null);
    // the load request: GPU layers inside "options", unload when idle at the top in place of -1
    const body = services.fillBody(m.service.load.body, { service_model: 'qwen3:8b' }, services.optionObject({ num_gpu: '20', keep_alive: '600' }, m.options));
    assert.deepStrictEqual(body, { model: 'qwen3:8b', keep_alive: 600, options: { num_gpu: 20 } });
    assert.deepStrictEqual(services.fillBody(m.service.load.body, { service_model: 'qwen3:8b' }, services.optionObject({}, m.options)), { model: 'qwen3:8b', keep_alive: -1 });
    // and every request: keep_alive only (a request through the OpenAI-style address has no field for num_gpu)
    assert.deepStrictEqual(services.requestFields({ num_gpu: '20', keep_alive: '600' }, m.options), { keep_alive: 600 });
    assert.deepStrictEqual(m.service.readback, { from: 'loaded', context: 'context_length', memory: { gpu: 'size_vram', total: 'size' } });
    assert.deepStrictEqual(m.service.wide.settings.map(s => s.name), ['OLLAMA_FLASH_ATTENTION', 'OLLAMA_MAX_LOADED_MODELS']);
    for (const k of ['windows', 'linux', 'mac']) assert.match(m.service.wide.how[k], /\{name\}/);
  }
  // a model's context length is not sent to Ollama, and the start sheet says why
  const m = plugin('ollama'); const r = roles.resolve(m, m.options);
  assert.deepStrictEqual(roles.notApplied(r, { context: 32768, idleUnload: 600 }, 'Ollama').map(x => x.text), ['Context length: Ollama sets it itself, for all its models, so it is not sent.']);
  assert.deepStrictEqual(roles.prepare({ resolved: r, loads: { context: 32768, idleUnload: 600 } }).values, { keep_alive: '600' });
});

test('LM Studio: every lms load setting is set for each load, and what lms load has no setting for says so', () => {
  const m = plugin('lm-studio');
  assert.deepStrictEqual(table(m), { context: 'set:--context-length', gpuOffload: 'set:--gpu', parallel: 'set:--parallel', threads: 'none:lms load has no setting for it.',
    kvType: 'none:lms load has no setting for it.', draftModel: "none:lms load takes a draft model by LM Studio's own model key, with --speculative-draft-simple, which RoundHouse does not pass yet.", idleUnload: 'set:--ttl' });
  assert.deepStrictEqual(m.service.readback, { from: 'loaded', context: 'contextLength' });
  assert.deepStrictEqual(services.optionArgs({ '--context-length': '32768', '--gpu': 'max', '--ttl': '600' }, m.options), ['--context-length', '32768', '--gpu', 'max', '--ttl', '600']);
});

test('Docker Model Runner: its docker model configure values are its own, read from GET /engines/_configure', () => {
  for (const os of ['windows', 'linux']) {
    const m = plugin('docker-model-runner', os);
    const r = roles.resolve(m, []);
    assert.deepStrictEqual(table(m), { context: 'service:--context-size', gpuMemory: 'service:--gpu-memory-utilization', idleUnload: 'service:--keep-alive' });
    assert.deepStrictEqual(r.context.read, { http: 'GET /engines/_configure?model={service_model}', value: '0.Config.context-size' });
    assert.strictEqual(m.service.wide.perModel, true);
    assert.match(m.service.wide.how, /docker model configure \{name\}/);
  }
});

test('a wrong service "roles", "service.readback", "service.wide" or option "key" marks the plug-in as broken, with the reason', () => {
  const base = () => ({ id: 'x', kind: 'service', formats: ['x'], options: [{ flag: 'num_ctx', key: 'options.num_ctx', type: 'number' }], service: { load: { http: 'POST /load' } } });
  const load = change => () => { const m = base(); change(m); return engines._normalize(m, 'x.json'); };
  assert.ok(load(m => { m.roles = { context: 'num_ctx', parallel: { service: 'X_PARALLEL', read: { http: 'GET /config', value: 'parallel' } } }; m.service.readback = { from: 'loaded', memory: { gpu: 'vram', total: 'size' } }; m.service.wide = { perModel: false, how: { windows: 'Set {name}.' }, settings: [{ name: 'X_FLASH', label: 'Flash attention' }] }; })());
  assert.throws(load(m => { m.roles = { parallel: { service: 'X', read: { http: 'POST /config', value: 'p' } } }; }), /"read" must say where the service shows its value without changing anything/);
  assert.throws(load(m => { m.roles = { parallel: { flag: '--x', read: { http: 'GET /c', value: 'p' } } }; }), /"read" goes with "service"/);
  assert.throws(load(m => { m.service.readback = { from: 'loaded', memory: { gpu: 'vram' } }; }), /"memory" that must give the dotted paths/);
  assert.throws(load(m => { m.service.readback = { from: 'loaded', memory: 'vram' }; }), /"memory"/);
  assert.throws(load(m => { m.service.wide = { settings: [] }; }), /"service.wide" needs "how"/);
  assert.throws(load(m => { m.service.wide = { how: { amiga: 'x' } }; }), /needs "how"/);
  assert.throws(load(m => { m.service.wide = { how: 'Set {name}.', settings: [{ name: 'X' }] }; }), /"settings" that must each give a "name"/);
  assert.throws(load(m => { m.service.wide = { how: 'Set {name}.', perModel: 'yes' }; }), /"perModel"/);
  assert.throws(load(m => { m.options[0].key = 'options..num ctx'; }), /"key" that must be a field name/);
  assert.throws(load(m => { m.options[0].everyRequest = true; }), /"everyRequest"/, 'a dotted key cannot go in every request');
  assert.throws(() => engines._normalize({ id: 'p', command: ['{exe}'], options: [{ flag: '--a', everyRequest: true }] }, 'p.json'), /only a service's option/);
  assert.throws(() => engines._normalize({ id: 'p', command: ['{exe}'], roles: { context: 'num_ctx' } }, 'p.json'), /"context" must be a flag/, 'a process engine still names flags');
  assert.throws(() => engines._normalize({ id: 'p', command: ['{exe}'], roles: { context: { service: 'X', read: { http: 'GET /c', value: 'v' } } } }, 'p.json'), /only a service engine can have/);
});

test('a dotted option key puts the value inside that object of the body', () => {
  const opts = [{ flag: 'num_ctx', key: 'options.num_ctx', type: 'number' }, { flag: 'think', key: 'think', type: 'bool' }, { flag: 'a', key: 'x.y.z' }];
  assert.deepStrictEqual(services.optionObject({ num_ctx: '8192', think: true, a: 'b' }, opts), { options: { num_ctx: 8192 }, think: true, x: { y: { z: 'b' } } });
});
