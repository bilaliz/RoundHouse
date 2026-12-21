'use strict';
// "Explain what went wrong" against the rest of RoundHouse, with two fake engines: load on demand and its plan B never
// act on an explanation (nothing is started for it, the log goes to no other model), a model gone before the send is
// not started again, and an engine that drops an answer partway is an error on the Ollama address, not a short answer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startHub, waitFor, tinyGguf } = require('../harness');

const ANSWER = 'CAUSE:\nOut of memory.\nEVIDENCE:\n> CUDA error: out of memory\nTRY:\n1. Lower the context length.\nSURE:\nHigh.';
const live = async hub => ((await hub.api('status')).instances || []).filter(i => i.status === 'ready' || i.status === 'starting');
const ready = (hub, id) => waitFor(async () => { const i = ((await hub.api('status')).instances || []).find(x => x.id === id); return i && i.status === 'ready' && i; }, 20000, 'ready');
const ended = (hub, id) => waitFor(async () => { try { const r = (await hub.api(`history/run/${id}`)).run; return r.how !== 'running' && r; } catch { return null; } }, 20000, 'the run to end');
const modelId = async (hub, re) => (await hub.api('library')).models.find(m => re.test(m.name)).id;
async function launch(hub, re, values = {}) { const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: await modelId(hub, re), values, from: 'sheet' } }); return ready(hub, instance.id); }
const chat = (hub, model, extra = {}) => fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, max_tokens: 4, messages: [{ role: 'user', content: 'hi' }], ...extra }) }).then(async r => ({ status: r.status, text: await r.text() }));
const jobDone = (hub, id) => waitFor(async () => { const { job } = await hub.api(`explain/run/${id}/job`); return job && /^(done|failed|cancelled)$/.test(job.state) && job; }, 30000, 'the explanation to end');
async function setup() {
  const reply = path.join(os.tmpdir(), `sb-explain-safety-${process.pid}-${Date.now()}.txt`); fs.writeFileSync(reply, ANSWER);
  const hub = await startHub({ engines: ['fake', 'fake2'], env: { FAKE_REPLY_FILE: reply } });
  tinyGguf(path.join(hub.dir, 'models', 'helper-chat-Q4_K_M.gguf'), 'Helper Chat');
  await hub.api('library/rescan', { method: 'POST', body: {} });
  return { hub, reply, done: async () => { await hub.stop(); fs.rmSync(reply, { force: true }); } };
}
async function crash(hub) {
  const i = await launch(hub, /tiny-test/i);
  await fetch(`http://127.0.0.1:${i.port}/debug/exit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 3, lines: ['CUDA error: out of memory'] }) }).catch(() => {});
  await ended(hub, i.id); return i;
}

test('load on demand never acts on an explanation: no plan B on another engine, no start of a model that has gone', { timeout: 150000 }, async t => {
  const { hub, done } = await setup(); t.after(done);
  const c = await crash(hub);
  // the helper is started on demand (an app asks for it by name), so load on demand would give its requests a plan B
  assert.strictEqual((await chat(hub, 'helper-chat-Q4_K_M')).status, 200);
  const helper = await ready(hub, (await live(hub)).find(i => /helper/i.test(i.modelName)).id);
  assert.deepStrictEqual((await hub.api(`history/run/${helper.id}`)).run.startedBy, { by: 'ondemand' });
  // its engine fails the next request: the explanation fails, and no copy of it is started on the other engine
  await fetch(`http://127.0.0.1:${helper.port}/debug/fail-next`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await hub.api(`explain/run/${c.id}`, { method: 'POST', body: { pick: { kind: 'running', instance: helper.id } } });
  const j = await jobDone(hub, c.id);
  assert.strictEqual(j.state, 'failed'); assert.match(j.error, /answered with an error \(500\)/);
  assert.strictEqual(j.model.instance, helper.id);
  await new Promise(r => setTimeout(r, 1500));       // a plan B would be starting by now
  assert.deepStrictEqual((await live(hub)).map(i => i.id), [helper.id], 'nothing else was started');
  // asked again, it works, and says which instance answered
  await hub.api(`explain/run/${c.id}`, { method: 'POST', body: { pick: { kind: 'running', instance: helper.id } } });
  const j2 = await jobDone(hub, c.id);
  assert.strictEqual(j2.state, 'done', j2.error);
  assert.strictEqual((await hub.api(`explain/run/${c.id}`)).saved.explanation.model.instance, helper.id);

  // the helper stops (as if it crashed): asking with it is refused, and nothing starts it again
  await hub.api(`instances/${helper.id}/stop`, { method: 'POST' }); await ended(hub, helper.id);
  const r = await hub.api(`explain/run/${c.id}`, { method: 'POST', body: { pick: { kind: 'running', instance: helper.id } } }).catch(e => e);
  assert.strictEqual(r.status, 409);
  const q = await hub.api(`explain/run/${c.id}`, { method: 'POST', body: { question: 'and now?' } }).catch(e => e);
  assert.strictEqual(q.status, 409, 'a follow-up with no model running asks for "Start it and explain"');
  await new Promise(res => setTimeout(res, 1000));
  assert.deepStrictEqual(await live(hub), [], 'load on demand started nothing');
});

test('an engine that drops its answer partway: an error on the Ollama address, not a finished short answer', { timeout: 90000 }, async t => {
  const { hub, reply, done } = await setup(); t.after(done);
  const i = await launch(hub, /helper-chat/i);
  fs.writeFileSync(reply, 'The answer begins and then <<CUT>> is lost.');
  const r = await fetch(`${hub.base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: i.alias, messages: [{ role: 'user', content: 'hi' }] }) });
  const lines = (await r.text()).trim().split('\n').map(l => JSON.parse(l));
  const last = lines[lines.length - 1];
  assert.ok(last.error && /stopped/.test(last.error), JSON.stringify(last));
  assert.ok(!lines.some(l => l.done === true), 'never said to be done');
  // with "stream": false too
  const r2 = await fetch(`${hub.base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: i.alias, stream: false, messages: [{ role: 'user', content: 'hi' }] }) });
  assert.ok(r2.status >= 500, `status ${r2.status}`);
  // an answer that ends normally is still whole
  fs.writeFileSync(reply, 'A whole answer.');
  const ok = (await (await fetch(`${hub.base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: i.alias, stream: false, messages: [{ role: 'user', content: 'hi' }] }) })).json());
  assert.strictEqual(ok.done, true); assert.match(ok.message.content, /A whole answer\./);
});
