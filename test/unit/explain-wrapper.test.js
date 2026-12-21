'use strict';
// "Explain what went wrong", the server side (lib/features/explain.js) with a RoundHouse made of plain objects: where the
// case file is sent (only straight to the chosen instance on this computer, never a service elsewhere, never when the
// instance has gone), one request at a time, the idle stop (after a restart too, and never while an app uses the model),
// and saved explanations removed with their run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

process.env.ROUNDHOUSE_EXPLAIN_IDLE_MS = '400';            // read when the feature is loaded
const make = require('../../lib/features/explain');

const ANSWER = 'CAUSE:\nOut of memory.\nEVIDENCE:\n> CUDA error: out of memory\nTRY:\n1. Lower the context length.\nSURE:\nHigh.';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'xp-unit-'));
const until = async (fn, ms = 5000, what = 'condition') => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await new Promise(r => setTimeout(r, 20)); } };

// a chat server on this computer that answers with ANSWER as a stream, and says what it was sent
function chatServer() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', d => { b += d; }); req.on('end', () => {
      seen.push({ path: req.url, body: JSON.parse(b || '{}') });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const w of ANSWER.split(/(?<=\s)/)) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`); res.end();
    });
  });
  return new Promise(resolve => srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, seen })));
}

// RoundHouse as the feature sees it. instances: runner instances; runs: run records (a failed one to explain is added).
function hub({ instances = [], runs = [], gpuDelay = 0 } = {}) {
  const DATA = tmp();
  const log = path.join(DATA, 'run.log'); fs.writeFileSync(log, '> engine --model m.gguf\nloading\nCUDA error: out of memory\n');
  const failed = { id: 'failrun', engine: 'llama-cpp', engineName: 'llama.cpp', model: 'big', modelName: 'Big', startedAt: 1000, endedAt: 2000, readyAt: null, ended: 'failed', end: { how: 'never-ready', exitCode: 1 }, logs: [{ kind: 'roundhouse', path: log, from: 0 }], values: {}, settings: [] };
  const records = new Map([[failed.id, failed], ...runs.map(r => [r.id, r])]);
  const calls = { start: [], stop: [], sent: [], features: [] };
  const byId = new Map(instances.map(i => [i.id, i]));
  const store = { read: id => (store.onRead && store.onRead(id), records.get(id) || null), list: () => [...records.values()].sort((a, b) => b.startedAt - a.startedAt), logsNow: () => null, onRead: null };
  const other = { name: 'watcher', requestStarted: x => calls.features.push(['start', x.instance]), afterRequest: x => calls.features.push(['end', x.instance]) };
  const ctx = {
    DATA, config: { engines: {} }, HOST: '127.0.0.1', PORT: 1,
    features: () => [{ name: 'perf', store }, other, feature],
    lib: () => ({ models: [{ id: 'big', name: 'Big', category: 'chat', size: 1e9 }, { id: 'helper', name: 'Helper', category: 'chat', size: 1e9 }] }),
    runner: { HOST: '127.0.0.1', list: () => [...byId.values()], get: id => byId.get(id), exitWhy: () => null },
    manifestOf: id => ({ id, name: id, kind: id.startsWith('svc') ? 'service' : 'process', service: { openai: '/v1' } }),
    installed: async () => ({ found: true, exe: 'x' }), autoHold: () => null,
    gpus: async () => { if (gpuDelay) await new Promise(r => setTimeout(r, gpuDelay)); return []; }, ram: () => ({ freeMb: 64000, totalMb: 64000 }),
    startModel: async o => { calls.start.push(o); const i = { id: `new${calls.start.length}`, kind: 'process', status: 'ready', model: o.model, engine: o.engine, modelName: 'Helper', engineName: o.engine, alias: 'Helper', port: 9, values: {} }; byId.set(i.id, i); return i; },
    stopModel: async (id, why) => { calls.stop.push([id, why.why]); const i = byId.get(id); if (i) i.status = 'stopped'; },
    engines: { resolveExe: () => 'x' },
    send: (res, code, obj) => { res.code = code; res.body = obj; res.headersSent = true; },
  };
  const feature = { name: 'explain', ...make(ctx) };
  const api = async (p, M = 'GET', body = {}) => { const res = {}; await feature.api({ p: ['explain', ...p.split('/')], M, body, url: new URL('http://x/'), res }); return { status: res.code, ...res.body }; };
  return { ctx, feature, api, calls, records, byId, store, DATA, done: async () => { await feature.quit(); fs.rmSync(DATA, { recursive: true, force: true }); } };
}
const inst = (id, o = {}) => ({ id, kind: 'process', status: 'ready', model: 'helper', engine: 'llama-cpp', modelName: 'Helper', engineName: 'llama.cpp', alias: 'Helper', port: 9, values: { '--ctx-size': '8192' }, args: [], readyAt: 1, ...o });
// every outgoing request of this process, by host
function spyRequests() {
  const hosts = []; const orig = http.request;
  http.request = function (opts, ...rest) { hosts.push(typeof opts === 'object' ? `${opts.host}:${opts.port}${opts.path || ''}` : String(opts)); return orig.call(this, opts, ...rest); };
  return { hosts, restore: () => { http.request = orig; } };
}
const jobEnd = h => until(async () => { const { job } = await h.api('run/failrun/job'); return job && /^(done|failed|cancelled)$/.test(job.state) && job; }, 5000, 'the job to end');

test('a service at an address that is not this computer never receives the case file', async t => {
  const spy = spyRequests(); t.after(spy.restore);
  const h = hub({ instances: [inst('remote', { kind: 'service', engine: 'svc-ollama', upstream: { host: '192.0.2.10', port: 11434, prefix: '' }, serviceModel: 'helper:latest' })] });
  t.after(h.done);
  const v = await h.api('run/failrun');
  assert.strictEqual(v.choice.running.length, 0, 'not offered');
  const r = await h.api('run/failrun', 'POST', { pick: { kind: 'running', instance: 'remote' } });
  assert.strictEqual(r.status, 409);
  // and with the page sending no pick at all (a follow-up), still nothing is sent there
  const q = await h.api('run/failrun', 'POST', { question: 'why?' });
  assert.strictEqual(q.status, 409);
  await new Promise(res => setTimeout(res, 100));
  assert.ok(!spy.hosts.some(x => x.startsWith('192.0.2.10')), spy.hosts.join(', '));
  assert.strictEqual(h.calls.start.length, 0);
});

test('a loopback service gets the case file straight, at its own address and name; nothing goes through the shared /v1', async t => {
  const s = await chatServer(); t.after(() => s.srv.close());
  const h = hub({ instances: [inst('svc', { kind: 'service', engine: 'svc-ollama', upstream: { host: '127.0.0.1', port: s.port, prefix: '/ollama' }, serviceModel: 'helper:latest', port: null })] });
  t.after(h.done);
  const r = await h.api('run/failrun', 'POST', { pick: { kind: 'running', instance: 'svc' } });
  assert.strictEqual(r.status, 200, r.error);
  const j = await jobEnd(h);
  assert.strictEqual(j.state, 'done', j.error);
  assert.strictEqual(s.seen.length, 1); assert.strictEqual(s.seen[0].path, '/ollama/v1/chat/completions'); assert.strictEqual(s.seen[0].body.model, 'helper:latest');
  assert.strictEqual(s.seen[0].body.tools, undefined);
  assert.strictEqual(j.model.instance, 'svc', 'the instance that answered is the one recorded');
  // the other features hear of the request (busy tracking), as the gateway would tell them
  assert.deepStrictEqual(h.calls.features, [['start', 'svc'], ['end', 'svc']]);
});

test('the chosen model gone between the choice and the send: nothing is sent, nothing is started, and it says so', async t => {
  const s = await chatServer(); t.after(() => s.srv.close());
  const h = hub({ instances: [inst('helper1', { port: s.port })] });
  t.after(h.done);
  // the instance stops while the case file is put together (after the request was accepted: its facts ask for the
  // meaning of the exit code)
  h.ctx.runner.exitWhy = () => { h.byId.get('helper1').status = 'stopped'; return null; };
  const r = await h.api('run/failrun', 'POST', { pick: { kind: 'running', instance: 'helper1' } });
  assert.strictEqual(r.status, 200);
  const j = await jobEnd(h);
  assert.strictEqual(j.state, 'failed');
  assert.match(j.error, /Helper is no longer running\. Press Explain again\./);
  assert.strictEqual(s.seen.length, 0); assert.strictEqual(h.calls.start.length, 0);
});

test('two requests at the same moment (a double click on "Start it and explain"): one model is started, once', async t => {
  const s = await chatServer(); t.after(() => s.srv.close());
  const good = { id: 'good', engine: 'llama-cpp', engineName: 'llama.cpp', model: 'helper', modelName: 'Helper', startedAt: 500, endedAt: 900, readyAt: 600, ended: 'stopped', end: { how: 'stopped-by-you' }, requestCount: 3, tps: 40, settings: [], peakVramMb: 100, values: {} };
  const h = hub({ runs: [good], gpuDelay: 60 });
  t.after(h.done);
  h.ctx.startModel = async o => { h.calls.start.push(o); const i = inst(`new${h.calls.start.length}`, { port: s.port }); h.byId.set(i.id, i); return i; };
  const v = await h.api('run/failrun');
  assert.strictEqual(v.choice.best.kind, 'start');
  const pick = { kind: 'start', engine: 'llama-cpp', model: 'helper' };
  const rs = await Promise.all([1, 2, 3].map(() => h.api('run/failrun', 'POST', { pick, start: true })));
  assert.deepStrictEqual(rs.map(r => r.status).sort(), [200, 409, 409]);
  await jobEnd(h);
  assert.strictEqual(h.calls.start.length, 1);
  // a refused request leaves the first one's job in place
  assert.strictEqual((await h.api('run/failrun/job')).job.state, 'done');
});

test('a model started for an explanation: stopped after the idle time, never while an app is using it, and again after a restart', async t => {
  const h = hub({ instances: [inst('mineA'), inst('theirs')] });
  t.after(h.done);
  // as RoundHouse left it before a restart: it had started mineA; "theirs" is not its own
  fs.mkdirSync(path.join(h.DATA, 'explain'), { recursive: true });
  fs.writeFileSync(path.join(h.DATA, 'explain', 'started.json'), JSON.stringify({ mineA: { lastUse: 0, run: 'failrun', keep: false, modelName: 'Helper' } }));
  await h.feature.ready();
  assert.deepStrictEqual(h.feature.status().started.map(x => x.id), ['mineA'], 'taken back after the restart');
  // an app is using it when the idle time runs out
  h.feature.requestStarted({ instance: 'mineA' });
  const t0 = Date.now();
  await until(() => h.feature.status().sweptAt > t0 + 600, 5000, 'a sweep past the idle time');
  assert.deepStrictEqual(h.calls.stop, [], 'not stopped under a busy app');
  h.feature.afterRequest({ instance: 'mineA' });
  await until(() => h.calls.stop.length, 5000, 'the idle stop');
  assert.deepStrictEqual(h.calls.stop, [['mineA', 'explain-done']]);
  const t1 = Date.now(); await until(() => h.feature.status().sweptAt > t1 + 600, 5000, 'another sweep');
  assert.deepStrictEqual(h.calls.stop, [['mineA', 'explain-done']], 'a model it did not start is never stopped');
  // the list of models it started is written whole (no .tmp left)
  assert.deepStrictEqual(fs.readdirSync(path.join(h.DATA, 'explain')).filter(f => f.endsWith('.tmp')), []);
});

test('a corrupt list of started models is read as none, and is written again whole', async t => {
  const h = hub({ instances: [inst('mineA')] });
  t.after(h.done);
  fs.mkdirSync(path.join(h.DATA, 'explain'), { recursive: true });
  fs.writeFileSync(path.join(h.DATA, 'explain', 'started.json'), '{"mineA": {"lastU');
  await h.feature.ready();
  assert.deepStrictEqual(h.feature.status().started, []);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(h.DATA, 'explain', 'started.json'), 'utf8')), {});
});

test('a saved explanation goes when its run is no longer kept', async t => {
  const h = hub({ runs: [{ id: 'kept', engine: 'x', model: 'big', startedAt: 10, endedAt: 20, end: { how: 'stopped' } }] });
  t.after(h.done);
  const dir = path.join(h.DATA, 'explain', 'runs'); fs.mkdirSync(dir, { recursive: true });
  for (const id of ['kept', 'failrun', 'pruned']) fs.writeFileSync(path.join(dir, `${id}.json`), '{}');
  await h.feature.ready();
  const t0 = Date.now(); await until(() => h.feature.status().sweptAt > t0, 5000, 'a sweep');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['failrun.json', 'kept.json']);
});

test('an answer that is all thinking is a failure, not a saved "(nothing)"', async t => {
  const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '<think>the user wants to know why it stopped, let me look' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\ndata: [DONE]\n\n`); res.end();
  }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const h = hub({ instances: [inst('thinker', { port: srv.address().port })] });
  t.after(h.done);
  await h.api('run/failrun', 'POST', { pick: { kind: 'running', instance: 'thinker' } });
  const j = await jobEnd(h);
  assert.strictEqual(j.state, 'failed');
  assert.match(j.error, /spent its whole answer thinking and wrote no explanation\. Ask again, or choose another model\./);
  assert.strictEqual((await h.api('run/failrun')).saved, null);
});

test('a running model whose context length is not known: the case file is cut to 2,048 tokens, and the cut says why', async t => {
  const s = await chatServer(); t.after(() => s.srv.close());
  const h = hub({ instances: [inst('nolen', { port: s.port, values: {} })] });
  t.after(h.done);
  // a long log, so it has to be cut
  fs.appendFileSync(h.records.get('failrun').logs[0].path, Array.from({ length: 3000 }, (_, i) => `load_tensors: tensor ${i} ${'q'.repeat(i % 50)} loaded to device ${i % 7}`).join('\n'));
  await h.api('run/failrun', 'POST', { pick: { kind: 'running', instance: 'nolen' } });
  const j = await jobEnd(h);
  assert.strictEqual(j.state, 'done', j.error);
  assert.match(j.cut || '', /does not know how much text Helper can read at once, so it took the smallest usual length \(2,048 tokens\)/);
  const sent = s.seen[0].body.messages.map(m => m.content).join('\n');
  assert.ok(sent.length / 3 + 1000 <= 2048 + 200, `${sent.length} characters sent`);
});
