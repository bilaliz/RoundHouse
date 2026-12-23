'use strict';
// What sharing opens, in the real window: "Compare with others" beside a finished Speed test, "Open detailed results" in
// Settings, and the tick that shares one run. A stand-in is the community site, and once the real one, on this computer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), http = require('http');
const { startHub, waitFor } = require('../harness');
const { openWindow } = require('../window');

const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'share-rows.json'), 'utf8'));
const WHO = { install: 'a'.repeat(32), secret: 'b'.repeat(64), salt: 'c' };
const answers = Array.from({ length: 3 }, (_, i) => [{ id: `p${i}`, tag: 'pp512', ttftMs: 238, promptTokens: 512, tokens: 4, tps: 80 }, { id: `t${i}`, tag: 'tg128', ttftMs: 20, promptTokens: 20, tokens: 128, tps: 88 }]).flat();
const RUN = { id: 'speed-1', at: Date.now() - 6e4, endedAt: Date.now(), state: 'done', parallel: 1, total: 6, suites: [{ id: 'gen-speed', n: 6, items: [] }], options: {}, models: [{ model: 'm', modelName: 'Example 8B', engine: 'llama-cpp', engineName: 'llama.cpp', state: 'done', done: 6,
  results: { 'gen-speed': answers }, scores: { 'gen-speed': { n: 6, pp: 2151, tg: 88, ttft: 238 } },
  ran: { at: Date.now(), run: 'i1', engine: 'llama-cpp', source: 'shipped', engineVersion: 'version: 5123 (abc1234)', onGpu: true, gpu: 'NVIDIA GeForce RTX 3060', vramTotalMb: 12288, host: { os: 'linux' }, settings: { ...FIX.bench.settings }, loadMs: 3000, peakMb: 6000, watts: 150,
    model: { repo: null, quant: 'Q4_K_M', format: 'gguf', meta: { arch: 'llama', params: '8B' } } } }] };
const fig = (mid, setups, lo, hi) => ({ mid, setups, ...(lo ? { lo, hi } : {}), ...(setups < 3 ? { early: true } : {}) });
const ANSWER = { engine: 'llama.cpp', model: 'Llama 8B', card: 'RTX 3060 12 GB', minSetups: 3, others: { same: { write: fig(80, 7, 70, 95), watts: fig(200, 2) }, all: { write: fig(60, 20, 50, 90), firstMs: fig(476, 9, 300, 500) } }, mine: { write: 88, perWatt: 0.6 },
  engines: [{ id: 'llama-cpp', name: 'llama.cpp', mine: true, write: fig(80, 7, 70, 95) }, { id: 'vllm', name: 'vLLM', mine: false, write: fig(70, 1) }] };

async function site(t) {
  const c = { calls: [], compare: () => [200, ANSWER], pass: () => [200, { pass: 'day.signed', until: '2027-01-01T00:00:00.000Z' }] };
  const server = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { const body = JSON.parse(b || '{}'), at = req.url.slice(4); c.calls.push({ at, body });
    const [code, o] = at === 'compare' ? c.compare() : at === 'pass' ? c.pass() : [200, { accepted: (body.rows || []).length, refused: [] }]; res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.close(); server.closeAllConnections(); });
  return Object.assign(c, { url: `http://127.0.0.1:${server.address().port}` });
}
const fake = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake.json'), 'utf8'));
async function hubWith(t, url, community = {}) {
  const hub = await startHub({ engines: [{ ...fake, id: 'llama-cpp', name: 'llama.cpp' }], config: { community: { on: false, asked: 1, ...WHO, ...community } }, env: { ROUNDHOUSE_COMMUNITY_URL: url }, files: { 'evals/runs/speed-1.json': JSON.stringify(RUN) } });
  t.after(() => hub.stop()); return hub;
}
const config = hub => JSON.parse(fs.readFileSync(path.join(hub.data, 'config.json'), 'utf8')).community;
async function atTest(t, hub) {
  const W = await openWindow(hub, { view: 'tests' }); t.after(() => W.close());
  (await W.until(() => W.button('Past results'), 'the list of tests')).click(); W.doc.querySelector('.ev-run').click(); await W.until(() => W.button('Compare with others'), 'the button');
  return W;
}

