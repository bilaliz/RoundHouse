'use strict';
// Load on demand's rules for plan B, with a stand-in for everything around them and a clock the test moves.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const ondemand = require('../../lib/features/ondemand');

const MIN = 60000;
// models: { a: ['x', 'y'] }: the engines model a has a preset on, in order. fails: engine names whose starts fail.
function setup(t, { models = { a: ['x'], b: ['x'], c: ['x'] }, aliases = { any: ['a', 'b', 'c'] }, enabled = true } = {}) {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-od-')); t.after(() => fs.rmSync(DATA, { recursive: true, force: true }));
  const clock = { at: 1e12 }; const list = []; const calls = []; const fails = new Set(); let ids = 0; const lines = [];
  const engines = [...new Set(Object.values(models).flat())].map(id => ({ id, name: id.toUpperCase() }));
  const items = Object.entries(models).flatMap(([m, es]) => es.map(e => { const [engine, tag] = e.split(':'); return { id: `${m}-${e}`, name: `${m} on ${e}`, engine, model: m, values: {}, tag }; }));
  const ctx = { DATA, now: () => clock.at, saveConfig() {}, features: () => [], gpus: async () => [], ram: () => ({}), roomFor: async o => (ctx.room ? ctx.room(o) : null),
    config: { ondemand: { enabled }, presets: { items, aliases: Object.entries(aliases).map(([name, ts]) => ({ id: name, name, targets: ts.map(x => (models[x] ? { kind: 'model', id: x } : { kind: 'preset', id: x })) })), priority: engines.map(e => e.id.split(':')[0]) } },
    lib: () => ({ models: Object.keys(models).map(id => ({ id, name: id, size: 1, category: 'chat' })) }),
    engines: { load: () => engines.map(e => ({ ...e, id: e.id.split(':')[0] })), runsOn: () => false, resolveExe: () => null }, manifestOf: id => ({ id, name: id.toUpperCase() }),
    runner: { list: () => list, get: id => list.find(i => i.id === id) },
    startModel: async ({ engine, model }) => { calls.push(`start ${model} on ${engine}`); return run(model, engine, 'starting'); },
    waitReady: async id => { const i = ctx.runner.get(id); if (ctx.onWait) ctx.onWait(i); if (i.stopWhy) return false; if (fails.has(i.engine) || fails.has(`${i.model}|${i.engine}`)) { i.status = 'failed'; return false; } i.status = 'ready'; return true; },
    stopModel: async (id, why) => { const i = ctx.runner.get(id); calls.push(`stop ${i.model} on ${i.engine}: ${why.why}`); i.stopWhy = why; i.status = 'stopped'; },
    gateway: async (req, res) => { res.sentTo = JSON.parse(req.sbBody).model; } };
  function run(model, engine, status = 'ready') { const i = { id: `i${++ids}`, model, modelName: model, engine, engineName: engine.toUpperCase(), alias: `${model}@${engine}`, status, startedAt: clock.at }; list.push(i); return i; }
  const log = console.log; console.log = (...a) => lines.push(a.join(' ')); t.after(() => { console.log = log; });
  const f = ondemand(ctx);
  // one request to a name. Gives { to, next(why), sent } : the model it goes to, and where plan B sends it
  async function ask(name) {
    const req = { headers: { 'content-type': 'application/json' }, method: 'POST', url: '/v1/chat/completions' }, res = { headersSent: false, destroyed: false, writableEnded: false }; ctx.send = (r, code, body) => { r.error = { code, message: body.error.message }; };
    await f.beforeRoute({ req, res, url: null, parsed: { model: name }, wanted: name });
    return { to: res.sentTo || (res.error ? null : name), error: res.error, plan: req.sbFallback, next: why => req.sbFallback(why || 'answered 500') };
  }
  // what the gateway tells of one try
  const seen = (alias, more = {}) => { const i = [...list].reverse().find(x => x.alias === alias); return { instance: i.id, engine: i.engine, model: i.modelName, modelId: i.model, startedAt: clock.at, status: 200, fault: null, whole: true, tried: [], ...more }; };
  const tell = (alias, more) => { const r = seen(alias, more); f.requestStarted(r); f.afterRequest(r); };
  const triedOf = (alias, status) => { const i = list.find(x => x.alias === alias); return { engine: i.engine, model: i.model, status, name: alias }; };
  return { f, ctx, clock, list, calls, fails, lines, run, ask, tell, seen, triedOf, aside: () => f.status().aside.map(x => `${x.model}|${x.engine}`) };
}

