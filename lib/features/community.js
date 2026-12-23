// Community sharing, in two separate ways, both off until the person acts:
//
// 1. Everyday runs (compat/1): whether an engine works with a model on a graphics card, so everyone can see "this engine
//    runs this model on this card" from real computers. Never a speed. Asked once, in the app, after the first finished
//    run, with the real row on screen and "No" as the default. Saying no is as easy as saying yes, and the app itself
//    works the same either way. Rows are held for 10 minutes after the run ends, so a model can still be left out, then sent.
//    Runs from before the person said yes are never sent. While this is off, one run can be shared by itself: a tick box
//    beside Run, empty every time, or on the Running page while the run goes. It sends that run's row, held the same 10
//    minutes, and changes nothing else: it does not turn sharing on or answer the question. Only the window's own Start
//    passes the tick on; starts by an app, on demand or by a coding tool never do.
// 2. A published speed (bench/1): one result of the Speed test, sent once, when the person presses Publish on it and has
//    seen the exact row. It works whether or not everyday sharing is on, and never turns that on or answers its question.
//
// The basic results on the community site are open to everyone. The detailed ones open for a setup that has shared
// something the site kept, of either kind, and close again when all of it is deleted: the site checks that itself, and a pass it gave runs out within 7 days. The app
// can ask it for two things then, each only when the person presses a button: a pass, which opens the detailed results in
// the browser (never kept or logged here), and how one Speed test compares with other computers. For that second one the
// test's bench/1 row is sent to be looked up; the site does not keep it.
//
// What a row holds:
//   both: the row's kind and code; engine id and version (only a plain version or build number); the model's source repo
//     when a known publisher made it and RoundHouse knows it is public (lib/openrepos.js, or its own catalogue), else only
//     its architecture (when it is a public one) and size; its quant and file format; the graphics card's name (an unknown
//     or unreleased card is "unlisted GPU") and its memory as a tier; the kind of system; whether the model ran on the
//     graphics card (null when that is not known); the ISO week. A run on another computer says nothing of a card.
//   compat/1: whether it worked or failed, and for a failure its kind and phase.
//   bench/1: how many readings, the writing speed, the reading speed and the time to the first word; and when they were
//     kept with the test, the settings as numbers and words of a closed list, the load time, and the graphics memory and
//     power during the Speed test (lib/ranwith.js). The person may also choose to name a model of a known publisher that
//     RoundHouse does not know to be public.
// Never: prompts or any words the person typed, file or folder names, the computer's or person's name, the processor,
// memory size, how busy the computer was, addresses, keys, or the day or time; and in a compat/1 row no speed and no
// settings. Engines the person added themselves, and shipped ones they changed into something else, are never named: a run
// or a speed of theirs has no row at all.
// A row's code is a one-way hash with a secret kept here. Beside the rows goes this setup's random number and secret, which
// let it (and nobody else) delete them.
//
//   GET  /api/community                  state
//   GET  /api/community/preview          { rows: [exactly what would be sent], models: [{ id, name, excluded, runs }] }
//   POST /api/community                  { on: true|false }  say yes or no (or change it later)
//   POST /api/community/exclude          { model, excluded }
//   POST /api/community/send             send what is ready now
//   POST /api/community/once             { run, on }  share this one run, or not after all, until its row is sent
//   POST /api/community/forget           delete every row and speed sent from here, then start again as a new, unlinked setup
//   GET  /api/community/bench/:test/:k   { row, named } the row of model k of a test, exactly as Publish would send it; named:
//                                        the same with the model's name, when the person may choose that, else null
//   POST /api/community/bench            { test, k, row, name }  publish it (row: what the person saw, name: true for the named
//                                        one; anything else is refused)
//   POST /api/community/bench/forget     { id }  take one published speed back
//   POST /api/community/pass             { url } the address that opens the detailed results; 409 when nothing was shared
//   POST /api/community/compare          { test, k }  how model k of a test compares with other computers (comparisonOf below);
//                                        409 when nothing was shared, or with the reason when the test has no row
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ROOT } = require('../platform');
const { KNOWN_PUBLISHERS, FAMILY, NOT_RELEASED, CARD_WORD } = require('../sharelists');
const openrepos = require('../openrepos');
const RAN = require('../ranwith');
const HW = require('../hardware');

// where rows go; set at publication (an empty value means the collection is not open yet)
const ENDPOINT = process.env.ROUNDHOUSE_COMMUNITY_URL || '';
const SITE = process.env.ROUNDHOUSE_COMMUNITY_SITE || ENDPOINT;
const BATCH = 50;
const RETRY = 10 * 60e3;        // when sending failed, the next try
const ONCE_KEPT = 30 * 864e5;   // a single run that could not be sent this long after it ended is given up
const HOLD = 10 * 60e3;         // a row waits this long after its run ends, so a model can still be left out

const sha = x => crypto.createHash('sha256').update(x).digest('hex');