const canStart = W => { const b = W.button(/^Start with/); return !!b && !b.disabled; };

test('locked: Compare says what it shows and the two ways to open it, and sends nothing', { timeout: 60000 }, async t => {
  const c = await site(t), hub = await hubWith(t, c.url), W = await atTest(t, hub);
  W.button('Compare with others').click(); await W.until(() => W.sheet(), 'the sheet');
  assert.match(W.text(), /opens for people who share a result of their own.*basic results.*open to everyone.*works the same either way/); assert.ok(!W.button('Compare'));
  W.button('Share everyday runs').click(); await W.until(() => W.button('No, keep it here'), 'the question'); await W.until(() => W.doc.activeElement === W.button('No, keep it here'), 'the focus on No'); W.w.closeSheet ? W.w.closeSheet() : W.get('closeSheet()');
  W.button('Compare with others').click(); await W.until(() => W.button('Publish this speed', W.sheet() || W.doc.body) && W.sheet(), 'the sheet again'); W.button('Publish this speed').click(); await W.until(() => W.button('Publish'), 'the row to publish');
  assert.deepStrictEqual(c.calls, []); assert.strictEqual(config(hub).on, false); assert.deepStrictEqual(W.errors, []);
});

test('unlocked: it says what is sent, compares on the press, and a refusal is said in words', { timeout: 60000 }, async t => {
  const c = await site(t), hub = await hubWith(t, c.url, { sentCount: 1 }), W = await atTest(t, hub);
  W.button('Compare with others').click(); await W.until(() => W.button('Compare'), 'the sheet'); assert.match(W.text(), /sent to the community site to be looked up, and is not kept there/); assert.strictEqual(c.calls.length, 0, 'only on the press');
  const shown = JSON.parse(W.sheet().querySelector('.cm-json').textContent);
  c.compare = () => [400, { error: 'Not accepted: week.' }]; W.button('Compare').click(); await W.until(() => W.button('Try again'), 'the reason'); assert.match(W.text(), /Not compared.*Not accepted: week/); assert.ok(!W.sheet().querySelector('table'));
  c.compare = () => [200, ANSWER]; W.button('Try again').click(); await W.until(() => W.sheet().querySelector('.cm-cmp'), 'the comparison');
  assert.deepStrictEqual(c.calls.at(-1), { at: 'compare', body: { install: WHO.install, secret: WHO.secret, row: shown } });
  const text = W.text(), rows = W.sheet().querySelectorAll('.cm-cmp tbody tr');
  assert.match(text, /10% faster than the middle of 7 other computers with the same settings\./); assert.match(text, /50% shorter than the middle of 9 other computers, whatever their settings\./); assert.match(text, /25% less than the middle of 2 other computers with the same settings\. This is early: only 2 so far\./);
  assert.strictEqual(rows.length, 3, 'only what both sides know'); assert.strictEqual(W.sheet().querySelectorAll('.cm-range').length, 2, 'no range for two'); assert.match(W.sheet().querySelector('.cm-range').getAttribute('aria-label'), /from 70 tokens\/s to 95 tokens\/s\. Yours, 88 tokens\/s, is inside it/);
  assert.match(W.sheet().querySelector('.cm-own').textContent, /llama\.cppThe one you tested/); assert.strictEqual(W.sheet().querySelectorAll('.cm-own').length, 1);
  W.button('Close').click(); c.compare = () => [200, { ...ANSWER, others: { same: {}, all: {} }, engines: [] }];
  W.button('Compare with others').click(); await W.until(() => W.sheet() && /Nobody else has published/.test(W.text()), 'no question the second time'); assert.match(W.text(), /Yours would be the first/); assert.ok(!W.sheet().querySelector('table'));
  assert.deepStrictEqual(W.errors, []);
});

