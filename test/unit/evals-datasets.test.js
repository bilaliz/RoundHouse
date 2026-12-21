'use strict';
// Downloading public test sets: against a local stand-in for Hugging Face's dataset viewer, with a pretend clock, so
// nothing really waits and nothing depends on timing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { fakeHf } = require('../fake-hf');
const DSM = require('../../lib/features/evals/datasets');
const gen = require('../../lib/features/evals/gen');

// A datasets module on a throw-away folder. hook(ms, ds) runs at every wait, before the pretend clock moves on.
function setup(t, server, { hook, token = () => null, data } = {}) {
  const DATA = data || fs.mkdtempSync(path.join(os.tmpdir(), 'rh-ds-'));
  if (!data) t.after(() => fs.rmSync(DATA, { recursive: true, force: true }));
  let clock = 1e12; const waits = [];
  const ds = DSM({ DATA }, { base: server.base, now: () => clock, random: () => 0.5, token,
    sleep: async (ms, signal) => { waits.push(ms); if (hook) await hook(ms, ds); clock += ms; if (signal && signal.aborted) throw Object.assign(new Error('Stopped.'), { name: 'AbortError' }); } });
  return { ds, waits, DATA, advance: ms => { clock += ms; } };
}

test('a whole set downloads at a polite pace, is folded into one file, and gives items', async t => {
  const hf = await fakeHf({ totals: { gsm8k: 250 } }); t.after(() => hf.close());
  const { ds, waits, DATA } = setup(t, hf);
  assert.deepStrictEqual(ds.sizes('gsm8k').map(x => x.plan), ['all'], 'a small set offers only everything');
  const job = ds.download('gsm8k');
  assert.strictEqual(job.plan, 'all'); assert.ok(!job.ctl, 'the controller stays on the server');
  await ds.wait('gsm8k');
  const end = ds.job('gsm8k');
  assert.strictEqual(end.state, 'done', end.error); assert.match(end.message, /all 250 questions/);
  assert.deepStrictEqual(hf.log.map(r => [r.offset, r.length]), [[0, 100], [100, 100], [200, 50]], 'the real total (250, not 1,319) is used from the first answer');
  assert.ok(waits.every(w => w === DSM.PACE.anonymous), `one request a second without a sign-in: ${waits}`);
  const saved = JSON.parse(fs.readFileSync(path.join(DATA, 'evals', 'datasets', 'gsm8k.json'), 'utf8'));
  assert.strictEqual(saved.rows.length, 250); assert.strictEqual(saved.total, 250);
  assert.ok(!fs.existsSync(path.join(DATA, 'evals', 'datasets', 'gsm8k.part.jsonl')));
  assert.deepStrictEqual(ds.have('gsm8k').complete, true);
  const items = ds.items('gsm8k', 5, gen.rng(1));
  assert.strictEqual(items.length, 5);
  for (const it of items) assert.strictEqual(it.check.answer, +it.id.split('-').pop(), 'the item id is the row index');
});

test('429 with Retry-After is a wait, not a failure; the pace slows down and the page sees "waiting"', async t => {
  const hf = await fakeHf({ totals: { gsm8k: 250 }, plan: r => (r.n === 1 ? { status: 429, headers: { 'Retry-After': '7' } } : r.n === 2 ? { status: 429, headers: { RateLimit: '"api";r=0;t=30' } } : null) });
  t.after(() => hf.close());
  const seen = [];
  const { ds, waits } = setup(t, hf, { hook: (ms, d) => { const j = d.job('gsm8k'); seen.push([j.state, j.waitWhy, j.message, j.waitSeconds]); } });
  ds.download('gsm8k'); await ds.wait('gsm8k');
  assert.strictEqual(ds.job('gsm8k').state, 'done');
  assert.deepStrictEqual(waits.slice(0, 2), [1000, 7500], 'the Retry-After seconds, plus a little jitter');
  assert.deepStrictEqual(seen[1].slice(0, 3), ['waiting', 'slow', 'Hugging Face asked RoundHouse to slow down.']);
  assert.strictEqual(seen[1][3], 8, 'the page can count down the seconds');
  assert.strictEqual(waits[2], 30500, 'the RateLimit header\'s t= when there is no Retry-After');
  assert.ok(waits.slice(3).length && waits.slice(3).every(w => w >= 4000), `after two 429s the pace is slower: ${waits}`);
  assert.strictEqual(hf.log.filter(r => r.offset === 100).length, 3, 'the same page is asked again');
});