// ISO week, such as 2026-W51 (the week, not the day, so a row cannot be matched to a moment)
function isoWeek(t) {
  const d = new Date(t); const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const year = d.getUTCFullYear(); const jan4 = new Date(Date.UTC(year, 0, 4));
  const week = 1 + Math.round(((d - jan4) / 864e5 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

// A plain public version: 1.2.3, 1.2.3-rc1 or a build number (b5123). Whatever a build adds to it is left out, since it can
// hold a name, a path or the day it was built (1.2.3-acme, 0.9.2.dev12+g1a2b3c4.d20261222); so is a commit, which may be
// one of the person's own, and an address.
function versionOf(v) {
  const build = String(v || '').match(/^version:\s*(\d{3,6})\b/i);   // llama.cpp: "version: 5123 (abc1234)"
  if (build) return `b${build[1]}`;
  const m = String(v || '').match(/(?:^|[\s(:=v])(\d{1,4}\.\d{1,4}(?:\.\d{1,5})?(?:[-.]?(?:a|b|rc|alpha|beta|dev|post|pre|preview)[.-]?\d{1,4})?|b\d{3,6})(?=$|[\s),;+-])/i);
  return m ? m[1] : null;
}

// ---- which engines may be named ----
// Only an engine shipped with RoundHouse: its id is a file in the app's own engines folder (never the person's folder,
// nor another folder RoundHouse was pointed at). A copy of the person's with a shipped id still counts while it differs
// only in how its settings are shown; with another name, program or command it is another engine under the same id.
const SHIPPED = path.join(ROOT, 'engines');
const SAME = new Set(['options', 'featured', 'presets', 'ranges', 'usual', 'roles', 'notes', 'order', 'tagline', 'tint', 'website', 'catalog', 'verified', 'signIns']);
let shippedNow = null;
function shipped() {
  if (shippedNow) return shippedNow;
  const ids = new Set(), repos = new Set(), formats = new Set(['gguf', 'safetensors', 'mlx', 'diffusers']);
  let files = []; try { files = fs.readdirSync(SHIPPED).filter(f => /^[a-z0-9][a-z0-9-]*\.json$/.test(f)); } catch { /* none */ }
  for (const f of files) {
    try { const m = JSON.parse(fs.readFileSync(path.join(SHIPPED, f), 'utf8').replace(/^\uFEFF/, '')); ids.add(f.slice(0, -5)); if (m.ownModel && m.ownModel.repo) repos.add(String(m.ownModel.repo).toLowerCase());
      for (const b of [m, m.windows, m.linux, m.mac]) for (const x of (b && b.formats) || []) formats.add(String(x).toLowerCase()); } catch { /* unreadable: not named */ }
  }
  return (shippedNow = { ids, formats, repos });
}
const flat = x => (Array.isArray(x) ? x.map(flat) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, flat(x[k])])) : x);
const meaning = m => JSON.stringify(flat(Object.fromEntries(Object.entries(m).filter(([k]) => !SAME.has(k)))));
// 'shipped', 'changed' (a shipped id, but another engine) or 'own'
function engineIs(engines, id) {
  if (!shipped().ids.has(id)) return 'own';
  if (!engines || !engines.USER_DIR) return 'shipped';
  const read = dir => JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8').replace(/^\uFEFF/, ''));
  if (!fs.existsSync(path.join(engines.USER_DIR, `${id}.json`))) return 'shipped';
  try { return meaning(read(engines.USER_DIR)) === meaning(read(engines.ENGINE_DIR)) ? 'shipped' : 'changed'; } catch { return 'changed'; }
}

// ---- the model ----
// Architectures of public models, as GGUF files and Hugging Face configurations name them, without "-", "_" and ".".
// A model file can say anything here, so another name (a private architecture is often called after its maker) is left out.
const ARCHS = new Set(`llama llama4 llama4text mllama mistral mistral3 mistral4 mixtral ministral ministral3 pixtral deci nemotronnas falcon falconh1 falconmamba grok grok1 gpt2 gptj gptneo gptneox gptoss mpt
  baichuan starcoder starcoder2 gptbigcode codegen refact bloom stablelm qwen qwen2 qwen2moe qwen2vl qwen25vl qwen3 qwen3moe qwen3next qwen3vl qwen3vlmoe qwen35 qwen35moe qwen2audio qwen2vltext qwen25vltext qwen3vltext
  phi phi2 phi3 phi3v phi4mm phimoe plamo plamo2 plamo3 codeshell orion internlm internlm2 internlm3 internvl internvlchat minicpm minicpm3 minicpmv minicpmo gemma gemma2 gemma3 gemma3text gemma3n gemma3ntext gemma4 gemma4text gemmaembedding recurrentgemma paligemma
  mamba mamba2 jamba xverse commandr cohere cohere2 cohere2moe dbrx olmo olmo2 olmo3 olmoe openelm arctic deepseek deepseek2 deepseekv2 deepseekv3 deepseekv32 deepseekocr deepseek4 deepseekv4 chatglm glm glm4 glm4moe glm4v glm4vmoe glmdsa bitnet
  t5 t5encoder mt5 umt5 jais jais2 nemotron nemotronh nemotronhmoe exaone exaone4 exaonemoe rwkv rwkv6 rwkv6qwen2 rwkv7 arwkv7 granite granitemoe granitehybrid granitemoehybrid chameleon plm bailingmoe bailingmoe2 dots1 arcee afmoe ernie45 ernie45moe
  hunyuanmoe hunyuandense hunyuanv1dense hunyuanv1moe smollm3 lfm2 lfm2moe lfm2vl dream llada lladamoe seedoss apertus minimax minimaxm2 minimaxm1 cogvlm panguembed panguembedded kimik2 kimik25 kimilinear kimivl step3 step35 solaropen longcatflash zamba zamba2 smolvlm idefics3 llava llavanext
  bert distilbert roberta xlmroberta mpnet nomicbert nomicbertmoe jinabertv2 jinabertv3 modernbert neobert electra debertav2 clip siglip siglip2 whisper parakeet voxtral wavtokenizerdec mimo mimo2 mimovl molmo molmo2 aya ayavision
  flux flux2 sd1 sd2 sdxl sd3 wan qwenimage zimage lumina2 hidream chroma hunyuanvideo ltxv ltx2 auraflow pixart`.split(/\s+/));
