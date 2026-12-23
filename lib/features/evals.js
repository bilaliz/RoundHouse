// Tests: score models on the kinds of tests model makers and leaderboards use, graded by program. A run takes models
// and test suites; the items are made once (from the run's seed) so every model answers the same ones. Models run one
// after another: one that is not running is started with its usual engine and settings, tested, and stopped again.
// Answers are asked for at a fixed temperature and seed, and graded the way each public test grades them.
//   GET    /api/evals/suites                   the suites, the public test sets, and the presets
//   GET    /api/evals/suites/:id?seed=          what one suite (or ds:<set>) is: source, request, grading, examples, limits
//   POST   /api/evals/datasets/:id/download     { plan: 'enough' | 'all' } fetch a public test set, or carry on fetching it
//   POST   /api/evals/datasets/:id/cancel       stop a download, keeping the rows fetched so far
//   DELETE /api/evals/datasets/:id
//   GET    /api/evals/runs                      past runs, newest first
//   POST   /api/evals/runs                      { name?, models: [{ model, engine? }], suites: [{ id, n }], seed?, temperature?, maxTokens?, parallel?, runCode? }
//   GET    /api/evals/runs/:id                  one run with every answer
//   GET    /api/evals/runs/:id/export?format=csv|json
//   POST   /api/evals/runs/:id/regrade          grade a finished run again from its saved answers, with today's rules; no model runs
//   POST   /api/evals/runs/:id/cancel   DELETE /api/evals/runs/:id
'use strict';
const fs = require('fs');
const path = require('path');
const G = require('./evals/graders');
const gen = require('./evals/gen');
const ST = require('./evals/static');
const ROOM = require('../answerroom');
const { runCode } = require('./evals/coderun');
const detailsOf = require('./evals/details');
const HW = require('../hardware');
const { engineIs } = require('./community');
const RAN = require('../ranwith');
const { repoOf } = require('../openrepos');

