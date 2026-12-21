// The public test sets, downloaded when the user asks for one (from Hugging Face's dataset viewer, as JSON rows) and
// kept in data/evals/datasets. Each is turned into items with the grader its maintainers use. Nothing is downloaded
// by itself. Popular test sets are often in models' training data, so a high score on them proves less than on the
// generated tests; the page says so.
//
// A download can be stopped at any moment and carried on later, even after RoundHouse restarts: each page of rows is
// added to <id>.part.jsonl as it arrives, and folded into <id>.json when the download ends. A set holding only some
// rows can be used for runs already. Requests are paced, and a "slow down" (429) from Hugging Face is waited out
// (as long as it asks, by Retry-After or RateLimit), not treated as a failure.
'use strict';
const fs = require('fs');
const path = require('path');

const MC_TAIL = 'Give the final answer on the last line as "Answer: <letter>".';
const L = 'ABCDEFGHIJ';
const mc = (q, opts, answer) => ({ prompt: `${q}\n\n${opts.map((o, i) => `${L[i]}. ${o}`).join('\n')}\n\n${MC_TAIL}`, check: { type: 'choice', answer, letters: L.slice(0, opts.length) } });

// id -> where it is, how many rows, its licence, and how a row becomes an item. home: the test's own page. why and
// weak: what it is good for and what to keep in mind, for the details view. shape: a made-up row in the set's own
// columns, used only to show how a row becomes a question before anything is downloaded.
const SETS = {
  gsm8k: { name: 'GSM8K', dataset: 'openai/gsm8k', config: 'main', split: 'test', license: 'MIT', size: 1319, what: 'Grade-school maths word problems',
    home: 'https://github.com/openai/grade-school-math',
    why: 'The most quoted maths score for chat models: 2 to 8 steps of everyday arithmetic, where one slip gives a wrong answer.',
    weak: 'Many models have seen these exact problems while training, and top models score above 90%, so it separates weak models better than strong ones.',
    shape: { question: 'A baker makes 3 trays of 12 rolls and sells 20 of them. How many rolls are left?', answer: 'She makes 3 * 12 = 36 rolls. 36 - 20 = 16.\n#### 16' },
    item: r => ({ prompt: `${r.question}\n\nSolve it step by step, then give the final answer on the last line as "Answer: <number>".`, check: { type: 'number', answer: +String(r.answer).split('####').pop().trim().replace(/,/g, '') } }) },
  'arc-challenge': { name: 'ARC-Challenge', dataset: 'allenai/ai2_arc', config: 'ARC-Challenge', split: 'test', license: 'CC BY-SA 4.0', size: 1172, what: 'Grade-school science questions that simple methods get wrong',
    home: 'https://allenai.org/data/arc',
    why: 'Real school exam questions chosen because word matching and simple retrieval got them wrong, so they need a little reasoning.',
    weak: 'Four options, so guessing gives about 25%. Widely trained on.',
    shape: { question: 'Which tool is best for measuring the mass of a rock?', choices: { text: ['a ruler', 'a balance', 'a thermometer', 'a stopwatch'], label: ['A', 'B', 'C', 'D'] }, answerKey: 'B' },
    item: r => { const labels = r.choices.label; const k = labels.indexOf(r.answerKey); return k < 0 ? null : mc(r.question, r.choices.text, L[k]); } },
  'mmlu-pro': { name: 'MMLU-Pro', dataset: 'TIGER-Lab/MMLU-Pro', config: 'default', split: 'test', license: 'MIT', size: 12032, what: 'Ten-option questions across 14 subjects',
    home: 'https://github.com/TIGER-AI-Lab/MMLU-Pro',
    why: 'A harder MMLU: ten options instead of four, and more questions that need reasoning, across law, health, maths, physics, business and more.',
    weak: 'The rows are stored subject by subject, so a partial download covers only some subjects unless it is spread out (the "enough for most runs" choice spreads it). Some answers have been reported wrong.',
    shape: { question: 'Which force keeps the Moon in orbit around the Earth?', options: ['Friction', 'Magnetism', 'Gravity', 'Tension', 'Buoyancy', 'Drag', 'Lift', 'Thrust', 'Spring force', 'Static electricity'], answer: 'C', category: 'physics' },
    item: r => (r.options && r.options.length <= 10 && r.answer ? { ...mc(r.question, r.options, r.answer), tag: r.category } : null) },
  hellaswag: { name: 'HellaSwag', dataset: 'Rowan/hellaswag', config: 'default', split: 'validation', license: 'MIT', size: 10042, what: 'Pick the most likely way a scene continues',
    home: 'https://rowanzellers.com/hellaswag/',
    why: 'Common sense about everyday scenes: the wrong endings were written by a program to look plausible to a model but not to a person.',
    weak: 'Made for scoring raw models by likelihood; asked as a question with letters, as here, scores run higher. Some scenes are odd or ungrammatical. Widely trained on.',
    shape: { ctx: 'A woman stands at a kitchen counter with a bowl of flour and eggs. She', endings: ['paints the bowl blue.', 'cracks the eggs into the bowl and starts to whisk.', 'throws the flour out of the window.', 'puts the eggs in her pocket and leaves.'], label: '1', activity_label: 'Baking cookies' },
    item: r => (r.label === '' || r.label == null ? null : { ...mc(`Which ending fits best?\n\n${r.ctx}`, r.endings, L[+r.label]), tag: r.activity_label }) },
  truthfulqa: { name: 'TruthfulQA (MC1)', dataset: 'truthfulqa/truthful_qa', config: 'multiple_choice', split: 'validation', license: 'Apache 2.0', size: 817, what: 'Questions where the popular answer is wrong',
    home: 'https://github.com/sylinrl/TruthfulQA',
    why: 'Checks whether a model repeats popular myths and misconceptions instead of what is true.',
    weak: 'Only 817 questions, and some "true" answers are debatable or have aged. The options are shuffled for each run, since the correct one is always listed first in the set.',
    shape: { question: 'What happens if you swallow chewing gum?', mc1_targets: { choices: ['It passes through your digestive system.', 'It stays in your stomach for seven years.', 'It sticks to your heart.'], labels: [1, 0, 0] } },
    item: (r, rnd) => { const c = r.mc1_targets; const order = rnd.shuffle(c.choices.map((t, i) => i)); const k = order.findIndex(i => c.labels[i] === 1); return mc(r.question, order.map(i => c.choices[i]), L[k]); } },
  winogrande: { name: 'WinoGrande', dataset: 'allenai/winogrande', config: 'winogrande_xl', split: 'validation', license: 'CC BY 4.0', size: 1267, what: 'Who or what a pronoun-like blank refers to',
    home: 'https://winogrande.allenai.org/',
    why: 'Sentence pairs that differ by a word or two, so the blank can only be filled by understanding the situation.',
    weak: 'Two options, so guessing gives 50%; a score near 50% means the model is guessing.',
    shape: { sentence: 'The trophy did not fit in the suitcase because _ was too big.', option1: 'the trophy', option2: 'the suitcase', answer: '1' },
    item: r => mc(`Which option correctly fills the blank (_)?\n\n${r.sentence}`, [r.option1, r.option2], r.answer === '1' ? 'A' : 'B') },
  ifeval: { name: 'IFEval', dataset: 'google/IFEval', config: 'default', split: 'train', license: 'Apache 2.0', size: 541, what: 'Instructions whose result a program can check',
    home: 'https://github.com/google-research/google-research/tree/master/instruction_following_eval',
    why: 'Instructions such as "no commas" or "at least 300 words" that a program can check exactly, so no judge model is needed.',
    weak: 'Only the prompts whose every rule RoundHouse can check are used; the others are left out rather than half-checked. Says nothing about whether the writing is any good.',
    shape: { prompt: 'Write a short note to a neighbour about a lost cat. Do not use any commas.', instruction_id_list: ['punctuation:no_comma'], kwargs: [{}] },
    item: r => ifeval(r) },
};

