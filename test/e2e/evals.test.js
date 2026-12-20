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
  assert.ok(m.results['code-write'].every(x => x.skipped && /off for this run/.test(x.why)), 'code is not run unless allowed');
  assert.ok(!m.scores['code-write'], 'skipped items are not scored');
  const failed = m.results.knowledge.find(x => !x.pass);
  assert.match(failed.why, /Chose B, expected [AC-J]/);

  // the model it started is stopped again
  await waitFor(async () => !(await hub.api('status')).instances.some(i => i.model === model.id && (i.status === 'ready' || i.status === 'starting')), 15000, 'the model to stop');

  const csv = await (await fetch(`${hub.base}/api/evals/runs/${run.id}/export?format=csv`, { headers: { 'X-Switchboard-Key': hub.key } })).text();
  assert.strictEqual(csv.trim().split(/\r?\n/).length, 1 + ST.KNOWLEDGE.length + 2 + 2 + 2);
  assert.strictEqual((await hub.api('evals/runs')).runs[0].id, run.id);
});
