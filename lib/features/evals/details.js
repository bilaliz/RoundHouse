// What one test suite is, for the Tests page's details view: what it measures, where its questions come from, exactly
// what the model is sent, how an answer is graded, real examples, and how far to trust the score. Everything that can
// be is worked out from the code a run uses (the generators, the hand-written lists, the request a run sends and the
// grader's own words), so the page cannot say one thing while a run does another.
'use strict';
const G = require('./graders');
const gen = require('./gen');

const EXAMPLES = 4;
const pts = n => Math.round((G.wilson(n / 2, n)[1] - G.wilson(n / 2, n)[0]) / 2 * 100);   // half the 95% range at 50%, in points
const LETTERED = [/^([A-J])\. (.*)$/, /^\(([A-J])\) (.*)$/];
// the options of a multiple-choice question, read back from the prompt the model is sent
function optionsOf(item) {
  if (!item.check || item.check.type !== 'choice') return null;
  const out = [];
  for (const line of item.prompt.split('\n')) for (const re of LETTERED) { const m = line.match(re); if (m && item.check.letters.includes(m[1])) { out.push({ letter: m[1], text: m[2] }); break; } }
  return out.length ? out : null;
}
// the last paragraph when several questions share it: the answer format a suite adds to every question
function tails(items) {
  const count = new Map();
  for (const it of items) { const parts = String(it.prompt).split('\n\n'); if (parts.length > 1) { const t = parts[parts.length - 1].trim(); count.set(t, (count.get(t) || 0) + 1); } }
  return [...count].filter(([, n]) => n > 1 || items.length === 1).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([text, n]) => ({ text, share: Math.round(n / items.length * 100) }));
}
const counted = list => { const m = new Map(); for (const x of list) if (x != null) m.set(x, (m.get(x) || 0) + 1); return [...m].map(([v, n]) => ({ v, n })); };

