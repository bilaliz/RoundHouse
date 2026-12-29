'use strict';
// Plan B through the real gateway: every entry of an alias is tried once, an engine that failed is set aside for a while, and
// an app always hears the end of it. The rules one by one are in test/unit/ondemand.test.js.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { startHub, waitFor, tinyGguf } = require('../harness');
const { openWindow } = require('../window');

// three small models, all running, behind the alias "any"
async function setup(t) {
  const hub = await startHub({}); t.after(() => hub.stop());
  for (const n of ['bee', 'cee']) tinyGguf(path.join(hub.dir, 'models', `${n}-Q4_K_M.gguf`), `${n} model`);
  const lib = (await hub.api('library/rescan', { method: 'POST' })).models; const M = {};
  for (const [k, re] of [['a', /tiny/i], ['b', /bee/i], ['c', /cee/i]]) {
    const model = lib.find(m => re.test(m.name)); const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id } });
    M[k] = await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === instance.id && i.status === 'ready'), 20000, `${k} to run`);
  }
  await hub.api('presets/aliases', { method: 'POST', body: { name: 'any', targets: ['a', 'b', 'c'].map(k => ({ kind: 'model', id: M[k].model })) } });
  const at = (k, p) => fetch(`http://127.0.0.1:${M[k].port}/debug/${p}`).then(r => r.json());
  const ask = (more = {}) => fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000), body: JSON.stringify({ model: 'any', max_tokens: 3, messages: [{ role: 'user', content: 'hi' }], ...more }) });
  return { hub, M, at, fails: (k, how) => at(k, `failing?how=${how}`), asked: async k => (await at(k, 'asked')).asked, ask, aside: async () => (await hub.api('status')).features.ondemand.aside };
}
const by = r => r.headers.get('x-roundhouse-model');

test('every entry is tried, and one that failed is tried last from then on', { timeout: 90000 }, async t => {
  const H = await setup(t); const W = await openWindow(H.hub); t.after(() => W.close());
  let r = await H.ask(); assert.deepStrictEqual([r.status, by(r)], [200, H.M.a.alias]); await r.text();
  await H.fails('a', 500); await H.fails('b', 'drop');
  r = await H.ask({ temperature: 0.3 }); assert.deepStrictEqual([r.status, by(r)], [200, H.M.c.alias], 'the third entry answers'); await r.text();
  const got = (await H.at('c', 'body')).last; assert.deepStrictEqual([got.temperature, got.messages], [0.3, [{ role: 'user', content: 'hi' }]], 'the app\'s own request reached it');
  assert.deepStrictEqual((await H.aside()).map(x => [x.model, x.why]).sort(), [[H.M.a.model, 'it answered 500'], [H.M.b.model, 'it could not be reached']].sort());
  const before = await H.asked('a'); r = await H.ask(); assert.strictEqual(by(r), H.M.c.alias); await r.text(); assert.strictEqual(await H.asked('a'), before, 'the one that failed is left in peace');
  // its card says so, and the person who starts nothing new sees nothing else change
  W.get("go('running')"); await W.until(() => /Set aside until .*: it answered 500\. Other models answer in its place/.test(W.doc.getElementById('main').textContent), 'the note on its card');
  // with nothing else left it is still asked
  await H.fails('a', 'no'); await H.fails('c', 500); r = await H.ask(); assert.deepStrictEqual([r.status, by(r)], [200, H.M.a.alias]); await r.text();
  await waitFor(async () => !(await H.aside()).some(x => x.model === H.M.a.model), 5000, 'its good answer to end that');
});

test('all of them fail: the app gets the last error, also one that broke off', { timeout: 90000 }, async t => {
  const H = await setup(t);
  for (const k of ['a', 'b', 'c']) await H.fails(k, 500);
  let r = await H.ask(); assert.strictEqual(r.status, 500); assert.match(await r.text(), /failing with 500/);
  assert.deepStrictEqual(await H.aside(), [], 'when every engine says so, the request may be to blame');
  await H.fails('c', 'cut'); r = await H.ask(); assert.strictEqual(r.status, 500); assert.match(await r.text(), /The engine answered 500/);
  assert.deepStrictEqual([await H.asked('a'), await H.asked('b'), await H.asked('c')], [2, 2, 2], 'each once for each request');
});

test('an answer that has begun is never sent on, but its engine is set aside', { timeout: 90000 }, async t => {
  const H = await setup(t); await H.fails('a', 'half');
  await assert.rejects(async () => { const r = await H.ask(); assert.strictEqual(r.status, 200); await r.text(); });
  assert.strictEqual(await H.asked('b'), 0);
  await waitFor(async () => (await H.aside()).some(x => x.why === 'its answer broke off'), 5000, 'the note');
  const r = await H.ask(); assert.strictEqual(by(r), H.M.b.alias); await r.text();
});

test('a request the engine refuses, and an app that goes away, set nothing aside', { timeout: 90000 }, async t => {
  const H = await setup(t); await H.fails('a', 400);
  const r = await H.ask(); assert.strictEqual(r.status, 400); await r.text(); assert.strictEqual(await H.asked('b'), 0);
  await H.fails('a', 'no'); const gone = new AbortController();
  await fetch(`${H.hub.base}/v1/chat/completions`, { method: 'POST', signal: gone.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'any', stream: true, max_tokens: 4096, messages: [{ role: 'user', content: 'hi' }] }) }).then(() => gone.abort(), () => {});
  await new Promise(r => setTimeout(r, 500)); assert.deepStrictEqual(await H.aside(), []); assert.strictEqual(await H.asked('b'), 0);
});