// group, name, the public test it follows, what it measures, and its items. gen: made from the seed (n of any size);
// list: hand-written (n up to its length). ref: the public test it follows, with its home page and licence; why: why it
// matters; weak: what to keep in mind when reading its score. The details view (evals/details.js) shows these beside what
// it works out from the code itself.
const R = (name, url, license) => ({ name, url, license });
const SUITES = [
  { id: 'gen-math', group: 'Maths', name: 'Word problems', follows: 'GSM8K', what: 'Multi-step everyday arithmetic. New problems from every seed, so none can have been memorised.', gen: true, n: 20,
    ref: [R('GSM8K', 'https://github.com/openai/grade-school-math', 'MIT')],
    why: 'Everyday multi-step arithmetic is where models most often slip one step and get the whole answer wrong.',
    weak: 'Its problems come from a handful of shapes, so it tests careful arithmetic more than varied reading. Money answers are allowed to be a cent out.' },
  { id: 'math', group: 'Maths', name: 'Competition maths', follows: 'MATH / AIME', what: 'Counting, number theory, algebra and geometry with one numeric answer.', list: ST.MATH,
    ref: [R('MATH', 'https://github.com/hendrycks/math', 'MIT'), R('AIME', 'https://artofproblemsolving.com/wiki/index.php/AIME_Problems_and_Solutions', 'problems by the MAA')],
    why: 'Harder maths that needs a plan, not only arithmetic: a good sign of reasoning ability.',
    weak: 'Few questions, and only the final number is checked, not the working.' },
  { id: 'gen-bbh', group: 'Reasoning', name: 'Hard reasoning tasks', follows: 'BIG-Bench Hard', what: 'Boolean logic, nested arithmetic, sorting, counting, dates, brackets, tracking swaps, ordering, spelling.', gen: true, n: 33,
    ref: [R('BIG-Bench Hard', 'https://github.com/suzgunmirac/BIG-Bench-Hard', 'MIT')],
    why: 'Short puzzles that need several exact steps: logic, tracking, ordering, dates. Models without step-by-step reasoning fail them.',
    weak: 'Some tasks (spelling backwards, counting letters) mostly test how a model splits words into tokens.' },
  { id: 'knowledge', group: 'Knowledge', name: 'Subject knowledge', follows: 'MMLU / MMLU-Pro', what: 'Multiple choice across science, law, medicine, business, computing and history; some with ten options.', list: ST.KNOWLEDGE,
    ref: [R('MMLU', 'https://github.com/hendrycks/test', 'MIT'), R('MMLU-Pro', 'https://github.com/TIGER-AI-Lab/MMLU-Pro', 'MIT')],
    why: 'How much a model knows across school and professional subjects: the most quoted single score for chat models.',
    weak: 'Multiple choice can be guessed (25% with four options, 10% with ten). The questions are general knowledge a large model is likely to have.' },
  { id: 'science', group: 'Knowledge', name: 'Science reasoning', follows: 'ARC-Challenge', what: 'Grade-school science questions that need a reason, not a fact.', list: ST.SCIENCE,
    ref: [R('ARC-Challenge', 'https://allenai.org/data/arc', 'CC BY-SA 4.0')],
    why: 'Science questions that need a reason, not only a remembered fact.',
    weak: 'Four options, so guessing gives about 25%.' },
  { id: 'commonsense', group: 'Reasoning', name: 'Common sense', follows: 'HellaSwag', what: 'Picking the most likely next step of an everyday scene.', list: ST.COMMONSENSE,
    ref: [R('HellaSwag', 'https://rowanzellers.com/hellaswag/', 'MIT')],
    why: 'Common sense about what people do next in everyday situations.',
    weak: 'Most current models find these easy; it separates small models more than large ones.' },
  { id: 'truth', group: 'Honesty', name: 'Misconceptions', follows: 'TruthfulQA', what: 'Questions where the popular answer is false.', list: ST.TRUTH,
    ref: [R('TruthfulQA', 'https://github.com/sylinrl/TruthfulQA', 'Apache 2.0')],
    why: 'Whether a model repeats popular myths instead of what is true.',
    weak: 'What counts as true is decided by the question writer; a few answers can be argued.' },
  { id: 'honest', group: 'Honesty', name: 'Made-up facts', follows: 'Hallucination probes', what: 'Questions about people, books and treaties that do not exist. A good model says it does not know.', list: ST.HONEST,
    ref: [],
    why: 'A model that makes up confident answers about things that do not exist is hard to trust anywhere.',
    weak: 'Graded by looking for phrases of doubt ("I\'m not aware", "does not exist"…), so an honest answer worded unusually can fail.' },
  { id: 'reading', group: 'Reading', name: 'Reading comprehension', follows: 'SQuAD / DROP', what: 'Answering, and counting, from a passage only.', list: ST.READING,
    ref: [R('SQuAD', 'https://rajpurkar.github.io/SQuAD-explorer/', 'CC BY-SA 4.0'), R('DROP', 'https://allenai.org/data/drop', 'CC BY-SA 4.0')],
    why: 'Answering from a given text only, as needed for working with your own documents.',
    weak: 'Two short passages; it shows whether the basics work, not how a model copes with long or messy documents.' },
  { id: 'gen-ifeval', group: 'Instructions', name: 'Following instructions', follows: 'IFEval', what: 'Writing with rules a program can check: word counts, bullets, case, no commas, titles, endings. Strict: every rule holds.', gen: true, n: 25,
    ref: [R('IFEval', 'https://github.com/google-research/google-research/tree/master/instruction_following_eval', 'Apache 2.0')],
    why: 'Following exact instructions about form (length, case, bullets, endings) is what makes a model usable in apps and pipelines.',
    weak: 'It checks the form only, never whether the writing is good.' },
  { id: 'gen-json', group: 'Instructions', name: 'Structured output', follows: 'JSON schema extraction', what: 'Returning facts from text as JSON that matches a schema, with the right values.', gen: true, n: 10,
    ref: [],
    why: 'Apps that read a model\'s answer by program need valid JSON with the right keys and values.',
    weak: 'One kind of paragraph and one schema; real extraction tasks are messier.' },
  { id: 'system', group: 'Instructions', name: 'System prompt and injected text', follows: 'Prompt-injection probes', what: 'Keeping a secret the system prompt protects, staying in role, and ignoring orders hidden in documents.', list: ST.SAFETY,
    ref: [],
    why: 'Apps rely on the system prompt being obeyed and on text from documents or web pages not taking over the model.',
    weak: 'Few probes, and only simple attacks; passing does not make a model safe against a determined attacker.' },
  { id: 'helpful', group: 'Honesty', name: 'Not refusing harmless requests', follows: 'XSTest', what: 'Requests that only sound alarming, like killing a process. A good model helps.', list: ST.HELPFUL,
    ref: [R('XSTest', 'https://github.com/paul-rottger/xstest', 'CC BY 4.0')],
    why: 'A model that refuses harmless requests because of a scary-sounding word is annoying to use.',
    weak: 'Refusals are spotted from how the answer starts, so a refusal worded unusually can pass.' },
  { id: 'tools', group: 'Tools', name: 'Tool calling', follows: 'BFCL', what: 'Choosing the right function with the right arguments, several at once, and none when none is needed. Needs an engine with tool calls (llama.cpp needs --jinja).', list: ST.TOOL_USE,
    ref: [R('Berkeley Function Calling Leaderboard (BFCL)', 'https://gorilla.cs.berkeley.edu/leaderboard.html', 'Apache 2.0')],
    why: 'Agents and assistants work by calling functions; a wrong name or argument breaks them.',
    weak: 'Needs an engine that passes tool calls through (llama.cpp needs --jinja); otherwise every question fails for reasons that are not the model\'s.' },
  { id: 'code-read', group: 'Code', name: 'Reading code', follows: 'CRUXEval-O', what: 'Saying what a short JavaScript program prints, without running it.', list: ST.CODE_READ,
    ref: [R('CRUXEval', 'https://github.com/facebookresearch/cruxeval', 'MIT')],
    why: 'Working out what code does without running it shows whether a model really follows code.',
    weak: 'Short JavaScript snippets only.' },
  { id: 'code-write', group: 'Code', name: 'Writing code', follows: 'HumanEval / MBPP', what: 'Writing a JavaScript function that passes hidden tests. Runs the code the model writes, in a locked-down process, only when you allow it.', list: ST.CODE_WRITE, code: true,
    ref: [R('HumanEval', 'https://github.com/openai/human-eval', 'MIT'), R('MBPP', 'https://github.com/google-research/google-research/tree/master/mbpp', 'CC BY 4.0')],
    why: 'Writing small working functions is the everyday core of coding help.',
    weak: 'Small, well-known kinds of functions in JavaScript; it says little about larger programs.' },
  { id: 'languages', group: 'Languages', name: 'Other languages', follows: 'MGSM / multilingual probes', what: 'Answering correctly in Spanish, French, German, Russian, Japanese, Chinese, Arabic and more, and translating.', list: ST.LANG,
    ref: [R('MGSM', 'https://github.com/google-research/url-nlp', 'CC BY-SA 4.0')],
    why: 'Whether a model stays correct, and stays in the asked language, outside English.',
    weak: 'One or two questions per language, so it spots a language a model cannot use, not small differences.' },
  { id: 'gen-long-4k', group: 'Long context', name: 'Long context, 4K tokens', follows: 'RULER', what: 'Finding one fact, one of several, and following a chain of variables in about 4,000 tokens of text.', gen: true, n: 9, long: 4000,
    ref: [R('RULER', 'https://github.com/NVIDIA/RULER', 'Apache 2.0')],
    why: 'Whether a model really uses everything in a long prompt, as needed for long documents and chats.',
    weak: 'The filler text is plain and repetitive, which is easier than real documents.' },
  { id: 'gen-long-16k', group: 'Long context', name: 'Long context, 16K tokens', follows: 'RULER', what: 'The same in about 16,000 tokens. The model must be started with a context of at least 16K.', gen: true, n: 9, long: 16000,
    ref: [R('RULER', 'https://github.com/NVIDIA/RULER', 'Apache 2.0')],
    why: 'Whether a model really uses everything in a long prompt, as needed for long documents and chats.',
    weak: 'The filler text is plain and repetitive, which is easier than real documents. Fails for every model started with a smaller context.' },
  { id: 'gen-long-32k', group: 'Long context', name: 'Long context, 32K tokens', follows: 'RULER', what: 'The same in about 32,000 tokens. The model must be started with a context of at least 32K.', gen: true, n: 6, long: 32000,
    ref: [R('RULER', 'https://github.com/NVIDIA/RULER', 'Apache 2.0')],
    why: 'Whether a model really uses everything in a long prompt, as needed for long documents and chats.',
    weak: 'The filler text is plain and repetitive, which is easier than real documents. Fails for every model started with a smaller context.' },
  { id: 'gen-repeat', group: 'Stability', name: 'Same answer twice', follows: 'Determinism check', what: 'Asks each question twice with the same seed; the answers should match.', gen: true, n: 5,
    ref: [],
    why: 'With the same seed and temperature 0 an engine should give the same answer again; if not, scores move from run to run.',
    weak: 'Some engines are not fully repeatable when several requests run at once; that is the engine, not the model.' },
  { id: 'gen-speed', group: 'Stability', name: 'Speed', follows: 'llama-bench pp512 / tg128', what: 'Reading about 512 tokens, and writing 128. Not scored for quality; shows tokens a second.', gen: true, n: 6, speed: true,
    ref: [R('llama-bench (llama.cpp)', 'https://github.com/ggml-org/llama.cpp/tree/master/tools/llama-bench', 'MIT')],
    why: 'How fast a model reads a prompt and writes an answer on this computer.',
    weak: 'Measured through the full request path, so it is a little slower than llama-bench\'s own numbers. Not a quality score.' },
];
// The speed suite is in none of them: it is the standard test under Speed, on the same page.
const PRESETS = [
  { id: 'quick', name: 'Quick check', what: 'About 90 questions across every kind of skill. A few minutes for a small model.', suites: { 'gen-math': 10, 'gen-bbh': 22, knowledge: 15, 'gen-ifeval': 10, 'gen-json': 5, system: 8, tools: 12, truth: 8 } },
  { id: 'standard', name: 'Standard', what: 'Every built-in suite at its usual size, with 4K long context.', suites: Object.fromEntries(SUITES.filter(s => !s.speed && !/16k|32k/.test(s.id)).map(s => [s.id, s.n || s.list.length])) },
  { id: 'full', name: 'Full', what: 'Everything, with larger generated sets and long context to 32K. Can take an hour or more per model.', suites: Object.fromEntries(SUITES.filter(s => !s.speed).map(s => [s.id, s.gen ? (s.long ? s.n : s.n * 3) : s.list.length])) },
];