test('with nothing set aside: what runs first, then the order of the list', async t => {
  const H = setup(t); H.run('b', 'x'); H.run('c', 'x'); assert.strictEqual((await H.ask('any')).to, 'b@x');
  H.list.length = 0; assert.strictEqual((await H.ask('any')).to, 'a@x'); assert.deepStrictEqual(H.calls, ['start a on x']);
});

test('plan B: the entries after the one that failed, then those before it, each once', async t => {
  const H = setup(t); H.run('b', 'x'); const r = await H.ask('any'); assert.strictEqual(r.to, 'b@x');
  assert.strictEqual(await r.next(), 'c@x'); assert.strictEqual(await r.next(), 'a@x'); assert.strictEqual(await r.next(), null); assert.strictEqual(await r.next(), null);
});

test('what sets an engine aside, and what does not', async t => {
  const H = setup(t); for (const m of ['a', 'b', 'c']) H.run(m, 'x');
  for (const more of [{ status: 400 }, { status: 429 }, { status: 500 }, { status: 501 }, { status: 0 }]) { H.tell('a@x', { ...more, whole: false }); assert.deepStrictEqual(H.aside(), [], JSON.stringify(more)); }
  H.tell('b@x', { status: 400, tried: [H.triedOf('a@x', 500)] }); assert.deepStrictEqual(H.aside(), [], 'the next one refused it too');
  H.tell('b@x', { tried: [H.triedOf('a@x', 501)] }); assert.deepStrictEqual(H.aside(), [], 'cannot do it is not broken');
  H.tell('b@x', { tried: [H.triedOf('a@x', 500)] }); assert.deepStrictEqual(H.aside(), ['a|x']);
  assert.strictEqual((await H.ask('any')).to, 'b@x');
  H.tell('b@x', { status: 0, fault: 'unreachable', whole: false }); H.tell('c@x', { status: 200, fault: 'cut', whole: false }); assert.deepStrictEqual(H.aside().sort(), ['a|x', 'b|x', 'c|x']);
  assert.strictEqual((await H.ask('any')).to, 'a@x', 'all of them: the order of the list again');
  const S = setup(t); const i = S.run('a', 'x'); i.stopWhy = { by: 'user' }; S.tell('a@x', { status: 0, fault: 'unreachable', whole: false }); assert.deepStrictEqual(S.aside(), [], 'stopped, not broken');
});

test('it waits longer each time, up to an hour, and a good answer ends it', async t => {
  const H = setup(t); H.run('a', 'x'); H.run('b', 'x'); const fail = () => H.tell('a@x', { status: 0, fault: 'unreachable', whole: false });
  for (const mins of [1, 2, 4, 8, 16, 32, 60, 60]) { fail(); H.clock.at += mins * MIN - 1; assert.deepStrictEqual(H.aside(), ['a|x'], `${mins} minutes`); H.clock.at += 1; assert.deepStrictEqual(H.aside(), []); }
  assert.strictEqual((await H.ask('any')).to, 'a@x', 'its turn again');
  const old = H.clock.at - 5; fail(); H.tell('a@x', { startedAt: old }); assert.deepStrictEqual(H.aside(), ['a|x'], 'an answer begun before the failure proves nothing');
  H.tell('a@x', { status: 404 }); assert.deepStrictEqual(H.aside(), ['a|x'], 'nor does a refusal'); H.tell('a@x', { whole: false }); assert.deepStrictEqual(H.aside(), ['a|x'], 'nor half an answer');
  H.tell('a@x'); assert.deepStrictEqual(H.aside(), []); fail(); H.clock.at += MIN; assert.deepStrictEqual(H.aside(), [], 'counted from one minute again');
});

test('the time being up starts and stops nothing', async t => {
  const H = setup(t); H.run('b', 'x'); H.fails.add('a|x'); const a = H.run('a', 'x'); H.tell('a@x', { status: 0, fault: 'unreachable', whole: false }); a.status = 'failed';
  H.clock.at += 24 * 60 * MIN; assert.strictEqual((await H.ask('any')).to, 'b@x'); assert.deepStrictEqual(H.calls, []);
});

