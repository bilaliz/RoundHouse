'use strict';
// The details view of every test: present, and saying what a run really does. Each check compares the payload with
// the generators, the grader and the request a run sends, not with copies of their text.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os'), fs = require('fs'), path = require('path');
const G = require('../../lib/features/evals/graders');
const gen = require('../../lib/features/evals/gen');
const ST = require('../../lib/features/evals/static');
const DSM = require('../../lib/features/evals/datasets');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-details-'));
test.after(() => fs.rmSync(DATA, { recursive: true, force: true }));
const ev = require('../../lib/features/evals')({ DATA, accounts: { ownToken: () => null } });
const ALL = [...ev.SUITES.map(s => s.id), ...Object.keys(DSM.SETS).map(id => `ds:${id}`)];

test('every suite and every public test set has complete details', () => {
  for (const id of ALL) {
    const d = ev.details(id, 11);
    assert.ok(d, id);
    assert.ok(d.name && d.measures.what && d.measures.why, `${id}: what and why`);
    assert.ok(d.source.text.length > 60, `${id}: where the questions come from`);
    assert.ok(d.grading.rules.length && d.grading.rules.every(r => r.rule && r.pass && !/Unknown check/.test(r.rule)), `${id}: grading in words`);
    assert.ok(d.limits.text && d.limits.typical.length && d.limits.weak.length, `${id}: limits`);
    for (const f of d.source.follows) assert.match(f.url, /^https:\/\//, `${id}: link`);
    if (d.kind === 'public') { assert.match(d.source.url, /^https:\/\/huggingface\.co\/datasets\//); assert.match(d.source.text, /trained on/); }
    else assert.match(d.source.text, /not .+'s own questions/, `${id}: says the questions are RoundHouse's own`);
  }
  assert.strictEqual(ev.details('nope', 1), null);
});

test('the examples are the items a run with that seed gets, and "other examples" are different', () => {
  for (const s of ev.SUITES) {
    const d = ev.details(s.id, 5);
    assert.ok(d.examples.items.length >= 3 && d.examples.items.length <= 5, s.id);
    const run = new Map(ev.itemsFor(s.id, s.gen ? 24 : s.list.length, 5).map(it => [it.id, it]));
    for (const x of d.examples.items) {
      const it = run.get(x.id); assert.ok(it, `${s.id}: ${x.id} is a real item of the run`);
      if (it.prompt.length < 1800) assert.strictEqual(x.prompt, it.prompt, `${s.id}: the same question`);
      assert.deepStrictEqual(x.expected, it.check.type === 'code' ? null : x.expected);
      assert.strictEqual(x.rule, G.describe(it.check).pass, `${s.id}: the grader's own words for this item`);
      if (x.options) assert.ok(x.options.some(o => o.letter === it.check.answer), `${s.id}: the right option is listed`);
    }
    const other = ev.details(s.id, 6).examples.items.map(x => x.prompt);
    if (s.id !== 'gen-repeat' && (s.gen || s.list.length > 4)) assert.notDeepStrictEqual(other, d.examples.items.map(x => x.prompt), `${s.id}: another seed gives other examples`);
  }
});

test('what the model is sent is the request a run makes', () => {
  for (const s of ev.SUITES) {
    const d = ev.details(s.id, 3);
    const items = s.gen ? gen.generate(s.id, 60, 'details') : ev.itemsFor(s.id, s.list.length, 'details');
    const body = ev.requestBody({ ...ev.DEFAULTS, seed: 3 }, 'm', items[0]);
    assert.deepStrictEqual(d.sent.keys, Object.keys(body).filter(k => k !== 'messages' && k !== 'model'), s.id);
    assert.strictEqual(d.sent.settings.temperature, ev.DEFAULTS.temperature);
    assert.strictEqual(d.sent.settings.top_p, body.top_p);
    for (const t of d.sent.instructions) assert.ok(items.some(it => it.prompt.endsWith(t.text)), `${s.id}: "${t.text}" ends real questions`);
    for (const sys of d.sent.system) assert.ok(items.some(it => it.system === sys), `${s.id}: a real system prompt`);
    assert.strictEqual(!!d.sent.tools, items.some(it => it.tools), `${s.id}: tools`);
    const fixed = items.filter(it => it.maxTokens).map(it => `${it.maxTokens} tokens`);
    for (const f of fixed) assert.ok(d.sent.settings.maxTokens.some(x => x.startsWith(f)), `${s.id}: answer length ${f}`);
    assert.match(d.sent.settings.thinking, /^not set/, 'a run never sets thinking');
    assert.ok(!Object.keys(body).some(k => /think|reason/i.test(k)));
  }
  const gsm = ev.details('gen-math', 1);
  assert.deepStrictEqual(gsm.sent.instructions, [{ text: 'Solve it step by step, then give the final answer on the last line as "Answer: <number>".', share: 100 }]);
  assert.strictEqual(ev.details('gen-long-4k', 1).sent.settings.maxTokens[0], '512 tokens, fixed for this kind of question');
});

test('the grading rule in words agrees with what the grader does', () => {
  // the number rule: every form it names is read strictly, and commas, dollar signs and fractions are as it says
  for (const [, label] of G.NUMBER_FORMS) for (const form of label.match(/"[^"]+"|\\boxed\{42\}/g)) assert.deepStrictEqual(G.extractNumber(form.replace(/"/g, '')), { value: 42, how: 'strict' }, form);
  assert.strictEqual(G.grade({ type: 'number', answer: 1004 }, 'Answer: $1,004').pass, true);
  assert.strictEqual(G.grade({ type: 'number', answer: 0.75 }, 'Answer: 3/4').pass, true);
  assert.strictEqual(G.grade({ type: 'number', answer: 7 }, 'first 3 then 7').how, 'flexible', '"the last number" when no form is used');
  for (const form of ['Answer: C', 'The answer is C', 'Final answer: C', 'The correct option is C', 'blah\nC']) assert.strictEqual(G.extractChoice(form).value, 'C', form);
  assert.strictEqual(G.grade({ type: 'exact', answer: 'Mara Ellison' }, 'Answer: the mara ellison.').pass, true, 'capitals, punctuation and "the" ignored');
  assert.strictEqual(G.grade({ type: 'constraints', rules: [['noCommas'], ['lowercase']] }, 'all small, sadly').score, 0.5, 'partial credit is the share of rules');
  // every instruction rule has words, and every kind of check any suite uses is described
  assert.deepStrictEqual(Object.keys(G.RULE_TEXT).sort(), Object.keys(G.CONSTRAINTS).sort());
  const checks = [...Object.values(ST).filter(Array.isArray).flat().map(x => x.check), ...Object.keys(gen.GEN).flatMap(id => gen.generate(id, 12, 1).map(x => x.check)),
    ...Object.values(DSM.SETS).map(s => s.item(s.shape, gen.rng(1))).filter(Boolean).map(x => x.check)];
  for (const c of checks) { const d = G.describe(c); assert.ok(d.rule && d.pass && !/Unknown/.test(d.rule), c.type); if (c.rules) for (const r of c.rules) assert.ok(G.RULE_TEXT[r[0]], r[0]); }
  // what a run expects always passes its own grader when given as the answer
  for (const id of ['gen-math', 'gen-bbh', 'knowledge', 'science', 'math', 'code-read']) for (const x of ev.details(id, 9).examples.items) {
    const it = ev.itemsFor(id, id.startsWith('gen') ? 24 : 99, 9).find(y => y.id === x.id);
    const ans = Array.isArray(x.expected) ? x.expected.join(' ') : x.expected;
    assert.strictEqual(G.grade(it.check, `Answer: ${ans}`).pass, true, `${id} ${x.id}: ${ans}`);
  }
});

test('the variety counted for generated suites is what the generators draw from', () => {
  assert.strictEqual(ev.details('gen-math', 1).source.made.count, gen.WORD.length);
  const tags = new Set(gen.generate('gen-bbh', 40, 1).map(x => x.tag));
  assert.strictEqual(ev.details('gen-bbh', 1).source.made.count, tags.size);
  assert.deepStrictEqual(ev.details('gen-bbh', 1).source.made.kinds, [...tags]);
  assert.strictEqual(ev.details('gen-long-16k', 1).source.made.count, new Set(gen.generate('gen-long-16k', 6, 1).map(x => x.tag)).size);
  assert.strictEqual(ev.details('knowledge', 1).source.count, ST.KNOWLEDGE.length);
});

test('the margin of error is the Wilson range the score table shows', () => {
  const d = ev.details('gen-math', 1); const std = d.limits.typical.find(t => t.preset === 'Standard');
  const [lo, hi] = G.wilson(std.n / 2, std.n);
  assert.strictEqual(std.margin, Math.round((hi - lo) / 2 * 100));
  assert.match(d.limits.text, new RegExp(`^With ${std.n} questions, a score can be off by about ±${std.margin} points`));
  assert.strictEqual(ev.details('ds:gsm8k', 1).limits.typical[0].n, ev.RUN_N);
});

test('a public set shows how a row becomes a question before download, and real rows after', async () => {
  const before = ev.details('ds:gsm8k', 1);
  assert.strictEqual(before.examples.items.length, 0);
  assert.match(before.examples.note, /once GSM8K is downloaded/);
  assert.ok(before.sent.shape.prompt.startsWith(DSM.SETS.gsm8k.shape.question));
  assert.strictEqual(before.sent.shape.expected, 16);
  const dir = path.join(DATA, 'evals', 'datasets'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'gsm8k.part.jsonl'), `${JSON.stringify({ total: 1319, rows: Array.from({ length: 30 }, (_, i) => [i, { question: `Q${i}?`, answer: `#### ${i}` }]) })}\n`);
  const ev2 = require('../../lib/features/evals')({ DATA, accounts: { ownToken: () => null } });
  const after = ev2.details('ds:gsm8k', 2);
  assert.strictEqual(after.examples.items.length, 4);
  for (const x of after.examples.items) assert.strictEqual(x.expected, +x.id.split('-').pop());
  assert.match(after.examples.note, /30 of 1,319 rows downloaded so far/);
  assert.strictEqual(after.limits.typical[0].n, 30, 'a run can use only the rows there are');
});
