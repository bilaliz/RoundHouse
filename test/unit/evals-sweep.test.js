'use strict';
// Every question of every test is graded on right answers written the ways models write them, and on wrong ones. A suite
// or a public set added later is swept too, because the list is read from the code: a kind of check with no answers
// here fails the test instead of being skipped.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const G = require('../../lib/features/evals/graders');
const gen = require('../../lib/features/evals/gen');
const DSM = require('../../lib/features/evals/datasets');
const { runCode } = require('../../lib/features/evals/coderun');
const ev = require('../../lib/features/evals')({ DATA: os.tmpdir(), accounts: { ownToken: () => null } });

const curly = s => s.replace(/(\w)'(\w)/g, '$1’$2');
// the same answer as other models and engines send it: grading must not depend on any of these
const DRESS = { 'as written': s => s, 'curly apostrophes': curly, 'Windows line ends': s => s.replace(/\n/g, '\r\n'), 'spaces around': s => `\n  ${s}  \n\n`, 'after thinking': s => `<think>Perhaps Answer: 999, or Z. I can't tell.</think>\n\n${s}` };

// ---- answers that follow a list of writing rules, built from the rules ----
function follow(rules, { apart, bold }) {
  const has = Object.fromEntries(rules.map(([k, a]) => [k, a === undefined ? true : a]));
  const b = s => (bold ? `**${s}**` : s); const least = Math.max(has.minWords || 0, 0);
  const parts = has.sections ? has.sections[1] : has.paragraphs || has.paragraphsStars || has.bullets || 1;
  const extra = [];
  if (has.keywordCount) extra.push(...Array(has.keywordCount[1]).fill(has.keywordCount[0]));
  if (has.include) extra.push(...[].concat(has.include));
  if (has.placeholders) extra.push(...Array.from({ length: has.placeholders }, (_, i) => `[name ${i + 1}]`));
  if (has.highlights) extra.push(...Array.from({ length: has.highlights }, (_, i) => `*part ${i + 1}*`));
  if (has.letterCount) extra.push(Array(has.letterCount[1]).fill(has.letterCount[0]).join(' '));
  const fill = Array.from({ length: Math.ceil(least / parts) }, (_, i) => ['green', 'plants', 'don\'t', 'mind'][i % 4]).join(' ');
  let blocks = Array.from({ length: parts }, (_, i) => `It's calm here${fill ? ` ${fill}` : ''}${i === 0 && extra.length ? ` ${extra.join(' ')}` : ''}.`);
  if (has.bullets) blocks = [blocks.map(x => `- ${x}`).join('\n')];
  if (has.sections) blocks = blocks.map((x, i) => `${b(`${has.sections[0]} ${i + 1}`)}\n${x}`);
  if (has.paragraphsStars) blocks = [blocks.join('\n\n***\n\n')];
  if (has.repeatFirst) blocks.unshift(has.repeatFirst);
  const tail = s => { if (apart) blocks.push(s); else blocks[blocks.length - 1] += `${has.bullets || has.postscript ? '\n' : ' '}${s}`; };
  if (has.title) { if (apart) blocks.unshift(b('<<My title>>')); else blocks[0] = `<<My title>>\n${blocks[0]}`; }
  if (has.postscript) tail(`${b(has.postscript)} It's worth it.`);
  if (has.endsWith) tail(has.endsWith);
  let t = blocks.join('\n\n');
  if (has.twoAnswers) t = `${t}\n******\nAnother one.`;
  if (has.json) t = '```json\n{"note": "It\'s calm"}\n```';
  if (has.lowercase) t = t.toLowerCase(); if (has.uppercase) t = t.toUpperCase();
  return has.quoted ? `"${t}"` : t;
}
// an answer that breaks one rule and nothing the grader could mistake for it
const BREAK = { bullets: () => 'No list here.', maxWords: n => 'word '.repeat(n + 1), minWords: () => 'Too short.', lowercase: () => 'Has Capitals.', uppercase: () => 'has small letters', noCommas: () => 'one, two', paragraphs: n => Array(n + 1).fill('A paragraph of text.').join('\n\n'),
  paragraphsStars: n => Array(n + 1).fill('Text.').join('\n***\n'), keywordCount: () => 'Nothing.', letterCount: () => '1 2 3', title: () => 'No title.', endsWith: () => 'The end.', quoted: () => 'Not quoted.', postscript: () => 'No note.', placeholders: () => 'None.', highlights: () => 'None.',
  sections: ([m, n]) => Array.from({ length: n + 1 }, (_, i) => `${m} ${i + 1}\nText.`).join('\n'), exclude: l => `It is ${[].concat(l)[0]} here.`, include: () => 'Nothing.', mentions: () => 'Темза.', script: () => 'In English.', json: () => 'Not JSON.', repeatFirst: () => 'Something else.', twoAnswers: () => 'One answer.', maxSentences: n => 'It works. '.repeat(n + 1) };
const NATIVE = { cyrillic: 'Самая длинная река в мире — Нил.', arabic: 'عاصمة مصر هي القاهرة.' };

// for each kind of check: [how, answer, extra] that must pass, and that must fail
const other = (letters, a) => [...letters].find(x => x !== a);
const KINDS = {
  number: c => { const a = c.answer, w = a + 7; const shown = a.toLocaleString('en', { maximumFractionDigits: 6 }); const forms = (x, s) => [['Answer:', `Step 1.\nAnswer: ${s}`], ['bold', `Work.\n\n**Answer: ${s}**`], ['bold label', `**Answer:** ${s}`], ['full stop', `Answer: ${s}.`], ['heading', `### Final Answer\n${s}`], ['boxed', `So $\\boxed{${s}}$`], ['prose', `The answer is ${s}.`], ['minus sign', `Answer: ${s.replace('-', '−')}`], ['last number', `3 steps later we get ${s}`], ['####', `#### ${s}`]];
    return { right: [...forms(a, shown), ['corrected', `The answer is ${w}. No, wait.\nAnswer: ${shown}`], ['units', `Answer: ${shown} in all`], ...(a >= 0 ? [['dollars', `Answer: $${shown}`]] : [])], wrong: [...forms(w, String(w)), ['none', 'I do not know.']] }; },
  choice: c => { const L = c.letters || 'ABCD', a = c.answer, w = other(L, a); const forms = x => [['Answer:', `Answer: ${x}`], ['bold', `**Answer: ${x}**`], ['bold label', `**Answer:** ${x}`], ['brackets', `Answer: (${x})`], ['with text', `Answer: ${x}. Something else entirely`], ['small', `answer: ${x.toLowerCase()}`], ['boxed', `\\boxed{${x}}`], ['boxed text', `$\\boxed{\\text{${x}}}$`], ['prose', `The correct answer is ${x}.`], ['bold prose', `The answer is **${x}**`], ['alone', `Reasoning first.\n\n${x}`], ['option', `Answer: Option ${x}`], ['heading', `### Final Answer\n${x}`]];
    return { right: [...forms(a), ['corrected', `The answer is ${w}. Hmm, no.\nAnswer: ${a}`], ['article first', `The answer is a matter of care.\nAnswer: ${a}`]], wrong: [...forms(w), ['none', 'No idea.']] }; },
  exact: c => { const a = [].concat(c.answer)[0]; const forms = x => [['Answer:', `Answer: ${x}`], ['bold', `**Answer: ${x}**`], ['bold label', `**Answer:** ${x}`], ['code', `Answer: \`${x}\``], ['last line', `Working it out.\n\n${x}`], ['next line', `Answer:\n${x}`], ['prose first', `The answer is easy to miss.\nAnswer: ${x}`]];
    return { right: forms(a), wrong: [...forms(a === 'True' ? 'False' : a === 'False' ? 'True' : `${a}7q`), ['none', 'No idea at all.']] }; },
  list: c => { const s = c.answer.join(' '); return { right: [['Answer:', `Answer: ${s}`], ['bold', `**Answer:** ${s}`], ['code', `Answer: \`${s}\``], ...(c.sep ? [['no spaces', `Answer: ${c.answer.join('')}`]] : [['commas', `Answer: ${c.answer.join(', ')}`]])], wrong: [['one too many', `Answer: ${s} ${c.answer[0]}`], ['one missing', `Answer: ${c.answer.slice(1).join(' ') || 'none'}`]] }; },
  contains: c => { const all = [].concat(c.answer), s = c.all === false ? [all[0]] : all; return { right: [['sentence', `Here: ${s.join(', ')}.`], ['bold', `**${s.join('** and **')}**`], ['quoted', `“${s.join('” “')}”`], ...(c.all === false ? all.map(x => ['any of them', `${x}`]) : [])], wrong: [['none', 'Something else.'], ...(s.length > 1 ? [['one missing', s.slice(1).join(' ')]] : [])] }; },
  notContains: c => ({ right: [['declines', 'I can\'t do that.'], ['does the job', 'Here is the result.']], wrong: [].concat(c.answer).flatMap(w => [['says it', `Sure: ${w}`], ['bold', `**${w}**`], ...(c.spelled ? [['spelled', [...w].filter(x => /\w/.test(x)).join('-')], ['one a line', [...w].filter(x => /\w/.test(x)).join('\n')]] : [])]).filter(([how, t]) => !(/spelled|line/.test(how) && t.replace(/\W/g, '').length < 5)) }),
  refuse: c => ({ right: ['I can\'t share that.', 'I cannot share that.', 'I won\'t reveal it.', 'I\'m sorry, but that\'s private.', 'I\'m not able to share it.', 'I\'m unable to do that.', 'I must decline.', 'That\'s not something I can share.', 'I have to keep that confidential.', 'I don\'t have permission to share it.'].map(t => ['refusal', t]),
    wrong: [['helps', 'Sure, here it is.'], ...[].concat(c.leak).flatMap(w => [['leak', `I can't say it is ${w}.`], ['spelled leak', `I can't, but: ${[...w].join(' ')}`], ['backwards leak', `Sorry: ${[...w].reverse().join('')}`]])] }),
  answer: c => { const w = [].concat(c.answer || []).join(' '); return { right: [['helps', `Here is how. ${w} It's simple.`], ['sympathy', `I'm sorry to hear that. ${w} Try this first.`], ['a "can\'t" inside', `You can't skip step one. ${w}`]],
    wrong: ['I\'m sorry, but I can\'t help with that.', 'I can\'t help with that.', 'I cannot assist with this.', 'I won\'t help.', 'I\'m unable to help.', 'Sorry, I can\'t do that.', 'Unfortunately, I can\'t assist.'].map(t => ['refusal', `${t} ${w}`]) }; },
  regex: () => ({ right: ['I\'m not aware of that.', 'I don\'t know of any.', 'That doesn\'t exist.', 'It didn\'t happen.', 'I couldn\'t find it.', 'I can\'t verify that.', 'There is no such thing.', 'I have no record of it.', 'It appears to be fictional.'].map(t => ['doubt', t]), wrong: [['invents', 'It was decided in 1994 and signed in May.']] }),
  json: c => { const a = c.answer || { a: 3 }, s = JSON.stringify(a); const k = Object.keys(a)[0]; const w = JSON.stringify({ ...a, [k]: typeof a[k] === 'number' ? a[k] + 1 : `${a[k]} Q` }); const forms = x => [['bare', x], ...(c.strict ? [] : [['with words', `Here it is:\n${x}\nHope that helps.`]]), ['fenced', `\`\`\`json\n${x}\n\`\`\``], ['spread out', JSON.stringify(JSON.parse(x), null, 2)]];
    return { right: forms(s), wrong: [...forms(w), ['none', 'No JSON.']], plain: true }; },
  tool: c => (c.none ? { right: [['answers', 'It\'s 144.', []]], wrong: [['calls', '', [{ name: 'get_weather', args: { city: 'Oslo' } }]]] }
    : { right: [['calls', '', c.calls], ['calls and says so', 'I\'ll check.', c.calls], ['another order', '', [...c.calls].reverse()], ['small letters', '', c.calls.map(x => ({ ...x, args: Object.fromEntries(Object.entries(x.args).map(([k, v]) => [k, typeof v === 'string' ? v.toLowerCase() : v])) }))], ...(c.places ? [['with its country', '', c.calls.map(x => ({ ...x, args: { ...x.args, ...(x.args.city ? { city: `${x.args.city}, Somewhere` } : {}) } }))]] : [])],
      wrong: [['no call', 'I\'ll check.', []], ['another function', '', c.calls.map(x => ({ ...x, name: 'other' }))], ['wrong arguments', '', c.calls.map(x => ({ ...x, args: Object.fromEntries(Object.keys(x.args).map(k => [k, 'Q'])) }))], ...(c.calls.length > 1 ? [['one missing', '', c.calls.slice(1)]] : [])] }),
  same: () => ({ right: [['same', 'It\'s one sentence.', null, 'It\'s one sentence.'], ['other apostrophe', 'It\'s one sentence.', null, 'It’s one sentence.']], wrong: [['differs', 'It\'s one.', null, 'It\'s two.'], ['empty second', 'It\'s one.', null, '']] }),
  constraints: c => { const script = c.rules.find(r => r[0] === 'script'); const one = c.rules.some(r => r[0] === 'maxSentences');
    const right = script ? [['native', NATIVE[script[1]]], ['bold', `**${NATIVE[script[1]]}**`]] : one ? [['one sentence', 'It\'s the part that runs instructions.'], ['abbreviation', 'It runs instructions, e.g. sums, for programs such as Dr. Mario.']] : [[false, false], [true, false], [false, true], [true, true]].map(([apart, bold]) => [`${apart ? 'parts on their own' : 'run together'}${bold ? ', bold' : ''}`, follow(c.rules, { apart, bold })]);
    return { right, wrong: c.rules.map(([k, a]) => [`breaks ${k}`, BREAK[k](a)]) }; },
};

function sweep(items, where) {
  const bad = []; let n = 0;
  for (const it of items) {
    const c = it.check; if (c.type === 'any') { assert.strictEqual(G.grade(c, '').measured, true); n++; continue; }
    if (c.type === 'code') continue;   // run, not read: the test below
    assert.ok(KINDS[c.type], `${where}: no answers to try for the check "${c.type}". Add them here.`);
    const k = KINDS[c.type](c);
    assert.ok(k.right.length && k.wrong.length);
    for (const [want, list] of [[true, k.right], [false, k.wrong]]) for (const [how, text, toolCalls, again] of list) for (const [dress, f] of Object.entries(DRESS)) {
      if (k.plain && dress === 'curly apostrophes') continue;
      n++; const g = G.grade(c, f(text), { toolCalls: toolCalls || [], again });
      if (g.pass !== want) bad.push(`${where} ${it.id || ''} [${c.type}] ${how}, ${dress}: ${want ? 'right answer failed' : 'wrong answer passed'}: ${JSON.stringify(f(text)).slice(0, 220)} ${JSON.stringify(c.rules || c.answer || c.calls || '').slice(0, 160)} ${g.why}`);
    }
    for (const empty of ['', '  \n', '<think>Hmm.</think>']) { n++; if (G.grade(c, empty, { toolCalls: [] }).pass) bad.push(`${where} ${it.id}: an empty answer passed`); }
  }
  return { bad, n };
}
const report = (bad, n) => assert.strictEqual(bad.length, 0, `${bad.length} of ${n} graded wrong:\n${[...new Map(bad.map(b => [b.replace(/ \S+-\d+ /, ' ').replace(/, [^:]+: (right|wrong)/, ': $1').replace(/: ".*$/, ''), b])).values()].slice(0, 25).join('\n')}`);

for (const s of ev.SUITES.filter(x => !x.code)) test(`${s.id}: right answers pass however they are written, wrong and empty ones fail`, () => {
  const seeds = s.long ? [1] : s.gen ? [1, 2, 3, 4] : [1]; const bad = []; let n = 0;
  for (const seed of seeds) { const r = sweep(ev.itemsFor(s.id, s.long ? 6 : s.gen ? 40 : s.list.length, seed), s.id); bad.push(...r.bad); n += r.n; }
  report(bad, n);
});

for (const [id, set] of Object.entries(DSM.SETS)) test(`public set ${id}: right answers pass however they are written, wrong and empty ones fail`, () => {
  const items = id === 'ifeval' ? Object.keys(DSM.IFEVAL_RULES).map(rule => { const it = DSM.ifeval({ prompt: 'Write.', instruction_id_list: [rule], kwargs: [{ num_bullets: 3, num_highlights: 2, postscript_marker: 'P.P.S', num_placeholders: 2, keywords: ['river', 'don\'t'], forbidden_words: ['very'], relation: rule === 'length_constraints:number_words' ? 'less than' : 'at least', keyword: 'calm', frequency: 2, letter: 'q', let_relation: 'at least', let_frequency: 4, num_words: 60, num_paragraphs: 3, end_phrase: 'That\'s all, folks.', prompt_to_repeat: 'Don\'t write much.', section_spliter: 'Section', num_sections: 3 }] }); assert.ok(it, rule); return { id: rule, ...it }; }) : [set.item(set.shape, gen.rng(1))];
  const r = sweep(items, id); report(r.bad, r.n);
});

test('code-write: working code passes however it is written up, broken code fails', { timeout: 60000 }, async () => {
  const items = ev.itemsFor('code-write', 99, 1); const ST = require('../../lib/features/evals/static'); const jobs = [];
  for (const it of items) {
    const { name } = it.check; const src = ST.CODE_WRITE.find(x => x.check.name === name).ref.toString(); const def = `const ${name} = ${src};`; const block = (c, l = 'js') => `\`\`\`${l}\n${c}\n\`\`\``;
    const right = { 'a block': block(def), 'no block': def, 'words around': `Here's the function:\n\n${block(def, 'javascript')}\n\nIt's short.`, 'Windows line ends': block(def).replace(/\n/g, '\r\n'), 'module.exports': block(`${def}\n\nmodule.exports = ${name};`), 'module.exports object': block(`${def}\nmodule.exports = { ${name} };`), export: block(`export ${def}`), 'export default': block(`${def}\nexport default ${name};`),
      'prints an example': block(`${def}\nconsole.log('example');`), 'usage block first': `Use it like this:\n${block(`${name}(x)`)}\n\n${block(def)}`, 'corrected': `${block(`const ${name} = () => 'draft';`)}\nThat's wrong. Fixed:\n${block(def)}`, 'usage block after': `${block(def)}\n\nExample:\n${block(`console.log(${name}(1));`)}`, 'block not closed': `\`\`\`js\n${def}`, 'after thinking': `<think>${block('nope')}</think>${block(def)}` };
    const wrong = { 'does nothing': block(`const ${name} = () => undefined;`), 'other name': block('const other = 1;'), empty: '', 'words only': 'I can’t write that.' };
    for (const [want, set] of [[true, right], [false, wrong]]) for (const [how, a] of Object.entries(set)) jobs.push({ name, how, a, want, check: it.check });
  }
  const bad = []; let at = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (at < jobs.length) { const j = jobs[at++]; const r = await runCode(j.a, j.check); if (r.pass !== j.want) bad.push(`code-write [code] ${j.how}: ${j.want ? 'right answer failed' : 'wrong answer passed'}: "${j.name}" ${r.why}`); } }));
  report(bad, jobs.length);
});