test('a start that fails is remembered for its preset only; a slow one is not a failure', async t => {
  const H = setup(t, { models: { a: ['x', 'y'], b: ['x'] }, aliases: { big: ['a-x', 'b'], small: ['a-x', 'a-y'] } }); H.fails.add('a|x');
  assert.strictEqual((await H.ask('big')).to, 'b@x'); assert.deepStrictEqual(H.calls, ['start a on x', 'start b on x']); assert.deepStrictEqual(H.aside(), ['a|x']);
  H.list.length = 0; H.calls.length = 0; assert.strictEqual((await H.ask('small')).to, 'a@y', 'another alias knows it too'); assert.deepStrictEqual(H.calls, ['start a on y']);
  H.list.length = 0; H.clock.at += 10 * MIN; H.fails.clear(); H.ctx.onWait = () => { H.clock.at += 9 * MIN; }; assert.strictEqual((await H.ask('big')).to, 'a@x'); assert.deepStrictEqual(H.aside(), []);
});

test('a person who stops a loading model does not get another one started, and one who starts a model wants it', async t => {
  const H = setup(t); H.ctx.onWait = i => { i.stopWhy = { by: 'user' }; i.status = 'stopped'; };
  const r = await H.ask('any'); assert.strictEqual(r.error.code, 503); assert.match(r.error.message, /stopped while it was loading/); assert.deepStrictEqual(H.calls, ['start a on x']); assert.deepStrictEqual(H.aside(), []);
  const a = H.run('a', 'x'); H.tell('a@x', { status: 0, fault: 'unreachable', whole: false }); assert.deepStrictEqual(H.aside(), ['a|x']); H.f.started(a, { by: 'ondemand' }); assert.deepStrictEqual(H.aside(), ['a|x']); H.f.started(a, { by: 'user' }); assert.deepStrictEqual(H.aside(), []);
});

test('a model asked for by its own name: its copy on another engine answers while this one is set aside', async t => {
  const H = setup(t, { models: { a: ['x', 'y'] }, aliases: {} });
  assert.strictEqual((await H.ask('a')).to, 'a'); assert.deepStrictEqual(H.calls, ['start a on x']);
  const r = await H.ask('a'); assert.strictEqual(await r.next(), 'a@y'); assert.strictEqual(await r.next(), null);
  H.tell('a@y', { tried: [H.triedOf('a@x', 500)] }); assert.strictEqual((await H.ask('a')).to, 'a@y'); H.clock.at += MIN; assert.strictEqual((await H.ask('a')).to, 'a');
});

test('the one that failed is the first to go when room is needed, unless something else is asked of it', async t => {
  const full = { now: { kind: 'gpu', fits: false, need: 9e9, free: 1e9, ctx: 8192, onCard: 1 }, alone: { kind: 'gpu', fits: true, ctx: 8192, onCard: 1 } };
  for (const [others, want] of [[0, 'stop b on x: make-room'], [1, 'stop a on x: make-room']]) {
    const H = setup(t); await H.ask('a on x'); await H.ask('b on x'); H.calls.length = 0; const r = await H.ask('any'); assert.strictEqual(r.to, 'a@x');
    // the failed one here is b: entered through its own alias
    H.ctx.config.presets.aliases.push({ id: 'z', name: 'z', targets: [{ kind: 'model', id: 'b' }, { kind: 'model', id: 'c' }] }); const z = await H.ask('z'); assert.strictEqual(z.to, 'b@x');
    H.f.requestStarted(H.seen('a@x')); H.f.afterRequest({ ...H.seen('a@x'), status: 200 });            // a's own request came and was answered
    for (let k = 0; k <= others; k++) H.f.requestStarted(H.seen('b@x'));
    let once = false; H.ctx.room = async ({ idle }) => { if (once) return { now: { ...full.now, fits: true }, alone: full.alone, holds: [] }; once = true; return { ...full, holds: idle.map(() => ({ card: 5000 })) }; };
    assert.strictEqual(await z.next(), 'c@x'); assert.deepStrictEqual(H.calls, [want, 'start c on x']);
  }
});

test('with load on demand off, only what runs is used', async t => {
  const H = setup(t, { enabled: false }); assert.match((await H.ask('any')).error.message, /load on demand is off/); H.run('a', 'x'); H.run('c', 'x');
  const r = await H.ask('any'); assert.strictEqual(r.to, 'a@x'); assert.strictEqual(await r.next(), 'c@x'); assert.strictEqual(await r.next(), null); assert.deepStrictEqual(H.calls, []);
});
