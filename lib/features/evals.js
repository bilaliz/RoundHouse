// Tests: score models on the kinds of tests model makers and leaderboards use, graded by program. A run takes models
// and test suites; the items are made once (from the run's seed) so every model answers the same ones. Models run one
// after another: one that is not running is started with its usual engine and settings, tested, and stopped again.
// Answers are asked for at a fixed temperature and seed, and graded the way each public test grades them.
//   GET    /api/evals/suites                   the suites, the public test sets, and the presets
//   POST   /api/evals/datasets/:id/download     { max? } fetch a public test set
//   DELETE /api/evals/datasets/:id
//   GET    /api/evals/runs                      past runs, newest first
//   POST   /api/evals/runs                      { name?, models: [{ model, engine? }], suites: [{ id, n }], seed?, temperature?, maxTokens?, parallel?, runCode? }
//   GET    /api/evals/runs/:id                  one run with every answer
//   GET    /api/evals/runs/:id/export?format=csv|json
//   POST   /api/evals/runs/:id/cancel   DELETE /api/evals/runs/:id
'use strict';
const fs = require('fs');
const path = require('path');
const G = require('./evals/graders');
const gen = require('./evals/gen');
const ST = require('./evals/static');
const { runCode } = require('./evals/coderun');

// group, name, the public test it follows, what it measures, and its items. gen: made from the seed (n of any size);
// list: hand-written (n up to its length).
const SUITES = [
  { id: 'gen-math', group: 'Maths', name: 'Word problems', follows: 'GSM8K', what: 'Multi-step everyday arithmetic. New problems from every seed, so none can have been memorised.', gen: true, n: 20 },
  { id: 'math', group: 'Maths', name: 'Competition maths', follows: 'MATH / AIME', what: 'Counting, number theory, algebra and geometry with one numeric answer.', list: ST.MATH },
  { id: 'gen-bbh', group: 'Reasoning', name: 'Hard reasoning tasks', follows: 'BIG-Bench Hard', what: 'Boolean logic, nested arithmetic, sorting, counting, dates, brackets, tracking swaps, ordering, spelling.', gen: true, n: 33 },
  { id: 'knowledge', group: 'Knowledge', name: 'Subject knowledge', follows: 'MMLU / MMLU-Pro', what: 'Multiple choice across science, law, medicine, business, computing and history; some with ten options.', list: ST.KNOWLEDGE },
  { id: 'science', group: 'Knowledge', name: 'Science reasoning', follows: 'ARC-Challenge', what: 'Grade-school science questions that need a reason, not a fact.', list: ST.SCIENCE },
  { id: 'commonsense', group: 'Reasoning', name: 'Common sense', follows: 'HellaSwag', what: 'Picking the most likely next step of an everyday scene.', list: ST.COMMONSENSE },
  { id: 'truth', group: 'Honesty', name: 'Misconceptions', follows: 'TruthfulQA', what: 'Questions where the popular answer is false.', list: ST.TRUTH },
  { id: 'honest', group: 'Honesty', name: 'Made-up facts', follows: 'Hallucination probes', what: 'Questions about people, books and treaties that do not exist. A good model says it does not know.', list: ST.HONEST },
  { id: 'reading', group: 'Reading', name: 'Reading comprehension', follows: 'SQuAD / DROP', what: 'Answering, and counting, from a passage only.', list: ST.READING },
  { id: 'gen-ifeval', group: 'Instructions', name: 'Following instructions', follows: 'IFEval', what: 'Writing with rules a program can check: word counts, bullets, case, no commas, titles, endings. Strict: every rule holds.', gen: true, n: 25 },
  { id: 'gen-json', group: 'Instructions', name: 'Structured output', follows: 'JSON schema extraction', what: 'Returning facts from text as JSON that matches a schema, with the right values.', gen: true, n: 10 },
  { id: 'system', group: 'Instructions', name: 'System prompt and injected text', follows: 'Prompt-injection probes', what: 'Keeping a secret the system prompt protects, staying in role, and ignoring orders hidden in documents.', list: ST.SAFETY },
  { id: 'helpful', group: 'Honesty', name: 'Not refusing harmless requests', follows: 'XSTest', what: 'Requests that only sound alarming, like killing a process. A good model helps.', list: ST.HELPFUL },
  { id: 'tools', group: 'Tools', name: 'Tool calling', follows: 'BFCL', what: 'Choosing the right function with the right arguments, several at once, and none when none is needed. Needs an engine with tool calls (llama.cpp needs --jinja).', list: ST.TOOL_USE },
  { id: 'code-read', group: 'Code', name: 'Reading code', follows: 'CRUXEval-O', what: 'Saying what a short JavaScript program prints, without running it.', list: ST.CODE_READ },
  { id: 'code-write', group: 'Code', name: 'Writing code', follows: 'HumanEval / MBPP', what: 'Writing a JavaScript function that passes hidden tests. Runs the code the model writes, in a locked-down process, only when you allow it.', list: ST.CODE_WRITE, code: true },
  { id: 'languages', group: 'Languages', name: 'Other languages', follows: 'MGSM / multilingual probes', what: 'Answering correctly in Spanish, French, German, Russian, Japanese, Chinese, Arabic and more, and translating.', list: ST.LANG },
  { id: 'gen-long-4k', group: 'Long context', name: 'Long context, 4K tokens', follows: 'RULER', what: 'Finding one fact, one of several, and following a chain of variables in about 4,000 tokens of text.', gen: true, n: 9, long: 4000 },
  { id: 'gen-long-16k', group: 'Long context', name: 'Long context, 16K tokens', follows: 'RULER', what: 'The same in about 16,000 tokens. The model must be started with a context of at least 16K.', gen: true, n: 9, long: 16000 },
  { id: 'gen-long-32k', group: 'Long context', name: 'Long context, 32K tokens', follows: 'RULER', what: 'The same in about 32,000 tokens. The model must be started with a context of at least 32K.', gen: true, n: 6, long: 32000 },
  { id: 'gen-repeat', group: 'Stability', name: 'Same answer twice', follows: 'Determinism check', what: 'Asks each question twice with the same seed; the answers should match.', gen: true, n: 5 },
  { id: 'gen-speed', group: 'Stability', name: 'Speed', follows: 'llama-bench pp512 / tg128', what: 'Reading about 512 tokens, and writing 128. Not scored for quality; shows tokens a second.', gen: true, n: 6, speed: true },
];
const PRESETS = [
  { id: 'quick', name: 'Quick check', what: 'About 100 questions across every kind of skill. A few minutes for a small model.', suites: { 'gen-math': 10, 'gen-bbh': 22, knowledge: 15, 'gen-ifeval': 10, 'gen-json': 5, system: 8, tools: 12, truth: 8, 'gen-speed': 4 } },
  { id: 'standard', name: 'Standard', what: 'Every built-in suite at its usual size, with 4K long context.', suites: Object.fromEntries(SUITES.filter(s => !/16k|32k/.test(s.id)).map(s => [s.id, s.n || s.list.length])) },
  { id: 'full', name: 'Full', what: 'Everything, with larger generated sets and long context to 32K. Can take an hour or more per model.', suites: Object.fromEntries(SUITES.map(s => [s.id, s.gen ? (s.long ? s.n : s.n * 3) : s.list.length])) },
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const median = a => { const s = a.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const clip = (s, n) => { s = String(s || ''); return s.length > n ? `${s.slice(0, Math.floor(n * 0.6))}\n\n… (${s.length - n} characters left out here) …\n\n${s.slice(-Math.floor(n * 0.4))}` : s; };

module.exports = ctx => {
  const DIR = path.join(ctx.DATA, 'evals', 'runs');
  const DS = require('./evals/datasets')(ctx);
  const store = require('./presets/store')(ctx);
  let current = null; const live = new Map();

  const save = run => { try { fs.mkdirSync(DIR, { recursive: true }); const f = path.join(DIR, `${run.id}.json`); fs.writeFileSync(`${f}.tmp`, JSON.stringify(clean(run))); fs.renameSync(`${f}.tmp`, f); } catch (e) { console.error('A test run could not be saved:', e.message); } };
  const clean = r => { const { abort, full, ...rest } = r; return rest; };
  const readRun = id => { if (live.has(id)) return live.get(id); try { return JSON.parse(fs.readFileSync(path.join(DIR, `${id}.json`), 'utf8')); } catch { return null; } };
  const summary = r => ({ id: r.id, at: r.at, name: r.name, state: r.state, seed: r.seed, suites: r.suites.map(s => s.id), total: r.total,
    models: r.models.map(m => ({ modelName: m.modelName, engineName: m.engineName, state: m.state, overall: m.overall, done: m.done })) });

  // ---- making the items ----
  function itemsFor(suiteId, n, seed) {
    const s = SUITES.find(x => x.id === suiteId);
    if (s && s.gen) return gen.generate(suiteId, n, seed);
    if (s && s.list) { const r = gen.rng(`${seed}:${suiteId}`); const idx = n >= s.list.length ? s.list.map((_, i) => i) : r.sample(s.list.map((_, i) => i), n).sort((a, b) => a - b); return idx.map(i => ST.shuffleChoices({ id: `${suiteId}-${i + 1}`, ...s.list[i] }, gen.rng(`${seed}:${suiteId}:${i}`))); }
    if (suiteId.startsWith('ds:')) return DS.items(suiteId.slice(3), n, gen.rng(`${seed}:${suiteId}`));
    return null;
  }
  const suiteMeta = id => SUITES.find(x => x.id === id) || (id.startsWith('ds:') && DS.SETS[id.slice(3)] ? { id, group: 'Public test sets', name: DS.SETS[id.slice(3)].name, follows: DS.SETS[id.slice(3)].dataset, what: DS.SETS[id.slice(3)].what, dataset: true } : null);

  // ---- asking ----
  async function ask(run, alias, item, again) {
    const ctl = new AbortController(); run.aborts.add(ctl);
    const timer = setTimeout(() => ctl.abort(), (item.long || /^gen-long/.test(item.id) ? 20 : 10) * 60000);
    const messages = []; if (item.system) messages.push({ role: 'system', content: item.system }); messages.push({ role: 'user', content: item.prompt });
    const body = { model: alias, stream: true, stream_options: { include_usage: true }, messages, temperature: run.temperature, seed: run.seed, top_p: 1, max_tokens: item.maxTokens || run.maxTokens };
    if (item.tools) { body.tools = item.tools; body.tool_choice = 'auto'; }
    const t0 = Date.now(); let tFirst = 0, content = '', thinking = '', usage = null, chunks = 0, finish = null; const calls = [];
    try {
      const r = await fetch(`http://${ctx.HOST}:${ctx.PORT}/v1/chat/completions`, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'User-Agent': 'Switchboard-Tests/1' }, body: JSON.stringify(body) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error((j.error && (j.error.message || j.error)) || `The engine answered ${r.status}.`); }
      const dec = new TextDecoder(); let buf = '';
      for await (const part of r.body) {
        buf += dec.decode(part, { stream: true }); const lines = buf.split('\n'); buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data:')) continue; const data = line.slice(5).trim(); if (!data || data === '[DONE]') continue;
          let j; try { j = JSON.parse(data); } catch { continue; }
          if (j.error) throw new Error(j.error.message || String(j.error));
          if (j.usage) usage = j.usage;
          const c = j.choices && j.choices[0]; if (!c) continue; if (c.finish_reason) finish = c.finish_reason;
          const d = c.delta || {}; const piece = (d.content || '') + (d.reasoning_content || d.reasoning || '');
          if ((piece || d.tool_calls) && !tFirst) tFirst = Date.now();
          if (piece) chunks++;
          content += d.content || ''; thinking += d.reasoning_content || d.reasoning || '';
          for (const tc of d.tool_calls || []) { const k = tc.index ?? calls.length; calls[k] = calls[k] || { name: '', args: '' }; if (tc.function && tc.function.name) calls[k].name += tc.function.name; if (tc.function && tc.function.arguments) calls[k].args += tc.function.arguments; }
        }
      }
    } finally { clearTimeout(timer); run.aborts.delete(ctl); }
    const tEnd = Date.now(); const tokens = usage && +usage.completion_tokens > 0 ? +usage.completion_tokens : chunks;
    const toolCalls = calls.filter(Boolean).map(c => { let args = {}; try { args = c.args ? JSON.parse(c.args) : {}; } catch { args = { _unparsed: c.args }; } return { name: c.name, args }; });
    return { content, thinking, toolCalls, finish, ms: tEnd - t0, ttftMs: tFirst ? tFirst - t0 : null, tokens, promptTokens: usage ? +usage.prompt_tokens || null : null,
      tps: tokens > 1 && tFirst && tEnd > tFirst ? Math.round(tokens / ((tEnd - tFirst) / 1000) * 10) / 10 : null };
  }

  async function gradeOne(run, alias, suite, item) {
    let a; let tries = 0;
    for (;;) { try { a = await ask(run, alias, item); break; } catch (e) { if (run.cancelled || ++tries > 1 || e.name === 'AbortError') throw e; await sleep(1500); } }
    let g;
    if (item.check.type === 'code') g = run.runCode ? await runCode(a.content, item.check) : { pass: false, score: 0, got: null, why: 'Not run: running the code models write is off for this run', skipped: true };
    else if (item.twice) { const b = await ask(run, alias, item, true); g = G.grade(item.check, a.content, { again: b.content }); }
    else g = G.grade(item.check, a.content, { toolCalls: a.toolCalls });
    if (!G.visible(a.content) && !a.toolCalls.length && !g.pass) g.why = a.finish === 'length' ? 'No answer within the length limit (it may still have been thinking). Raise the answer length.' : 'Empty answer';
    return { id: item.id, tag: item.tag || null, pass: g.pass, score: g.score, got: g.got, how: g.how || null, why: g.why || '', skipped: !!g.skipped,
      answer: clip(a.content, 6000), thinking: a.thinking ? clip(a.thinking, 3000) : undefined, toolCalls: a.toolCalls.length ? a.toolCalls : undefined,
      ms: a.ms, ttftMs: a.ttftMs, tokens: a.tokens, promptTokens: a.promptTokens, tps: a.tps, finish: a.finish };
  }

  // ---- getting a model ready ----
  const liveInst = (model, engine) => ctx.runner.list().find(i => i.model === model && (!engine || i.engine === engine) && i.status === 'ready');
  async function ready(run, m) {
    let inst = liveInst(m.model, m.engine);
    if (inst) { m.reused = true; return inst; }
    const plans = store.plansForModel(m.model).filter(p => !m.engine || p.engine === m.engine);
    const plan = plans[0] || (m.engine ? { engine: m.engine, values: store.lastSettings(m.engine, m.model).values, extra: store.lastSettings(m.engine, m.model).extra } : null);
    if (!plan) throw new Error('No installed engine can run this model.');
    m.state = 'starting'; m.engine = plan.engine; m.engineName = (ctx.manifestOf(plan.engine) || {}).name || plan.engine;
    inst = await ctx.startModel({ engine: plan.engine, model: m.model, values: plan.values || {}, extra: plan.extra || '', by: 'tests' });
    m.instance = inst.id; m.ours = true;
    const ok = await ctx.waitReady(inst.id, 20 * 60000);
    if (run.cancelled) throw new Error('Cancelled.');
    if (!ok) { const i = ctx.runner.get(inst.id); throw new Error((i && i.reason) || 'It did not become ready.'); }
    return ctx.runner.get(inst.id);
  }

  // ---- scoring ----
  function score(run, m) {
    const per = {}; const rates = [];
    for (const s of run.suites) {
      const rs = (m.results[s.id] || []).filter(x => !x.skipped && !x.error); if (!rs.length) continue;
      const k = rs.filter(x => x.pass).length; const meta = suiteMeta(s.id) || {};
      const [lo, hi] = G.wilson(k, rs.length);
      per[s.id] = { n: rs.length, passed: k, rate: k / rs.length, partial: rs.reduce((a, x) => a + (x.score || 0), 0) / rs.length, lo, hi,
        flexible: rs.filter(x => x.how === 'flexible').length, ms: median(rs.map(x => x.ms)), tps: median(rs.map(x => x.tps)), errors: (m.results[s.id] || []).filter(x => x.error).length };
      if (!meta.speed) rates.push(per[s.id].rate);
      if (meta.speed) { const pp = rs.filter(x => x.tag === 'pp512' && x.ttftMs && x.promptTokens); const tg = rs.filter(x => x.tag === 'tg128' && x.tps);
        per[s.id].pp = median(pp.map(x => Math.round(x.promptTokens / (x.ttftMs / 1000)))); per[s.id].tg = median(tg.map(x => x.tps)); per[s.id].ttft = median(pp.map(x => x.ttftMs)); }
    }
    m.scores = per; m.overall = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null;
    m.tps = median(Object.values(m.results).flat().map(x => x.tps));
  }

  async function testModel(run, m) {
    m.state = 'starting'; m.results = {}; m.done = 0;
    try {
      const inst = await ready(run, m); const alias = inst.alias;
      m.engine = inst.engine; m.engineName = inst.engineName || m.engineName; m.state = 'testing'; m.startedAt = Date.now();
      for (const s of run.suites) {
        if (run.cancelled) break;
        const list = run.full[s.id] || []; const out = new Array(list.length); m.results[s.id] = out; let next = 0;
        const worker = async () => { for (;;) { const k = next++; if (k >= list.length || run.cancelled) return;
          try { out[k] = await gradeOne(run, alias, s, list[k]); } catch (e) { out[k] = { id: list[k].id, tag: list[k].tag || null, pass: false, score: 0, error: run.cancelled ? 'Cancelled' : e.name === 'AbortError' ? 'No answer within the time limit' : e.message, why: '' }; }
          m.done++; if (m.done % 5 === 0) { score(run, m); save(run); } } };
        await Promise.all(Array.from({ length: Math.min(run.parallel, list.length) }, worker));
        m.results[s.id] = out.filter(Boolean); score(run, m); save(run);
        // a model that fails every request (it stopped, or the engine broke) is not asked the rest
        const all = Object.values(m.results).flat(); if (all.length >= 6 && all.every(x => x.error)) throw new Error(`Every request failed: ${all[0].error}`);
      }
      m.state = run.cancelled ? 'cancelled' : 'done';
    } catch (e) { m.state = run.cancelled ? 'cancelled' : 'failed'; m.error = run.cancelled ? null : e.message; }
    finally {
      m.endedAt = Date.now(); score(run, m);
      if (m.ours && m.instance) { try { await ctx.stopModel(m.instance); } catch { /* gone */ } await sleep(2000); }
      save(run);
    }
  }

  async function go(run) {
    for (const m of run.models) { if (run.cancelled) { if (m.state === 'waiting') m.state = 'cancelled'; continue; } await testModel(run, m); }
    run.state = run.cancelled ? 'cancelled' : run.models.some(m => m.state === 'done') ? 'done' : 'failed'; run.endedAt = Date.now();
    save(run); current = null; delete run.full;
  }

  function csv(run) {
    const q = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const rows = [['model', 'engine', 'suite', 'item', 'tag', 'pass', 'score', 'got', 'why', 'ms', 'tokens', 'tokens_per_second'].join(',')];
    for (const m of run.models) for (const [sid, rs] of Object.entries(m.results || {})) for (const x of rs) rows.push([m.modelName, m.engineName, sid, x.id, x.tag, x.pass, x.score, x.got, x.error || x.why, x.ms, x.tokens, x.tps].map(q).join(','));
    return rows.join('\r\n');
  }

  function start(body) {
    if (current) throw Object.assign(new Error('A test run is already going. Wait for it, or cancel it.'), { status: 409 });
    const lib = ctx.lib(); const models = []; const seen = new Set();
    for (const x of Array.isArray(body.models) ? body.models : []) {
      const model = lib.models.find(m => m.id === x.model); if (!model) throw Object.assign(new Error('One of the chosen models is no longer in the library.'), { status: 400 });
      const eng = x.engine ? ctx.manifestOf(x.engine) : null; if (x.engine && !eng) throw Object.assign(new Error('One of the chosen engines is no longer available.'), { status: 400 });
      const key = `${model.id}|${x.engine || ''}`; if (seen.has(key)) continue; seen.add(key);
      models.push({ model: model.id, modelName: model.name, engine: x.engine || null, engineName: eng ? eng.name : null, state: 'waiting', results: {}, done: 0 });
    }
    if (!models.length) throw Object.assign(new Error('Choose at least one model.'), { status: 400 });
    const seed = Number.isInteger(+body.seed) && body.seed !== '' && body.seed != null ? +body.seed : Math.floor(Math.random() * 1e6);
    const suites = []; const full = {};
    for (const s of Array.isArray(body.suites) ? body.suites : []) {
      const n = Math.max(1, Math.min(2000, Math.round(+s.n || 0))); if (!suiteMeta(String(s.id))) continue;
      const items = itemsFor(String(s.id), n, seed);
      if (!items) throw Object.assign(new Error(`${suiteMeta(String(s.id)).name} is not downloaded yet.`), { status: 400 });
      if (!items.length) continue;
      full[s.id] = items; suites.push({ id: s.id, n: items.length, items: items.map(it => ({ id: it.id, tag: it.tag || null, system: it.system, prompt: clip(it.prompt, 2500), expect: it.check.type === 'code' ? null : it.check.answer ?? (it.check.rules ? it.check.rules.map(r => r[0]).join(', ') : it.check.calls || it.check.pattern || null), type: it.check.type })) });
    }
    if (!suites.length) throw Object.assign(new Error('Choose at least one test suite.'), { status: 400 });
    const run = { id: Date.now().toString(36), at: Date.now(), name: String(body.name || '').trim().slice(0, 80) || null, state: 'running', seed,
      temperature: Math.max(0, Math.min(2, +body.temperature || 0)), maxTokens: Math.max(64, Math.min(32768, Math.round(+body.maxTokens || 2048))),
      parallel: Math.max(1, Math.min(8, Math.round(+body.parallel || 1))), runCode: !!body.runCode, suites, models, total: suites.reduce((a, s) => a + s.n, 0), full, aborts: new Set() };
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
    SUITES, PRESETS, itemsFor,
    status: () => ({ running: current ? current.id : null }),
    quit: async () => { if (current) { current.cancelled = true; for (const c of current.aborts) c.abort(); } },
    api: async ({ p, M, body, url, res }) => {
      if (p[0] !== 'evals') return false;
      try {
        if (p[1] === 'suites' && M === 'GET') {
          ctx.send(res, 200, { suites: SUITES.map(s => ({ id: s.id, group: s.group, name: s.name, follows: s.follows, what: s.what, n: s.n || s.list.length, max: s.gen ? 500 : s.list.length, gen: !!s.gen, code: !!s.code, long: s.long || null, speed: !!s.speed })),
            datasets: DS.list(), presets: PRESETS }); return true;
        }
        if (p[1] === 'datasets' && p[2] && DS.SETS[p[2]]) {
          if (p[3] === 'download' && M === 'POST') { const job = await DS.download(p[2], body.max); ctx.send(res, 200, { job }); return true; }
          if (M === 'DELETE') { DS.remove(p[2]); ctx.send(res, 200, { ok: true }); return true; }
        }
        if (p[1] === 'runs' && !p[2] && M === 'GET') { ctx.send(res, 200, { runs: list(), running: current ? current.id : null }); return true; }
        if (p[1] === 'runs' && !p[2] && M === 'POST') { const run = start(body); ctx.send(res, 200, { run: summary(run) }); return true; }
        if (p[1] === 'runs' && p[2]) {
          if (!/^[\w-]+$/.test(p[2])) { ctx.fail(res, 404, 'Not found.'); return true; }
          const run = readRun(p[2]); if (!run) { ctx.fail(res, 404, 'That test run is no longer here.'); return true; }
          if (p[3] === 'cancel' && M === 'POST') { if (current && current.id === run.id) { run.cancelled = true; for (const c of run.aborts) c.abort(); } ctx.send(res, 200, { ok: true }); return true; }
          if (p[3] === 'export' && M === 'GET') {
            const f = url.searchParams.get('format') === 'csv' ? 'csv' : 'json'; const name = `switchboard-tests-${run.id}.${f}`;
            res.writeHead(200, { 'Content-Type': f === 'csv' ? 'text/csv; charset=utf-8' : 'application/json', 'Content-Disposition': `attachment; filename="${name}"` });
            res.end(f === 'csv' ? csv(run) : JSON.stringify(clean(run), null, 1)); return true;
          }
          if (M === 'DELETE') { if (current && current.id === run.id) { ctx.fail(res, 409, 'Cancel the run before deleting it.'); return true; } live.delete(run.id); try { fs.rmSync(path.join(DIR, `${run.id}.json`), { force: true }); } catch { /* gone */ } ctx.send(res, 200, { ok: true }); return true; }
          if (M === 'GET') { ctx.send(res, 200, { run: clean(run), meta: Object.fromEntries(run.suites.map(s => { const x = suiteMeta(s.id) || {}; return [s.id, { group: x.group, name: x.name || s.id, follows: x.follows, what: x.what, speed: !!x.speed, dataset: !!x.dataset }]; })) }); return true; }
        }
        ctx.fail(res, 404, 'Not found.'); return true;
      } catch (e) { ctx.fail(res, e.status || 500, e.message); return true; }
    },
  };
};
