'use strict';
// Change settings while a model runs (engine spec section 29) end to end, with the fake engine making changes the way
// Project Maya does: a context change applied and read back; one the engine refuses (the old value kept, its own words
// shown); one RoundHouse refuses before sending; a change recorded in the run's record and kept for the model; a
// restart-only row restarting the instance with the new value (two runs in the run history), while it was answering a
// request; and the engine's own refusal of a thinking budget.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { startHub, waitFor } = require('../harness');

test('a running model\'s settings change while it runs, or by a restart through the normal start path', { timeout: 180000 }, async t => {
  const reply = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-live-')), 'reply.txt');
  fs.writeFileSync(reply, 'hello there');
  const hub = await startHub({ engines: ['fake-live'], env: { ROUNDHOUSE_READBACK_MS: '1500', ROUNDHOUSE_LIVE_STEP_MS: '50', FAKE_REPLY_FILE: reply } });
  t.after(() => hub.stop());
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const inst = id => hub.api('status').then(s => s.instances.find(i => i.id === id));
  const config = () => JSON.parse(fs.readFileSync(path.join(hub.data, 'config.json'), 'utf8'));
  const ready = async id => waitFor(async () => (await inst(id)).status === 'ready' && (await inst(id)).reported, 30000, 'ready and read back').catch(async e => { console.log(JSON.stringify(await inst(id)), hub.log().slice(-2000)); throw e; });
  const live = id => hub.api(`instances/${id}/live`);
  const apply = (id, role, value) => hub.api(`instances/${id}/live`, { method: 'POST', body: { role, value } });
  const engineGet = async (id, p) => (await fetch(`http://127.0.0.1:${(await inst(id)).port}${p}`)).json();

  const r0 = await hub.api('launch', { method: 'POST', body: { engine: 'fake-live', model: model.id, values: { '--ctx-size': '8192', '--parallel': '1', '--reasoning-budget': '1024' }, extra: '', from: 'sheet', cleared: [] } });
  const a = r0.instance.id; await ready(a);

  // what each row is: two change now, the start options need a restart, the rest as in the start sheet
  let v = await live(a);
  assert.strictEqual(v.states.context, 'now'); assert.strictEqual(v.states.thinkingBudget, 'now');
  assert.strictEqual(v.states.parallel, 'restart'); assert.strictEqual(v.states.gpuLayers, 'none');
  assert.strictEqual(v.live.context.value, 8192); assert.strictEqual(v.live.context.from, 'engine');
  assert.strictEqual(v.live.context.min, 1024); assert.strictEqual(v.live.context.max, 131072);   // the engine's own range
  assert.strictEqual(v.live.context.takes, 'reload'); assert.strictEqual(v.live.context.kept, true);
  assert.strictEqual(v.live.thinkingBudget.value, 1024);
  assert.strictEqual(v.busy, 0);

  // applied, then read back from the engine: the instance's asked and reported follow, the run record has the change,
  // and the model keeps it for its next start
  const c1 = await apply(a, 'context', '16384');
  assert.strictEqual(c1.ok, true, c1.error);
  assert.strictEqual(c1.change.from, 8192); assert.strictEqual(c1.change.to, 16384); assert.strictEqual(c1.change.reported, 16384);
  assert.strictEqual(c1.row.value, 16384); assert.strictEqual(c1.kept, true);
  assert.strictEqual((await inst(a)).asked.context, 16384); assert.strictEqual((await inst(a)).reported.context, 16384);
  assert.strictEqual(config().loads[model.id].context, 16384);
  const run = await waitFor(async () => { const x = await hub.api(`history/run/${a}`); return x.run.changes && x.run.changes.length && x; }, 10000, 'the change in the run record');
  assert.deepStrictEqual(run.run.changes.map(c => [c.role, c.from, c.to, c.reported]), [['context', 8192, 16384, 16384]]);
  assert.match((await hub.api(`instances/${a}/logs`)).text, /Changed Context length while it runs: 8,192 to 16,384; Fake engine L \(tests\) reports 16,384\./);

  // the engine refuses (the new context does not fit): its own words, the old value kept, nothing recorded
  const c2 = await apply(a, 'context', 100000);
  assert.strictEqual(c2.ok, false);
  assert.match(c2.error, /did not change it: the engine did not start with a 100000-token context \(out of memory\)\. It still uses 16,384\./);
  assert.strictEqual(c2.row.value, 16384);
  assert.strictEqual((await inst(a)).reported.context, 16384);
  assert.strictEqual((await inst(a)).changes.length, 1);
  assert.deepStrictEqual((await engineGet(a, '/debug/body')).last, { max_context: 100000 });

  // RoundHouse's own check: outside the engine's range, not a number, or a setting it cannot change: nothing is sent
  const c3 = await apply(a, 'context', 512);
  assert.deepStrictEqual([c3.ok, c3.error], [false, 'Use a whole number from 1,024 to 131,072.']);
  assert.strictEqual((await apply(a, 'context', '4096 && calc')).ok, false);
  assert.deepStrictEqual((await engineGet(a, '/debug/body')).last, { max_context: 100000 });
  await assert.rejects(apply(a, 'parallel', 2), /cannot change that while it runs/);

  // a thinking budget, confirmed by the engine's own answer; kept for the model
  const c4 = await apply(a, 'thinkingBudget', 4096);
  assert.strictEqual(c4.ok, true, c4.error); assert.strictEqual(c4.change.reported, 4096);
  assert.strictEqual(config().loads[model.id].thinkingBudget, 4096);

  // a restart-only row while it answers a request: asked first, then restarted through the normal start path
  fs.writeFileSync(reply, `<<SLOW:100>>\n${Array.from({ length: 300 }, (_, i) => `w${i} `).join('')}`);
  const answering = fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: (await inst(a)).alias, stream: true, messages: [{ role: 'user', content: 'hi' }] }) })
    .then(r => r.text()).catch(e => `cut: ${e.message}`);
  await waitFor(async () => (await live(a)).busy === 1, 10000, 'the request to be counted');
  const busy = await hub.api(`instances/${a}/live/restart`, { method: 'POST', body: { values: { '--parallel': '2' } } }).catch(e => e);
  assert.strictEqual(busy.status, 409); assert.strictEqual(busy.body.busy, 1);
  assert.match(busy.body.error, /answering a request now\. Restarting cuts it off\./);
  assert.strictEqual((await inst(a)).status, 'ready', 'nothing was stopped');
  const rs = await hub.api(`instances/${a}/live/restart`, { method: 'POST', body: { values: { '--parallel': '2' }, confirm: true } });
  await answering;
  fs.writeFileSync(reply, 'hello there');
  assert.deepStrictEqual(rs.roles, ['parallel']);
  const b = rs.instance.id; assert.notStrictEqual(b, a);
  await ready(b);
  const nb = await inst(b);
  assert.strictEqual(nb.reported.parallel, 2); assert.strictEqual(nb.asked.parallel, 2);
  // the context changed while it ran is what it starts with now, not the 8,192 it was first started with
  assert.strictEqual(nb.values['--ctx-size'], '16384'); assert.strictEqual(nb.reported.context, 16384);
  assert.strictEqual((await inst(a)).status, 'stopped');
  // (written once the restart is ready, so waited for)
  await waitFor(async () => config().launches[`fake-live::${model.id}`].values['--parallel'] === '2', 10000, 'the last values after the restart');
  assert.deepStrictEqual(config().launches[`fake-live::${model.id}`].values, { '--ctx-size': '16384', '--parallel': '2', '--reasoning-budget': '4096' });   // (the thinking budget changed while it ran, too)
  assert.strictEqual(config().loads[model.id].context, 16384);
  // the run history has both runs: the first stopped by RoundHouse for the restart, the second saying what changed
  const runs = await waitFor(async () => { const x = await hub.api(`history/model/${model.id}`); return x.runs.length === 2 && x.runs.find(r => r.id === a).how !== 'running' && x; }, 10000, 'two runs');
  const first = runs.runs.find(r => r.id === a);
  assert.deepStrictEqual([first.how, first.why], ['stopped-by-roundhouse', 'live-restart']);
  const second = await waitFor(async () => { const x = await hub.api(`history/run/${b}`); return x.run.changes && x; }, 10000, 'the restart in the new run');
  assert.deepStrictEqual(second.run.changes.map(c => [c.role, c.from, c.to, c.restart, c.was]), [['parallel', 1, 2, true, a]]);
  assert.strictEqual(second.run.startedBy.by, 'live');
  await assert.rejects(hub.api(`instances/${b}/live/restart`, { method: 'POST', body: { values: { '--parallel': '2' } } }), /Nothing that needs a restart was changed/);

  // another instance, whose engine refuses a thinking budget, and whose extra arguments give the flag a restart changes
  const r1 = await hub.api('launch', { method: 'POST', body: { engine: 'fake-live', model: model.id, values: { '--ctx-size': '4096' }, extra: '--no-think-budget -np 1', from: 'sheet', cleared: [] } });
  const c = r1.instance.id; await ready(c);
  const c5 = await apply(c, 'thinkingBudget', 2048);
  assert.strictEqual(c5.ok, false);
  assert.match(c5.error, /did not change it: this model has no thinking budget\. It still uses 0\./);
  const rs2 = await hub.api(`instances/${c}/live/restart`, { method: 'POST', body: { values: { '--parallel': '3' } } });
  assert.deepStrictEqual(rs2.dropped, ['-np 1']);
  await ready(rs2.instance.id);
  assert.strictEqual((await inst(rs2.instance.id)).reported.parallel, 3);
  assert.strictEqual((await inst(rs2.instance.id)).extra, '--no-think-budget');
  assert.match((await hub.api(`instances/${c}/logs`)).text, /Taken out of the extra arguments: -np 1\./);
});