test('Settings opens the detailed results in a tab made during the press, and closes it when that fails', { timeout: 60000 }, async t => {
  const c = await site(t), hub = await hubWith(t, c.url, { sentCount: 2 }), W = await openWindow(hub, { view: 'settings' }); t.after(() => W.close());
  const tab = { opener: 1, closed: false, to: null, close() { this.closed = true; } }; tab.location = { replace: u => { tab.to = u; } }; W.w.open = () => Object.assign(tab, { opener: 1, closed: false, to: null });
  (await W.until(() => W.button('Open detailed results'), 'the row')).click(); assert.strictEqual(tab.closed, false, 'opened at once'); await W.until(() => tab.to, 'its address'); assert.strictEqual(tab.to, `${c.url}/#pass=day.signed`); assert.strictEqual(tab.opener, null);
  assert.ok(!JSON.stringify(config(hub)).includes('day.signed') && !hub.log().includes('day.signed'), 'the pass is not kept or logged');
  c.pass = () => [409, { error: 'x' }]; W.button('Open detailed results').click(); await W.until(() => tab.closed, 'the tab to close'); assert.match(W.doc.getElementById('toasts').textContent, /holds nothing from this RoundHouse/);
  W.w.open = () => null; const n = c.calls.length; W.button('Open detailed results').click(); await W.until(() => /did not let RoundHouse open a tab/.test(W.doc.getElementById('toasts').textContent), 'the blocked tab'); assert.strictEqual(c.calls.length, n, 'no pass is asked for');
});

test('the tick beside Run starts empty, goes with that start only, and can be changed while it runs', { timeout: 90000 }, async t => {
  const c = await site(t), hub = await hubWith(t, c.url), W = await openWindow(hub, { view: 'home' }); t.after(() => W.close());
  const sent = []; const real = W.w.fetch; W.w.fetch = (u, o = {}) => { if (/\/api\/launch$/.test(u)) { const b = JSON.parse(o.body); if (!b.dry) sent.push(b); } return real(u, o); };
  const next = () => W.doc.querySelector('.cm-next input'), inSheet = () => W.doc.querySelector('.sheet .cm-start');
  await W.until(next, 'the tick above the list'); assert.strictEqual(next().checked, false); assert.match(W.text(), /Share how the next run goes with the community/); assert.match(W.text(), /Never your name, prompts or files\. In return, the detailed results open for you\./);
  assert.strictEqual(W.doc.querySelectorAll('.cm-next').length, 1);

  // Home: ticked, Run pressed, empty again at once
  next().checked = true; next().fire('change'); W.doc.querySelector('.home-run').click(); assert.strictEqual(next().checked, false);
  await waitFor(async () => (await hub.api('status')).instances.length === 1, 20000, 'the model to start'); assert.deepStrictEqual(sent.map(b => b.share), [true]);
  const first = (await hub.api('status')).instances[0].id; assert.deepStrictEqual(Object.keys(config(hub).once), [first]); assert.strictEqual(config(hub).on, false);

  // the Running page: what will happen, and taking it back
  W.get("poll().then(() => go('running'))"); const box = () => W.doc.querySelector(`[data-share="${first}"]`); await W.until(() => box() && box().checked, 'the ticked run'); assert.match(W.doc.querySelector('.run-share').textContent, /Will be shared 10 minutes after it ends/);
  box().checked = false; box().fire('change'); await W.until(() => box() && !box().checked && /Share how this run goes/.test(W.doc.querySelector('.run-share').textContent), 'the tick to go'); assert.deepStrictEqual(config(hub).once, {});
  box().checked = true; box().fire('change'); await W.until(() => /Will be shared/.test(W.doc.querySelector('.run-share').textContent), 'the tick again'); assert.deepStrictEqual(Object.keys(config(hub).once), [first]);

  // the start sheet: empty, in the foot; "See what is sent" leaves the sheet open; not ticked, nothing goes along
  await hub.api(`instances/${first}/stop`, { method: 'POST' }); await W.until(() => W.get('live().length') === 0, 'the end');
  await W.until(() => /Not shared, because it ended before the model answered anything/.test((W.doc.querySelector('.run-share') || {}).textContent), 'why it is not shared'); assert.deepStrictEqual(config(hub).once, {});
  const open = () => W.get('openRun(S.lib.models.find(m => /tiny/i.test(m.name)))');
  await open(); await W.until(() => inSheet() && !inSheet().hidden, 'the tick'); assert.ok(inSheet().closest('.sheet-foot')); const mine = inSheet().querySelector('input'); assert.strictEqual(mine.checked, false);
  mine.checked = true; W.button('See what is sent', inSheet()).click(); await W.until(() => W.doc.querySelector('.cm-over'), 'what is sent'); W.button('Close', W.doc.querySelector('.dialog')).click(); assert.ok(W.sheet() && inSheet().querySelector('input').checked, 'the sheet is as it was');
  await W.until(() => canStart(W), 'Start'); W.button(/^Start with/).click(); await W.until(() => sent.length === 2, 'the start'); assert.strictEqual(sent[1].share, true); await W.until(() => !W.sheet(), 'the sheet to close');
  await open(); await W.until(() => inSheet() && !inSheet().hidden, 'the tick'); assert.strictEqual(inSheet().querySelector('input').checked, false, 'empty every time'); await W.until(() => canStart(W), 'Start'); W.button(/^Start with/).click(); await W.until(() => sent.length === 3, 'the start'); assert.ok(!('share' in sent[2]));
  assert.strictEqual(Object.keys(config(hub).once).length, 1); assert.strictEqual(c.calls.length, 0, 'nothing is sent before the 10 minutes');
  await W.until(() => !W.sheet(), 'the sheet to close');

  // a start by an app or a script says nothing about sharing; with sharing on there is no tick anywhere
  await hub.api('community', { method: 'POST', body: { on: true } }); await W.get('poll()'); await open(); await W.until(() => canStart(W), 'the sheet'); assert.strictEqual(inSheet().hidden, true);
  W.get('closeSheet()'); for (const v of ['home', 'models', 'running']) { W.get(`go('${v}')`); assert.ok(!next() && !W.doc.querySelector('[data-share]'), v); }
  assert.deepStrictEqual(W.errors, []);
});

