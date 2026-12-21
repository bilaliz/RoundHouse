'use strict';
// The run history: every run is recorded as it goes, says how it ended (stopped by you, by RoundHouse and why, never
// ready, ended by itself, found gone), survives a restart, and serves only its own logs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startHub, waitFor } = require('../harness');

const instOf = async (hub, id) => ((await hub.api('status')).instances || []).find(i => i.id === id);
const start = async (hub, engine = 'fake', from) => {
  const model = (await hub.api('library')).models.find(m => /tiny-test/i.test(m.name));
  const { instance } = await hub.api('launch', { method: 'POST', body: { engine, model: model.id, ...(from ? { from } : {}) } });
  return { model, id: instance.id, alias: instance.alias };
};
const ready = (hub, id) => waitFor(async () => { const i = await instOf(hub, id); return i && i.status === 'ready' && i; }, 20000, 'the engine to be ready');
// the run as the history has it, once it has ended
const ended = (hub, id) => waitFor(async () => { try { const r = (await hub.api(`history/run/${id}`)).run; return r.how !== 'running' && r; } catch { return null; } }, 20000, 'the run to end');

test('a run stopped by you, with its numbers, its log and the log slice refusing anything else', { timeout: 90000 }, async t => {
  const hub = await startHub();
  t.after(() => hub.stop());
  const { model, id, alias } = await start(hub, 'fake', 'sheet');
  await ready(hub, id);
  // the record is on disk from the start, before any sample of the performance recorder
  assert.ok(fs.existsSync(path.join(hub.data, 'metrics', 'runs', `${id}.json`)), 'record written as the run goes');
  const ask = stream => fetch(`${hub.base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: alias, stream, max_tokens: 8, messages: [{ role: 'user', content: 'one two three four five' }] }) }).then(r => r.text());
  await ask(false); await ask(false); await ask(false);
  await waitFor(async () => (await hub.api(`history/run/${id}`)).run.requestCount >= 3, 10000, 'three requests counted');
  await hub.api(`instances/${id}/stop`, { method: 'POST' });
  const r = await ended(hub, id);
  assert.strictEqual(r.how, 'stopped-by-you');
  assert.deepStrictEqual(r.startedBy, { by: 'user', from: 'sheet' });
  assert.strictEqual(r.requests, 3); assert.strictEqual(r.failed, 0);
  assert.strictEqual(r.tokensOut, 24); assert.strictEqual(r.tokensIn, 15);
  assert.ok(r.tps > 0 && r.bestTps >= r.tps, `speed ${r.tps} / ${r.bestTps}`);
  assert.strictEqual(r.ctxUsed, 13);                            // the largest prompt + answer of one request
  assert.ok(r.loadMs >= 0 && r.readyAt && r.endedAt >= r.readyAt);
  assert.ok(Array.isArray(r.command) && r.command.some(a => /fake-engine\.js$/.test(a)), 'the command it ran');
  assert.ok(r.port > 0, 'the port it was given');

  // engine and model lists, newest first, one-line rows
  const e = await hub.api('history/engine/fake');
  assert.strictEqual(e.runs[0].id, id); assert.strictEqual(e.summary.worked, 1); assert.strictEqual(e.summary.tried, 1);
  const m = await hub.api(`history/model/${encodeURIComponent(model.id)}`);
  assert.strictEqual(m.runs[0].engineName, 'Fake engine (tests)');

  // the log: RoundHouse's own log for the start, read backwards in slices
  const { logs } = await hub.api(`history/run/${id}`);
  assert.strictEqual(logs[0].kind, 'roundhouse'); assert.ok(!logs[0].gone);
  const s1 = await hub.api(`history/run/${id}/log/0?max=1024`);
  assert.match(s1.text, /fake engine listening/);
  assert.strictEqual(s1.end, logs[0].to);
  // only the run's own logs, by number: anything else is refused, never read
  for (const bad of ['5', '..%2F..%2Fconfig.json', '-1', '0x0']) await assert.rejects(hub.api(`history/run/${id}/log/${bad}`), e2 => e2.status === 404, bad);
  await assert.rejects(hub.api('history/run/..%2Fconfig/log/0'), e2 => e2.status === 404);
  await assert.rejects(hub.api(`history/run/${id}/log/9/reveal`, { method: 'POST' }), e2 => e2.status === 404);

  // a log Clean up has removed is said to be gone, not an error page
  fs.rmSync(logs[0].path, { force: true });
  const after = await hub.api(`history/run/${id}`);
  assert.ok(after.logs[0].gone && /no longer there/.test(after.logs[0].note));
  await assert.rejects(hub.api(`history/run/${id}/log/0`), e2 => e2.status === 410);
});

test('ended by itself, against the same model stopped through the API, and a start that never got ready', { timeout: 90000 }, async t => {
  const hub = await startHub({ engines: ['fake', 'fake-broken'] });
  t.after(() => hub.stop());
  // ended by itself: the engine exits with code 3 after its last words
  const a = await start(hub);
  const inst = await ready(hub, a.id);
  await fetch(`http://127.0.0.1:${inst.port}/debug/exit?code=3`).catch(() => {});
  const crash = await ended(hub, a.id);
  assert.strictEqual(crash.how, 'ended-by-itself');
  assert.strictEqual(crash.exitCode, 3);
  assert.ok(crash.reason, 'a plain-words reason');
  const full = (await hub.api(`history/run/${a.id}`)).run;
  assert.match(full.end.detail || '', /broke on purpose/, 'the engine\'s last words');
  // the window hears of it
  const st = await hub.api('status');
  assert.ok(st.features.history.ended.some(x => x.id === a.id && x.how === 'ended-by-itself'));

  // the same model, stopped through the API, is not a crash: even though such an engine may also end with code 1
  const b = await start(hub);
  await ready(hub, b.id);
  await hub.api(`instances/${b.id}/stop`, { method: 'POST' });
  assert.strictEqual((await ended(hub, b.id)).how, 'stopped-by-you');

  // stopped by RoundHouse to update the engine (the Engines page says why it stops it)
  const c = await start(hub);
  await ready(hub, c.id);
  await hub.api(`instances/${c.id}/stop`, { method: 'POST', body: { why: 'update' } });
  const up = await ended(hub, c.id);
  assert.strictEqual(up.how, 'stopped-by-roundhouse'); assert.strictEqual(up.why, 'update');

  // never ready: the engine cannot read the model and ends before it answers
  const d = await start(hub, 'fake-broken');
  const never = await ended(hub, d.id);
  assert.strictEqual(never.how, 'never-ready');
  assert.strictEqual(never.exitCode, 7);
  assert.match(never.reason, /could not read this model file/);
  const sum = (await hub.api('history/engine/fake-broken')).summary;
  assert.strictEqual(sum.worked, 0); assert.strictEqual(sum.tried, 1);

  // Clear history: the engine's runs go, the other engine's stay
  assert.strictEqual((await hub.api('history/engine/fake', { method: 'DELETE', body: {} })).cleared, 3);
  assert.strictEqual((await hub.api('history/engine/fake')).runs.length, 0);
  assert.strictEqual((await hub.api('history/engine/fake-broken')).runs.length, 1);
  await assert.rejects(hub.api(`history/run/${a.id}`), e => e.status === 404);
});

test('a stop by Quit and a run found gone are read back after RoundHouse starts again', { timeout: 120000 }, async t => {
  const hub = await startHub();
  t.after(() => hub.stop());
  const a = await start(hub);
  await ready(hub, a.id);
  await hub.api('quit', { method: 'POST' });
  await hub.exited();
  await hub.restart();
  const q = await ended(hub, a.id);
  assert.strictEqual(q.how, 'stopped-by-roundhouse'); assert.strictEqual(q.why, 'quit');

  // RoundHouse is ended outright while a model runs, and the engine dies before it is back
  const b = await start(hub);
  const inst = await ready(hub, b.id);
  await hub.kill();
  try { process.kill(inst.pid); } catch { /* already gone */ }
  await waitFor(() => { try { process.kill(inst.pid, 0); return false; } catch { return true; } }, 10000, 'the engine to end');
  await hub.restart();
  const gone = await ended(hub, b.id);
  assert.strictEqual(gone.how, 'found-gone');
  assert.match(gone.reason || '', /while RoundHouse was not running/);
  // the quit run is still there too
  assert.strictEqual((await hub.api(`history/run/${a.id}`)).run.how, 'stopped-by-roundhouse');
});

test('only the newest 50 runs of an engine and of a model are kept', { timeout: 60000 }, async t => {
  // 55 finished records from an earlier time, written as files: RoundHouse reads them at the start and keeps 50
  const files = {};
  for (let n = 0; n < 55; n++) {
    const id = `old${String(n).padStart(3, '0')}`;
    files[`metrics/runs/${id}.json`] = JSON.stringify({ id, engine: 'fake', engineName: 'Fake engine (tests)', model: 'm1', modelName: 'M1', startedAt: 1e12 + n * 1000, readyAt: 1e12 + n * 1000 + 10, loadMs: 10,
      endedAt: 1e12 + n * 1000 + 500, ended: 'stopped', end: { how: 'stopped-by-you' }, samples: [], requests: [] });
  }
  // one run of another engine on the same model, older than all: kept, as one of that engine's 50
  files['metrics/runs/other.json'] = JSON.stringify({ id: 'other', engine: 'other', engineName: 'Other', model: 'm1', modelName: 'M1', startedAt: 1e12 - 5000, endedAt: 1e12 - 4000, ended: 'stopped', samples: [], requests: [] });
  const hub = await startHub({ files });
  t.after(() => hub.stop());
  const page = await hub.api('history/engine/fake?limit=50');
  assert.strictEqual(page.summary.runs, 50); assert.strictEqual(page.more, false);
  assert.strictEqual(page.runs[0].id, 'old054'); assert.strictEqual(page.runs[49].id, 'old005');
  assert.ok(!fs.existsSync(path.join(hub.data, 'metrics', 'runs', 'old004.json')), 'the oldest went');
  assert.strictEqual((await hub.api('history/engine/other')).runs.length, 1);
  // paged: ten, then the ten before
  const p1 = await hub.api('history/model/m1');
  assert.strictEqual(p1.runs.length, 10); assert.ok(p1.more);
  const p2 = await hub.api(`history/model/m1?before=${p1.runs[9].startedAt}`);
  assert.strictEqual(p2.runs[0].id, 'old044');
  // an older record (from before "end" was kept) still says how it ended
  assert.strictEqual((await hub.api('history/engine/other')).runs[0].how, 'stopped');
});

test('how a run ended is decided by RoundHouse\'s own intent first', () => {
  const { howEnded } = require('../../lib/features/perf.js');
  assert.deepStrictEqual(howEnded({ stopWhy: { by: 'roundhouse', why: 'make-room' }, exitCode: 1, readyAt: 1, status: 'stopped' }), { how: 'stopped-by-roundhouse', why: 'make-room', exitCode: 1 });
  assert.deepStrictEqual(howEnded({ stopWhy: { by: 'roundhouse', why: 'idle' }, readyAt: 1 }), { how: 'stopped-by-roundhouse', why: 'idle' });
  assert.deepStrictEqual(howEnded({ stopWhy: { by: 'user' }, exitCode: 1 }), { how: 'stopped-by-you', exitCode: 1 });
  assert.strictEqual(howEnded({ readyAt: 1, exitCode: 1, reason: 'x' }).how, 'ended-by-itself');
  assert.strictEqual(howEnded({ exitCode: 1 }).how, 'never-ready');
  assert.strictEqual(howEnded({ whileAway: true, readyAt: 1 }).how, 'found-gone');
  assert.strictEqual(howEnded({ whileAway: true, stopWhy: { by: 'roundhouse', why: 'quit' } }).how, 'stopped-by-roundhouse');
});
