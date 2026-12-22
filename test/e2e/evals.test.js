'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { startHub, waitFor } = require('../harness');
const ST = require('../../lib/features/evals/static');

// A test run from start to finish: the model is started, asked every item, graded, scored and stopped again.
// The fake engine always answers "Answer: B", so exactly the knowledge items whose answer is B pass.
test('a test run starts the model, grades every answer and stops the model again', { timeout: 120000 }, async t => {
  const hub = await startHub({ env: { FAKE_REPLY: 'Thinking it over. Answer: B' } });
  t.after(() => hub.stop());

  const { suites, presets } = await hub.api('evals/suites');
  assert.ok(suites.length >= 20 && presets.some(p => p.id === 'quick'));

  const lib = await hub.api('library');
  const model = lib.models.find(m => /tiny-test/i.test(m.name));
  const { run } = await hub.api('evals/runs', { method: 'POST', body: { models: [{ model: model.id }], suites: [{ id: 'knowledge', n: 99 }, { id: 'gen-repeat', n: 2 }, { id: 'gen-speed', n: 2 }, { id: 'code-write', n: 2 }], seed: 7, parallel: 2 } });
  await assert.rejects(hub.api(`evals/runs/${run.id}/regrade`, { method: 'POST' }), e => e.status === 409, 'not while it is going');

  const done = await waitFor(async () => { const r = (await hub.api(`evals/runs/${run.id}`)).run; return r.state !== 'running' && r; }, 90000, 'the run to finish');
  assert.strictEqual(done.state, 'done', JSON.stringify(done.models[0].error));
  const m = done.models[0];
  assert.strictEqual(m.state, 'done');
  assert.strictEqual(m.ours, true, 'the run started the model itself');

  const wantB = done.suites.find(x => x.id === 'knowledge').items.filter(x => x.expect === 'B').length;   // the run put the options in its own order
  assert.ok(wantB > 0 && wantB < ST.KNOWLEDGE.length / 2);
  assert.strictEqual(m.scores.knowledge.n, ST.KNOWLEDGE.length);
  assert.strictEqual(m.scores.knowledge.passed, wantB);
  assert.ok(m.scores.knowledge.lo < m.scores.knowledge.rate && m.scores.knowledge.rate < m.scores.knowledge.hi);
  assert.strictEqual(m.scores['gen-repeat'].passed, 2, 'the same answer twice');
  assert.ok(m.scores['gen-speed'].tg > 0, 'generation speed measured');
  assert.ok(m.results['gen-speed'].every(x => x.pass === null && x.score === null && x.measured === true && !x.why), 'speed is measured, neither passed nor failed');
  assert.ok(!('rate' in m.scores['gen-speed']), 'and has no pass rate');
  assert.ok(m.results['code-write'].every(x => x.skipped && /off for this run/.test(x.why)), 'code is not run unless allowed');
  assert.ok(!m.scores['code-write'], 'skipped items are not scored');
  const failed = m.results.knowledge.find(x => !x.pass);
  assert.match(failed.why, /Chose B, expected [AC-J]/);

  // the model it started is stopped again
  await waitFor(async () => !(await hub.api('status')).instances.some(i => i.model === model.id && (i.status === 'ready' || i.status === 'starting')), 15000, 'the model to stop');

  const csv = await (await fetch(`${hub.base}/api/evals/runs/${run.id}/export?format=csv`, { headers: { 'X-RoundHouse-Key': hub.key } })).text();
  assert.strictEqual(csv.trim().split(/\r?\n/).length, 1 + ST.KNOWLEDGE.length + 2 + 2 + 2);
  assert.strictEqual((await hub.api('evals/runs')).runs[0].id, run.id);

  // the same rules give the same grades; code and the questions asked twice keep theirs, and no model is started
  const got = await hub.api(`evals/runs/${run.id}`); assert.strictEqual(got.run.grader, got.grader, 'a new run says which rules graded it');
  const re = await hub.api(`evals/runs/${run.id}/regrade`, { method: 'POST' });
  assert.deepStrictEqual([re.run.id, re.changed, re.kept], [run.id, 0, 4]);
  const after = (await hub.api(`evals/runs/${run.id}`)).run;
  assert.deepStrictEqual(after.models[0].scores, m.scores); assert.strictEqual(after.models[0].overall, m.overall); assert.strictEqual(after.regraded.kept, 4);
  assert.ok(!(await hub.api('status')).instances.some(i => i.model === model.id && (i.status === 'ready' || i.status === 'starting')));
  await assert.rejects(hub.api('evals/runs/nothere/regrade', { method: 'POST' }), e => e.status === 404);
});