test('no tick while the collection is not open', { timeout: 60000 }, async t => {
  const hub = await hubWith(t, ''), W = await openWindow(hub, { view: 'home' }); t.after(() => W.close());
  await W.until(() => W.doc.querySelector('.home-run'), 'Home'); assert.ok(!W.doc.querySelector('.cm-next'));
  await W.get('openRun(S.lib.models.find(m => /tiny/i.test(m.name)))'); await W.until(() => W.doc.querySelector('.sheet .cm-start'), 'the sheet'); await W.until(() => canStart(W), 'the engine'); assert.strictEqual(W.doc.querySelector('.sheet .cm-start').hidden, true);
});

test('with the real collector: publish, open, compare with others, delete, closed again', { timeout: 60000 }, async t => {
  const { serve } = await import('../../community/test/local.mjs'); const c = await serve({}); t.after(() => c.close());
  const hub = await hubWith(t, c.url); const post = (p, body) => hub.api(`community/${p}`, { method: 'POST', body }), ask = { test: 'speed-1', k: 0 };
  await assert.rejects(post('compare', ask), e => e.status === 409);
  const { row } = await hub.api('community/bench/speed-1/0');
  for (let i = 1; i <= 4; i++) { const r = await c.post('/v1/bench', { install: String(i).repeat(32), secret: String(i).repeat(64), rows: [{ ...row, id: String(i).repeat(24), write: 40 + i * 10, total: 40 + i * 10 }] }, { 'cf-connecting-ip': `192.0.2.${i}` }); assert.strictEqual(r.accepted, 1, JSON.stringify(r)); }
  assert.strictEqual((await post('bench', { ...ask, row })).published, true);
  const { url } = await post('pass', {}); assert.match(url, /\/#pass=.+/); const [base, pass] = url.split('/#pass=');
  assert.strictEqual((await (await fetch(`${base}/api/settings`, { headers: { authorization: `Bearer ${pass}` } })).json()).open, false, 'the site takes the pass');
  const d = await post('compare', ask); assert.deepStrictEqual([d.same.write.setups, d.same.write.mid, d.same.write.early], [4, 65, false], 'its own row is not among the others'); assert.ok(d.mine.answerMs > 0 && d.mine.perWatt > 0); assert.deepStrictEqual(d.engines.map(e => [e.id, e.mine]), [['llama-cpp', true]]);
  assert.strictEqual((await c.get('/api/results')).status, 200);
  await post('forget', {}); await assert.rejects(post('pass', {}), e => e.status === 409); assert.strictEqual((await hub.api('community')).unlocked, false);
});
