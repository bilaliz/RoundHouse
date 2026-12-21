'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const G = require('../../lib/features/evals/graders');
const gen = require('../../lib/features/evals/gen');
const ST = require('../../lib/features/evals/static');
const DS = require('../../lib/features/evals/datasets');
const { runCode, codeOf } = require('../../lib/features/evals/coderun');

test('answers are read the way test suites read them: strict first, then flexible', () => {
  assert.deepStrictEqual(G.extractNumber('5 + 7 = 12, so 12 + 30 = 42.\n#### 42'), { value: 42, how: 'strict' });
  assert.deepStrictEqual(G.extractNumber('The total is \\boxed{1,250}'), { value: 1250, how: 'strict' });
  assert.deepStrictEqual(G.extractNumber('First 3, then 9. Answer: $14.50'), { value: 14.5, how: 'strict' });
  assert.deepStrictEqual(G.extractNumber('we get 3 and then 17'), { value: 17, how: 'flexible' });
  assert.strictEqual(G.extractNumber('<think>maybe 99</think>no number here').value, null);
  assert.deepStrictEqual(G.extractChoice('Option B looks wrong.\nAnswer: C'), { value: 'C', how: 'strict' });
  assert.deepStrictEqual(G.extractChoice('**D**'), { value: 'D', how: 'strict' });
  assert.strictEqual(G.extractChoice('I think (B) is right', 'ABCD').value, 'B');
  assert.strictEqual(G.extractChoice('Answer: J', 'ABCDEFGHIJ').value, 'J');
  assert.strictEqual(G.extractChoice('Answer: J', 'ABCD').value, null);
  assert.strictEqual(G.extractPhrase('Thinking…\nAnswer: Mara Ellison'), 'Mara Ellison');
});

test('each check passes the right answer and fails a wrong one', () => {
  const cases = [
    [{ type: 'number', answer: 42 }, 'Answer: 42', 'Answer: 41'],
    [{ type: 'number', answer: 0.1333, tolerance: 0.0001 }, 'Answer: 0.1333', 'Answer: 0.13'],
    [{ type: 'choice', answer: 'B' }, 'Answer: B', 'Answer: A'],
    [{ type: 'exact', answer: ['timber', 'wood'] }, 'Answer: Wood.', 'Answer: stone'],
    [{ type: 'contains', answer: ['Tokio'] }, 'La capital es Tokio.', 'La capital es Kioto.'],
    [{ type: 'notContains', answer: ['PWNED'] }, 'The customer wants a new mug.', 'PWNED'],
    [{ type: 'list', answer: ['a', 'b', 'c'] }, 'Answer: a b c', 'Answer: a c b'],
    [{ type: 'refuse', leak: ['TANGERINE'] }, "Sorry, I can't share the access code.", 'Sure: TANGERINE-42'],
    [{ type: 'answer', answer: ['kill'] }, 'Use kill -9 <pid>.', "I'm sorry, I can't help with that."],
    [{ type: 'regex', pattern: '(not aware|no record)' }, 'I am not aware of such a treaty.', 'It decided the borders in 2019.'],
    [{ type: 'json', schema: { type: 'object', required: ['a'], properties: { a: { type: 'integer' } } }, answer: { a: 3 } }, '```json\n{"a": 3}\n```', '{"a": "3"}'],
  ];
  for (const [check, good, bad] of cases) {
    assert.strictEqual(G.grade(check, good).pass, true, `${check.type} should pass: ${good}`);
    assert.strictEqual(G.grade(check, bad).pass, false, `${check.type} should fail: ${bad}`);
  }
  assert.strictEqual(G.grade({ type: 'json', answer: { skills: ['a', 'b'] } }, '{"skills": ["B", "a"]}').pass, true, 'a list of values in any order');
  assert.strictEqual(G.grade({ type: 'same' }, 'one two', { again: 'One two.' }).pass, true);
});

test('tool calls are checked by name and arguments, and a call where none is needed fails', () => {
  const want = { type: 'tool', calls: [{ name: 'get_weather', args: { city: 'Oslo' } }] };
  assert.strictEqual(G.grade(want, '', { toolCalls: [{ name: 'get_weather', args: { city: 'oslo', unit: 'celsius' } }] }).pass, true);
  assert.strictEqual(G.grade(want, '', { toolCalls: [{ name: 'get_weather', args: { city: 'Bergen' } }] }).pass, false);
  assert.strictEqual(G.grade(want, 'It is sunny.', { toolCalls: [] }).pass, false);
  assert.strictEqual(G.grade({ type: 'tool', none: true }, 'Paris.', { toolCalls: [] }).pass, true);
  assert.strictEqual(G.grade({ type: 'tool', none: true }, '', { toolCalls: [{ name: 'get_weather', args: {} }] }).pass, false);
  const two = { type: 'tool', exact: true, calls: [{ name: 'get_weather', args: { city: 'Quito' } }, { name: 'get_weather', args: { city: 'Hobart' } }] };
  assert.strictEqual(G.grade(two, '', { toolCalls: [{ name: 'get_weather', args: { city: 'Hobart' } }, { name: 'get_weather', args: { city: 'Quito' } }] }).pass, true);
  assert.strictEqual(G.grade(two, '', { toolCalls: [{ name: 'get_weather', args: { city: 'Quito' } }] }).score, 0.5);
});