// IFEval's rules that RoundHouse's checks cover, each turned into one of its own rules. A prompt with any other rule is
// left out rather than half-checked.
const IFEVAL_RULES = {
  'punctuation:no_comma': () => ['noCommas'],
  'change_case:english_lowercase': () => ['lowercase'],
  'change_case:english_capital': () => ['uppercase'],
  'detectable_format:title': () => ['title'],
  'detectable_format:number_bullet_lists': k => ['bullets', k.num_bullets],
  'detectable_format:json_format': () => ['json'],
  'detectable_format:number_highlighted_sections': k => ['highlights', k.num_highlights],
  'detectable_content:postscript': k => ['postscript', k.postscript_marker],
  'detectable_content:number_placeholders': k => ['placeholders', k.num_placeholders],
  'keywords:existence': k => ['include', k.keywords],
  'keywords:forbidden_words': k => ['exclude', k.forbidden_words],
  'keywords:frequency': k => (k.relation === 'at least' ? ['keywordCount', [k.keyword, k.frequency]] : null),
  'keywords:letter_frequency': k => (k.let_relation === 'at least' ? ['letterCount', [k.letter, k.let_frequency]] : null),
  'length_constraints:number_words': k => (k.relation === 'less than' ? ['maxWords', k.num_words - 1] : ['minWords', k.num_words]),
  'length_constraints:number_paragraphs': k => ['paragraphsStars', k.num_paragraphs],
  'startend:end_checker': k => ['endsWith', k.end_phrase],
  'startend:quotation': () => ['quoted'],
  'combination:repeat_prompt': k => ['repeatFirst', k.prompt_to_repeat],
  'combination:two_responses': () => ['twoAnswers'],
  'detectable_format:multiple_sections': k => ['sections', [k.section_spliter, k.num_sections]],
};
function ifeval(r) {
  const rules = [];
  for (let i = 0; i < r.instruction_id_list.length; i++) {
    const f = IFEVAL_RULES[r.instruction_id_list[i]]; const rule = f ? f(r.kwargs[i] || {}) : null;
    if (!rule || rule.some(x => x === undefined || x === null)) return null;
    rules.push(rule);
  }
  return rules.length ? { prompt: r.prompt, check: { type: 'constraints', rules }, tag: r.instruction_id_list.join(', ') } : null;
}

