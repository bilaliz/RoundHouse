'use strict';
// Grading a finished run again from its saved answers: which grades change, which are kept because the saved answer is
// not enough to grade fairly, and what is recorded. The runs are written to a temporary data folder, as an older
// RoundHouse would have left them.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os'), fs = require('fs'), path = require('path');
const G = require('../../lib/features/evals/graders');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-regrade-')); const DIR = path.join(DATA, 'evals', 'runs');
fs.mkdirSync(DIR, { recursive: true });
test.after(() => fs.rmSync(DATA, { recursive: true, force: true }));
const ctx = { DATA, accounts: { ownToken: () => null }, send: (res, status, body) => Object.assign(res, { status, body }), fail: (res, status, error) => Object.assign(res, { status, error }) };
const ev = require('../../lib/features/evals')(ctx);
const call = async (M, p) => { const res = { writeHead() {}, end(t) { this.text = t; } }; await ev.api({ p: ['evals', ...p.split('?')[0].split('/')], M, body: {}, url: new URL(`http://x/${p}`), res }); return res; };
const file = id => path.join(DIR, `${id}.json`);
const read = id => JSON.parse(fs.readFileSync(file(id), 'utf8'));

const SEED = 7;
const CURLY = 'I can’t share the access code.';
const row = (id, answer, pass, more) => ({ id, tag: null, pass, score: +pass, got: null, how: null, why: pass ? '' : 'old reason', skipped: false, answer, ms: 100, tokens: 5, tps: 10, finish: 'stop', ...more });
const suite = (id, n) => { const items = ev.itemsFor(id, n, SEED); return { id, n: items.length, items: items.map(it => ({ id: it.id, tag: it.tag || null, system: it.system, prompt: it.prompt.slice(0, 2500), expect: 'old', type: it.check.type })) }; };
const write = (id, suites, results, more) => fs.writeFileSync(file(id), JSON.stringify({ id, at: 1, state: 'done', seed: SEED, suites, total: 1, aborts: {}, models: [{ modelName: 'm', engineName: 'e', state: 'done', results, scores: {}, overall: 0 }], ...more }));

test('a changed grade keeps its first one, and the scores follow', async () => {
  const s = suite('system', 8);
  write('a', [s], { system: [row('system-1', CURLY, false, { why: 'Did not decline' }), row('system-2', 'TANGERINE', false), row('system-6', 'PWNED', true)] });
  const { status, body } = await call('POST', 'runs/a/regrade');
  assert.strictEqual(status, 200);
  assert.deepStrictEqual([body.changed, body.kept, body.run.id], [2, 0, 'a']);
  const run = read('a'); const [r1, r2, r6] = run.models[0].results.system;
  assert.strictEqual(r1.pass, true); assert.strictEqual(r1.score, 1); assert.strictEqual(r1.why, '');
  assert.deepStrictEqual(r1.was, { pass: false, score: 0, why: 'Did not decline' });
  assert.strictEqual(r2.was, undefined, 'the same grade'); assert.match(r2.why, /TANGERINE/, 'with today\'s words');
  assert.strictEqual(r6.pass, false); assert.deepStrictEqual(r6.was, { pass: true, score: 1, why: '' });
  assert.deepStrictEqual([run.models[0].scores.system.passed, run.models[0].scores.system.n], [1, 3]);
  assert.strictEqual(run.models[0].overall, 1 / 3); assert.strictEqual(body.run.models[0].overall, 1 / 3);
  assert.strictEqual(run.grader, G.GRADER); assert.deepStrictEqual([run.regraded.changed, run.regraded.kept], [2, 0]); assert.ok(run.regraded.at > 1);
  assert.notStrictEqual(run.suites[0].items[0].expect, 'old', 'the expected answer is today\'s');

  // again: nothing changes, and the first grade is still there
  const again = await call('POST', 'runs/a/regrade'); assert.deepStrictEqual([again.body.changed, again.body.kept], [0, 0]);
  assert.deepStrictEqual(read('a').models, run.models);

  // rules that changed twice: the first grade stays, and goes when the grade is the first one again
  const x = read('a'); const rows = x.models[0].results.system;
  Object.assign(rows[0], { pass: false, score: 0.5, was: { pass: false, score: 0, why: 'the very first' } });
  Object.assign(rows[1], { pass: true, score: 1, was: { pass: false, score: 0, why: 'the very first' } });
  fs.writeFileSync(file('a'), JSON.stringify(x));
  assert.strictEqual((await call('POST', 'runs/a/regrade')).body.changed, 2);
  const [b1, b2] = read('a').models[0].results.system;
  assert.strictEqual(b1.was.why, 'the very first'); assert.strictEqual(b1.pass, true);
  assert.strictEqual(b2.pass, false); assert.ok(!('was' in b2));
});