const archOf = a => (typeof a === 'string' && /^[\w.-]{1,40}$/.test(a) && ARCHS.has(a.toLowerCase().replace(/[-_.]/g, '')) ? a : null);
// "8B", "0.6B": a size as public models give it, to one decimal, since an exact count can pick out one model
const paramsOf = p => { const m = String(p || '').match(/^(\d{1,4}(?:\.\d+)?)\s?([KMBT])$/i); return m ? `${Math.round(+m[1] * 10) / 10}${m[2].toUpperCase()}` : null; };
// The usual quantisation names only: the name is cut from the file's own, which can go on with words of its maker's.
const QUANT = /^((UD-)?(I?Q\d{1,2}(_(K|S|M|L|XS|XXS|XL|XXL|P|\d{1,2}))*|TQ\d_\d)|BF16|F16|F32|FP8|FP16|NVFP4|MXFP4|INT4|INT8|AWQ|GPTQ|\d{1,2}BIT)$/i;

// Publishers in KNOWN_PUBLISHERS have public repos that do not name a private person's own work. A repo from anyone else is
// described by architecture, size and quant only: "jdoe/my-finetune-GGUF" is public, but it names its owner and their work.
// A known publisher can have private repos too, so the repo must also be one RoundHouse knows is public; for a speed the
// person may name it all the same.
// The model, by its public source when there is one, else by its shape only (the private-model rule). The repo comes
// only from where the file was downloaded (the Hugging Face cache or RoundHouse's own downloads), never from a name
// written inside the file, and Hugging Face is never asked whether a name exists.
const listedRepo = m => { const r = openrepos.repoOf(m); return r && KNOWN_PUBLISHERS.has(r.split('/')[0].toLowerCase()) ? r : null; };
const isOpen = repo => shipped().repos.has(repo.toLowerCase()) || openrepos.has(repo);
function modelOf(run, m, named = false) {
  const meta = (m && m.meta) || {}; const from = listedRepo(m), repo = from && (named || isOpen(from)) ? from : null;
  const quant = [run.quant, m && m.quant].map(x => String(x || '')).find(x => QUANT.test(x)) || null;
  const format = [run.format, m && m.format].map(x => String(x || '').toLowerCase()).find(x => shipped().formats.has(x)) || null;
  if (repo) return { repo, quant, format };
  return { repo: null, arch: archOf(meta.arch), params: paramsOf(meta.params), quant, format };
}

// A graphics card's public name. Anything not recognisably a released card (an engineering sample says "NVIDIA
// Graphics Device", which tells who the person works for) becomes "unlisted GPU"; so does a card with any word that is not
// part of a released card's name (CARD_WORD, the same list the site uses).
function gpuName(name) {
  if (!name) return null;
  return String(name).split(/\s*\+\s*/).map(g => {
    const s = g.replace(/\((R|TM)\)/gi, '').replace(/^(NVIDIA|AMD|Intel)\s+/i, '').replace(/^GeForce\s+/i, '').replace(/\s+/g, ' ').trim();
    return s && s.length <= 60 && FAMILY.test(s) && /\d/.test(s) && !NOT_RELEASED.test(s) && s.split(/[\s()-]+/).filter(Boolean).every(w => CARD_WORD.test(w)) ? s : 'unlisted GPU';
  }).join(' + ').slice(0, 120);
}
// the card's memory as a tier, not an exact figure
const TIERS = [2, 4, 6, 8, 10, 11, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128, 192];
function memTier(mb) {
  if (!Number.isFinite(+mb) || +mb <= 0) return null;
  const gb = +mb / 1024; let t = null;
  for (const x of TIERS) if (gb >= x * 0.9) t = x;
  return t ? `${t}GB` : '<2GB';
}
// Whether the model ran on the graphics card: its memory went up by more than a little, or the card was busy. null when
// that is not known: on another computer, or with a card RoundHouse cannot measure. noCard: this computer has none.
function ranOnGpu(run, noCard) {
  if (run.elsewhere) return null;
  if (!run.gpu) return noCard ? false : null;
  if (run.peakVramMb != null) return run.peakVramMb > 256;
  if (run.gpuUtil != null) return run.gpuUtil > 10;
  return null;
}
const outcomeOf = run => (run.ended === 'failed' ? 'fails' : (run.requests || []).some(q => q.status >= 200 && q.status < 300) ? 'works' : null);

// What both kinds of row say about the computer, the engine and the model, built in this one place. run: a run's record, or
// what was kept with a test. null when the engine may not be named, or when nothing about the model may be said.
function rowOf(v, id, at, run, m, named) {
  if (!shipped().ids.has(run.engine)) return null;
  const model = modelOf(run, m, named), gpu = run.elsewhere ? {} : run;
  if (!model.repo && !model.arch && !model.quant) return null;
  return { v, id: sha(id).slice(0, 24), week: isoWeek(at), engine: { id: run.engine, version: versionOf(run.engineVersion) }, model,
    gpu: { name: gpuName(gpu.gpu), mem: memTier(gpu.vramTotalMb) }, os: ['win32', 'linux', 'darwin'].includes((run.host || {}).os) ? run.host.os : null };
}

