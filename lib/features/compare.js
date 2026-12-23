// Engine comparison: the same prompt on one model (or the same model in different formats) with several engines, one at a
// time. A model that is not running is started, measured, and stopped again before the next one starts, so two never
// share the GPU. Runs on the server, so the window can be closed; progress is read from /api/compare/runs/:id.
'use strict';
const fs = require('fs');
const path = require('path');
const ROOM = require('../answerroom');
const { noted } = require('../hardware');
const { elsewhere } = require('../ranwith');
const gen = require('./evals/gen');

const PROMPTS = [
  { id: 'story', label: 'Long answer', text: 'Write a complete short story of about 2,000 words about a lighthouse keeper who finds a message in a bottle. Give it a beginning, a middle and an end, at least two characters who speak, and a last line that answers the first.' },
  { id: 'code', label: 'Code', text: 'Write a complete Python module for a small library that lends books. It keeps books, members and loans in SQLite, with functions to add a book, add a member, lend, return, list overdue loans and work out a fine. Give every function type hints and a docstring, handle the errors a user can cause, and add unit tests for each function. Then explain in a few paragraphs how it is built and what you would change for a library a hundred times larger.' },
  { id: 'reason', label: 'Reasoning', text: 'Five friends (Ana, Ben, Cleo, Dev and Eva) sit in a row of five seats, numbered 1 to 5 from left to right. Each has a different drink: tea, coffee, water, juice or milk. Ana sits in seat 2. The one who drinks milk sits in seat 5. Ben sits directly to the left of Cleo. Dev drinks coffee and sits in seat 1. Cleo does not drink milk. The one who drinks tea sits directly to the right of Dev. Ben drinks juice. Who sits where, and who drinks what? Work it out step by step, check your answer against every clue, and end with a table.' },
  // new for every comparison, so no engine answers from what it kept of the last one; the same for every engine in it
  { id: 'document', label: 'Long document', text: 'Reads a document of about 10,000 tokens, made new for each comparison, then writes a summary of it.',
    make: id => `${gen.haystack(gen.rng(`compare:${id}`), 10000).join(' ')}\n\nThe text above is a set of notes in no order. Sort what they say into themes, give each theme a heading and a paragraph, and end with a summary of about 300 words.` },
  { id: 'short', label: 'Short answer', text: 'In two or three sentences, why is the sky blue?' },
];
// Asked first and not measured: it wakes the engine up. It is not the prompt itself, which the engine would then have read
// already, making the time to its first word look better than it is.
const WARM = { text: 'Say hello in one sentence.', tokens: 32 };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const usedMb = gs => gs.reduce((a, g) => a + (g.usedMb || 0), 0);

