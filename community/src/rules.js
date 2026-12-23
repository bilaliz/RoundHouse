// What a row may hold, and what of it may be shown. Every field is checked against a strict shape and anything unknown is
// refused. The client is open source, so a well-formed row can still be invented: names are turned into their public form
// here, before they are stored, so free text from a row can never reach the page.
import { ENGINES, FORMATS, KNOWN_PUBLISHERS, FAMILY, NOT_RELEASED, CARD_WORD } from './lists.js';

// ---------- what a bench/1 row measures, and under which settings ----------
// A published speed says more than the speed: the settings the model ran with, and how much memory, power and loading time
// it took. All of it is on the row the person sees before publishing, and the privacy page lists it. Every setting may be
// missing, and so may a measure without "need": the app did not know it. It is then shown as "Not stated", never guessed.
//
// One line here is all a new measure or setting needs: the check, the storage, the figures and the folding of old rows all
// go through these tables. (The page has its names for them: site.html.)
//   measure: { id, lo, hi, need }
//   setting: { id, words: [..] } a closed list, or { id, lo, hi } a whole number in a range
export const MEASURES = [
  { id: 'write', lo: 0.1, hi: 20000, need: true },     // tokens a second while writing, for each request
  { id: 'read', lo: 1, hi: 1e6, need: true },          // prompt tokens a second
  { id: 'firstMs', lo: 1, hi: 600000, need: true },    // time to the first word
  { id: 'total', lo: 0.1, hi: 1e6 },                   // tokens a second of all requests together
  { id: 'loadMs', lo: 1, hi: 36e5 },                   // from the start of the engine until it was ready
  { id: 'peakMb', lo: 1, hi: 4e6 },                    // most graphics memory in use
  { id: 'watts', lo: 1, hi: 20000 },                   // power of the graphics card while writing
];
export const SETTINGS = [
  { id: 'context', words: [2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144, 1048576] },
  { id: 'parallel', words: [1, 2, 4, 8, 16, 32, 64] },                   // how many requests the test sent at once
  { id: 'layers', words: ['none', 'some', 'half', 'most', 'all'] },      // how much of the model is on the graphics card
  { id: 'cache', words: ['16', '8', '4', 'other'] },                     // bits of the key and value cache
  { id: 'flash', words: ['on', 'off'] },
  { id: 'batch', words: [128, 256, 512, 1024, 2048, 4096, 8192] },
  { id: 'draft', words: ['off', 'draft', 'mtp', 'ngram'] },              // speculative decoding
  { id: 'cards', words: [1, 2, 3, 4, 8] },
  { id: 'place', words: ['direct', 'wsl', 'docker'] },
];
export const TEST = 'pp512-tg128';
const WRITTEN = +TEST.match(/tg(\d+)$/)[1];

// What is worked out from a row's own values, or null when the row does not say enough.
export const DERIVED = [
  { id: 'answerMs', from: m => m.firstMs + WRITTEN / m.write * 1000 },   // from sending the prompt to the last word
  { id: 'perWatt', from: m => (m.watts && m.total != null ? m.total / m.watts : null) },
];
// one request at a time: its speed is the total speed. For more, only the row can say what they made together
export function measured(m, settings) {
  const all = { ...m, total: m.total ?? (settings.parallel === 1 ? m.write : null) };
  for (const d of DERIVED) all[d.id] = d.from(all);
  return all;
}
export const SHOWN = [...MEASURES, ...DERIVED].map(m => m.id);
// What everyone may see, over all other settings together. The rest is for people who share (pass.js). These two lists are
// the only place that says so: the open answers are made from them, not cut out of the full ones.
export const OPEN_MEASURES = ['write', 'read'], OPEN_SETTINGS = ['model', 'bits', 'card'];

const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const only = (o, keys) => isObj(o) && Object.keys(o).every(k => keys.includes(k));
const num = (x, { lo, hi, need, whole }) => (x == null ? (need ? undefined : null) : typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi && (!whole || Number.isInteger(x)) ? x : undefined);
const str = (x, re) => (x == null ? null : typeof x === 'string' && re.test(x) ? x : undefined);
const REPO = /^(?!.*\.\.)[\w-][\w.-]{0,63}\/[\w-][\w.-]{0,95}$/;     // no "..": the name becomes part of an address
const WEEK = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/;
export const ROW_ID = /^[a-f0-9]{24}$/;

