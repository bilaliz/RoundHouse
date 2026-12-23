'use strict';
// Compare and Tests: how long an answer may be, asked of a model that runs with a known context.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startHub, waitFor } = require('../harness');

test('Compare and Tests give an answer the room its context has, and stop one that repeats itself', { timeout: 120000 }, async t => {
  const file = path.join(require('os').tmpdir(), `rh-reply-${process.pid}.txt`); fs.writeFileSync(file, 'It is blue. Answer: B');
  const hub = await startHub({ env: { FAKE_REPLY_FILE: file, FAKE_PP_TPS: '1000000', FAKE_TG_TPS: '1000' } });
  t.after(async () => { await hub.stop(); fs.rmSync(file, { force: true }); });
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id, values: { '--ctx-size': '32768' } } });
  await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === instance.id && i.status === 'ready'), 20000, 'ready');
  const last = async () => (await (await fetch(`http://127.0.0.1:${instance.port}/debug/body`)).json()).last;
  const compare = async body => { const { run } = await hub.api('compare/runs', { method: 'POST', body: { pairs: [{ model: model.id, engine: 'fake' }], ...body } });
    return waitFor(async () => { const r = (await hub.api(`compare/runs/${run.id}`)).run; return r.state !== 'running' && r; }, 60000, 'the comparison'); };

  let run = await compare({ prompt: 'short' }), p = run.pairs[0], sent = await last();
  assert.strictEqual(p.state, 'done', p.error); assert.strictEqual(run.maxTokens, null); assert.strictEqual(p.context, 32768);
  assert.ok(sent.max_tokens > 32000 && sent.max_tokens < 32768, `asked for ${sent.max_tokens}`); assert.strictEqual(p.timed.limit, sent.max_tokens); assert.strictEqual(p.timed.finish, 'stop');
  assert.strictEqual((await compare({ prompt: 'short', maxTokens: 777 })).pairs[0].timed.limit, 777, 'a length typed is sent as it is');

  // the long document is made new for each comparison and is really that long
  run = await compare({ prompt: 'document' }); const again = await compare({ prompt: 'document' });
  assert.ok(run.prompt.text.length > 35000, `${run.prompt.text.length} characters`); assert.notStrictEqual(run.prompt.text, again.prompt.text);

  // the long-document questions of Tests get the same room, where they once had 512 tokens
  const ev = await hub.api('evals/runs', { method: 'POST', body: { models: [{ model: model.id }], suites: [{ id: 'gen-long-4k', n: 1 }], seed: 3 } });
  const done = await waitFor(async () => { const r = (await hub.api(`evals/runs/${ev.run.id}`)).run; return r.state !== 'running' && r; }, 60000, 'the test run');
  assert.ok(done.models[0].results['gen-long-4k'][0].limit > 25000);

  fs.writeFileSync(file, `${'Let-me-check-that-again,'.repeat(3)} `.repeat(2000));   // long words: the engine sends one at a time
  p = (await compare({ prompt: 'short' })).pairs[0];
  assert.strictEqual(p.state, 'done', p.error); assert.strictEqual(p.timed.finish, 'loop'); assert.ok(p.answer.length > 3999 && p.answer.length < 100000, `${p.answer.length} characters kept`);
});