// one finished run, as it would be sent: the whole compat/1 row
function compatOf(run, m, salt, noCard = false) {
  const outcome = outcomeOf(run);
  const row = outcome && rowOf('compat/1', `${salt}:${run.id}`, run.startedAt, run, m); if (!row) return null;
  const f = run.failure;
  return { ...row, outcome,
    failure: outcome === 'fails' && f ? { kind: /^[a-z-]{1,24}$/.test(f.kind || '') ? f.kind : 'other', phase: f.phase === 'running' ? 'running' : 'loading' } : null,
    onGpu: ranOnGpu(run, noCard) };
}

// ---- a published speed ----
const SPEED = 'gen-speed', READINGS = 3;
const middle = a => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };   // the median the Tests page shows
// The readings of a Speed test that count: no error, token counts from the engine itself (without them the prompt's is
// unknown), and long enough to be what the name says ("pp512": about 512 tokens read, "tg128": up to 128 written).
function readings(results) {
  const good = (results || []).filter(x => x && !x.error && !x.skipped);
  return { reads: good.filter(x => x.tag === 'pp512' && x.ttftMs > 0 && x.promptTokens >= 256), writes: good.filter(x => x.tag === 'tg128' && x.tps > 0 && x.tokens >= 64) };
}
// Why model k of a test cannot have its speed published, in a few words, or null when it can. Everything is judged from
// what was kept with the test (m.ran, lib/features/evals.js), never from what runs or is installed now.
function whyNot(test, m) {
  const ran = m.ran, suite = (test.suites || []).find(s => s.id === SPEED); const r = readings((m.results || {})[SPEED]);
  if (m.state !== 'done') return 'This test did not finish. Run it again to publish its speed.';
  if (test.parallel !== 1) return `This test asked ${test.parallel || 'several'} questions at a time. Run Speed again with 1 at a time to publish it.`;
  if (!suite || suite.n < 2 * READINGS) return `Publishing needs ${2 * READINGS} Speed questions, and this test had ${suite ? suite.n : 0}. Run Speed again with ${2 * READINGS}.`;
  if (r.reads.length < READINGS || r.writes.length < READINGS) return `Publishing needs ${READINGS} good readings of each kind. This test has ${r.reads.length} for reading and ${r.writes.length} for writing. Run Speed again.`;
  if (!ran) return 'This test is from before RoundHouse kept the engine and graphics card with it. Run Speed again to publish it.';
  if (ran.source === 'changed') return 'Your copy of this engine\'s plug-in is not the one RoundHouse ships, so its speed cannot be compared. Put the shipped one back, then run Speed again.';
  if (ran.source !== 'shipped' || !shipped().ids.has(ran.engine)) return 'Only engines that come with RoundHouse can be published. The name of one you added could point at you.';
  if (ran.elsewhere) return 'The engine ran on another computer, so its graphics card is not known.';
  if (ran.others) return 'Something else used the model during this test. Run Speed again while nothing else uses it.';
  if (ran.onGpu == null) return 'RoundHouse could not tell which graphics card was used. Stop the model, then run Speed again.';
  if (!rowOf('', '', ran.at, ran, ran.model)) return 'RoundHouse knows nothing about this model that may be said in public.';
  return null;
}
// One result, as it would be published: the whole bench/1 row, or null. A test from before its settings were kept has none.
// "total" is what all requests wrote together, which with one at a time (whyNot) is the writing speed.
function benchOf(test, k, salt, named = false) {
  const m = (test.models || [])[k]; if (!m || whyNot(test, m)) return null;
  const { reads, writes } = readings(m.results[SPEED]);
  const row = rowOf('bench/1', `bench:${salt}:${test.id}:${k}`, m.ran.at, m.ran, m.ran.model, named);
  const settings = RAN.clean(m.ran.settings), write = middle(writes.map(x => x.tps));
  return { ...row, onGpu: m.ran.onGpu, test: { name: 'pp512-tg128', reads: reads.length, writes: writes.length },
    write, read: middle(reads.map(x => Math.round(x.promptTokens / (x.ttftMs / 1000)))), firstMs: Math.round(middle(reads.map(x => x.ttftMs))),
    ...(Object.keys(settings).length ? { settings } : {}), ...(settings.parallel === 1 ? { total: write } : {}), ...RAN.cleanMeasures(m.ran) };
}
// the same row with the model's name, when only the person can say that it may be named; else null
function namedBench(test, k, salt) {
  const m = (test.models || [])[k], repo = m && m.ran && listedRepo(m.ran.model);
  return repo && !isOpen(repo) ? benchOf(test, k, salt, true) : null;
}