// the fields both kinds of row have
function common(r, more) {
  if (!only(r, ['v', 'id', 'week', 'engine', 'model', 'gpu', 'os', 'onGpu', ...more])) return 'Unknown field.';
  if (!only(r.engine, ['id', 'version']) || !only(r.model, ['repo', 'arch', 'params', 'quant', 'format']) || !only(r.gpu, ['name', 'mem'])) return 'Unknown field, or no engine, model or graphics card.';
  const { engine: e, model: m, gpu: g } = r;
  const c = {
    id: str(r.id, ROW_ID), week: str(r.week, WEEK),
    engine: { id: str(e.id, /^[a-z0-9][a-z0-9._-]{0,47}$/), version: str(e.version, /^[\w.+-]{1,40}$/) },
    model: { repo: str(m.repo, REPO), arch: str(m.arch, /^[\w.-]{1,40}$/), params: str(m.params, /^[\d.]{1,11}[KMBT]?$/i), quant: str(m.quant, /^[\w.+-]{1,24}$/), format: str(m.format, /^[a-z0-9_-]{1,20}$/) },
    gpu: { name: str(g.name, /^[\w .+()-]{1,120}$/), mem: str(g.mem, /^(<2|\d{1,3})GB$/) },
    os: str(r.os, /^(win32|linux|darwin)$/),
    onGpu: r.onGpu == null ? null : typeof r.onGpu === 'boolean' ? r.onGpu : undefined,
  };
  return c;
}
// the names of the fields that did not pass
function refused(o, at = '') { return Object.entries(o).flatMap(([k, v]) => (v === undefined ? [at + k] : isObj(v) ? refused(v, `${at}${k}.`) : [])); }
function verdict(c) {
  const bad = refused(c);
  if (bad.length) return `Not accepted: ${bad.slice(0, 5).join(', ')}.`;
  if (!c.id || !c.week || !c.engine.id) return 'A row needs an id, a week and an engine.';
  if (!c.model.repo && !c.model.arch && !c.model.quant) return 'A row needs the model\'s repo, or its architecture or quantisation.';
  if (c.model.repo && (c.model.arch || c.model.params)) return 'A row names a repo or describes a model, not both.';
  return c;
}

// compat/1: one finished run, worked or failed. A clean copy, or a sentence saying why not.
export function checkCompat(r) {
  if (!isObj(r) || r.v !== 'compat/1') return 'Unknown row version.';
  const c = common(r, ['outcome', 'failure']); if (typeof c === 'string') return c;
  c.outcome = r.outcome === 'works' || r.outcome === 'fails' ? r.outcome : undefined;
  c.failure = r.failure == null ? null : !only(r.failure, ['kind', 'phase']) ? undefined
    : { kind: str(r.failure.kind, /^[a-z-]{1,24}$/), phase: r.failure.phase === 'running' || r.failure.phase === 'loading' ? r.failure.phase : undefined };
  if (c.failure && c.outcome === 'works') return 'A run that worked has no failure.';
  return verdict(c);
}

// bench/1: one speed result a person chose to publish
export function checkBench(r) {
  if (!isObj(r) || r.v !== 'bench/1') return 'Unknown row version.';
  const c = common(r, ['test', ...MEASURES.map(m => m.id), ...(SETTINGS.length ? ['settings'] : [])]); if (typeof c === 'string') return c;
  const t = r.test;
  c.test = !only(t, ['name', 'reads', 'writes']) ? undefined : { name: t.name === TEST ? TEST : undefined, reads: num(t.reads, { lo: 3, hi: 100, need: true, whole: true }), writes: num(t.writes, { lo: 3, hi: 100, need: true, whole: true }) };
  c.measures = Object.fromEntries(MEASURES.map(m => [m.id, num(r[m.id], m)]));
  c.settings = checkSettings(r.settings);
  return verdict(c);
}
export function checkSettings(s, table = SETTINGS) {
  if (s == null) return {};
  if (!only(s, table.map(x => x.id))) return undefined;
  const out = {};                                     // in the table's order, so equal settings are equal text
  for (const x of table) { if (s[x.id] == null) continue; out[x.id] = x.words ? (x.words.includes(s[x.id]) ? s[x.id] : undefined) : num(s[x.id], { ...x, whole: true }); }
  return out;
}

// ---------- weeks ----------
export function isoWeek(t) {
  const d = new Date(t); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7 + 3);   // the Thursday of that week
  const year = d.getUTCFullYear();
  return `${year}-W${String(1 + Math.floor((d - Date.UTC(year, 0, 1)) / 6048e5)).padStart(2, '0')}`;
}
export const KEEP_MONTHS = 24;
// rows of this week and earlier are too old to keep
export function lastWeekOut(now) { const d = new Date(now); d.setUTCMonth(d.getUTCMonth() - KEEP_MONTHS); return isoWeek(d); }
export const inTime = (week, now) => week > lastWeekOut(now) && week <= isoWeek(now + 2 * 864e5);

