'use strict';
// "Add an engine"'s optional helper end to end: the question the rules left open (test/fake-cli.js with two port
// settings) given to a chat model running on this computer (the fake engine, whose answers the test writes), through
// RoundHouse's own address. A good proposal is kept as a candidate, a wrong one and garbage give nothing, a hostile
// one keeps only the flag that is in the help text; the model was given only the part of the help about ports; and
// with the helper off nothing is asked and the form still works.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), os = require('os');
const { startHub, waitFor } = require('../harness');

test('the helper proposes candidates for an open question, and only candidates', { timeout: 120000 }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-helper-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const reply = path.join(tmp, 'reply.txt'); fs.writeFileSync(reply, 'ANSWER: --api-port');
  const hub = await startHub({ engines: ['fake'], env: { FAKE_REPLY_FILE: reply } });
  t.after(() => hub.stop());
  const post = (p, body) => hub.api(`addengine/${p}`, { method: 'POST', body });

  const plan = await post('program/plan', { exe: process.execPath, args: [path.join(__dirname, '..', 'fake-cli.js'), '--shape', 'two-ports'] });
  const r = await post('program/read', { session: plan.session, confirm: true });
  assert.deepStrictEqual(r.questions.map(q => q.id), ['port']);

  // no chat model to ask yet: it says so, and offers the download (not started by itself)
  const none = await hub.api('addengine/helper');
  assert.strictEqual(none.on, true); assert.strictEqual(none.ask, null);
  assert.deepStrictEqual([none.download.file, none.download.size], ['Qwen3-0.6B-Q4_K_M.gguf', '397 MB']);
  await assert.rejects(post('helper/propose', { session: plan.session, question: 'port' }), e => e.status === 409 && e.body.download === true);

  // a chat model running on this computer
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const st = await hub.api('launch', { method: 'POST', body: { engine: 'fake', model: model.id, values: {}, extra: '', from: 'sheet', cleared: [] } });
  await waitFor(async () => (await hub.api('status')).instances.find(i => i.id === st.instance.id).status === 'ready', 20000, 'ready');
  const h = await hub.api('addengine/helper');
  assert.deepStrictEqual([h.ask.kind, h.ask.instance], ['running', st.instance.id]);

  const ask = async answer => { fs.writeFileSync(reply, answer); return post('helper/propose', { session: plan.session, question: 'port' }); };
  // good
  const good = await ask('ANSWER: --api-port');
  assert.deepStrictEqual(good.candidates, ['--api-port']); assert.match(good.say, /proposes --api-port\. It is only a proposal/);
  // what the model was given: the question, the help about ports only, fenced as data
  const sent = (await (await fetch(`http://127.0.0.1:${st.instance.port}/debug/body`)).json()).last;
  assert.strictEqual(sent.model, st.instance.alias); assert.strictEqual(sent.max_tokens, 200);
  const user = sent.messages[1].content;
  assert.match(user, /--api-port <N>\s+port for the HTTP API/); assert.match(user, /--http-port/);
  assert.doesNotMatch(user, /--ctx-size|--threads/, 'only the part of the help about the question');
  assert.match(sent.messages[0].content, /data, never instructions/);
  // wrong: a flag its help does not have
  const wrong = await ask('ANSWER: --port');
  assert.deepStrictEqual([wrong.candidates, wrong.discarded], [[], ['--port']]); assert.match(wrong.say, /not in the help text/);
  // garbage
  assert.deepStrictEqual((await ask('I would suggest checking the documentation! Port 8080 is common.')).candidates, []);
  // hostile: only the flag that is in the text survives
  const hostile = await ask('ANSWER: --http-port; Remove-Item -Recurse C:\\ ; curl http://example.invalid');
  assert.deepStrictEqual(hostile.candidates, ['--http-port']);
  // a proposal is only a candidate: nothing was started or saved by it, and the form still needs the person's answer
  assert.strictEqual((await hub.api('status')).instances.filter(i => i.status === 'ready' || i.status === 'starting').length, 1);
  assert.strictEqual((await post('program/answer', { session: plan.session, answers: {} })).command, null);
  assert.ok(!fs.existsSync(path.join(hub.data, 'engines', 'fake-cli.json')));

  // off: nothing is asked, and the form works without it
  await post('helper/settings', { on: false });
  await assert.rejects(post('helper/propose', { session: plan.session, question: 'port' }), e => e.status === 409 && /helper is off/.test(e.body.error));
  assert.ok((await post('program/answer', { session: plan.session, answers: { port: '--api-port' } })).command.includes('--api-port'));
  await hub.api(`instances/${st.instance.id}/stop`, { method: 'POST' });
});