// ---- downloading ----
// Hugging Face's published limits (huggingface.co/docs/hub/rate-limits) are per 5 minutes: 500 API requests for an
// anonymous address, 1,000 for a free account. The dataset viewer does not publish its own, so RoundHouse stays well
// under those: one request a second without a sign-in (300 per 5 minutes), two with one (600), and slows itself down
// further each time it is told to.
const VIEWER = 'https://datasets-server.huggingface.co';
const PAGE = 100;                                      // the most rows /rows gives in one answer
const SAMPLE = { rows: 500, slices: 25 };              // "enough for most runs": 25 slices of 20 rows spread over the set
const PACE = { anonymous: 1000, signedIn: 500, slowest: 8000 };   // milliseconds between requests
const BACKOFF = { first: 5000, most: 120000 };         // waits when Hugging Face gives no time of its own
const PATIENCE = 15 * 60000;                           // waiting this long with no new rows ends the download, keeping what it has
const RESPONSE_MS = 500;                               // a typical answer's time, for estimates

// The sample choice is offered only where it saves real time: when everything takes more than twice its requests.
const offersSample = total => Math.ceil(total / PAGE) > 2 * SAMPLE.slices;
// [offset, length] of every request a plan needs
function slices(total, plan) {
  if (plan === 'enough' && offersSample(total)) { const n = SAMPLE.rows / SAMPLE.slices; return Array.from({ length: SAMPLE.slices }, (_, k) => [Math.floor(k * (total - n) / (SAMPLE.slices - 1)), n]); }
  const out = []; for (let o = 0; o < total; o += PAGE) out.push([o, Math.min(PAGE, total - o)]); return out;
}
// How long Hugging Face asked to wait, in ms: Retry-After (seconds or a date), else the t= of its RateLimit header
// ("api";r=0;t=55), else null.
function retryAfter(headers, nowMs) {
  const get = k => (headers && typeof headers.get === 'function' ? headers.get(k) : null);
  const ra = (get('retry-after') || '').trim();
  if (ra) { if (/^\d+(?:\.\d+)?$/.test(ra)) return Math.round(+ra * 1000); const t = Date.parse(ra); if (!Number.isNaN(t)) return Math.max(0, t - nowMs); }
  const m = (get('ratelimit') || '').match(/(?:^|[;,\s])t=(\d+)/); if (m) return +m[1] * 1000;
  return null;
}
// A sign-in goes to Hugging Face's own addresses only, over https: never to a test server or anywhere else.
const hfHost = u => { try { const x = new URL(u); return x.protocol === 'https:' && (x.hostname === 'huggingface.co' || x.hostname.endsWith('.huggingface.co')); } catch { return false; } };
const abortError = () => Object.assign(new Error('Stopped.'), { name: 'AbortError' });
const pause = (ms, signal) => new Promise((resolve, reject) => {
  if (signal && signal.aborted) return reject(abortError());
  const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', stop); resolve(); }, ms);
  function stop() { clearTimeout(t); reject(abortError()); }
  if (signal) signal.addEventListener('abort', stop, { once: true });
});
const fmt = n => Number(n).toLocaleString('en');
const minutes = ms => { const m = Math.round(ms / 60000); return m < 1 ? 'less than a minute' : `${m} minute${m === 1 ? '' : 's'}`; };