// The details of a test, a public set downloaded from a stand-in for Hugging Face (stopped and continued), and a run cut
// short by RoundHouse stopping.
test('details, a stopped and continued download, and an interrupted run', { timeout: 120000 }, async t => {
  const { fakeHf } = require('../fake-hf');
  let hang = true;
  const hf = await fakeHf({ totals: { gsm8k: 250 }, plan: r => (hang && r.offset === 100 ? 'hang' : null) });
  t.after(() => hf.close());
  const hub = await startHub({ env: { ROUNDHOUSE_DATASETS_URL: hf.base } });
  t.after(() => hub.stop());

  const list = await hub.api('evals/suites');
  assert.ok(JSON.stringify(list).length < 40000, 'the suite list stays small');
  assert.ok(!JSON.stringify(list.suites).includes('"items"') && !list.suites[0].why, 'no details in the list');
  const d = await hub.api('evals/suites/gen-math?seed=3');
  assert.strictEqual(d.examples.seed, 3); assert.strictEqual(d.grading.rules[0].type, 'number');
  assert.deepStrictEqual(await hub.api('evals/suites/gen-math?seed=3'), d, 'the same seed gives the same details');
  assert.notDeepStrictEqual((await hub.api('evals/suites/gen-math?seed=4')).examples.items, d.examples.items);
  assert.strictEqual((await hub.api('evals/suites/ds%3Agsm8k')).kind, 'public');
  await assert.rejects(hub.api('evals/suites/nothing'), e => e.status === 404);

  // download, stop while a request hangs, see the rows kept, continue
  assert.strictEqual((await hub.api('evals/datasets/gsm8k/download', { method: 'POST', body: { plan: 'all' } })).job.state, 'running');
  await waitFor(async () => hf.log.some(r => r.offset === 100), 20000, 'the second page to be asked');
  const { job } = await hub.api('evals/datasets/gsm8k/cancel', { method: 'POST' });
  assert.strictEqual(job.state, 'cancelled'); assert.match(job.message, /kept the 100 questions/);
  const ds = (await hub.api('evals/suites')).datasets.find(x => x.id === 'gsm8k');
  assert.deepStrictEqual([ds.have.rows, ds.have.complete, ds.sizes[0].left], [100, false, 2]);
  const lib = await hub.api('library'); const model = lib.models.find(m => /tiny-test/i.test(m.name));
  // a partly downloaded set is usable: a run gets the rows there are
  const { run } = await hub.api('evals/runs', { method: 'POST', body: { models: [{ model: model.id }], suites: [{ id: 'ds:gsm8k', n: 500 }], seed: 1 } });
  assert.strictEqual(run.total, 100);
  await hub.api(`evals/runs/${run.id}/cancel`, { method: 'POST' });
  await waitFor(async () => (await hub.api(`evals/runs/${run.id}`)).run.state !== 'running', 60000, 'the run to stop');
  hang = false;
  await hub.api('evals/datasets/gsm8k/download', { method: 'POST', body: { plan: 'all' } });
  const done = await waitFor(async () => { const x = (await hub.api('evals/suites')).datasets.find(y => y.id === 'gsm8k'); return x.job && x.job.finished && x; }, 30000, 'the download to finish');
  assert.strictEqual(done.job.state, 'done'); assert.strictEqual(done.have.rows, 250);
  assert.strictEqual(hf.log.filter(r => r.offset === 0).length, 1, 'rows already held are not asked again');
  assert.strictEqual((await hub.api('evals/suites/ds:gsm8k?seed=2')).examples.items.length, 4);
  await hub.api('evals/datasets/gsm8k', { method: 'DELETE' });
  assert.strictEqual((await hub.api('evals/suites')).datasets.find(y => y.id === 'gsm8k').have, null);

  // a run saved as going when RoundHouse stopped is shown as not finished, keeping its answers
  const fs = require('fs'), path = require('path');
  fs.writeFileSync(path.join(hub.data, 'evals', 'runs', 'zzold.json'), JSON.stringify({ id: 'zzold', at: 1, state: 'running', seed: 1, suites: [], total: 0, models: [{ modelName: 'x', state: 'testing', results: {} }, { modelName: 'y', state: 'waiting', results: {} }] }));
  const old = (await hub.api('evals/runs/zzold')).run;
  assert.strictEqual(old.state, 'interrupted'); assert.match(old.error, /RoundHouse stopped while this run was going/);
  assert.deepStrictEqual(old.models.map(m => m.state), ['interrupted', 'not started']);
});
