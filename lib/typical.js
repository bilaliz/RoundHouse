'use strict';
// What a setting is by its name (spec section 41, rule 5), so its drop-down can offer sensible values on any engine,
// one added later included. lib/ranges.js uses this table together with what the plug-in, the engine's help, the model
// and this computer say, and makes the values from it; nothing else reads it.
const { NAMES } = require('./roles');           // the names that mean context length, GPU layers… (one list, lib/roles.js)

// Context sizes from 2K to 1M (newer models take a million tokens), close enough together to fine-tune between them.
const CTX = [2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 160, 192, 256, 320, 384, 512, 640, 768, 896, 1024].map(k => k * 1024);
const doubles = (a, b) => { const out = []; for (let n = a; n <= b; n *= 2) out.push(n); return out; };
const SECONDS = [30, 60, 120, 300, 600, 900, 1800, 3600, 7200], IDLE = [60, 300, 600, 900, 1800, 3600, 7200, 14400, 86400];
const MB = doubles(256, 65536), GB = [1, 2, 4, 6, 8, 12, 16, 24, 32, 48, 64];
const COUNT = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];
const OFF = { 0: 'off' };
const context = { values: CTX, unit: 'tokens', end: 'context' };
const penalty = { values: [-2, -1, -0.5, 0, 0.2, 0.5, 1, 1.5, 2], notes: OFF };
const share01 = { values: [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] };

// How many requests go together in one engine, how many tokens in another: its own words tell which.
const batch = o => (/\b(requests?|sequences?|conversations?|texts?|prompts?)\b/i.test(o.desc || '') && !/prompt processing/i.test(o.desc) ? { values: doubles(1, 512) } : { values: doubles(32, 8192), notes: { 2048: 'a common choice' } });