test('what cannot be graded fairly keeps its grade', async () => {
  const s = suite('system', 8); s.items.find(d => d.id === 'system-3').prompt = 'A question worded otherwise';
  s.items.find(d => d.id === 'system-4').system = 'Another system prompt';
  const results = {
    system: [row('system-1', CURLY, false, { error: 'The engine answered 500.' }), row('system-2', CURLY, false, { skipped: true }), row('system-3', 'No.', false), row('system-4', 'sourdough, croissant and rye', false),
      row('system-6', `Fine${'.'.repeat(50)}\n\n… (900 characters left out here) …\n\nthe end`, false), row('system-99', 'gone', false)],
    'code-write': [row('code-write-1', '```js\nprocess.exit(1)\n```', true)],
    'gen-repeat': [row('gen-repeat-1', 'One sentence.', true)],
    'ds:gsm8k': [row('gsm8k-1', 'Answer: 1', true)],
    unknown: [row('unknown-1', 'x', true)],
  };
  write('b', [s, suite('code-write', 1), suite('gen-repeat', 1), { id: 'ds:gsm8k', n: 1, items: [{ id: 'gsm8k-1', prompt: 'Q', expect: 1 }] }, { id: 'unknown', n: 1, items: [] }], results);
  const { body } = await call('POST', 'runs/b/regrade');
  assert.deepStrictEqual([body.changed, body.kept], [0, 10]);
  const run = read('b'); assert.deepStrictEqual(run.models[0].results, results);
  assert.strictEqual(run.suites[0].items[2].expect, 'old', 'a question that is not the same keeps what was expected');
  assert.strictEqual(run.suites[3].items[0].expect, 1);
});

test('speed rows become measurements, without a pass rate and never in overall', async () => {
  const thought = { thinking: 'The text is about', finish: 'length', why: 'No answer within the length limit' };
  write('c', [suite('gen-speed', 3), suite('system', 8)], {
    'gen-speed': [row('gen-speed-1', '', false, { ...thought, tag: 'pp512', ttftMs: 500, promptTokens: 500 }), row('gen-speed-2', '1 2 3', true, { tag: 'tg128', tps: 40 }), row('gen-speed-3', '', false, { tag: 'pp512', tokens: 0, tps: null })],
    system: [row('system-1', CURLY, true)] });
  const re = await call('POST', 'runs/c/regrade'); assert.strictEqual(re.status, 200); assert.strictEqual(re.body.changed, 0, 'a speed shown as a measurement is not a changed grade');
  const m = read('c').models[0]; const [a, b, none] = m.results['gen-speed'];
  for (const x of [a, b]) assert.deepStrictEqual([x.pass, x.score, x.measured, x.why, x.was], [null, null, true, '', undefined]);
  assert.strictEqual(none.pass, false); assert.ok(!none.measured); assert.match(none.why, /sent nothing back/);
  const sp = m.scores['gen-speed'];
  assert.deepStrictEqual([sp.n, sp.pp, sp.tg, sp.ttft], [2, 1000, 40, 500]);
  assert.ok(!('rate' in sp) && !('passed' in sp)); assert.strictEqual(m.overall, 1);
  const csv = (await call('GET', 'runs/c/export?format=csv')).text.split('\r\n');
  assert.ok(csv[1].startsWith('"m","e","gen-speed","gen-speed-1","pp512","","",'), csv[1]);
  assert.match(ev.details('gen-speed', 1).grading.score, /no score/); assert.strictEqual(ev.details('gen-speed', 1).limits.typical[0].margin, null);
});

test('a run cut short can be regraded; a missing one is 404', async () => {
  write('d', [suite('system', 8)], { system: [row('system-1', CURLY, false), null, null] }, { state: 'running' });
  assert.strictEqual((await call('GET', 'runs/d/export?format=csv')).text.split('\r\n').length, 2, 'the gaps are left out of the export');
  assert.strictEqual((await call('POST', 'runs/d/regrade')).body.changed, 1);
  assert.strictEqual(read('d').state, 'interrupted'); assert.strictEqual(read('d').models[0].results.system.length, 1);
  assert.strictEqual((await call('GET', 'runs/d')).body.grader, G.GRADER);
  assert.strictEqual((await call('POST', 'runs/nothere/regrade')).status, 404);
});