// ---------- public forms ----------
// three different things: the computer has no card or the model did not use it; the app could not tell which card it was; and
// it was a card whose name is not one we know
export const NO_CARD = 'No graphics card', NOT_KNOWN = 'Card not known', UNLISTED = 'unlisted GPU';
export const oneCard = gpu => gpu !== NOT_KNOWN && gpu !== UNLISTED;      // its results are all from the same card
function card(name) {
  const s = name.replace(/\s+/g, ' ').trim();
  return s.length <= 60 && /\d/.test(s) && FAMILY.test(s) && !NOT_RELEASED.test(s) && s.split(/[ ()-]+/).filter(Boolean).every(w => CARD_WORD.test(w)) ? s : UNLISTED;
}
export const cardName = name => (name ? name.split(/\s*\+\s*/).map(card).join(' + ') : NOT_KNOWN);
const TIERS = new Set(['<2', 2, 4, 6, 8, 10, 11, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128, 192].map(x => `${x}GB`));
const QUANT = /^((UD-)?[IT]?Q\d{1,2}(_(\d|[KSMLP]|XS|XXS|XL|NL))*|B?F16|F32|F64|FP(4|8|16|32)|NVFP4|MXFP4|INT[48]|W4A16|W8A8|AWQ|GPTQ|\d{1,2}BIT)$/i;
const VERSION = /^(b\d{3,6}|\d{1,5}(\.\d{1,5}){1,3})$/;
const PARAMS = /^\d{1,4}(\.\d{1,2})?[KMBT]$/i;
const FAILURES = {
  'out-of-memory': 'Ran out of memory', 'port-in-use': 'The port was in use', 'model-not-readable': 'Could not read the model', 'bad-option': 'A setting was refused', 'missing-file': 'A file was missing',
  'needs-sign-in': 'Needed a sign-in or key', 'missing-runtime': 'A part the engine needs was missing', 'cpu-unsupported': 'The processor is not supported', 'incomplete-install': 'The install was incomplete',
  'ended-outside': 'Stopped from outside the app', timeout: 'Took too long', other: 'Another reason',
};
export const failureText = k => FAILURES[k] || FAILURES.other;

// Architectures: the names llama.cpp writes into GGUF files, and the model types of Hugging Face configs. Compared without
// capitals, dashes and the class name's ending, so "Qwen3MoeForCausalLM", "qwen3_moe" and "qwen3moe" are one.
const ARCHS = `llama llama4 mllama deci falcon falcon-h1 falcon-mamba grok gpt2 gptj gptneox gpt-oss gpt-bigcode mpt baichuan starcoder starcoder2 refact bert modern-bert nomic-bert nomic-bert-moe neo-bert jina-bert-v2 jina-bert-v3 xlm-roberta roberta eurobert
  bloom stablelm qwen qwen2 qwen2moe qwen2vl qwen2.5-vl qwen3 qwen3moe qwen3next qwen3vl qwen3vlmoe qwen3.5 qwen3.5moe phi phi2 phi3 phi3small phi3v phimoe phi4mm plamo plamo2 codeshell orion internlm internlm2 internlm3 minicpm minicpm3 minicpmo minicpmv
  gemma gemma2 gemma3 gemma3text gemma3n gemma4 gemma-embedding paligemma mamba mamba2 jamba xverse command-r cohere cohere2 cohere2moe dbrx olmo olmo2 olmo3 olmoe openelm arctic deepseek deepseek2 deepseek-v2 deepseek-v3 deepseek-v3.2 deepseek-v4 chatglm glm glm4 glm4moe glm4v glm4vmoe
  bitnet t5 t5encoder jais nemotron nemotron-h nemotron-h-moe exaone exaone4 rwkv6 rwkv7 granite granitemoe granitehybrid granitemoehybrid chameleon solar bailingmoe bailingmoe2 dots1 arcee afmoe ernie4.5 ernie4.5-moe hunyuan-moe hunyuan-dense hunyuan-v1-moe hunyuan-v1-dense smollm3 smolvlm
  lfm2 lfm2moe lfm2-vl dream llada llada-moe seed-oss grovemoe apertus minimax minimax-m2 cogvlm mistral mistral3 mistral4 mixtral ministral ministral3 pixtral voxtral kimi-k2 kimi-linear kimi-vl mimo mimo2 step3 step3.5 longcat-flash idefics3 llava llava-next internvl
  whisper wav2vec2 qwen3asr clip siglip mpnet distilbert electra`.split(/\s+/);