// [name pattern, what it is, wide]. The name is the option's without its dashes, lower case, with "_" read as "-" and without the
// group before a dot ("infer.max_seq_len=").
// The first match wins. What it is: values (sorted numbers) or words; unit; end: which part of the model or the computer
// sets the highest one (lib/ranges.js ENDS); notes: what one of the values means; special: values that are not on the
// scale, with their meaning. Only the names marked wide are not proof enough that the setting takes a number at all.
const TABLE = [
  [new RegExp(`^(spec-)?(draft-)?(${NAMES.context}|fit-ctx|cache-size-tokens)$`), context],
  [new RegExp(`^(?:${NAMES.gpuLayers})(-draft)?$|^draftgpulayers$`), { values: [0, 8, 16, 24, 32, 40, 48, 64, 80], unit: 'layers', end: 'layers', notes: { 0: 'all on the processor' }, special: { 999: 'all on the graphics card' } }],
  [/(http|download|prefetch|decode|load|read|io|worker)[\w-]*-threads$|^(num-)?threads-http$/, { values: [1, 2, 4, 6, 8, 12, 16, 32, 64], unit: 'threads' }],
  [/threads/, o => (/\bHTTP\b|\bworker threads\b/.test(o.desc || '') ? { values: [1, 2, 4, 6, 8, 12, 16, 32, 64], unit: 'threads' } : { unit: 'threads', end: 'threads' })],
  [/^(u?batch-size|n-u?batch|blasbatchsize|max-batch-size)$/, batch],
  [/^(max-num-seqs)$/, { values: doubles(1, 1024), notes: { 1: 'one request at a time' } }],
  [new RegExp(`^(?:${NAMES.parallel}|parallelrequests|num-parallel|max-running)$`), { values: COUNT, notes: { 1: 'one request at a time' } }],
  [/^(temp|temperature)$/, { values: [0, 0.1, 0.2, 0.4, 0.6, 0.7, 0.8, 1, 1.2, 1.5, 2], notes: { 0: 'always the likeliest word', 0.2: 'precise', 0.7: 'balanced', 1: 'the model as trained', 1.2: 'more varied' } }],
  [/^top-?p$/, { values: [0.1, 0.3, 0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95, 1], notes: { 1: 'off' } }],
  [/^top-?k$/, { values: [0, 1, 5, 10, 20, 40, 64, 100, 200], notes: OFF }],
  [/^min-?p$/, { values: [0, 0.01, 0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5], notes: OFF }],
  [/^(repeat|repetition)-penalty$/, { values: [1, 1.02, 1.05, 1.1, 1.15, 1.2, 1.3, 1.5], notes: { 1: 'off' } }],
  [/^(presence|frequency)-penalty$/, penalty],
  [/^(repeat-last-n|penalty-last-n)$/, { values: [0, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096], notes: OFF, unit: 'tokens' }],
  [/^mirostat$/, { values: [0, 1, 2], notes: { 0: 'off', 1: 'Mirostat', 2: 'Mirostat 2' } }],
  [/^seed$/, o => ({ values: [0, 1, 7, 42, 123, 1234, 12345], apart: true, notes: { 42: 'the same result each run' }, ...(/-1/.test(`${o.default ?? ''} ${o.desc || ''}`) ? { special: { '-1': 'different every time' } } : {}) })],
  [/^(predict|n-predict)$/, { values: doubles(256, 32768), unit: 'tokens', special: { '-1': 'no limit' } }],
  [/^(max-new|max-tokens|max-new-tokens|defaultgenamt|genlimit|default-max-tokens)$/, { values: doubles(256, 65536), unit: 'tokens' }],
  [/^reasoning-budget$/, { values: doubles(512, 32768), unit: 'tokens', special: { '-1': 'no limit', 0: 'no thinking' } }],
  [/(reasoning|thinking)-budget(-tokens)?$/, { values: doubles(512, 32768), unit: 'tokens', special: { 0: 'no thinking' } }],
  [/cache-type-[kv]$|^kv-cache-type$/, { words: [['f16', 'full precision'], ['q8_0', 'half the memory'], ['q5_1', ''], ['q4_0', 'smallest']] }],
  [/^(gpu-memory-utilization|mem-fraction-static|gpu-mem-ratio)$/, { values: [0.3, 0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95], unit: 'share', notes: { 0.3: 'a small share' } }],
  [/^(tensor-parallel-size|pipeline-parallel-size)$/, { values: [1, 2, 3, 4, 6, 8], end: 'gpus', notes: { 1: 'one graphics card' } }],
  [/^(main-?gpu|sdmaingpu|device-id)$/, { values: [0, 1, 2, 3], end: 'gpuIndex', notes: { 0: 'the first graphics card' } }],
  [/^swap-space$/, { values: [0, ...GB], unit: 'GB', end: 'ram', notes: { 0: 'none' } }],
  [/^prio(-batch)?$/, { values: [0, 1, 2, 3], notes: { 0: 'normal', 1: 'medium', 2: 'high', 3: 'realtime' } }],
  [/^numa$/, { words: [['distribute', ''], ['isolate', ''], ['numactl', '']] }],
  [new RegExp(`^(?:${NAMES.idleUnload}|idle-sleep|keep-alive)$`), { values: IDLE, unit: 'seconds' }],
  [/^(shutdown-)?timeout$/, { values: SECONDS, unit: 'seconds' }],
  [/(cache|pool|reserve|min-free|vram).*-mib$|^moe-cache-mib$/, { values: MB, unit: 'MB' }],
  [/^cache-ram$/, { values: MB, unit: 'MB', end: 'ram', notes: OFF, special: { 0: 'off' } }],
  [/^cache-reuse$/, { values: [0, 32, 64, 128, 256, 512, 1024], notes: OFF, unit: 'tokens' }],
  // ---- wide: for a setting already known to take a number ----
  [/(^|-)orig-ctx$|native-?context$|^(paralleltotalcontext|hordemaxctx)$|-context-size$/, context, true],
  [/(^|-)u?batch$/, batch, true],
  [/^num-gpu$/, { values: [0, 8, 16, 24, 32, 40, 48, 64, 80], unit: 'layers', end: 'layers', notes: { 0: 'all on the processor' } }, true],
  [/^(default-|max-)?(max|output|new|completion)-(new|output|completion|tokens)(-tokens)?$/, { values: doubles(256, 65536), unit: 'tokens' }, true],
  [/(^|-)(mem|memory)-(fraction|ratio|utilization)$|^kv-fraction$/, { values: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95], unit: 'share' }, true],
  [/^(n-)?cpu-(moe|ffn)$|^(moe|ffn)-?cpu$|-n-cpu-moe$|(^|-)ngl$/, { values: [0, 8, 16, 24, 32, 40, 48, 64, 80], unit: 'layers', end: 'layers' }, true],
  [/draft-(n-max|tokens|amount|max)$|^(draftamount|spec-draft)$/, { values: [1, 2, 3, 4, 5, 6, 8, 10, 12, 16], unit: 'tokens' }, true],
  [/draft-(n-min|min)$/, { values: [0, 1, 2, 3, 4, 5, 6, 8], unit: 'tokens' }, true],
  [/^rope-scale$/, { values: [1, 1.5, 2, 3, 4, 6, 8], notes: { 1: 'off' } }, true],
  [/^rope-freq-base$/, { values: [10000, 20000, 50000, 100000, 200000, 500000, 1000000] }, true],
  [/^rope-freq-scale$/, { values: [0.125, 0.25, 0.375, 0.5, 0.75, 1], notes: { 1: 'off' } }, true],
  [/^(dynatemp-(range|min|max)|thinking-temperature|[\w-]+-temperature)$/, { values: [0, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.5, 2] }, true],
  [/^dry-multiplier$/, { values: [0, 0.1, 0.2, 0.4, 0.6, 0.8, 1, 1.5], notes: OFF }, true],
  [/^dry-base$/, { values: [1.1, 1.25, 1.5, 1.75, 2, 2.5, 3] }, true],
  [/^dry-penalty-last-n$/, { values: [0, 16, 32, 64, 128, 256, 512, 1024, 2048], notes: OFF, unit: 'tokens' }, true],
  [/^(typical|typical-p|tfs|top-a|xtc-(probability|threshold)|[\w-]*(no-speech-thold|vad-threshold|word-thold))$/, share01, true],
  [/^mirostat-lr$/, { values: [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1] }, true],
  [/^mirostat-ent$/, { values: [1, 2, 3, 4, 5, 6, 8, 10] }, true],
  [/^(width|height|hires-width|hires-height)$/, o => (/image|pixel|highres|video/i.test(o.desc || '') ? { values: [256, 384, 512, 640, 768, 1024, 1280, 1536, 2048] } : null), true],
  [/^gpu$/, o => (/\b(share|fraction|offload|0\.\d)/i.test(o.desc || '') || (Array.isArray(o.suggest) && o.suggest.some(x => /^0\.\d/.test(x))) ? share01 : { values: [0, 1, 2, 3], end: 'gpuIndex', notes: { 0: 'the first graphics card' } }), true],
  [/^(gpu-(device|index|idx|id)|device|device-ordinal)$/, { values: [0, 1, 2, 3], end: 'gpuIndex', notes: { 0: 'the first graphics card' } }, true],
  [/^(tp|tp-size|devices|gpus|num-gpus|n-gpus|n-gpu|layer-split|data-parallel-size(-local)?|decode-context-parallel-size|prefill-context-parallel-size)$/, { values: [1, 2, 3, 4, 6, 8], end: 'gpus' }, true],
  [/^([\w-]+-)?steps$/, { values: [1, 2, 4, 8, 12, 20, 25, 30, 40, 50, 75, 100] }, true],
  [/^(cfg-scale|img-cfg-scale|guidance)$/, { values: [1, 1.5, 2, 3, 3.5, 4, 5, 6, 7, 8, 10, 12] }, true],
  [/^(fps|video-fps)$/, { values: [1, 2, 4, 8, 12, 16, 24, 30, 60] }, true],
  [/^(strength|[\w-]*-strength)$/, share01, true],
  [/(^|-)port$|^rpcport$/, { values: [5000, 7000, 8000, 8080, 8081, 8888, 9000, 9090], port: true }, true],
];

const norm = flag => String(flag).replace(/^-+/, '').replace(/^[\w.]*\./, '').toLowerCase().replace(/_/g, '-').replace(/=$/, '');
// What this name is, or null. sure: only names that by themselves say the setting takes a number (or one of the words).
function byName(flag, o = {}, sure = false) {
  const n = norm(flag); const hit = TABLE.find(([re, , wide]) => !(sure && wide) && re.test(n));
  return hit ? (typeof hit[1] === 'function' ? hit[1](o) : hit[1]) : null;
}
// The values for a name alone, and for a list of options: made by lib/ranges.js, so there is one answer everywhere.
const forFlag = (flag, o = {}) => (byName(flag, o, true) ? require('./ranges').forName(flag, o) : null);
const annotate = (options, ctx) => require('./ranges').annotate(options, ctx);

module.exports = { annotate, forFlag, byName, norm, CTX, SECONDS, IDLE, MB, GB, COUNT, doubles };