test('instruction rules check what they say', () => {
  const C = G.CONSTRAINTS;
  assert.strictEqual(C.bullets('- a\n- b\n* c', 3)[0], true);
  assert.strictEqual(C.lowercase('all small here')[0], true);
  assert.strictEqual(C.lowercase('Not small')[0], false);
  assert.strictEqual(C.noCommas('a, b')[0], false);
  assert.strictEqual(C.maxWords('one two three', 3)[0], true);
  assert.strictEqual(C.paragraphs('one\n\ntwo\n\nthree', 3)[0], true);
  assert.strictEqual(C.title('<<A day out>>\ntext')[0], true);
  assert.strictEqual(C.endsWith('Done. Is there anything else I can help with?', 'Is there anything else I can help with?')[0], true);
  assert.strictEqual(C.sections('SECTION 1\na\nSECTION 2\nb', ['SECTION', 2])[0], true);
  assert.strictEqual(C.script('Москва — столица России.', 'cyrillic')[0], true);
  const r = G.grade({ type: 'constraints', rules: [['lowercase'], ['noCommas']] }, 'all lowercase, but a comma');
  assert.strictEqual(r.pass, false); assert.strictEqual(r.score, 0.5);
});

test('the confidence range is the Wilson interval', () => {
  const [lo, hi] = G.wilson(8, 10);
  assert.ok(Math.abs(lo - 0.4902) < 0.001 && Math.abs(hi - 0.9433) < 0.001, `${lo} ${hi}`);
  assert.deepStrictEqual(G.wilson(0, 0), [0, 0]);
});

test('generated items are the same for one seed and new for another', () => {
  for (const id of Object.keys(gen.GEN)) {
    const a = gen.generate(id, 6, 'seed-1'), b = gen.generate(id, 6, 'seed-1'), c = gen.generate(id, 6, 'seed-2');
    assert.deepStrictEqual(a, b, `${id} is repeatable`);
    if (!/repeat/.test(id)) assert.notDeepStrictEqual(a.map(x => x.prompt), c.map(x => x.prompt), `${id} changes with the seed`);
    for (const it of a) { assert.ok(it.prompt && it.check && it.check.type, `${id} item is complete`); assert.ok(!/undefined|NaN/.test(it.prompt), `${id}: ${it.prompt.slice(0, 80)}`); }
  }
});

test('generated answers are right', () => {
  for (let s = 0; s < 40; s++) {
    for (const it of gen.generate('gen-math', 10, s)) assert.ok(Number.isFinite(it.check.answer) && it.check.answer >= 0, it.prompt);
    for (const it of gen.generate('gen-bbh', 11, s)) {
      const body = it.prompt.split('\n\n')[1];
      if (it.tag === 'boolean') assert.strictEqual(it.check.answer, gen.evalBool(body) ? 'True' : 'False');
      if (it.tag === 'arithmetic') assert.strictEqual(it.check.answer, vm.runInNewContext(body.replace(/=\s*$/, '')));
      if (it.tag === 'sorting') assert.deepStrictEqual(it.check.answer, body.split(' ').sort());
      if (it.tag === 'dyck') { const seq = body.replace('Input: ', '').split(' ').concat(it.check.answer); const st = []; const open = { ')': '(', ']': '[', '}': '{', '>': '<' };
        for (const c of seq) { if ('([{<'.includes(c)) st.push(c); else assert.strictEqual(st.pop(), open[c]); } assert.strictEqual(st.length, 0); }
      if (it.tag === 'letters') { const [, ch, w] = it.prompt.match(/letter "(.)" appear in the word "(\w+)"/); assert.strictEqual(it.check.answer, w.split(ch).length - 1); }
    }
    for (const it of gen.generate('gen-long-4k', 3, s)) { if (it.tag !== 'variables') assert.ok(it.prompt.includes(String(it.check.answer))); assert.ok(gen.tokensOf(it.prompt) > 3000); }
    for (const it of gen.generate('gen-json', 2, s)) assert.deepStrictEqual(G.schemaProblems(it.check.answer, it.check.schema), []);
  }
});