// ---- how a speed compares ----
// What the site answered, reduced to plain numbers and short names before the page sees it: whatever else it holds is left
// out, and a figure that makes no sense counts as not there. null when it is no comparison at all. row: what was looked up,
// which says the person's own figures; only what the site works out from it (answerMs, perWatt) is taken from the answer.
//   { engine, model, card, same: { measure: fig }, all: { measure: fig }, mine: { measure: number }, engines: [{ id, name, mine, write: fig }] }
//   fig: { mid, setups, early } and, from 3 setups on, { lo, hi }: the middle half of them
const MEASURES = ['write', 'total', 'read', 'firstMs', 'answerMs', 'peakMb', 'loadMs', 'watts', 'perWatt'], ENOUGH = 3;
const obj = x => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
const figure = x => (typeof x === 'number' && x > 0 && x < 1e9 ? x : null);
const shortName = x => (typeof x === 'string' ? x.replace(/[\p{C}\p{Z}]+/gu, ' ').trim().slice(0, 80) : '') || null;
function figOf(x) {
  const f = obj(x), mid = figure(f.mid); if (mid === null || !Number.isInteger(f.setups) || f.setups < 1 || f.setups > 1e7) return null;
  const lo = figure(f.lo), hi = figure(f.hi), early = f.setups < ENOUGH;
  return { mid, setups: f.setups, early, ...(!early && lo !== null && hi !== null && lo <= mid && mid <= hi ? { lo, hi } : {}) };
}
const kept = (x, of) => Object.fromEntries(MEASURES.map(k => [k, of(obj(x)[k])]).filter(([, v]) => v !== null));
function comparisonOf(j, row) {
  const o = obj(obj(j).others); if (!o.same && !o.all) return null;
  const seen = new Set(), engines = (Array.isArray(j.engines) ? j.engines : []).slice(0, 200).map(x => { const e = obj(x), id = typeof e.id === 'string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(e.id) ? e.id : null, write = figOf(e.write);
    if (!id || !write || seen.has(id)) return null; seen.add(id); return { id, name: shortName(e.name) || id, mine: id === row.engine.id, write }; }).filter(Boolean);
  return { engine: shortName(j.engine), model: shortName(j.model), card: shortName(j.card), same: kept(o.same, figOf), all: kept(o.all, figOf),
    mine: { ...kept(j.mine, figure), ...kept(row, figure) }, engines: engines.sort((a, b) => b.write.mid - a.write.mid).slice(0, 40) };
}