const plain = s => s.toLowerCase().replace(/[-_.]/g, '');
const ARCH = new Map(ARCHS.map(a => [plain(a), a]));
const archName = a => (a ? ARCH.get(plain(a.replace(/(ForCausalLM|LMHeadModel|ForConditionalGeneration|Model)$/, ''))) || 'other' : '');

// A model's name without its publisher, format and quantisation, so the same model from two publishers is one model.
// "bartowski/Qwen_Qwen3-8B-GGUF" and "unsloth/Qwen3-8B-GGUF" are both "Qwen3-8B".
const PACKING = /(^|[-_. ])(gguf|ggml|mlx|exl2|exl3|onnx|safetensors|openvino|hf|imatrix|i1|bnb|awq|gptq|autoround|nvfp4|mxfp4|(ud-)?i?q\d{1,2}(_(\d|[ksmlp]|xs|xxs|xl|nl))*|b?f16|f32|fp(4|8|16|32)|int[48]|w4a16|w8a8|\d{1,2}-?bit|\d(\.\d+)?bpw)(?=$|[-_. ])/gi;
export function modelName(repo) {
  const own = repo.split('/')[1]; let n = own;
  const by = n.match(/^([^_]+)_(.+)$/); if (by && KNOWN_PUBLISHERS.has(by[1].toLowerCase())) n = by[2];
  n = n.replace(/^meta-(?=llama)/i, '').replace(/-unsloth(?=-bnb)/i, '');
  for (let was = ''; was !== n;) { was = n; n = n.replace(PACKING, '$1').replace(/[-_. ]{2,}/g, '-').replace(/^[-_. ]+|[-_. ]+$/g, ''); }
  return n || own;
}
// The key a model is grouped by, which is also its address on the page: "qwen3-8b|q4_k_m", or for a model that is only
// described "~llama|8b|q4_k_m". Built only from checked names and closed lists.
function modelKey(m) {
  const quant = !m.quant ? '' : QUANT.test(m.quant) ? m.quant.toLowerCase() : 'other';
  return m.repo ? `${modelName(m.repo).toLowerCase().replace(/_/g, '-')}|${quant}` : `~${archName(m.arch)}|${m.params && PARAMS.test(m.params) ? m.params.toLowerCase() : ''}|${quant}`;
}
export function describeKey(key) {
  const quantOf = q => (!q ? null : q === 'other' ? 'other' : q.toUpperCase());
  if (key[0] !== '~') { const [name, q] = key.split('|'); return { name, quant: quantOf(q) }; }
  const [arch, params, q] = key.slice(1).split('|');
  return { name: `${arch === 'other' || !arch ? 'Another architecture' : arch}${params ? ` ${params.toUpperCase()}` : ''}`, quant: quantOf(q), described: true };
}

// the columns a checked row is stored in: all of them public forms, except the engine id (shown once RoundHouse ships that
// engine) and the repo (shown once its publisher is known and Hugging Face has it)
export function publicForm(c) {
  // a speed measured without the graphics card says nothing about the card
  const gpu = c.onGpu === false && (c.measures || !c.gpu.name) ? NO_CARD : cardName(c.gpu.name);
  return { engine: c.engine.id, version: c.engine.version && VERSION.test(c.engine.version) ? c.engine.version : '', mkey: modelKey(c.model), repo: c.model.repo ? c.model.repo.toLowerCase() : null,
    format: FORMATS.has(c.model.format) ? c.model.format : '', gpu, mem: gpu !== NO_CARD && gpu !== NOT_KNOWN && TIERS.has(c.gpu.mem) ? c.gpu.mem : '', os: c.os || '', on_gpu: c.onGpu == null ? null : +c.onGpu };
}
// The settings page groups quantisations by how many bits a weight takes, so that Q4_K_M, AWQ and INT4 stand side by side.
// null: the name does not say (GPTQ exists in several).
export function bitsOf(quant) {
  if (!quant || quant === 'other' || quant === 'gptq') return null;
  if (quant === 'awq') return 4;
  const n = +quant.replace(/^w(\d+)a\d+$/, '$1').match(/\d+/)[0];
  return n > 8 ? 16 : n === 7 ? 8 : n;
}
// a model's key without its quantisation, and the two put together the way that page counts them
export const splitKey = mkey => { const at = mkey.lastIndexOf('|'); return { base: mkey.slice(0, at), bits: bitsOf(mkey.slice(at + 1)) }; };
export const bitsKey = mkey => { const { base, bits } = splitKey(mkey); return `${base}|=${bits ?? ''}`; };
export const knownOwner = repo => KNOWN_PUBLISHERS.has(repo.split('/')[0].toLowerCase());
export const failureKind = f => (f && Object.hasOwn(FAILURES, f.kind) ? f.kind : 'other');
export { ENGINES };
