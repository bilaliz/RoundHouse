'use strict';
// The API for panels and plug-ins inside coding tools (docs/CODING-TOOLS.md): summary, start, stop.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { startHub, waitFor, tinyGguf } = require('../harness');

test('summary, start by name with a wait, stop, and refusals in one sentence', { timeout: 60000 }, async t => {
  const hub = await startHub(); t.after(() => hub.stop());
  const no = async (p, body, status, words) => { const e = await hub.api(p, { method: 'POST', body }).then(() => assert.fail('was not refused'), x => x); assert.strictEqual(e.status, status, e.message); assert.match(e.body.error, words); assert.doesNotMatch(e.body.error, /\n|undefined| at /); };

  let s = await hub.api('tools/summary');
  assert.strictEqual(s.app.url, hub.base); assert.match(s.app.version, /^\d+\.\d+\.\d+/);
  assert.ok(s.memory.ram.totalMb > 0 && s.memory.ram.usedMb >= 0); assert.ok('gpu' in s.memory);
  assert.deepStrictEqual(s.running, []);
  const m = s.models.find(x => /tiny-test/i.test(x.name));
  assert.deepStrictEqual(Object.keys(m).sort(), ['context', 'engine', 'engineId', 'fit', 'id', 'kind', 'lastTps', 'maxContext', 'name', 'onDemandContext', 'running', 'sizeMb']);
  assert.deepStrictEqual([m.engineId, m.kind, m.fit, m.lastTps, m.running], ['fake', 'chat', 'fits', null, false]);
  assert.deepStrictEqual([m.context, m.onDemandContext, m.maxContext], [null, null, null], 'not known is said, not guessed');
  assert.ok(!fs.existsSync(path.join(hub.data, 'options')), 'the engine was not even asked for its list of settings');

  // the same key as the rest of /api
  assert.strictEqual((await fetch(`${hub.base}/api/tools/summary`)).status, 401);
  assert.strictEqual((await fetch(`${hub.base}/api/tools/start`, { method: 'POST', headers: { 'X-RoundHouse-Key': hub.key, Origin: 'http://elsewhere.example', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);

  await no('tools/start', {}, 400, /which model/);
  await no('tools/start', { model: 'nothing-like-this' }, 404, /No model here is called "nothing-like-this"\. Open Models/);
  await no('tools/start', { model: 'tiny' }, 404, /Did you mean/);
  await no('tools/start', { model: m.name, engine: 'nope' }, 404, /Leave the engine out/);
  await no('tools/stop', { id: 'nope' }, 404, /not running/);

  // two askers at once share one start; the wait ends when it is ready
  const [a, b] = await Promise.all([hub.api('tools/start', { method: 'POST', body: { model: m.name, waitMs: 20000 } }), hub.api('tools/start', { method: 'POST', body: { model: m.name, waitMs: 20000 } })]);
  assert.strictEqual(a.running.id, b.running.id);
  assert.deepStrictEqual([a.running.state, a.running.modelId, a.running.engineId, a.running.model, a.running.why], ['ready', m.id, 'fake', m.name, null]);
  assert.strictEqual((await hub.api('tools/start', { method: 'POST', body: { model: m.id } })).running.id, a.running.id, 'one that runs is given back');

  // its name works at /v1, and the speed shows afterwards
  const r = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: a.running.name, max_tokens: 400, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.strictEqual(r.status, 200); await r.text();
  s = await waitFor(async () => { const x = await hub.api('tools/summary'); return x.running[0].tps && x; }, 10000, 'the speed');
  assert.strictEqual(s.models.find(x => x.id === m.id).running, true); assert.strictEqual(s.running.length, 1);
  assert.deepStrictEqual(Object.keys(s.running[0]).sort(), ['context', 'engine', 'engineId', 'id', 'model', 'modelId', 'name', 'sinceMs', 'state', 'tps', 'why']);

  // started from a coding tool, and the settings kept for the model are as they were
  const runs = await hub.api(`perf/model/${m.id}`); assert.strictEqual(runs.live[0].startedBy.by, 'tools');
  assert.deepStrictEqual(JSON.parse(require('fs').readFileSync(require('path').join(hub.data, 'config.json'), 'utf8')).launches, {});

  assert.deepStrictEqual(await hub.api('tools/stop', { method: 'POST', body: { id: a.running.id } }), { ok: true });
  s = await hub.api('tools/summary'); assert.ok(!s.running.some(x => x.state === 'ready')); assert.strictEqual(s.models.find(x => x.id === m.id).running, false);
});

test('a model starts with the settings it would have on Home, and one that fails says why', { timeout: 60000 }, async t => {
  const hub = await startHub({ config: { defaults: { fake: { values: {}, extra: '--ctx-size 9000' } } } }); t.after(() => hub.stop());
  const m = (await hub.api('tools/summary')).models[0];
  const a = await hub.api('tools/start', { method: 'POST', body: { model: m.name, waitMs: 20000 } }); assert.strictEqual(a.running.state, 'ready');
  const i = (await hub.api('status')).instances.find(x => x.id === a.running.id); assert.match(i.args.join(' '), /--ctx-size 9000/);
  await hub.api('tools/stop', { method: 'POST', body: { id: a.running.id } });
  await hub.api('engines/fake/defaults', { method: 'POST', body: { values: {}, extra: '--crash-at-start 3' } });
  const f = await hub.api('tools/start', { method: 'POST', body: { model: m.name, waitMs: 20000 } });
  assert.strictEqual(f.running.state, 'failed'); assert.ok(f.running.why);
  assert.strictEqual((await hub.api('tools/summary')).running[0].state, 'failed');
});

// a folder of models of the test's own: { name: its own limit }
function folder(t, limits) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ctx-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  for (const [name, context] of Object.entries(limits)) tinyGguf(path.join(dir, `${name}.gguf`), name, 'llama', { context, layers: 2 });
  return dir;
}

test('the context a model would get is known before it runs, and is what it then gets', { timeout: 60000 }, async t => {
  const dir = folder(t, { 'Aurora-Q4_K_M': 131072 });
  const hub = await startHub({ engines: ['fake-a', 'fake-b'], config: { roots: [dir], presets: { priority: ['fake-b', 'fake-a'] },
    defaults: { 'fake-a': { values: { '--ctx-size': '70000' }, extra: '' }, 'fake-b': { values: { '--max-model-len': '40000' }, extra: '' } } } }); t.after(() => hub.stop());
  const look = async () => { const m = (await hub.api('tools/summary')).models[0]; return [m.engineId, m.context, m.onDemandContext, m.maxContext]; };
  // load on demand goes by the engine order in Settings, a start from here by what Home would use
  await waitFor(async () => (await look())[2], 10000, 'the engines to be checked');
  assert.deepStrictEqual(await look(), ['fake-a', 70000, 40000, 131072]);
  const m = (await hub.api('tools/summary')).models[0]; assert.deepStrictEqual((await hub.api('status')).instances, [], 'nothing was started to know it');

  const a = (await hub.api('tools/start', { method: 'POST', body: { model: m.id, waitMs: 20000 } })).running; assert.deepStrictEqual([a.engineId, a.context], ['fake-a', 70000]);
  await hub.api('tools/stop', { method: 'POST', body: { id: a.id } });
  const r = await fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: m.name, max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.strictEqual(r.status, 200); await r.text();
  const b = (await hub.api('tools/summary')).running.find(x => x.state === 'ready'); assert.deepStrictEqual([b.engineId, b.context], ['fake-b', 40000]);
  await hub.api('tools/stop', { method: 'POST', body: { id: b.id } });

  // a setting changed in RoundHouse shows at once; extra arguments win; 0 is the model's own limit, so no number of its own
  const set = body => hub.api('engines/fake-b/defaults', { method: 'POST', body });
  await set({ values: { '--max-model-len': '96000' }, extra: '' }); assert.strictEqual((await look())[2], 96000);
  await set({ values: { '--max-model-len': '96000' }, extra: '--max-model-len 50000' }); assert.strictEqual((await look())[2], 50000);
  await set({ values: { '--max-model-len': '0' }, extra: '' }); assert.strictEqual((await look())[2], null);
  await hub.api('ondemand', { method: 'POST', body: { enabled: false } }); assert.strictEqual((await look())[2], null);
});

test('the summary stays fast with 100 models', { timeout: 60000 }, async t => {
  const dir = folder(t, Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`Model-${i}-Q4_K_M`, 32768 + i])));
  const hub = await startHub({ engines: ['fake-a', 'fake-b'], config: { roots: [dir], defaults: { 'fake-a': { values: { '--ctx-size': '70000' }, extra: '', preset: 'best' } } } }); t.after(() => hub.stop());
  await waitFor(async () => (await hub.api('tools/summary')).models.every(m => m.context && m.onDemandContext), 20000, 'the engines to be checked');
  const took = []; for (let k = 0; k < 5; k++) { const at = performance.now(); const s = await hub.api('tools/summary'); took.push(performance.now() - at); assert.strictEqual(s.models.length, 100); }
  took.sort((a, b) => a - b); t.diagnostic(`the summary took ${took.map(x => Math.round(x)).join(', ')} ms`); assert.ok(took[2] < 1000, `${took[2]} ms`);
});