test('server errors back off with jitter, and a long silence ends the download keeping the rows', async t => {
  const hf = await fakeHf({ totals: { gsm8k: 250 }, plan: r => (r.offset >= 100 ? { status: 503 } : null) });
  t.after(() => hf.close());
  const { ds, waits } = setup(t, hf);
  ds.download('gsm8k'); await ds.wait('gsm8k');
  const j = ds.job('gsm8k');
  assert.strictEqual(j.state, 'failed');
  const backs = waits.filter(w => w !== 1000);
  assert.deepStrictEqual(backs.slice(0, 5), [3750, 7500, 15000, 30000, 60000], 'doubling from 5 s, times a jitter of 0.5 to 1 (0.75 here)');
  assert.ok(backs.every(w => w <= 120000));
  assert.ok(backs.reduce((a, b) => a + b, 0) <= DSM.PATIENCE, 'gives up within the patience');
  assert.match(j.error, /kept answering with an error \(503\), so RoundHouse stopped after trying for \d+ minutes\. RoundHouse kept the 100 questions it has: tests can use them now, and Continue fetches the rest\. Press Continue in a few minutes\./);
  assert.deepStrictEqual(ds.have('gsm8k'), { rows: 100, total: 250, complete: false, at: ds.have('gsm8k').at });
  assert.strictEqual(ds.items('gsm8k', 500, gen.rng(2)).length, 100, 'a partial set is usable up to the rows it has');
});

test('a very long Retry-After ends at once, saying when to come back and that a sign-in may help', async t => {
  const hf = await fakeHf({ plan: r => (r.n >= 1 ? { status: 429, headers: { 'Retry-After': '3600' } } : null) }); t.after(() => hf.close());
  const { ds } = setup(t, hf);
  ds.download('gsm8k'); await ds.wait('gsm8k');
  const j = ds.job('gsm8k');
  assert.strictEqual(j.state, 'failed');
  assert.match(j.error, /^Hugging Face asked RoundHouse to wait 60 minutes before asking again\. RoundHouse kept the 100 questions/);
  assert.match(j.error, /Signing in to Hugging Face on the Accounts page may raise the limit\. Press Continue after that\.$/);
});

test('cancel stops at once and keeps the rows; Continue fetches only what is missing', async t => {
  const hf = await fakeHf({ totals: { gsm8k: 450 } }); t.after(() => hf.close());
  let stopAt = 2;
  const { ds } = setup(t, hf, { hook: (ms, d) => { if (--stopAt === 0) d.cancel('gsm8k'); } });
  ds.download('gsm8k'); await ds.wait('gsm8k');
  const j = ds.job('gsm8k');
  assert.strictEqual(j.state, 'cancelled');
  assert.strictEqual(j.message, 'Download stopped. RoundHouse kept the 200 questions it has: tests can use them now, and Continue fetches the rest.');
  assert.strictEqual(ds.have('gsm8k').rows, 200);
  const before = hf.log.length;
  ds.download('gsm8k'); await ds.wait('gsm8k');
  assert.strictEqual(ds.job('gsm8k').state, 'done');
  assert.deepStrictEqual(hf.log.slice(before).map(r => r.offset), [200, 300, 400], 'only the missing pages');
  assert.strictEqual(ds.have('gsm8k').rows, 450);
});

test('a download cut off by RoundHouse stopping carries on after a restart, skipping a half-written line', async t => {
  const hf = await fakeHf({ totals: { gsm8k: 300 } }); t.after(() => hf.close());
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-ds-')); t.after(() => fs.rmSync(DATA, { recursive: true, force: true }));
  const dir = path.join(DATA, 'evals', 'datasets'); fs.mkdirSync(dir, { recursive: true });
  const rows = Array.from({ length: 100 }, (_, i) => [i, { question: `old ${i}`, answer: `#### ${i}` }]);
  fs.writeFileSync(path.join(dir, 'gsm8k.part.jsonl'), `${JSON.stringify({ total: 300, at: 1, rows })}\n{"total":300,"rows":[[100,{"quest`);
  const { ds } = setup(t, hf, { data: DATA });
  assert.deepStrictEqual(ds.have('gsm8k'), { rows: 100, total: 300, complete: false, at: 1 }, 'what was on disk before the restart');
  assert.strictEqual(ds.sizes('gsm8k')[0].left, 2);
  ds.download('gsm8k'); await ds.wait('gsm8k');
  assert.deepStrictEqual(hf.log.map(r => r.offset), [100, 200]);
  assert.strictEqual(ds.have('gsm8k').rows, 300);
});

test('an old download (a plain list of rows) still reads, with the same item ids', async t => {
  const hf = await fakeHf(); t.after(() => hf.close());
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-ds-')); t.after(() => fs.rmSync(DATA, { recursive: true, force: true }));
  fs.mkdirSync(path.join(DATA, 'evals', 'datasets'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'evals', 'datasets', 'gsm8k.json'), JSON.stringify({ id: 'gsm8k', rows: [{ question: 'a', answer: '#### 5' }, { question: 'b', answer: '#### 6' }] }));
  const { ds } = setup(t, hf, { data: DATA });
  assert.strictEqual(ds.have('gsm8k').rows, 2);
  assert.deepStrictEqual(ds.items('gsm8k', 2, gen.rng(3)).map(x => [x.id, x.check.answer]).sort(), [['gsm8k-0', 5], ['gsm8k-1', 6]]);
});