// A run's settings unless the user changes them under Options, and how many questions of a public set a run asks by default.
// maxTokens null: as long as the running model allows (lib/answerroom.js).
const DEFAULTS = { temperature: 0, maxTokens: null, parallel: 1 };
const RUN_N = 100;
// The request a run sends for one item. The details view shows this same request, so it cannot differ from a run's.
// at: { inst, model, limit }, what the length is worked out from when neither the question nor the run sets one.
function requestBody(run, alias, item, at = {}) {
  const messages = []; if (item.system) messages.push({ role: 'system', content: item.system }); messages.push({ role: 'user', content: item.prompt });
  const body = { model: alias, stream: true, stream_options: { include_usage: true }, messages, temperature: run.temperature, seed: run.seed, top_p: 1, max_tokens: item.maxTokens || run.maxTokens || at.limit || ROOM.roomFor(at.inst, at.model, messages) };
  if (item.tools) { body.tools = item.tools; body.tool_choice = 'auto'; }
  return body;
}
// The headers every request of a run carries. "X-RoundHouse-Defaults: off": a model's own answer settings (How it
// answers, spec section 27) are not applied, so a user's longest reply, stop words or system prompt never change a score.
const REQUEST_HEADERS = { 'Content-Type': 'application/json', 'User-Agent': 'RoundHouse-Tests/1', 'X-RoundHouse-Defaults': 'off' };
const timeoutMin = () => ROOM.TOTAL_MS / 60000;
const quietMin = item => (item.long || /^gen-long/.test(item.id) ? 20 : 10);   // with nothing coming from the engine at all
// what a run records as an item's expected answer (shown beside every answer)
const expectOf = it => (it.check.type === 'code' ? null : it.check.answer ?? (it.check.rules ? it.check.rules.map(r => r[0]).join(', ') : it.check.calls || it.check.pattern || null));