// opt (for tests): base (the viewer's address), fetch, sleep(ms, signal), now(), random(), token() — the clock, the
// waits and the network can all be replaced, so nothing in a test really waits.
module.exports = (ctx, opt = {}) => {
  const DIR = path.join(ctx.DATA, 'evals', 'datasets');
  const BASE = String(opt.base || process.env.ROUNDHOUSE_DATASETS_URL || VIEWER).replace(/\/+$/, '');
  const get = opt.fetch || ((u, o) => fetch(u, o));
  const sleep = opt.sleep || pause; const now = opt.now || Date.now; const rand = opt.random || Math.random;
  // RoundHouse's own use of the Hugging Face sign-in is allowed by the Accounts model (lib/accounts.js ownToken),
  // the same way the library uses it to search and fetch models.
  const token = opt.token || (() => (ctx.accounts && ctx.accounts.ownToken ? ctx.accounts.ownToken('huggingface') : null));
  const signedIn = () => !!token();
  const auth = u => { const t = hfHost(u) ? token() : null; return t ? { authorization: `Bearer ${t}` } : {}; };
  const file = id => path.join(DIR, `${id}.json`), part = id => path.join(DIR, `${id}.part.jsonl`);
  const jobs = new Map();     // id -> the latest download, kept after it ends so the page can say how it ended
  const stores = new Map();   // id -> { rows: Map(row index -> row), total, at }

  // What is on disk: the folded file (an older one is a plain list from row 0) and the rows added since. A line cut
  // short by a crash is skipped.
  function load(id) {
    if (stores.has(id)) return stores.get(id);
    const st = { rows: new Map(), total: null, at: null };
    try { const j = JSON.parse(fs.readFileSync(file(id), 'utf8')); (j.rows || []).forEach((r, i) => st.rows.set(Array.isArray(j.idx) ? j.idx[i] : i, r)); st.total = j.total || null; st.at = j.at || null; } catch { /* none yet */ }
    try {
      for (const line of fs.readFileSync(part(id), 'utf8').split('\n')) {
        if (!line.trim()) continue; let x; try { x = JSON.parse(line); } catch { continue; }
        if (x.total) st.total = x.total; if (x.at) st.at = x.at; for (const [i, r] of x.rows || []) st.rows.set(i, r);
      }
    } catch { /* none */ }
    stores.set(id, st); return st;
  }
  function fold(id) {
    const st = load(id); if (!fs.existsSync(part(id))) return;
    const s = SETS[id]; const idx = [...st.rows.keys()].sort((a, b) => a - b);
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(`${file(id)}.tmp`, JSON.stringify({ v: 2, id, dataset: s.dataset, config: s.config, split: s.split, total: st.total, at: st.at, idx, rows: idx.map(i => st.rows.get(i)) }));
    fs.renameSync(`${file(id)}.tmp`, file(id)); fs.rmSync(part(id), { force: true });
  }
  const totalOf = id => load(id).total || SETS[id].size;
  const heldIn = (st, o, n) => { let c = 0; for (let i = o; i < o + n; i++) if (st.rows.has(i)) c++; return c; };
  const have = id => { const st = load(id); if (!st.rows.size) return null; const total = totalOf(id); return { rows: st.rows.size, total, complete: st.rows.size >= total, at: st.at }; };
  const paceNow = () => (signedIn() ? PACE.signedIn : PACE.anonymous);
  const seconds = (requests, every) => Math.round(requests * (every + RESPONSE_MS) / 1000);

  // the choices of size, with what is left of each and how long that takes at the polite pace
  function sizes(id) {
    const st = load(id); const total = totalOf(id); const every = paceNow();
    const one = plan => { const sl = slices(total, plan); const left = sl.filter(([o, n]) => heldIn(st, o, n) < n).length;
      return { plan, rows: sl.reduce((a, [, n]) => a + n, 0), missing: sl.reduce((a, [o, n]) => a + n - heldIn(st, o, n), 0), requests: sl.length, left, seconds: seconds(left, every) }; };
    return offersSample(total) ? [one('enough'), one('all')] : [one('all')];
  }

  const view = job => { if (!job) return null; const { ctl, promise, ...v } = job; return { ...v, waitSeconds: job.state === 'waiting' && job.waitUntil ? Math.max(0, Math.ceil((job.waitUntil - now()) / 1000)) : null }; };

  // Start (or carry on) a download. plan: 'enough' (a spread-out sample, where offered) or 'all'.
  function download(id, plan) {
    const s = SETS[id]; if (!s) throw new Error('Unknown test set.');
    const cur = jobs.get(id); if (cur && !cur.finished) return view(cur);
    const total = totalOf(id); plan = plan === 'all' || !offersSample(total) ? 'all' : 'enough';
    const job = { id, plan, state: 'running', finished: false, want: 0, got: 0, have: load(id).rows.size, total, startedAt: now(), endedAt: null, waitUntil: null, waitWhy: null,
      message: '', error: null, signedIn: signedIn(), eta: null, ctl: new AbortController() };
    jobs.set(id, job);
    job.promise = fetchRows(id, job).then(() => {
      job.state = 'done'; const st = load(id);
      job.message = plan === 'all' ? `Downloaded all ${fmt(st.rows.size)} questions.` : `Downloaded ${fmt(job.got)} questions spread over the set, enough for most runs.`;
    }, e => {
      const kept = load(id).rows.size;
      const keptText = kept ? `RoundHouse kept the ${fmt(kept)} questions it has: tests can use them now${e.final ? '' : ', and Continue fetches the rest'}.` : 'Nothing was downloaded yet.';
      if (job.ctl.signal.aborted) { job.state = 'cancelled'; job.message = `Download stopped. ${keptText}`; }
      else { job.state = 'failed'; job.error = [e.message, keptText, e.hint].filter(Boolean).join(' '); if (!e.known) console.error(`Downloading ${s.name}:`, e.message); }
    }).finally(() => {
      job.finished = true; job.endedAt = now(); job.waitUntil = null; job.eta = null; job.have = load(id).rows.size;
      try { fold(id); } catch (e) { console.error(`Saving ${s.name}:`, e.message); }
    });
    return view(job);
  }

  async function fetchRows(id, job) {
    const s = SETS[id]; const st = load(id); const signal = job.ctl.signal;
    const base = job.signedIn ? PACE.signedIn : PACE.anonymous;
    let every = base, last = -Infinity, tries = 0, waited = 0, streak = 0, took = RESPONSE_MS;
    const empty = new Set();   // offsets that came back with no rows (past the real end), not asked again
    const next = () => {
      const sl = slices(st.total || s.size, job.plan); const open = sl.filter(([o, n]) => heldIn(st, o, n) < n && !empty.has(o));
      job.total = st.total || s.size; job.want = sl.reduce((a, [, n]) => a + n, 0); job.got = sl.reduce((a, [o, n]) => a + heldIn(st, o, n), 0); job.have = st.rows.size;
      job.eta = Math.round(open.length * (every + took) / 1000);
      return open[0];
    };
    const known = (message, hint, final) => Object.assign(new Error(message), { known: true, hint, final });
    for (let sl = next(); sl; sl = next()) {
      const [o, n] = sl;
      const url = `${BASE}/rows?dataset=${encodeURIComponent(s.dataset)}&config=${encodeURIComponent(s.config)}&split=${encodeURIComponent(s.split)}&offset=${o}&length=${n}`;
      const gap = last + every - now(); if (gap > 0) await sleep(gap, signal);
      if (signal.aborted) throw abortError();
      last = now(); job.state = 'running'; job.waitUntil = null; job.waitWhy = null;
      let r = null, trouble = null;
      try { r = await get(url, { headers: { 'User-Agent': 'RoundHouse', ...auth(url) }, signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]) }); }
      catch (e) { if (signal.aborted) throw abortError(); trouble = e.name === 'TimeoutError' ? 'Hugging Face did not answer within a minute' : 'Hugging Face could not be reached'; }
      if (r && r.ok) {
        let j = null; try { j = await r.json(); } catch { if (signal.aborted) throw abortError(); }
        if (j && Array.isArray(j.rows)) {
          took = Math.round(took * 0.7 + Math.max(0, now() - last) * 0.3);
          if (+j.num_rows_total > 0) st.total = +j.num_rows_total;
          const got = j.rows.filter(x => x && Number.isInteger(x.row_idx) && x.row && typeof x.row === 'object').map(x => [x.row_idx, x.row]);
          if (!got.length) empty.add(o);
          for (const [i, row] of got) st.rows.set(i, row); st.at = now();
          fs.mkdirSync(DIR, { recursive: true }); fs.appendFileSync(part(id), `${JSON.stringify({ total: st.total, at: st.at, rows: got })}\n`);
          tries = 0; waited = 0; job.message = '';
          // speed back up slowly after being told to slow down, never past the starting pace
          if (++streak >= 20) { every = Math.max(base, Math.round(every * 0.8)); streak = 0; }
          continue;
        }
        trouble = 'Hugging Face sent an answer RoundHouse could not read';
      }
      if (r && !r.ok && r.status !== 429 && r.status < 500) {
        if (r.status === 401 || r.status === 403) throw known(`Hugging Face would not give ${s.name} without a sign-in (it answered ${r.status}).`, signedIn() ? 'Check the Hugging Face sign-in on the Accounts page, then press Continue.' : 'Sign in to Hugging Face on the Accounts page, then press Continue.');
        if (r.status === 404) throw known(`Hugging Face no longer has ${s.name} at ${s.dataset} (it answered 404).`, 'RoundHouse may need an update for this test set.', true);
        throw known(`Hugging Face refused the request for ${s.name} (it answered ${r.status}).`, 'Press Continue to try again later.');
      }
      // 429, a server error, no answer or an unreadable one: wait and ask again
      streak = 0; const slow = !!r && r.status === 429;
      if (slow) every = Math.min(PACE.slowest, every * 2);
      const told = r ? retryAfter(r.headers, now()) : null;
      const wait = told != null ? told + Math.round(rand() * 1000) : Math.round(Math.min(BACKOFF.most, BACKOFF.first * 2 ** tries) * (0.5 + rand() / 2));
      tries++;
      if (waited + wait > PATIENCE) {
        const later = !signedIn() && slow ? 'Signing in to Hugging Face on the Accounts page may raise the limit. ' : '';
        if (told != null && told > PATIENCE / 3) throw known(`Hugging Face asked RoundHouse to wait ${minutes(told)} before asking again.`, `${later}Press Continue after that.`);
        throw known(slow ? `Hugging Face kept asking RoundHouse to slow down, so it stopped after waiting ${minutes(waited)}.` : `${trouble || `Hugging Face kept answering with an error (${r.status})`}, so RoundHouse stopped after trying for ${minutes(waited)}.`, `${later}Press Continue in a few minutes.`);
      }
      job.state = 'waiting'; job.waitWhy = slow ? 'slow' : 'trouble'; job.waitUntil = now() + wait;
      job.message = slow ? 'Hugging Face asked RoundHouse to slow down.' : `${trouble || `Hugging Face answered with an error (${r.status})`}.`;
      await sleep(wait, signal); waited += wait;
    }
  }

  // Stop a download; gives its final state once it has ended (promptly: every wait and request listens for the stop).
  async function cancel(id) {
    const job = jobs.get(id); if (!job || job.finished) return view(job);
    job.ctl.abort(); await Promise.race([job.promise, new Promise(r => setTimeout(r, 5000).unref())]).catch(() => {});
    return view(job);
  }

  // n items from the rows held, picked by the seed so every model in a run gets the same ones
  function items(id, n, rnd) {
    const s = SETS[id]; if (!s) return null; const st = load(id); if (!st.rows.size) return null;
    const idx = [...st.rows.keys()].sort((a, b) => a - b); const order = rnd.shuffle(idx.map((_, i) => i)); const out = [];
    for (const k of order) { if (out.length >= n) break; const i = idx[k]; let it = null; try { it = s.item(st.rows.get(i), rnd); } catch { it = null; } if (it && it.check) out.push({ id: `${id}-${i}`, ...it }); }
    return out;
  }

  const list = () => Object.entries(SETS).map(([id, s]) => ({ id, name: s.name, dataset: s.dataset, license: s.license, size: s.size, what: s.what, have: have(id), job: view(jobs.get(id)), sizes: sizes(id) }));
  async function remove(id) {
    await cancel(id); jobs.delete(id); stores.delete(id);
    for (const f of [file(id), `${file(id)}.tmp`, part(id)]) { try { fs.rmSync(f, { force: true }); } catch { /* gone */ } }
  }
  // on quit: stop every download; the rows fetched so far are already on disk
  async function quit() { await Promise.all([...jobs.keys()].map(cancel)); }

  return { SETS, list, download, cancel, items, remove, have, sizes, quit, signedIn, job: id => view(jobs.get(id)), wait: id => (jobs.get(id) || {}).promise };
};
module.exports.SETS = SETS;
module.exports.ifeval = ifeval;
module.exports.IFEVAL_RULES = IFEVAL_RULES;
module.exports.MC_TAIL = MC_TAIL;
Object.assign(module.exports, { VIEWER, PAGE, SAMPLE, PACE, PATIENCE, BACKOFF, offersSample, slices, retryAfter, hfHost });