// h: what evals.js hands over: SUITES, PRESETS, DS, itemsFor, requestBody, expectOf, DEFAULTS, timeoutMin, clip, RUN_N
module.exports = h => function details(id, seedIn) {
  const ds = id.startsWith('ds:') ? h.DS.SETS[id.slice(3)] : null;
  const suite = h.SUITES.find(s => s.id === id);
  if (!suite && !ds) return null;
  const seed = seedIn != null && String(seedIn).trim() !== '' && Number.isInteger(+seedIn) ? +seedIn : Math.floor(Math.random() * 1e6);
  const kind = ds ? 'public' : suite.gen ? 'generated' : 'written';
  const held = ds ? h.DS.have(id.slice(3)) : null;

  // a broad set of the suite's real items, to read formats and grading rules from: every hand-written item, 60
  // generated ones, or up to 300 downloaded rows; for a set not downloaded yet, its made-up example row
  let pool;
  if (kind === 'written') pool = h.itemsFor(id, suite.list.length, 'details');
  else if (kind === 'generated') pool = gen.generate(id, 60, 'details');
  else pool = held ? h.itemsFor(id, 300, 'details') : [ds.item(ds.shape, gen.rng('details'))].filter(Boolean).map(x => ({ id: `${id}-example`, ...x }));

  // ---- where the questions come from ----
  const follows = ds ? [{ name: ds.name, url: ds.home, license: ds.license }] : suite.ref || [];
  const followsName = ds ? ds.name : suite.follows;
  const source = { follows };
  if (kind === 'generated') {
    const a = gen.GEN[id].about();
    source.made = a;
    source.text = `RoundHouse makes these questions itself, new from a seed, in the style of ${followsName}. They are not ${followsName}'s own questions. They come from ${a.count} ${a.unit}${a.kinds ? ` (${a.kinds.join(', ')})` : ''}, ${a.more}. The same seed gives the same questions to every model in a run; a new seed gives new ones, so no model can have trained on them.`;
  } else if (kind === 'written') {
    const shuffled = suite.list.some(x => x.mc);
    source.count = suite.list.length; source.tags = counted(suite.list.map(x => x.tag)).map(({ v, n }) => ({ tag: v, n }));
    source.text = `${suite.list.length} questions written by hand for RoundHouse in the style of ${followsName}. They are not ${followsName}'s own questions. A run uses all of them, or a sample picked by the seed${shuffled ? ', and puts each question\'s options in an order picked by the seed, so always choosing the same letter scores what chance gives' : ''}.`;
  } else {
    const s = ds;
    Object.assign(source, { dataset: s.dataset, config: s.config, split: s.split, size: held ? held.total : s.size, license: s.license, url: `https://huggingface.co/datasets/${s.dataset}`, home: s.home, held });
    source.text = `The original questions of ${s.name}, downloaded from Hugging Face: ${s.dataset}, subset "${s.config}", the ${s.split} split, ${(held ? held.total : s.size).toLocaleString('en')} rows, licence ${s.license}. Models are often trained on popular test sets like this one, so a high score here proves less than on RoundHouse's own fresh questions.`;
    if (id === 'ds:ifeval') source.text += ` RoundHouse checks ${Object.keys(require('./datasets').IFEVAL_RULES).length} of IFEval's kinds of instruction; prompts that use any other are left out.`;
  }

  // ---- what the model is sent: the very request a run makes, with the run's default settings ----
  const run = { temperature: h.DEFAULTS.temperature, seed, maxTokens: h.DEFAULTS.maxTokens };
  const body = h.requestBody(run, '<model>', pool[0]);
  const lengths = counted(pool.map(it => { const b = h.requestBody({ ...run, maxTokens: -1 }, '<model>', it); return b.max_tokens === -1 ? 'run' : b.max_tokens; }));
  const sent = {
    system: counted(pool.map(it => it.system || null)).map(x => x.v),
    instructions: tails(pool),
    tools: pool.some(it => it.tools) ? [...new Set(pool.flatMap(it => (it.tools || []).map(t => t.function.name)))] : null,
    twice: pool.some(it => it.twice),
    settings: { temperature: body.temperature, seed: 'the run\'s seed', top_p: body.top_p, stream: body.stream,
      maxTokens: lengths.map(({ v }) => (v === 'run' ? `the run's answer length (${h.DEFAULTS.maxTokens.toLocaleString('en')} unless changed under Options)` : `${v} tokens, fixed for this kind of question`)),
      thinking: Object.keys(body).some(k => /think|reason/i.test(k)) ? 'set by the request' : 'not set: the engine\'s own setting is used. Thinking is kept for you to read but never graded.',
      timeout: [...new Set(pool.map(it => h.timeoutMin(it)))].map(m => `${m} minutes per answer`).join(' or ') },
    keys: Object.keys(body).filter(k => k !== 'messages' && k !== 'model'),
    // read from the headers a run sends, so it cannot say otherwise than a run does
    answerSettings: h.REQUEST_HEADERS && /^off$/i.test(h.REQUEST_HEADERS['X-RoundHouse-Defaults'] || '')
      ? 'A model\'s own answer settings (How it answers) are not applied during tests: only what is shown here is sent.'
      : 'A model\'s own answer settings (How it answers) are added where a question leaves a setting out.',
  };
  if (kind === 'public' && !held && pool[0]) sent.shape = { note: 'A made-up row in this set\'s own columns, turned into a question by the same code a run uses:', row: ds.shape, prompt: pool[0].prompt, expected: h.expectOf(pool[0]) };

  // ---- grading: the grader's own words for every kind of check the suite uses ----
  const byType = new Map(); for (const it of pool) { const t = `${it.check.type}${it.check.none ? ':none' : ''}`; if (!byType.has(t)) byType.set(t, { check: it.check, n: 0 }); byType.get(t).n++; }
  const rules = [...byType].map(([, { check, n }]) => {
    const type = check.type;
    const { answer, calls, leak, tests, pattern, rules: rl, ...general } = check;   // the rule in general, not one question's answer
    const d = G.describe(general);
    return { type, share: Math.round(n / pool.length * 100), ...d };
  });
  const grading = { rules, always: G.ALWAYS,
    loose: rules.some(r => r.type === 'number' || r.type === 'choice') ? 'When there is no "Answer:" line, RoundHouse still reads the last number or letter, and marks that answer "read loosely" so you can see how often it happened.' : null,
    code: (suite && suite.code) ? 'The code a model writes is run only when "Run the code models write" is on under Options. When it is off, these questions are skipped and not counted.' : null,
    score: suite && suite.speed ? 'This test has no score: it measures how many tokens a second the model reads and writes. It never counts in a run\'s overall score.' : `The score is the share of answers that pass.${rules.some(r => r.partial) ? ' Partial credit is kept with each answer and in the export, but the percentage counts passes only.' : ''}` };

  // ---- real examples, from the same code a run uses with this seed ----
  let ex = [];
  const examples = { seed, items: [], note: null };
  if (kind === 'public' && !held) examples.note = `Examples appear here once ${ds.name} is downloaded. You can see the questions now on Hugging Face.`;
  // generated suites take their templates in turn, so the examples are picked by the seed from a longer run of items
  else if (kind === 'generated') ex = gen.rng(`${seed}:examples`).sample(h.itemsFor(id, 24, seed), EXAMPLES).sort((a, b) => +a.id.split('-').pop() - +b.id.split('-').pop());
  else ex = h.itemsFor(id, EXAMPLES, seed) || [];
  examples.items = ex.map(it => ({ id: it.id, tag: it.tag || null, system: it.system || null, prompt: h.clip(it.prompt, 1800), expected: h.expectOf(it), options: optionsOf(it),
    tools: it.tools ? it.tools.map(t => t.function.name) : null, rule: G.describe(it.check).pass, twice: !!it.twice }));
  if (kind === 'public' && held && !held.complete) examples.note = `Drawn from the ${held.rows.toLocaleString('en')} of ${held.total.toLocaleString('en')} rows downloaded so far.`;

  // ---- limits and reading the score ----
  const typical = h.PRESETS.filter(p => p.suites[id]).map(p => ({ preset: p.name, n: p.suites[id], margin: pts(p.suites[id]) }));
  if (!typical.length) { const n = ds ? Math.min(h.RUN_N, held ? held.rows : h.RUN_N) : suite.n || suite.list.length; typical.push({ preset: null, n, margin: pts(n) }); }
  const t0 = typical.find(t => t.preset === 'Standard') || typical[typical.length - 1];
  const limits = { typical, text: `With ${t0.n} questions, a score can be off by about ±${t0.margin} points just from which questions were drawn. Two models whose scores are closer than that may be equally good.`,
    weak: [ds ? ds.weak : suite.weak].filter(Boolean) };
  // a speed has no pass rate, so no margin of error from the number of questions
  if (suite && suite.speed) { for (const t of typical) t.margin = null; limits.text = 'These are speeds, not a score: the middle value of the measurements is shown. They change with the engine, its settings and whatever else the computer is doing, so compare models measured in the same run.'; }
  if (kind === 'written') limits.weak.push(`There are only ${suite.list.length} questions, and they ship with RoundHouse's open source code, so a future model could have seen them.`);
  if (kind === 'written' && suite.list.length < 30) limits.weak.push(`At most ${suite.list.length} questions means at best about ±${pts(suite.list.length)} points.`);

  return { id, name: ds ? ds.name : suite.name, group: ds ? 'Public test sets' : suite.group, kind, follows: followsName,
    measures: { what: ds ? `${ds.what}.` : suite.what, why: ds ? ds.why : suite.why || null },
    source, sent, grading, examples, limits };
};
module.exports.optionsOf = optionsOf;
module.exports.margin = pts;
