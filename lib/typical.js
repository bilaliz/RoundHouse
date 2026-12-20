'use strict';
// Typical values for common options, offered in the drop-down beside a setting. They are matched by the option's name,
// so they work for any engine, including one added later. A plug-in's own "suggest" list wins over these, and the
// box still takes any value typed into it.
const os = require('os');

const K = n => (n >= 1048576 ? `${n / 1048576}M` : `${n / 1024}K`);
// Context sizes from 2K to 1M (newer models take a million tokens), close enough together to fine-tune between them.
// The page drops the ones above what the model was trained for and adds the model's own limit.
const CTX = [2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 160, 192, 256, 320, 384, 512, 640, 768, 896, 1024].map(k => k * 1024);
const ctx = CTX.map(n => [String(n), `${K(n)} tokens`]);
const mib = [1024, 2048, 4096, 8192, 16384].map(n => [String(n), `${n / 1024} GB`]);
const secs = [[60, '1 minute'], [300, '5 minutes'], [900, '15 minutes'], [1800, '30 minutes'], [3600, '1 hour']].map(([n, t]) => [String(n), t]);
const plain = (...v) => v.map(x => (Array.isArray(x) ? [String(x[0]), x[1]] : [String(x), '']));
function threads() {
  const n = os.cpus().length || 8;
  const picks = [...new Set([4, 8, Math.round(n / 2), n].filter(x => x >= 1 && x <= n))].sort((a, b) => a - b);
  return picks.map(x => [String(x), x === n ? 'every processor thread' : x === Math.round(n / 2) ? 'half of them, usually the real cores' : '']);
}

// [name pattern, values]. The name is the flag without its dashes, lower case, with "_" read as "-". First match wins.
const TABLE = [
  [/^(spec-)?(draft-)?(ctx-size|n-ctx|ctx|contextsize|context-size|context-length|max-context|max-model-len|max-seq-len|max-context-length|max-context-tokens|max-ctx|max-ctx-size|context|fit-ctx|cache-size-tokens)$/, () => ctx],
  [/^(n-)?gpu-?layers(-draft)?$|^ngl$|^draftgpulayers$/, () => plain([0, 'all on the CPU'], 16, 32, [999, 'all on the GPU'])],
  [/threads/, threads],
  [/^(u?batch-size|n-batch|blasbatchsize|max-batch-size)$/, () => plain(256, 512, 1024, [2048, 'a common choice'], 4096)],
  [/^(max-num-seqs)$/, () => plain([1, 'one request at a time'], 8, 32, 64, 256)],
  [/^(parallel|np|n-parallel|parallelrequests|num-parallel|max-running|max-concurrent-requests)$/, () => plain([1, 'one request at a time'], 2, 4, 8)],
  [/^(temp|temperature)$/, () => plain([0, 'always the likeliest word'], [0.2, 'precise'], [0.7, 'balanced'], [1, 'the model as trained'], [1.2, 'more varied'])],
  [/^top-?p$/, () => plain(0.8, 0.9, 0.95, [1, 'off'])],
  [/^top-?k$/, () => plain([0, 'off'], 20, 40, 100)],
  [/^min-?p$/, () => plain([0, 'off'], 0.05, 0.1)],
  [/^(repeat|repetition)-penalty$/, () => plain([1, 'off'], 1.05, 1.1, 1.2)],
  [/^(presence|frequency)-penalty$/, () => plain([0, 'off'], 0.5, 1, 1.5)],
  [/^(repeat-last-n|penalty-last-n)$/, () => plain([0, 'off'], 64, 256, 1024)],
  [/^mirostat$/, () => plain([0, 'off'], [1, 'Mirostat'], [2, 'Mirostat 2'])],
  [/^seed$/, o => plain(.../-1/.test(`${o.default ?? ''} ${o.desc || ''}`) ? [[-1, 'different every time']] : [], 0, [42, 'the same result each run'], 1234)],
  [/^(predict|n-predict)$/, () => plain([-1, 'no limit'], 512, 1024, 2048, 4096, 8192)],
  [/^(max-new|max-tokens|max-new-tokens|defaultgenamt|genlimit|default-max-tokens)$/, () => plain(512, 1024, 2048, 4096, 8192)],
  [/^reasoning-budget$/, () => plain([-1, 'no limit'], [0, 'no thinking'])],
  [/(reasoning|thinking)-budget(-tokens)?$/, () => plain([0, 'no thinking'], 1024, 4096, 16384)],
  [/cache-type-[kv]$|^kv-cache-type$/, () => plain(['f16', 'full precision'], ['q8_0', 'half the memory'], 'q5_1', ['q4_0', 'smallest'])],
  [/^gpu-memory-utilization$/, () => plain([0.3, 'a small share'], 0.5, 0.7, [0.9, 'the engine default'], 0.95)],
  [/^(tensor-parallel-size|pipeline-parallel-size)$/, () => plain([1, 'one GPU'], 2, 4)],
  [/^(main-?gpu|sdmaingpu|device-id)$/, () => plain([0, 'the first GPU'], 1)],
  [/^swap-space$/, () => plain([0, 'none'], 4, 8)],
  [/^prio(-batch)?$/, () => plain([0, 'normal'], [1, 'medium'], [2, 'high'], [3, 'realtime'])],
  [/^numa$/, () => plain('distribute', 'isolate', 'numactl')],
  [/^(idle-unload|idle-sleep|sleep-idle-seconds|keep-alive|idle-timeout|unload-after)$/, () => secs],
  [/^(shutdown-)?timeout$/, () => plain([30, '30 seconds'], [60, '1 minute'], [300, '5 minutes'], [600, '10 minutes'], [1800, '30 minutes'])],
  [/(cache|pool|reserve|min-free|vram).*-mib$|^moe-cache-mib$/, () => mib],
  [/^cache-ram$/, () => [['0', 'off'], ...mib]],
  [/^cache-reuse$/, () => plain([0, 'off'], 256)],
];

const norm = flag => String(flag).replace(/^-+/, '').toLowerCase().replace(/_/g, '-');
function forFlag(flag, o = {}) { const n = norm(flag); const hit = TABLE.find(([re]) => re.test(n)); return hit ? hit[1](o) : null; }

// Adds "typical": [[value, note], ...] to each option that takes a typed value and has typical ones.
function annotate(options) {
  return (options || []).map(o => {
    if (!o || o.type === 'bool' || o.type === 'path' || o.choices || o.typical) return o;
    const t = forFlag(o.flag, o) || (o.aliases || []).map(a => forFlag(a, o)).find(Boolean);
    return t ? { ...o, typical: t } : o;
  });
}

module.exports = { annotate, forFlag, CTX };