test('a large set offers "enough for most runs": slices spread over the whole set, then everything else', async t => {
  const hf = await fakeHf({ totals: { hellaswag: 10042 } }); t.after(() => hf.close());
  const { ds } = setup(t, hf);
  const [enough, all] = ds.sizes('hellaswag');
  assert.deepStrictEqual([enough.plan, enough.rows, enough.requests, all.plan, all.rows, all.requests], ['enough', 500, 25, 'all', 10042, 101]);
  assert.strictEqual(enough.seconds, Math.round(25 * (DSM.PACE.anonymous + 500) / 1000));
  ds.download('hellaswag', 'enough'); await ds.wait('hellaswag');
  assert.strictEqual(ds.job('hellaswag').state, 'done');
  const offs = hf.log.map(r => r.offset);
  assert.strictEqual(offs.length, 25); assert.strictEqual(offs[0], 0); assert.strictEqual(offs[24], 10022);
  assert.ok(hf.log.every(r => r.length === 20));
  assert.strictEqual(ds.have('hellaswag').rows, 500);
  assert.ok(new Set(ds.items('hellaswag', 500, gen.rng(1)).map(x => x.tag)).size === 7, 'spread over the whole set');
  assert.strictEqual(ds.sizes('hellaswag')[0].left, 0, 'the sample is complete');
});

test('a refusal that waiting cannot fix ends with what happened and what to do', async t => {
  const hf = await fakeHf({ plan: r => (r.n === 0 ? { status: 401 } : { status: 404 }) }); t.after(() => hf.close());
  const { ds } = setup(t, hf);
  ds.download('gsm8k'); await ds.wait('gsm8k');
  assert.strictEqual(ds.job('gsm8k').error, 'Hugging Face would not give GSM8K without a sign-in (it answered 401). Nothing was downloaded yet. Sign in to Hugging Face on the Accounts page, then press Continue.');
  ds.download('gsm8k'); await ds.wait('gsm8k');
  assert.match(ds.job('gsm8k').error, /^Hugging Face no longer has GSM8K at openai\/gsm8k \(it answered 404\)\./);
});

test('the Hugging Face sign-in goes only to Hugging Face over https, and a signed-in download is faster', async t => {
  assert.ok(DSM.hfHost('https://datasets-server.huggingface.co/rows'));
  assert.ok(DSM.hfHost('https://huggingface.co/api/x'));
  for (const u of ['http://datasets-server.huggingface.co/rows', 'https://huggingface.co.evil.test/x', 'http://127.0.0.1:9/rows', 'https://evilhuggingface.co/']) assert.ok(!DSM.hfHost(u), u);
  const hf = await fakeHf({ totals: { gsm8k: 250 } }); t.after(() => hf.close());
  const { ds, waits } = setup(t, hf, { token: () => 'hf_test_not_a_real_token' });
  assert.ok(ds.signedIn());
  ds.download('gsm8k'); await ds.wait('gsm8k');
  assert.ok(hf.log.every(r => r.auth === null), 'never sent to a server that is not Hugging Face');
  assert.ok(waits.every(w => w === DSM.PACE.signedIn));
  assert.ok(!JSON.stringify(ds.list()).includes('hf_test'), 'never echoed');
});

test('Retry-After is read as seconds or as a date', () => {
  const H = o => ({ get: k => o[k] ?? null });
  assert.strictEqual(DSM.retryAfter(H({ 'retry-after': '12' }), 0), 12000);
  assert.strictEqual(DSM.retryAfter(H({ 'retry-after': new Date(61000).toUTCString() }), 1000), 60000);
  assert.strictEqual(DSM.retryAfter(H({ ratelimit: '"api";r=0;t=55' }), 0), 55000);
  assert.strictEqual(DSM.retryAfter(H({}), 0), null);
});

test('deleting a set stops its download and removes every file', async t => {
  const hf = await fakeHf({ plan: r => (r.n === 1 ? 'hang' : null) }); t.after(() => hf.close());
  const { ds, DATA } = setup(t, hf);
  ds.download('gsm8k');
  for (let i = 0; i < 500 && hf.log.length < 2; i++) await new Promise(r => setTimeout(r, 10));
  await ds.remove('gsm8k');
  assert.strictEqual(ds.have('gsm8k'), null);
  assert.deepStrictEqual(fs.readdirSync(path.join(DATA, 'evals', 'datasets')), []);
});