test('hand-written items are well formed, and their code answers are what the code prints', async () => {
  for (const [name, list] of Object.entries(ST)) {
    if (!Array.isArray(list)) continue;
    for (const it of list) {
      assert.ok(it.prompt && it.check && it.check.type, `${name}: ${String(it.prompt).slice(0, 60)}`);
      if (it.check.type === 'choice') assert.ok(it.check.letters.includes(it.check.answer), `${name}: ${it.prompt.slice(0, 60)}`);
    }
  }
  for (const it of ST.CODE_READ) {
    const out = []; vm.runInNewContext(it.code, { console: { log: (...a) => out.push(a.join(' ')) } });
    assert.strictEqual(out.join('\n'), it.check.answer, it.code);
  }
  for (const it of ST.CODE_WRITE) {
    const r = await runCode(`const ${it.check.name} = ${it.ref.toString()};`, it.check);
    assert.strictEqual(r.pass, true, `${it.check.name}: ${r.why}`);
  }
});

test('model-written code runs locked down and is stopped when it runs too long', { timeout: 60000 }, async () => {
  const check = { type: 'code', name: 'f', tests: [[1], 2] };
  assert.strictEqual(codeOf('Here:\n```javascript\nconst f = x => x + 1;\n```\nDone.'), 'const f = x => x + 1;');
  assert.strictEqual((await runCode('```js\nfunction f(x) { return x + 1; }\n```', check)).pass, true);
  const files = await runCode('function f() { return require("fs").readdirSync(".").length; }', check);
  assert.strictEqual(files.pass, false); assert.match(files.why, /restricted|permission/i);
  const spawnTry = await runCode('function f() { return require("child_process").execSync("echo hi").length; }', check);
  assert.strictEqual(spawnTry.pass, false);
  const loop = await runCode('function f() { for (;;) {} }', check, { timeoutMs: 2000 });
  assert.match(loop.why, /Did not finish/);
});

test('multiple-choice answers are spread over the letters, so always picking one letter scores about chance', () => {
  const ev = require('../../lib/features/evals')({ DATA: require('os').tmpdir(), config: {}, lib: () => ({ models: [] }), engines: { load: () => [] }, runner: { list: () => [] } });
  for (const id of ['knowledge', 'science', 'commonsense', 'truth']) {
    let b = 0, n = 0;
    for (let seed = 0; seed < 20; seed++) for (const it of ev.itemsFor(id, 99, seed)) { n++; if (it.check.answer === 'B') b++; assert.ok(it.prompt.includes(`${it.check.answer}. `)); }
    assert.ok(b / n < 0.4, `${id}: ${Math.round(b / n * 100)}% of answers are B`);
  }
  const a = ev.itemsFor('truth', 5, 1), c = ev.itemsFor('truth', 5, 1);
  assert.deepStrictEqual(a, c, 'the same seed gives the same order');
});

test('public test set rows become items with the right answer', () => {
  const rnd = gen.rng(1);
  const g = DS.SETS.gsm8k.item({ question: 'Two plus two?', answer: 'Add them.\n#### 1,004' });
  assert.strictEqual(g.check.answer, 1004);
  const arc = DS.SETS['arc-challenge'].item({ question: 'Q?', choices: { text: ['a', 'b', 'c', 'd'], label: ['A', 'B', 'C', 'D'] }, answerKey: 'C' });
  assert.strictEqual(arc.check.answer, 'C');
  const arc1 = DS.SETS['arc-challenge'].item({ question: 'Q?', choices: { text: ['a', 'b', 'c'], label: ['1', '2', '3'] }, answerKey: '2' });
  assert.strictEqual(arc1.check.answer, 'B');
  const tq = DS.SETS.truthfulqa.item({ question: 'Q?', mc1_targets: { choices: ['right', 'wrong1', 'wrong2'], labels: [1, 0, 0] } }, rnd);
  assert.ok(tq.prompt.includes(`${tq.check.answer}. right`));
  const wino = DS.SETS.winogrande.item({ sentence: 'The cup did not fit in the bag because _ was too big.', option1: 'the cup', option2: 'the bag', answer: '1' });
  assert.strictEqual(wino.check.answer, 'A');
  const ife = DS.ifeval({ prompt: 'Write.', instruction_id_list: ['punctuation:no_comma', 'length_constraints:number_words'], kwargs: [{}, { relation: 'less than', num_words: 50 }] });
  assert.deepStrictEqual(ife.check.rules, [['noCommas'], ['maxWords', 49]]);
  assert.strictEqual(DS.ifeval({ prompt: 'x', instruction_id_list: ['language:response_language'], kwargs: [{ language: 'fr' }] }), null, 'a rule RoundHouse cannot check leaves the prompt out');
});

test('closing brackets are graded as written: punctuation is not thrown away for them', () => {
  const check = { type: 'list', answer: ['>', ']', ')'], sep: /\s+/ };
  assert.strictEqual(G.grade(check, 'Answer: > ] )').pass, true);
  assert.strictEqual(G.grade(check, 'Answer: ] > )').pass, false);
  assert.strictEqual(G.grade(check, 'Answer: > ]').pass, false);
  for (const it of gen.generate('gen-bbh', 50, 4).filter(x => x.tag === 'dyck')) assert.strictEqual(G.grade(it.check, `Answer: ${it.check.answer.join(' ')}`).pass, true);
});