module.exports = ctx => {
  const DIR = path.join(ctx.DATA, 'compare');
  let current = null;                    // the run in progress, or null
  const live = new Map();                // id -> run, the one in progress and the ones finished since RoundHouse started

  const save = run => {
    try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, `${run.id}.json.tmp`), JSON.stringify(run, null, 1)); fs.renameSync(path.join(DIR, `${run.id}.json.tmp`), path.join(DIR, `${run.id}.json`)); }
    catch (e) { console.error('A comparison could not be saved:', e.message); }
  };
  const readRun = id => { if (live.has(id)) return live.get(id); try { return JSON.parse(fs.readFileSync(path.join(DIR, `${id}.json`), 'utf8')); } catch { return null; } };
  const summary = r => ({ id: r.id, at: r.at, state: r.state, prompt: r.prompt.label, models: [...new Set(r.pairs.map(p => p.modelName))], engines: r.pairs.map(p => p.engineName),
    fastest: r.fastest != null ? `${r.pairs[r.fastest].engineName}` : null, fastestTps: r.fastest != null ? r.pairs[r.fastest].timed.tps : null });
  const list = () => {
    let files = []; try { files = fs.readdirSync(DIR).filter(f => /^[\w-]+\.json$/.test(f)); } catch { /* none yet */ }
    const runs = files.map(f => readRun(f.slice(0, -5))).filter(Boolean);
    if (current && !runs.some(r => r.id === current.id)) runs.push(current);
    return runs.sort((a, b) => b.at - a.at).map(summary);
  };

  // GPU memory in use, read fresh (the core keeps a reading for two seconds)
  const gpuNow = async () => { await sleep(2100); return usedMb(await ctx.gpus()); };

  // One streamed request through the shared address. Gives the timings, the answer, the engine's token count, the length
  // it was allowed and how it ended: 'stop', 'length', 'loop' or 'time' (lib/answerroom.js).
  async function ask(run, inst, model, prompt, maxTokens) {
    const ctl = new AbortController(); run.abort = () => ctl.abort();
    const guard = ROOM.watch(ctl, { quietMs: 10 * 60000 }); const messages = [{ role: 'user', content: prompt }];
    let limit = maxTokens || ROOM.roomFor(inst, model, messages);
    let t0 = Date.now(), tFirst = 0, usage = null, timings = null, content = '', thinking = '', chunks = 0, finish = null;
    try {
      const send = () => fetch(`http://${ctx.HOST}:${ctx.PORT}/v1/chat/completions`, { method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'RoundHouse-Compare/1', 'X-RoundHouse-Defaults': 'off' },   // a model's answer settings (How it answers) never change a comparison
        body: JSON.stringify({ model: inst.alias, stream: true, stream_options: { include_usage: true }, max_tokens: limit, temperature: 0, messages }) });
      let r;
      for (;;) {
        t0 = Date.now(); r = await send(); if (r.ok) break;
        const j = await r.json().catch(() => ({})); const said = (j.error && (j.error.message || j.error)) || `The engine answered ${r.status}.`;
        const less = maxTokens ? null : ROOM.shorter(limit, r.status, said); if (!less) throw new Error(said); limit = less;
      }
      const dec = new TextDecoder(); let buf = '';
      for await (const part of r.body) {
        guard.beat(); buf += dec.decode(part, { stream: true }); const lines = buf.split('\n'); buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data:')) continue; const data = line.slice(5).trim(); if (!data || data === '[DONE]') continue;
          let j; try { j = JSON.parse(data); } catch { continue; }
          if (j.error) throw new Error(j.error.message || String(j.error));
          if (j.usage) usage = j.usage; if (j.timings) timings = j.timings;
          const c = j.choices && j.choices[0]; if (c && c.finish_reason) finish = c.finish_reason;
          const d = c && c.delta; if (!d) continue;
          const piece = (d.content || '') + (d.reasoning_content || d.reasoning || '');
          if (piece && !tFirst) tFirst = Date.now();
          if (piece) { chunks++; guard.wrote(piece); }
          content += d.content || ''; thinking += d.reasoning_content || d.reasoning || '';
        }
      }
    } catch (e) { if (!guard.kept() || !tFirst) throw e; finish = guard.why; }
    finally { guard.done(); run.abort = null; }
    const tEnd = Date.now();
    const tokens = usage && +usage.completion_tokens > 0 ? +usage.completion_tokens : chunks;
    const genMs = tFirst ? tEnd - tFirst : 0;
    return { ttftMs: tFirst ? tFirst - t0 : null, totalMs: tEnd - t0, tokens, counted: !(usage && +usage.completion_tokens > 0), promptTokens: usage ? +usage.prompt_tokens || null : null,
      tps: tokens > 1 && genMs > 0 ? Math.round(tokens / (genMs / 1000) * 10) / 10 : null, engineTps: timings && timings.predicted_per_second ? Math.round(timings.predicted_per_second * 10) / 10 : null,
      limit, finish, content, thinking };
  }

  async function waitFor(run, id, ms) {
    const t0 = Date.now();
    for (;;) {
      if (run.cancelled) return 'cancelled';
      const i = ctx.runner.get(id);
      if (!i || i.status === 'failed' || i.status === 'stopped') return 'failed';
      if (i.status === 'ready') return 'ready';
      if (Date.now() - t0 > ms) return 'timeout';
      await sleep(500);
    }
  }

  async function measure(run, p) {
    const lib = ctx.lib(); const model = lib.models.find(x => x.id === p.model);
    if (!model) throw new Error('That model is no longer in the library.');
    let inst = ctx.runner.list().find(i => i.model === p.model && i.engine === p.engine && (i.status === 'ready' || i.status === 'starting'));
    let peak = 0, sampling = true;
    const sampler = (async () => { while (sampling) { try { peak = Math.max(peak, usedMb(await ctx.gpus())); } catch { /* no GPU */ } await sleep(1000); } })();
    try {
      if (inst) {
        p.reused = true; p.state = inst.status === 'ready' ? 'warming' : 'starting';
        if (inst.status === 'starting') { const w = await waitFor(run, inst.id, 15 * 60000); if (w !== 'ready') throw new Error(w === 'cancelled' ? 'Cancelled.' : 'It did not get ready.'); }
      } else {
        p.state = 'starting'; p.startedAt = Date.now();
        p.vramBeforeMb = await gpuNow(); peak = p.vramBeforeMb;
        if (run.cancelled) throw new Error('Cancelled.');
        // a ready-made preset is worked out from what is free now, not when the comparison was asked for (spec section 40)
        if (p.preset) { const s = await ctx.settingsFor(p.engine, p.model); if (s.preset) { p.values = { ...s.values }; p.extra = s.extra || ''; } }
        inst = await ctx.startModel({ engine: p.engine, model: p.model, values: p.values || {}, extra: p.extra || '', by: 'compare' });
        p.instance = inst.id; p.ours = true;
        const w = await waitFor(run, inst.id, 15 * 60000);
        if (w !== 'ready') {
          const i = ctx.runner.get(inst.id);
          throw new Error(w === 'cancelled' ? 'Cancelled.' : w === 'timeout' ? 'It was still loading after 15 minutes.' : (i && i.reason) || 'It stopped before it was ready.');
        }
        const ready = ctx.runner.get(inst.id); p.loadMs = (ready.readyAt || Date.now()) - ready.startedAt;
        p.vramLoadedMb = usedMb(await ctx.gpus());
        p.state = 'warming';
      }
      inst = ctx.runner.list().find(i => i.id === inst.id) || inst;
      p.alias = inst.alias; if (elsewhere(inst)) run.machine = null;   // it answers from another computer: this one says nothing about it
      const perf = (ctx.features ? ctx.features() || [] : []).find(f => f.name === 'perf'), rec = perf && perf.store && perf.store.read(inst.id);
      if (rec && rec.engineVersion) p.engineVersion = rec.engineVersion;
      p.warm = await ask(run, inst, model, WARM.text, WARM.tokens); delete p.warm.content; delete p.warm.thinking;
      if (run.cancelled) throw new Error('Cancelled.');
      inst = ctx.runner.get(inst.id) || inst;              // as it is now: the context it reports can come after it was ready
      p.context = ROOM.contextOf(inst); const needs = ROOM.promptTokens([{ content: run.prompt.text }]);
      if (p.context && needs >= p.context) throw new Error(`The prompt is about ${needs.toLocaleString('en')} tokens and the model runs with a context of ${p.context.toLocaleString('en')}. Start it with a longer context, or choose a shorter prompt.`);
      p.state = 'measuring';
      const t = await ask(run, inst, model, run.prompt.text, run.maxTokens);
      p.answer = t.content; p.thinking = t.thinking; delete t.content; delete t.thinking; p.timed = t;
      if (run.cancelled) throw new Error('Cancelled.');
    } finally {
      sampling = false; await sampler;
      if (p.ours) {
        p.vramPeakMb = peak; p.vramDeltaMb = p.vramBeforeMb != null ? Math.max(0, peak - p.vramBeforeMb) : null;
        p.state = 'stopping'; try { await ctx.stopModel(p.instance, { by: 'roundhouse', why: 'compare-done' }); } catch { /* already gone */ }
        await sleep(1500);                                   // let the GPU memory come back before the next one starts
      }
    }
  }

  async function go(run) {
    run.machine = noted(await ctx.gpus().catch(() => null));   // for Share: what a post may say of this computer
    for (const p of run.pairs) {
      if (run.cancelled) { if (p.state === 'waiting') p.state = 'cancelled'; continue; }
      try { await measure(run, p); p.state = 'done'; }
      catch (e) { p.state = run.cancelled ? 'cancelled' : 'failed'; p.error = run.cancelled ? null : (e.name === 'AbortError' ? 'Nothing came from the engine for 10 minutes.' : e.message); }
      save(run);
    }
    const done = run.pairs.map((p, k) => [p, k]).filter(([p]) => p.state === 'done' && p.timed && p.timed.tps);
    run.fastest = done.length > 1 ? done.sort((a, b) => (b[0].timed.tps - a[0].timed.tps) || (a[0].timed.totalMs - b[0].timed.totalMs))[0][1] : done.length === 1 ? done[0][1] : null;
    run.state = run.cancelled ? 'cancelled' : run.pairs.some(p => p.state === 'done') ? 'done' : 'failed';
    run.endedAt = Date.now(); delete run.abort;
    save(run); current = null;
  }

  const clean = r => { const { abort, ...rest } = r; return rest; };

  return {
    status: () => ({ running: current ? current.id : null }),
    quit: async () => { if (current) { current.cancelled = true; if (current.abort) current.abort(); } },
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'compare') return false;
      if (p[1] === 'prompts' && M === 'GET') { ctx.send(res, 200, { prompts: PROMPTS, lengths: ROOM.LENGTHS }); return true; }
      if (p[1] === 'runs' && !p[2] && M === 'GET') { ctx.send(res, 200, { runs: list(), running: current ? current.id : null }); return true; }
      if (p[1] === 'runs' && !p[2] && M === 'POST') {
        if (current) { ctx.fail(res, 409, 'A speed test is already running. Wait for it to finish, or cancel it.'); return true; }
        const other = ((ctx.features && ctx.features()) || []).find(f => f.name === 'evals');
        if (other && other.status().running) { ctx.fail(res, 409, 'A test is running. Wait for it to finish, or cancel it.'); return true; }
        const lib = ctx.lib(); const seen = new Set(); const pairs = [];
        for (const x of Array.isArray(body.pairs) ? body.pairs : []) {
          const model = lib.models.find(m => m.id === x.model); const m = ctx.manifestOf(x.engine);
          if (!model || !m) { ctx.fail(res, 400, 'One of the chosen models or engines is no longer available.'); return true; }
          if (!ctx.engines.runsOn(m, model)) { ctx.fail(res, 400, `${m.name} does not run ${model.name}.`); return true; }
          const key = `${m.id}::${model.id}`; if (seen.has(key)) continue; seen.add(key);
          // "Saved settings": what Start would use now (this model's own there, its load settings, the engine's startup settings)
          const s = x.settings === 'saved' ? await ctx.settingsFor(m.id, model.id) : null; const saved = s && (s.from !== 'none' || s.fromLoads.length) ? s : null;
          pairs.push({ model: model.id, modelName: model.name, format: model.format, engine: m.id, engineName: m.name, values: saved ? { ...saved.values } : {}, extra: saved ? saved.extra || '' : '', settings: saved ? 'saved' : 'none', ...(saved && saved.preset ? { preset: saved.preset.id } : {}), state: 'waiting' });
        }
        if (pairs.length < 1) { ctx.fail(res, 400, 'Choose at least one engine.'); return true; }
        const builtIn = PROMPTS.find(x => x.id === body.prompt);
        const id = Date.now().toString(36), text = builtIn ? (builtIn.make ? builtIn.make(id) : builtIn.text) : String(body.text || '').trim();
        if (!text) { ctx.fail(res, 400, 'Write a prompt first.'); return true; }
        const maxTokens = ROOM.chosen(body.maxTokens);     // null: as long as the model allows
        const run = { id, at: Date.now(), state: 'running', prompt: { id: builtIn ? builtIn.id : 'custom', label: builtIn ? builtIn.label : 'Your own prompt', text }, maxTokens, pairs, fastest: null };
        current = run; live.set(run.id, run); save(run);
        go(run).catch(e => { run.state = 'failed'; run.error = e.message; current = null; save(run); });
        ctx.send(res, 200, { run: clean(run) });
        return true;
      }
      if (p[1] === 'runs' && p[2]) {
        if (!/^[\w-]+$/.test(p[2])) { ctx.fail(res, 404, 'Not found.'); return true; }
        const run = readRun(p[2]);
        if (!run) { ctx.fail(res, 404, 'That comparison is no longer here.'); return true; }
        if (p[3] === 'cancel' && M === 'POST') {
          if (current && current.id === run.id) { run.cancelled = true; if (run.abort) run.abort(); }
          ctx.send(res, 200, { run: clean(run) }); return true;
        }
        if (M === 'DELETE') {
          if (current && current.id === run.id) { ctx.fail(res, 409, 'Cancel the comparison before deleting it.'); return true; }
          live.delete(run.id); try { fs.rmSync(path.join(DIR, `${run.id}.json`), { force: true }); } catch { /* gone */ }
          ctx.send(res, 200, { ok: true }); return true;
        }
        if (M === 'GET') { ctx.send(res, 200, { run: clean(run) }); return true; }
      }
      ctx.fail(res, 404, 'Not found.');
      return true;
    },
  };
};