module.exports = ctx => {
  const RUNS = path.join(ctx.DATA, 'metrics', 'runs');
  const cfg = () => {
    const c = ctx.config.community = ctx.config.community && typeof ctx.config.community === 'object' ? ctx.config.community : {};
    if (!c.sent || typeof c.sent !== 'object') c.sent = {};
    if (!Array.isArray(c.excluded)) c.excluded = [];
    for (const k of ['refused', 'speeds', 'speedsRefused', 'once']) if (!c[k] || typeof c[k] !== 'object') c[k] = {};
    delete c.history;                                       // runs from before saying yes are never sent (an older choice is dropped)
    return c;
  };
  const endpoint = () => String(cfg().endpoint || ENDPOINT).replace(/\/+$/, '');
  const newIdentity = c => { c.install = crypto.randomBytes(16).toString('hex'); c.secret = crypto.randomBytes(32).toString('hex'); c.salt = crypto.randomBytes(16).toString('hex'); Object.assign(c, { sent: {}, refused: {}, speeds: {}, speedsRefused: {}, once: {}, onceSent: 0, sentCount: 0 }); };
  // the setup's random number, secret and salt, made when first needed; having them says nothing about sharing
  const identity = () => { const c = cfg(); if (!c.install) { newIdentity(c); ctx.saveConfig(); } return c; };
  // the everyday row of a run
  const everyday = (r, salt) => { const hw = HW.now(); return compatOf(r, libModel(r.model), salt, !!(hw && hw.gpuKnown && !hw.gpus.length)); };
  const libModel = id => ((ctx.lib && ctx.lib()) || { models: [] }).models.find(m => m.id === id) || null;
  const site = () => String(cfg().site || SITE || endpoint()).replace(/\/+$/, '') || null;
  // the engines here whose runs are never shared, looked up at most twice a minute
  let named = { at: 0, not: [] };
  const notNamed = () => { if (Date.now() - named.at > 30e3) named = { at: Date.now(), not: ctx.engines && ctx.engines.load ? ctx.engines.load().map(m => m.id).filter(id => engineIs(ctx.engines, id) !== 'shipped') : [] }; return named.not; };
  let timer = null, sending = null, soon = null, forgetting = false;
  let line = Promise.resolve(); const inLine = fn => (line = line.then(fn, fn));   // publishing and deleting, one at a time

  // Asks the collection. Its answer, or an error in words a page can show; "answered" on it is the site's own status code.
  async function post(where, body) {
    const c = cfg(); let r;
    try { r = await fetch(`${endpoint()}/v1/${where}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ install: c.install, secret: c.secret, ...body }), signal: AbortSignal.timeout(30000) }); }
    catch { throw new Error('The community site could not be reached.'); }
    const j = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error(j && j.error ? `The community site answered: ${words(j.error)}` : `The community site answered with error ${r.status}.`), { answered: r.status });
    if (!j || typeof j !== 'object') throw new Error('The community site gave an answer RoundHouse cannot read.');
    return j;
  }
  const says = (status, text) => Object.assign(new Error(text), { status });
  const words = x => String(x || 'No reason was given.').replace(/\s+/g, ' ').trim().slice(0, 200);
  const refusedOf = j => new Map((Array.isArray(j.refused) ? j.refused : []).filter(x => x && x.id).map(x => [String(x.id), words(x.why)]));

  function runs() {
    let files = []; try { files = fs.readdirSync(RUNS).filter(f => /^[\w.-]+\.json$/.test(f)); } catch { return []; }
    const out = [];
    for (const f of files) { try { const r = JSON.parse(fs.readFileSync(path.join(RUNS, f), 'utf8')); if (r && r.endedAt && outcomeOf(r)) out.push(r); } catch { /* being written */ } }
    // runs with no row (an engine of the person's own, a model nothing may be said about) are not there for sharing at all
    const is = new Map(); const named = id => { if (!is.has(id)) is.set(id, engineIs(ctx.engines, id) === 'shipped'); return is.get(id); };
    return out.filter(r => named(r.engine) && everyday(r, '')).sort((a, b) => a.startedAt - b.startedAt);
  }
  // is this run to be sent: ticked by itself (c.once), or sharing is on and it began after that. Leaving its model out wins.
  const open = (r, c) => !c.sent[r.id] && !c.refused[r.id] && !c.excluded.includes(r.model) && (!!c.once[r.id] || !!(c.on && c.joinedAt && r.startedAt >= c.joinedAt));
  const anyOpen = c => !!(c.on && c.joinedAt) || Object.keys(c.once).length > 0;
  // runs ready to send: finished after saying yes or ticked by itself, held 10 minutes, not sent or refused, model not left out
  function waiting(now = Date.now()) {
    const c = cfg(); if (!anyOpen(c)) return [];
    return runs().filter(r => open(r, c) && r.endedAt <= now - HOLD);
  }
  const held = () => { const c = cfg(); if (!anyOpen(c)) return 0; const now = Date.now(); return runs().filter(r => open(r, c) && r.endedAt > now - HOLD).length; };

  // ---- one run shared by itself ----
  // Why a run on this engine with this model cannot be shared by itself, or null.
  const onceNot = (engine, model) => { const c = cfg();
    return !endpoint() ? 'The community collection is not open yet.' : c.on ? 'Sharing is already on.' : engineIs(ctx.engines, engine) !== 'shipped' ? 'Runs of an engine you added or changed yourself are never shared.'
      : c.excluded.includes(model) ? 'You left this model out of sharing.' : null; };
  const nothing = new Map();                               // ticked runs that had no row in the end: 'answer' (it never gave one) or 'model' (nothing may be said about it)
  const tickRun = id => { identity().once[id] = Date.now(); ctx.saveConfig(); };
  const recordOf = id => { try { return JSON.parse(fs.readFileSync(path.join(RUNS, `${id}.json`), 'utf8')); } catch { return null; } };
  const running = () => (ctx.runner && ctx.runner.list ? ctx.runner.list() : []);
  async function setOnce(id, on) {
    const inst = /^[\w.-]{1,120}$/.test(id) ? running().find(i => i.id === id) || recordOf(id) : null; if (!inst) throw says(404, 'That run is no longer here.');
    await Promise.resolve(sending).catch(() => {});         // a batch on its way may hold this run
    const c = cfg(); if (c.sent[id]) throw says(409, 'This run is already shared.'); if (c.refused[id]) throw says(409, `The community site refused this run: ${c.refused[id].why}`);
    if (!on) { delete c.once[id]; ctx.saveConfig(); return; }
    const why = onceNot(inst.engine, inst.model); if (why) throw says(409, why);
    tickRun(id);
  }
  // ticks that can no longer lead to a row are dropped: sent or refused, the run's record is gone, it ended with nothing to
  // say or with its model left out, or it ended long ago
  function dropOld(now = Date.now()) {
    const c = cfg(), ids = Object.keys(c.once); if (!ids.length) return;
    const live = new Set(running().filter(i => i.status === 'starting' || i.status === 'ready').map(i => i.id)), can = new Set(runs().map(r => r.id));
    const gone = ids.filter(id => { if (c.sent[id] || c.refused[id]) return true; if (live.has(id)) return false; const r = recordOf(id); if (!r) return now - c.once[id] > 3600e3; if (!r.endedAt || r.endedAt > now - HOLD) return false; return !can.has(id) || c.excluded.includes(r.model) || r.endedAt < now - ONCE_KEPT; });
    for (const id of gone) delete c.once[id]; if (gone.length) ctx.saveConfig();
  }

  async function send(force) {
    const c = cfg();
    if (!anyOpen(c) || !endpoint() || forgetting) return { sent: 0 };
    if (sending) return sending;
    sending = (async () => {
      await null;                                          // so finally below never runs before sending is set
      let total = 0;
      try {
        for (;;) {
          const batch = waiting().slice(0, BATCH); if (!batch.length) break;
          const rows = batch.map(r => everyday(r, c.salt));
          const j = await post('compat', { rows });
          // A refused row would be refused again: it is kept as refused, with the reason, and not tried again. The others
          // count as sent only when the answer accounts for every row; if not, they wait and go again (the site keeps one
          // row for each code, so none is there twice).
          const now = Date.now(), no = refusedOf(j), rest = batch.filter((r, i) => !no.has(rows[i].id)), all = j.accepted === rest.length;
          batch.forEach((r, i) => { const why = no.get(rows[i].id); if (why) { c.refused[r.id] = { at: now, why }; delete c.once[r.id]; } });
          if (all) { for (const r of rest) { c.sent[r.id] = now; if (c.once[r.id]) { c.onceSent = (c.onceSent || 0) + 1; delete c.once[r.id]; } } total += rest.length; c.sentCount = (c.sentCount || 0) + rest.length; if (rest.length) c.lastSent = now; }
          c.lastError = null; ctx.saveConfig();
          if (!all) throw new Error('The community site did not say which rows it kept.');
          if (!force) break;                                 // one batch at a time unless asked
        }
      } catch (e) { c.lastError = e.message; ctx.saveConfig(); if (force) throw e; }
      finally { sending = null; }
      return { sent: total };
    })();
    return sending;
  }
  // after a run ends, once its hold is over
  const sendLater = () => { clearTimeout(soon); soon = setTimeout(() => send(true).catch(() => {}), HOLD + 5000); soon.unref && soon.unref(); };
  const tick = () => { dropOld(); if (anyOpen(cfg()) && waiting().length) send(true).catch(() => {}); };

  // something of this setup was accepted and not deleted since, as far as is known here; the site decides
  const unlocked = () => { const c = cfg(); return (c.sentCount || 0) > 0 || Object.keys(c.speeds).length > 0; };

  function state() {
    const c = cfg(); const why = {}; for (const x of Object.values(c.refused)) why[x.why] = (why[x.why] || 0) + 1;
    return { on: !!c.on, asked: !!c.asked, available: !!endpoint(), site: site(),
      finishedRuns: runs().length, joinedAt: c.joinedAt || null, sentCount: c.sentCount || 0, lastSent: c.lastSent || null, lastError: c.lastError || null, unlocked: unlocked(),
      waiting: waiting().length, onceSent: c.onceSent || 0, onceWaiting: Object.keys(c.once).length, held: held(), excluded: c.excluded.length, holdMinutes: HOLD / 60e3,
      refused: Object.entries(why).map(([w, n]) => ({ why: w, n })).sort((a, b) => b.n - a.n), speeds: Object.values(c.speeds).sort((a, b) => b.at - a.at) };
  }

  // ---- published speeds ----
  const testOf = id => { const f = ((ctx.features && ctx.features()) || []).find(x => x.name === 'evals'); return f && /^[\w-]+$/.test(String(id)) ? f.readRun(String(id)) : null; };
  // each model of a test with a Speed result: { state: 'ready' | 'published' | 'refused' | 'no', why? }, null for one without.
  // Nothing at all while the collection is not open.
  function speedsOf(test) {
    if (!endpoint()) return null;
    const c = cfg();
    return { site: site(), models: test.models.map((m, k) => {
      if (!m.scores || !m.scores[SPEED] || ['waiting', 'starting', 'testing'].includes(m.state)) return null;
      const row = benchOf(test, k, c.salt); if (!row) return { state: 'no', why: whyNot(test, m) };
      if (c.speeds[row.id]) return { state: 'published', id: row.id, at: c.speeds[row.id].at };
      return c.speedsRefused[row.id] ? { state: 'refused', why: c.speedsRefused[row.id].why } : { state: 'ready' };
    }) };
  }
  async function publish(body) {
    const c = identity(); const test = testOf(body.test), k = +body.k, m = test && test.models[k];
    if (!m) throw Object.assign(new Error('That test is no longer here.'), { status: 404 });
    const row = body.name === true ? namedBench(test, k, c.salt) || benchOf(test, k, c.salt) : benchOf(test, k, c.salt);
    if (!row) throw Object.assign(new Error(whyNot(test, m)), { status: 409 });
    if (JSON.stringify(body.row) !== JSON.stringify(row)) throw Object.assign(new Error('What would be sent has changed since it was shown. Close this and press Publish this speed again.'), { status: 409 });
    let j; try { j = await post('bench', { rows: [row] }); } catch (e) { throw Object.assign(new Error(`${e.message} Nothing was published. Try again later.`), { status: 502 }); }
    const why = refusedOf(j).get(row.id) || (j.accepted >= 1 ? null : 'The community site did not accept it.');
    if (why) c.speedsRefused[row.id] = { at: Date.now(), why };
    else { delete c.speedsRefused[row.id]; c.speeds[row.id] = { id: row.id, at: Date.now(), model: m.modelName, engine: m.engineName || row.engine.id, write: row.write, read: row.read }; }
    ctx.saveConfig(); return { published: !why, refused: why };
  }
  async function takeBack(id) {
    const c = cfg(); if (!c.speeds[id]) throw Object.assign(new Error('That speed is not published.'), { status: 404 });
    try { await post('forget', { ids: [id] }); } catch (e) { throw Object.assign(new Error(`${e.message} The speed is still published. Try again later.`), { status: 502 }); }
    delete c.speeds[id]; ctx.saveConfig();
  }
  // ---- the detailed results, for a setup that shared something ----
  async function detailed(where, body) {
    if (!unlocked()) throw says(409, 'The detailed results open once this RoundHouse has shared a result.');
    try { return await post(where, body); } catch (e) {
      if (e.answered === 409) throw says(409, 'The community site holds nothing from this RoundHouse now, so the detailed results are closed. They open again once it has accepted a result of yours.');
      throw says(e.answered === 400 ? 400 : 502, e.message);
    }
  }
  async function openDetails() {
    const { pass } = await detailed('pass', {});
    if (typeof pass !== 'string' || !/^[\w.~+/=:-]{1,2000}$/.test(pass)) throw says(502, 'The community site gave an answer RoundHouse cannot read.');
    return { url: `${site()}/#pass=${pass}` };
  }
  async function compare(body) {
    const test = testOf(body.test), k = +body.k, m = test && test.models[k]; if (!m) throw says(404, 'That test is no longer here.');
    const row = benchOf(test, k, cfg().salt); if (!row) throw says(409, whyNot(test, m));
    const c = comparisonOf(await detailed('compare', { row }), row); if (!c) throw says(502, 'The community site gave an answer RoundHouse cannot read.');
    return c;
  }
  // every row and speed; the setup then starts again as a new one, so nothing sent later can be tied to what was deleted
  async function forgetAll() {
    const c = cfg(); forgetting = true;
    try {
      await Promise.resolve(sending).catch(() => {});                                       // a batch on its way would arrive after the deletion
      if (c.install && endpoint()) { try { await post('forget', {}); } catch (e) { throw Object.assign(new Error(`${e.message} Nothing was deleted, and nothing was changed here. Try again later.`), { status: 502 }); } }
      newIdentity(c); c.on = false; c.joinedAt = null; c.lastSent = null; c.lastError = null; ctx.saveConfig();
    } finally { forgetting = false; }
  }

  return {
    speedsOf,
    ready: async () => {
      ctx.bus = ctx.bus || new (require('events'))();
      ctx.bus.on('run-finished', r => { const c = cfg();
        // a ticked run that ended with nothing to say: the tick goes, and the Running page says why
        if (r && c.once[r.id] && !everyday(r, '')) { nothing.set(r.id, outcomeOf(r) ? 'model' : 'answer'); delete c.once[r.id]; ctx.saveConfig(); return; }
        if (c.on || (r && c.once[r.id])) sendLater(); });
      timer = setInterval(tick, RETRY); timer.unref && timer.unref(); setTimeout(tick, 15000).unref();
    },
    // the window's Start with the tick beside it (server.js, the launch route)
    started: (inst, { by, share } = {}) => { if (by === 'user' && share === true && !onceNot(inst.engine, inst.model)) tickRun(inst.id); },
    // what the tick boxes need to know, asked with every status: never reads the runs
    status: () => { const c = cfg(), here = running().map(i => i.id);
      return { on: !!c.on, asked: !!c.asked, available: !!endpoint(), ...(endpoint() && !c.on ? { unlocked: unlocked(), excluded: c.excluded, notNamed: notNamed(), once: here.filter(id => c.once[id]), nothing: Object.fromEntries(here.filter(id => nothing.has(id)).map(id => [id, nothing.get(id)])), sent: here.filter(id => c.sent[id]), refused: here.filter(id => c.refused[id]) } : {}) }; },
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'community') return false;
      const c = cfg();
      if (!p[1] && M === 'GET') return ctx.send(res, 200, state()), true;
      if (!p[1] && M === 'POST') {
        if (body && body.on === true) {
          if (!endpoint()) return ctx.fail(res, 400, 'The community collection is not open yet.'), true;
          identity();
          c.on = true; c.asked = Date.now(); c.joinedAt = Date.now(); c.lastError = null;   // only runs from now on
        } else if (body && body.on === false) { c.on = false; c.asked = c.asked || Date.now(); }
        ctx.saveConfig(); return ctx.send(res, 200, state()), true;
      }
      if (p[1] === 'preview' && M === 'GET') {
        const all = runs(); const salt = (endpoint() ? identity() : c).salt || 'preview';
        const pend = c.on ? all.filter(r => open(r, c)) : all.filter(r => !c.excluded.includes(r.model));
        const byModel = new Map();
        for (const r of all) { const m = libModel(r.model); const o = byModel.get(r.model) || { id: r.model, name: (m && m.name) || r.modelName || 'Model', excluded: c.excluded.includes(r.model), runs: 0 }; o.runs++; byModel.set(r.model, o); }
        return ctx.send(res, 200, { rows: pend.slice(-20).reverse().map(r => everyday(r, salt)), count: pend.length, models: [...byModel.values()].sort((a, b) => b.runs - a.runs) }), true;
      }
      if (p[1] === 'exclude' && M === 'POST') {
        const id = String((body && body.model) || ''); if (!id) return ctx.fail(res, 400, 'Which model?'), true;
        c.excluded = c.excluded.filter(x => x !== id); if (body.excluded !== false) c.excluded.push(id);
        ctx.saveConfig(); return ctx.send(res, 200, state()), true;
      }
      if (p[1] === 'send' && M === 'POST') {
        if (!c.on) return ctx.fail(res, 400, 'Turn on sharing first.'), true;
        const r = await send(true); return ctx.send(res, 200, { ...state(), justSent: r.sent }), true;
      }
      try {
        if (p[1] === 'once' && M === 'POST') { await setOnce(String((body && body.run) || ''), !!(body && body.on === true)); return ctx.send(res, 200, state()), true; }
        if (p[1] === 'forget' && M === 'POST') { await inLine(forgetAll); return ctx.send(res, 200, state()), true; }
        if (['bench', 'pass', 'compare'].includes(p[1]) && !endpoint()) return ctx.fail(res, 400, 'The community collection is not open yet.'), true;
        if (p[1] === 'pass' && M === 'POST') return ctx.send(res, 200, await openDetails()), true;
        if (p[1] === 'compare' && M === 'POST') return ctx.send(res, 200, await compare(body || {})), true;
        if (p[1] === 'bench' && p[2] === 'forget' && M === 'POST') { await inLine(() => takeBack(String((body && body.id) || ''))); return ctx.send(res, 200, state()), true; }
        if (p[1] === 'bench' && !p[2] && M === 'POST') { const r = await inLine(() => publish(body || {})); return ctx.send(res, 200, { ...state(), ...r }), true; }
        if (p[1] === 'bench' && p[2] && M === 'GET') {
          const test = testOf(p[2]), m = test && test.models[+p[3]]; if (!m) return ctx.fail(res, 404, 'That test is no longer here.'), true;
          const { salt } = identity(), row = benchOf(test, +p[3], salt);
          return row ? ctx.send(res, 200, { row, named: namedBench(test, +p[3], salt), site: site() }) : ctx.fail(res, 409, whyNot(test, m)), true;
        }
      } catch (e) { ctx.fail(res, e.status || 500, e.message); return true; }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
  };
};
Object.assign(module.exports, { compatOf, benchOf, whyNot, engineIs, comparisonOf });
module.exports._test = { versionOf, gpuName, memTier, isoWeek, modelOf, HOLD };