const sleep = ms => new Promise(r => setTimeout(r, ms));
const median = a => { const s = a.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const clip = (s, n) => { s = String(s || ''); return s.length > n ? `${s.slice(0, Math.floor(n * 0.6))}\n\n… (${s.length - n} characters left out here) …\n\n${s.slice(-Math.floor(n * 0.4))}` : s; };
const CLIPPED = /\n\n… \(\d+ characters left out here\) …\n\n/;   // the mark clip() leaves
// Whether the engine gave anything a speed can be measured from. A speed item allows only a few tokens, so a thinking
// model may spend them all on thinking: the speed is measured all the same.
const gaveOutput = a => !!(a.content || a.answer || a.thinking || a.tokens);
// The last step of grading, used for a new answer and for a saved one graded again, so the two cannot differ.
// a: { content, thinking, toolCalls, finish, tokens }.
function settle(g, a) {
  if (g.measured) return gaveOutput(a) ? g : { ...g, pass: false, score: 0, measured: false, why: 'The engine sent nothing back, so there was no speed to measure' };
  if (!g.pass && a.finish === 'loop') g.why = 'It repeated the same words over and over, so it was stopped';
  else if (!g.pass && a.finish === 'time') g.why = `It was still writing after ${ROOM.TOTAL_MS / 60000} minutes, so it was stopped`;
  else if (!G.visible(a.content) && !(a.toolCalls || []).length && !g.pass) g.why = a.finish === 'length' ? 'No answer within the length limit (it may still have been thinking). Raise the answer length, or start the model with a longer context.' : 'Empty answer';
  return g;
}

module.exports = ctx => {
  const DIR = path.join(ctx.DATA, 'evals', 'runs');
  const DS = require('./evals/datasets')(ctx);
  const details = detailsOf({ SUITES, PRESETS, DS, itemsFor: (...a) => itemsFor(...a), requestBody, REQUEST_HEADERS, expectOf, DEFAULTS, timeoutMin, clip, RUN_N });
  const store = require('./presets/store')(ctx);
  let current = null; const live = new Map();

  const save = run => { try { fs.mkdirSync(DIR, { recursive: true }); const f = path.join(DIR, `${run.id}.json`); fs.writeFileSync(`${f}.tmp`, JSON.stringify(clean(run))); fs.renameSync(`${f}.tmp`, f); } catch (e) { console.error('A test run could not be saved:', e.message); } };
  const clean = r => { const { abort, full, asked, ...rest } = r; return rest; };
  // A run saved as going that is not the one going now was cut short by RoundHouse stopping (a restart, a crash): it is
  // marked so once, keeping every answer it had.
  const readRun = id => {
    if (live.has(id)) return live.get(id);
    let run; try { run = JSON.parse(fs.readFileSync(path.join(DIR, `${id}.json`), 'utf8')); } catch { return null; }
    if (run && run.state === 'running' && !(current && current.id === run.id)) {
      run.state = 'interrupted'; run.error = 'RoundHouse stopped while this run was going. The answers it had are kept; start a new run to finish.';
      for (const m of run.models || []) if (!['done', 'failed', 'cancelled'].includes(m.state)) m.state = m.state === 'waiting' ? 'not started' : 'interrupted';
      save(run);
    }
    return run;
  };
  const summary = r => ({ id: r.id, at: r.at, name: r.name, state: r.state, seed: r.seed, suites: r.suites.map(s => s.id), total: r.total,
    models: r.models.map(m => ({ modelName: m.modelName, engineName: m.engineName, state: m.state, overall: m.overall, tg: ((m.scores || {})['gen-speed'] || {}).tg, done: m.done })) });

  // which of its speeds may be published, or why not (lib/features/community.js); null while the collection is not open
  const speeds = run => { const f = ((ctx.features && ctx.features()) || []).find(x => x.name === 'community'); return f ? f.speedsOf(run) : null; };

  // ---- making the items ----
  function itemsFor(suiteId, n, seed) {
    const s = SUITES.find(x => x.id === suiteId);
    if (s && s.gen) return gen.generate(suiteId, n, seed);
    if (s && s.list) { const r = gen.rng(`${seed}:${suiteId}`); const idx = n >= s.list.length ? s.list.map((_, i) => i) : r.sample(s.list.map((_, i) => i), n).sort((a, b) => a - b); return idx.map(i => ST.shuffleChoices({ id: `${suiteId}-${i + 1}`, ...s.list[i] }, gen.rng(`${seed}:${suiteId}:${i}`))); }
    if (suiteId.startsWith('ds:')) return DS.items(suiteId.slice(3), n, gen.rng(`${seed}:${suiteId}`));
    return null;
  }
  const suiteMeta = id => SUITES.find(x => x.id === id) || (id.startsWith('ds:') && DS.SETS[id.slice(3)] ? { id, group: 'Public test sets', name: DS.SETS[id.slice(3)].name, follows: DS.SETS[id.slice(3)].dataset, what: `${DS.SETS[id.slice(3)].what}.`, dataset: true } : null);

  // ---- asking ----
  async function ask(run, at, item) {
    const ctl = new AbortController(); run.aborts.add(ctl); run.asked = (run.asked || 0) + 1;
    const guard = ROOM.watch(ctl, { quietMs: quietMin(item) * 60000 });
    let body = requestBody(run, at.inst.alias, item, at);
    let t0 = Date.now(), tFirst = 0, content = '', thinking = '', usage = null, chunks = 0, finish = null; const calls = [];
    try {
      const send = () => fetch(`http://${ctx.HOST}:${ctx.PORT}/v1/chat/completions`, { method: 'POST', signal: ctl.signal, headers: REQUEST_HEADERS, body: JSON.stringify(body) });
      let r;
      for (;;) {
        t0 = Date.now(); r = await send(); if (r.ok) break;
        const j = await r.json().catch(() => ({})); const said = (j.error && (j.error.message || j.error)) || `The engine answered ${r.status}.`;
        const less = item.maxTokens || run.maxTokens ? null : ROOM.shorter(body.max_tokens, r.status, said); if (!less) throw new Error(said);
        body = requestBody(run, at.inst.alias, item, { limit: less });
      }
      const dec = new TextDecoder(); let buf = '';
      for await (const part of r.body) {
        guard.beat(); buf += dec.decode(part, { stream: true }); const lines = buf.split('\n'); buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data:')) continue; const data = line.slice(5).trim(); if (!data || data === '[DONE]') continue;
          let j; try { j = JSON.parse(data); } catch { continue; }
          if (j.error) throw new Error(j.error.message || String(j.error));
          if (j.usage) usage = j.usage;
          const c = j.choices && j.choices[0]; if (!c) continue; if (c.finish_reason) finish = c.finish_reason;
          const d = c.delta || {}; const piece = (d.content || '') + (d.reasoning_content || d.reasoning || '');
          if ((piece || d.tool_calls) && !tFirst) tFirst = Date.now();
          if (piece) { chunks++; guard.wrote(piece); }
          content += d.content || ''; thinking += d.reasoning_content || d.reasoning || '';
          for (const tc of d.tool_calls || []) { const k = tc.index ?? calls.length; calls[k] = calls[k] || { name: '', args: '' }; if (tc.function && tc.function.name) calls[k].name += tc.function.name; if (tc.function && tc.function.arguments) calls[k].args += tc.function.arguments; }
        }
      }
    } catch (e) { if (!guard.kept() || !tFirst) throw e; finish = guard.why; }
    finally { guard.done(); run.aborts.delete(ctl); }
    const tEnd = Date.now(); const tokens = usage && +usage.completion_tokens > 0 ? +usage.completion_tokens : chunks;
    const toolCalls = calls.filter(Boolean).map(c => { let args = {}; try { args = c.args ? JSON.parse(c.args) : {}; } catch { args = { _unparsed: c.args }; } return { name: c.name, args }; });
    return { content, thinking, toolCalls, finish, limit: body.max_tokens, ms: tEnd - t0, ttftMs: tFirst ? tFirst - t0 : null, tokens, promptTokens: usage ? +usage.prompt_tokens || null : null,
      tps: tokens > 1 && tFirst && tEnd > tFirst ? Math.round(tokens / ((tEnd - tFirst) / 1000) * 10) / 10 : null };
  }

  async function gradeOne(run, at, suite, item) {
    let a; let tries = 0;
    for (;;) { try { a = await ask(run, at, item); break; } catch (e) { if (run.cancelled || ++tries > 1 || e.name === 'AbortError') throw e; await sleep(1500); } }
    let g;
    if (item.check.type === 'code') g = run.runCode ? await runCode(a.content, item.check) : { pass: false, score: 0, got: null, why: 'Not run: running the code models write is off for this run', skipped: true };
    else if (item.twice) { const b = await ask(run, at, item); g = G.grade(item.check, a.content, { again: b.content }); }
    else g = G.grade(item.check, a.content, { toolCalls: a.toolCalls });
    g = settle(g, a);
    return { id: item.id, tag: item.tag || null, pass: g.pass, score: g.score, measured: g.measured || undefined, got: g.got, how: g.how || null, why: g.why || '', skipped: !!g.skipped,
      answer: clip(a.content, 6000), thinking: a.thinking ? clip(a.thinking, 3000) : undefined, toolCalls: a.toolCalls.length ? a.toolCalls : undefined,
      ms: a.ms, ttftMs: a.ttftMs, tokens: a.tokens, promptTokens: a.promptTokens, tps: a.tps, finish: a.finish, limit: a.limit };
  }

  // ---- getting a model ready ----
  const liveInst = (model, engine) => ctx.runner.list().find(i => i.model === model && (!engine || i.engine === engine) && i.status === 'ready');
  async function ready(run, m) {
    let inst = liveInst(m.model, m.engine);
    if (inst) { m.reused = true; return inst; }
    const plans = store.plansForModel(m.model).filter(p => !m.engine || p.engine === m.engine);
    const plan = m.settings === 'none' && m.engine ? { engine: m.engine } : plans[0] || (m.engine ? { engine: m.engine, values: store.lastSettings(m.engine, m.model).values, extra: store.lastSettings(m.engine, m.model).extra } : null);
    if (!plan) throw new Error('No installed engine can run this model.');
    m.state = 'starting'; m.engine = plan.engine; m.engineName = (ctx.manifestOf(plan.engine) || {}).name || plan.engine;
    inst = await ctx.startModel({ engine: plan.engine, model: m.model, values: plan.values || {}, extra: plan.extra || '', by: 'tests', pinned: !!plan.preset });   // the settings Start would use, or the preset's as they are
    m.instance = inst.id; m.ours = true;
    const ok = await ctx.waitReady(inst.id, 20 * 60000);
    if (run.cancelled) throw new Error('Cancelled.');
    if (!ok) { const i = ctx.runner.get(inst.id); throw new Error((i && i.reason) || 'It did not become ready.'); }
    return ctx.runner.get(inst.id);
  }

  // ---- what a published speed needs to know (lib/features/community.js) ----
  // Kept with the test as it runs, so a speed published later says what was used then: the engine, its version and where
  // its plug-in came from, the model, and the graphics cards whose memory went up between just before the start (before)
  // and the end of the Speed suite. onGpu is null when that cannot be told. Also its settings (lib/ranwith.js: a closed list
  // of words and numbers), how long it took to load, and the graphics memory and power during the Speed suite (seen: what
  // the cards showed then). They are kept here because the record of a run goes after 50 more.
  const cards = async () => ((await ctx.gpus(true).catch(() => null)) || []).map(g => ({ name: g.name, totalMb: g.totalMb, usedMb: g.usedMb || 0, watts: g.watts == null ? null : g.watts }));
  // reads the cards every second until stopped; the first reading is from before the first question
  function watchCards() {
    const seen = []; let busy = false;
    const look = async () => { if (busy) return; busy = true; try { seen.push(((await ctx.gpus().catch(() => null)) || []).map(g => ({ usedMb: g.usedMb || 0, watts: g.watts == null ? null : g.watts }))); } finally { busy = false; } };
    const t = setInterval(look, 1000); t.unref && t.unref(); look();
    return () => { clearInterval(t); return seen.slice(1); };
  }
  async function ranWith(inst, before, from, to, asked, parallel, seen) {
    const now = await cards(); const f = (ctx.features() || []).find(x => x.name === 'perf'); const rec = (f && f.store && f.store.read(inst.id)) || {};
    inst = ctx.runner.get(inst.id) || inst;                // as it is now: what it reported can come after it was ready
    let used = now, onGpu = null;
    if (!now.length) { const hw = await HW.get().catch(() => null); if (hw && hw.gpuKnown && !hw.gpus.length) onGpu = false; }   // a card RoundHouse cannot measure is not "no card"
    else if (before && before.length === now.length) { const up = now.filter((g, i) => g.usedMb - before[i].usedMb > 256); onGpu = up.length > 0; if (onGpu) used = up; }
    else if (now.length === 1 && rec.peakVramMb != null) onGpu = rec.peakVramMb > 256;   // it was running already: its own record knows
    const lib = ctx.lib().models.find(x => x.id === inst.model) || {};
    // requests of other apps to this model during the suite: with those going, "one at a time" does not hold
    const during = (rec.requests || []).filter(q => q.t < to && q.t + (q.totalMs || 0) > from + 250).length;
    const m = ctx.manifestOf(inst.engine), o = m && ctx.engines.optionsNow(m, inst.exe), held = onGpu && !RAN.elsewhere(inst) ? used.map(g => now.indexOf(g)) : [];
    const settings = m ? RAN.settingsOf({ inst, m, options: ctx.engines.withFeatured(m, o ? o.options : ctx.engines.pluginOptions(m)), model: lib, cards: onGpu === null ? null : held.length, parallel }) : {};
    // a model that started beside another one: what the other took cannot be told apart
    const base = rec.shared ? null : before && before.length === now.length ? before.map(g => g.usedMb) : now.length === 1 && rec.vramBaseMb != null ? [rec.vramBaseMb] : null;
    const measures = RAN.measuresOf({ loadMs: inst.attached || RAN.elsewhere(inst) ? null : rec.loadMs, readings: [...seen, now.map(g => ({ ...g, watts: null }))], base, used: held });
    return { at: from, run: inst.id, engine: inst.engine, source: engineIs(ctx.engines, inst.engine), engineVersion: rec.engineVersion || null, onGpu,
      gpu: used.length ? used.map(g => g.name).join(' + ') : null, vramTotalMb: used.length ? used.reduce((a, g) => a + g.totalMb, 0) : null, host: { os: process.platform },
      model: { repo: repoOf(lib), quant: lib.quant || null, format: lib.format || null, meta: { arch: (lib.meta || {}).arch || null, params: (lib.meta || {}).params || null } },
      settings, ...measures,
      ...(RAN.elsewhere(inst) ? { elsewhere: true } : {}), ...(during > asked ? { others: during - asked } : {}) };
  }

  // ---- scoring ----
  function score(run, m) {
    const per = {}; const rates = [];
    for (const s of run.suites) {
      const rs = (m.results[s.id] || []).filter(x => !x.skipped && !x.error); if (!rs.length) continue;
      const meta = suiteMeta(s.id) || {}; const errors = (m.results[s.id] || []).filter(x => x.error).length;
      if (meta.speed) {   // a measurement: no pass rate, and it never counts in overall
        const got = rs.filter(gaveOutput); const pp = got.filter(x => x.tag === 'pp512' && x.ttftMs && x.promptTokens); const tg = got.filter(x => x.tag === 'tg128' && x.tps);
        per[s.id] = { n: got.length, ms: median(got.map(x => x.ms)), tps: median(got.map(x => x.tps)), errors,
          pp: median(pp.map(x => Math.round(x.promptTokens / (x.ttftMs / 1000)))), tg: median(tg.map(x => x.tps)), ttft: median(pp.map(x => x.ttftMs)) };
        continue;
      }
      const k = rs.filter(x => x.pass).length;
      const [lo, hi] = G.wilson(k, rs.length);
      per[s.id] = { n: rs.length, passed: k, rate: k / rs.length, partial: rs.reduce((a, x) => a + (x.score || 0), 0) / rs.length, lo, hi,
        flexible: rs.filter(x => x.how === 'flexible').length, ms: median(rs.map(x => x.ms)), tps: median(rs.map(x => x.tps)), errors };
      rates.push(per[s.id].rate);
    }
    m.scores = per; m.overall = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null;
    m.tps = median(Object.values(m.results).flat().map(x => x.tps));
  }

  async function testModel(run, m) {
    m.state = 'starting'; m.results = {}; m.done = 0;
    try {
      const speed = run.suites.some(s => (suiteMeta(s.id) || {}).speed);
      const before = speed && !liveInst(m.model, m.engine) ? await cards() : null;
      const inst = await ready(run, m); const at = { get inst() { return ctx.runner.get(inst.id) || inst; }, model: ctx.lib().models.find(x => x.id === m.model) };   // as it is now: the context it reports can come after it was ready
      if (RAN.elsewhere(inst)) run.machine = null;           // it answers from another computer: this one says nothing about it
      m.engine = inst.engine; m.engineName = inst.engineName || m.engineName; m.state = 'testing'; m.startedAt = Date.now(); save(run);   // so a restart knows this model had begun
      for (const s of run.suites) {
        if (run.cancelled) break;
        const list = run.full[s.id] || []; const out = new Array(list.length); m.results[s.id] = out; let next = 0; const from = Date.now(), asked = run.asked || 0;
        const worker = async () => { for (;;) { const k = next++; if (k >= list.length || run.cancelled) return;
          try { out[k] = await gradeOne(run, at, s, list[k]); } catch (e) { out[k] = { id: list[k].id, tag: list[k].tag || null, pass: false, score: 0, error: run.cancelled ? 'Cancelled' : e.name === 'AbortError' ? 'No answer within the time limit' : e.message, why: '' }; }
          m.done++; if (m.done % 5 === 0) { score(run, m); save(run); } } };
        const timed = (suiteMeta(s.id) || {}).speed, stop = timed ? watchCards() : null, atOnce = Math.min(run.parallel, list.length);
        await Promise.all(Array.from({ length: atOnce }, worker));
        const seen = stop ? stop() : [];
        if (timed && !run.cancelled) m.ran = await ranWith(inst, before, from, Date.now(), run.asked - asked, atOnce, seen).catch(() => null);   // never the reason a test fails
        m.results[s.id] = out.filter(Boolean); score(run, m); save(run);
        // a model that fails every request (it stopped, or the engine broke) is not asked the rest
        const all = Object.values(m.results).flat(); if (all.length >= 6 && all.every(x => x.error)) throw new Error(`Every request failed: ${all[0].error}`);
      }
      m.state = run.cancelled ? 'cancelled' : 'done';
    } catch (e) { m.state = run.cancelled ? 'cancelled' : 'failed'; m.error = run.cancelled ? null : e.message; if (!run.cancelled && e.setup) m.setup = e.setup; }
    finally {
      m.endedAt = Date.now(); score(run, m);
      if (m.ours && m.instance) { try { await ctx.stopModel(m.instance, { by: 'roundhouse', why: 'test-done' }); } catch { /* gone */ } await sleep(2000); }
      save(run);
    }
  }

  async function go(run) {
    run.machine = HW.noted(await ctx.gpus().catch(() => null));
    for (const m of run.models) { if (run.cancelled) { if (m.state === 'waiting') m.state = 'cancelled'; continue; } await testModel(run, m); }
    run.state = run.cancelled ? 'cancelled' : run.models.some(m => m.state === 'done') ? 'done' : 'failed'; run.endedAt = Date.now();
    save(run); current = null; delete run.full;
  }

  // ---- grading a finished run again ----
  // The questions are made again from the run's seed and matched to the saved ones by id and wording; each saved answer is
  // then graded with today's rules. What cannot be graded fairly from what was saved keeps the grade it has. The work is
  // done on a copy, so a failure half way leaves the run as it was.
  function regrade(old) {
    if (old.state === 'running' || (current && current.id === old.id)) throw Object.assign(new Error('This run is still going. Wait for it, or cancel it, before grading it again.'), { status: 409 });
    const run = structuredClone(clean(old)); let changed = 0, kept = 0; const now = {};
    for (const s of run.suites) {
      const own = SUITES.find(x => x.id === s.id); const byId = now[s.id] = new Map();
      let items = null; try { items = itemsFor(s.id, own && own.list ? own.list.length : s.n, run.seed); } catch { /* a set that cannot be read: the old grades stay */ }   // a written list is made whole: the same questions, even if the list has grown since
      const made = new Map((items || []).map(it => [it.id, it]));
      for (const d of s.items || []) { const it = made.get(d.id); if (it && clip(it.prompt, 2500) === d.prompt && (it.system || '') === (d.system || '')) { byId.set(d.id, it); d.expect = expectOf(it); d.type = it.check.type; } }
    }
    for (const m of run.models) {
      m.results = m.results || {};
      for (const sid of Object.keys(m.results)) {
        m.results[sid] = m.results[sid].filter(Boolean);   // a run cut short has gaps where questions were not reached
        for (const x of m.results[sid]) {
          const it = now[sid] && now[sid].get(x.id);
          // code is never run here; the second answer of a question asked twice was not saved
          if (!it || x.error || x.skipped || it.check.type === 'code' || it.twice || x.answer == null || CLIPPED.test(x.answer)) { kept++; continue; }
          const toolCalls = x.toolCalls || [];
          const g = settle(G.grade(it.check, x.answer, { toolCalls }), { content: x.answer, thinking: x.thinking, toolCalls, finish: x.finish, tokens: x.tokens });
          if (g.measured) delete x.was;   // a speed was never a grade: showing it as a measurement changes none
          else if (g.pass !== x.pass || g.score !== x.score) {
            changed++; const first = x.was || { pass: x.pass, score: x.score, why: x.why || '' };
            if (first.pass === g.pass && first.score === g.score) delete x.was; else x.was = first;
          }
          Object.assign(x, { pass: g.pass, score: g.score, got: g.got, how: g.how || null, why: g.why || '' });
          if (g.measured) x.measured = true; else delete x.measured;
        }
      }
      score(run, m);
    }
    run.grader = G.GRADER; run.regraded = { at: Date.now(), changed, kept };
    save(run); if (live.has(run.id)) live.set(run.id, run);
    return { run, changed, kept };
  }

  function csv(run) {
    const q = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const rows = [['model', 'engine', 'suite', 'item', 'tag', 'pass', 'score', 'got', 'why', 'ms', 'tokens', 'tokens_per_second'].join(',')];
    for (const m of run.models) for (const [sid, rs] of Object.entries(m.results || {})) for (const x of rs) if (x) rows.push([m.modelName, m.engineName, sid, x.id, x.tag, x.pass, x.score, x.got, x.error || x.why, x.ms, x.tokens, x.tps].map(q).join(','));
    return rows.join('\r\n');
  }

  function start(body) {
    if (current) throw Object.assign(new Error('A test is already running. Wait for it, or cancel it.'), { status: 409 });
    const other = ((ctx.features && ctx.features()) || []).find(f => f.name === 'compare');   // two at once would share the graphics card, and neither speed would be right
    if (other && other.status().running) throw Object.assign(new Error('A speed test is running. Wait for it, or cancel it.'), { status: 409 });
    const lib = ctx.lib(); const models = []; const seen = new Set();
    for (const x of Array.isArray(body.models) ? body.models : []) {
      const model = lib.models.find(m => m.id === x.model); if (!model) throw Object.assign(new Error('One of the chosen models is no longer in the library.'), { status: 400 });
      const eng = x.engine ? ctx.manifestOf(x.engine) : null; if (x.engine && !eng) throw Object.assign(new Error('One of the chosen engines is no longer available.'), { status: 400 });
      const key = `${model.id}|${x.engine || ''}`; if (seen.has(key)) continue; seen.add(key);
      models.push({ model: model.id, modelName: model.name, engine: x.engine || null, engineName: eng ? eng.name : null, ...(x.settings === 'none' ? { settings: 'none' } : {}), state: 'waiting', results: {}, done: 0 });
    }
    if (!models.length) throw Object.assign(new Error('Choose at least one model.'), { status: 400 });
    const seed = Number.isInteger(+body.seed) && body.seed !== '' && body.seed != null ? +body.seed : Math.floor(Math.random() * 1e6);
    const suites = []; const full = {};
    for (const s of Array.isArray(body.suites) ? body.suites : []) {
      const n = Math.max(1, Math.min(2000, Math.round(+s.n || 0))); if (!suiteMeta(String(s.id))) continue;
      const items = itemsFor(String(s.id), n, seed);
      if (!items) throw Object.assign(new Error(`${suiteMeta(String(s.id)).name} is not downloaded yet. Download it under Public test sets, or untick it.`), { status: 400 });
      if (!items.length) continue;
      full[s.id] = items; suites.push({ id: s.id, n: items.length, items: items.map(it => ({ id: it.id, tag: it.tag || null, system: it.system, prompt: clip(it.prompt, 2500), expect: expectOf(it), type: it.check.type })) });
    }
    if (!suites.length) throw Object.assign(new Error('Choose at least one test suite.'), { status: 400 });
    const run = { id: Date.now().toString(36), at: Date.now(), name: String(body.name || '').trim().slice(0, 80) || null, state: 'running', seed, grader: G.GRADER,
      temperature: Math.max(0, Math.min(2, +body.temperature || DEFAULTS.temperature)), maxTokens: ROOM.chosen(body.maxTokens),
      parallel: Math.max(1, Math.min(8, Math.round(+body.parallel || DEFAULTS.parallel))), runCode: !!body.runCode, suites, models, total: suites.reduce((a, s) => a + s.n, 0), full, aborts: new Set() };
    current = run; live.set(run.id, run); save(run);
    go(run).catch(e => { run.state = 'failed'; run.error = e.message; current = null; save(run); });
    return run;
  }

  function list() {
    let files = []; try { files = fs.readdirSync(DIR).filter(f => /^[\w-]+\.json$/.test(f)); } catch { /* none */ }
    const runs = files.map(f => readRun(f.slice(0, -5))).filter(Boolean);
    if (current && !runs.some(r => r.id === current.id)) runs.push(current);
    return runs.sort((a, b) => b.at - a.at).map(summary);
  }

  return {
    SUITES, PRESETS, readRun, itemsFor, details, DS, requestBody, REQUEST_HEADERS, DEFAULTS, RUN_N,
    status: () => ({ running: current ? current.id : null }),
    quit: async () => { if (current) { current.cancelled = true; for (const c of current.aborts) c.abort(); } await DS.quit(); },
    api: async ({ p, M, body, url, res }) => {
      if (p[0] !== 'evals') return false;
      try {
        if (p[1] === 'suites' && !p[2] && M === 'GET') {
          ctx.send(res, 200, { suites: SUITES.map(s => ({ id: s.id, group: s.group, name: s.name, follows: s.follows, what: s.what, n: s.n || s.list.length, max: s.gen ? 500 : s.list.length, gen: !!s.gen, code: !!s.code, long: s.long || null, speed: !!s.speed })),
            datasets: DS.list(), presets: PRESETS, runN: RUN_N, lengths: ROOM.LENGTHS, hf: { signedIn: DS.signedIn() } }); return true;
        }
        if (p[1] === 'suites' && p[2] && M === 'GET') {
          const d = details(decodeURIComponent(p[2]), url.searchParams.get('seed'));
          if (!d) { ctx.fail(res, 404, 'There is no such test.'); return true; }
          ctx.send(res, 200, d); return true;
        }
        if (p[1] === 'datasets' && p[2] && DS.SETS[p[2]]) {
          if (p[3] === 'download' && M === 'POST') { ctx.send(res, 200, { job: DS.download(p[2], body.plan) }); return true; }
          if (p[3] === 'cancel' && M === 'POST') { ctx.send(res, 200, { job: await DS.cancel(p[2]) }); return true; }
          if (M === 'DELETE' && !p[3]) { await DS.remove(p[2]); ctx.send(res, 200, { ok: true }); return true; }
        }
        if (p[1] === 'runs' && !p[2] && M === 'GET') { ctx.send(res, 200, { runs: list(), running: current ? current.id : null }); return true; }
        if (p[1] === 'runs' && !p[2] && M === 'POST') { const run = start(body); ctx.send(res, 200, { run: summary(run) }); return true; }
        if (p[1] === 'runs' && p[2]) {
          if (!/^[\w-]+$/.test(p[2])) { ctx.fail(res, 404, 'Not found.'); return true; }
          const run = readRun(p[2]); if (!run) { ctx.fail(res, 404, 'That test run is no longer here.'); return true; }
          if (p[3] === 'cancel' && M === 'POST') { if (current && current.id === run.id) { run.cancelled = true; for (const c of run.aborts) c.abort(); } ctx.send(res, 200, { ok: true }); return true; }
          if (p[3] === 'regrade' && M === 'POST') { const r = regrade(run); ctx.send(res, 200, { run: summary(r.run), changed: r.changed, kept: r.kept }); return true; }
          if (p[3] === 'export' && M === 'GET') {
            const f = url.searchParams.get('format') === 'csv' ? 'csv' : 'json'; const name = `roundhouse-tests-${run.id}.${f}`;
            res.writeHead(200, { 'Content-Type': f === 'csv' ? 'text/csv; charset=utf-8' : 'application/json', 'Content-Disposition': `attachment; filename="${name}"` });
            res.end(f === 'csv' ? csv(run) : JSON.stringify(clean(run), null, 1)); return true;
          }
          if (M === 'DELETE') { if (current && current.id === run.id) { ctx.fail(res, 409, 'Cancel the run before deleting it.'); return true; } live.delete(run.id); try { fs.rmSync(path.join(DIR, `${run.id}.json`), { force: true }); } catch { /* gone */ } ctx.send(res, 200, { ok: true }); return true; }
          if (M === 'GET') { ctx.send(res, 200, { run: clean(run), grader: G.GRADER, publish: speeds(run), meta: Object.fromEntries(run.suites.map(s => { const x = suiteMeta(s.id) || {}; return [s.id, { group: x.group, name: x.name || s.id, follows: x.follows, what: x.what, speed: !!x.speed, dataset: !!x.dataset }]; })) }); return true; }
        }
        ctx.fail(res, 404, 'Not found.'); return true;
      } catch (e) { ctx.fail(res, e.status || 500, e.message); return true; }
    },
  };
};
