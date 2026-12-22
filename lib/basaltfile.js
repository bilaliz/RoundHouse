'use strict';
// What a .basalt model says about itself: how long a context it was trained for, its layers, and what its conversation
// cache takes per token. Only the table at the start of the file and its "meta" section (JSON) are read, never the weights.
// The layout is Basalt's own include/basalt/core/model_format.hpp (file versions 2 and 3, read 2026-12-21): a 64-byte
// header (8 bytes "BASALTMF", u32 version, u32 number of sections, u64 file size, u8 part, u8 more parts), then 128 bytes
// a section (64 name, u64 offset, u64 bytes, 32 sha256, u8 part), all within the first 64 KB. "meta" holds "gguf_kv", the
// model's GGUF keys by name, and "tensors", the size of each tensor.
const fs = require('fs');

const HEAD = 65536, MOST_META = 64 << 20;
const nums = v => typeof v === 'number' && Number.isFinite(v) && v > 0;

// The cache types each model takes ("--kv"; it refuses another model's) and their size against fp16, by the architecture
// its file names. From Basalt's docs/configuration/index.md and docs/models/{museglimmer,qwen4-35b-a3b,qwen38-27b,mistral5,
// gemma4}.md, read 2026-12-21. k8v4 and k8v5 are left out: nothing here chooses them. A model that is not in this list
// keeps the type Basalt gives it, counted as fp16, the largest of them.
//   index: the sparse-attention keys beside the cache, one byte each, the same for every type
//   token, fixed: bytes a token for the whole model, and bytes whatever the context is, where the documentation gives those
//   instead (106 MiB for 16,384 tokens, and 201 MiB of state)
const KV = {
  museglimmer: { types: { fp16: 1, int8: 272 / 512, fp8: 1 / 2, nvfp4: 144 / 512 }, own: 'fp16' },
  qwen4exp: { types: { fp16: 1, int8: 1056 / 2048, nvfp4: 576 / 2048 }, own: 'fp16' },
  qwen35: { types: { fp16: 1, int8: 33 / 64, nvfp4: 18 / 64 }, own: 'fp16' },
  gemma4: { types: { fp16: 1, fp8: 1 / 2 }, own: 'fp16' },
  mistral5: { types: { fp8: 1, int8: 1 }, own: 'fp8', token: 106 * 1048576 / 16384, fixed: 201 * 1048576 },
};

function read(fd, at, n) { const b = Buffer.alloc(n); let got = 0; while (got < n) { const r = fs.readSync(fd, b, got, n - got, at + got); if (!r) break; got += r; } return b.subarray(0, got); }

// { sections: { name: { offset, bytes, part } }, meta } or null when it is not such a file or is not whole.
function open(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size; const b = read(fd, 0, Math.min(HEAD, size));
    if (b.length < 64 || b.toString('latin1', 0, 8) !== 'BASALTMF' || ![2, 3].includes(b.readUInt32LE(8)) || b[24] !== 0) return null;
    const n = b.readUInt32LE(12); if (!n || 64 + n * 128 > b.length) return null;
    const sections = Object.create(null);
    for (let i = 0; i < n; i++) { const o = 64 + i * 128; sections[b.toString('latin1', o, o + 64).split('\0')[0]] = { offset: Number(b.readBigUInt64LE(o + 64)), bytes: Number(b.readBigUInt64LE(o + 72)), part: b.readUInt32LE(8) === 3 ? b[o + 112] : 0 }; }
    const m = sections.meta; let from = fd, end = size, other = null;
    if (!m || m.bytes > MOST_META) return null;
    try {
      if (m.part) { const next = file.replace(/-01(\.basalt)$/i, `-${String(m.part + 1).padStart(2, '0')}$1`); if (next === file) return null; other = from = fs.openSync(next, 'r'); end = fs.fstatSync(from).size; }
      if (m.offset + m.bytes > end) return null;
      const meta = JSON.parse(read(from, m.offset, m.bytes).toString('utf8'));
      return meta && typeof meta === 'object' && meta.gguf_kv && typeof meta.gguf_kv === 'object' ? { sections, meta } : null;
    } finally { if (other !== null) fs.closeSync(other); }
  } finally { fs.closeSync(fd); }
}

// The shape lib/features/estimate.js gives for a model, with "kv" for its cache types and "loads", the bytes that go into
// memory: not the pages that stay on the disk (the per-layer embedding table, which Basalt reads from there), the picture
// reader (on the card only while it reads one) and the tokenizer.
function shape(file) {
  const f = open(file); if (!f) return null;
  const { sections: S, meta } = f; const kv = meta.gguf_kv; const arch = String(kv['general.architecture'] || ''); const g = k => kv[`${arch}.${k}`];
  const layers = nums(g('block_count')) ? g('block_count') : null; const heads = nums(g('attention.head_count')) ? g('attention.head_count') : null;
  const embd = nums(g('embedding_length')) ? g('embedding_length') : null; const kvHeads = nums(g('attention.head_count_kv')) ? g('attention.head_count_kv') : heads;
  const keyLen = nums(g('attention.key_length')) ? g('attention.key_length') : embd && heads ? embd / heads : null; const valLen = nums(g('attention.value_length')) ? g('attention.value_length') : keyLen;
  // which layers keep every token: not the recurrent ones, and not the ones that look at a window only
  const flags = k => (Array.isArray(g(k)) && g(k).length === layers ? g(k) : null);
  const recurrent = flags('attention.recurrent_layers'), windowed = flags('attention.sliding_window_pattern');
  const every = nums(g('full_attention_interval')) ? g('full_attention_interval') : null;
  const kvLayers = recurrent ? recurrent.filter(x => !x).length : windowed ? windowed.filter(x => !x).length : every && layers ? Math.floor(layers / every) : layers;
  const cell = kvHeads && keyLen ? kvHeads * (keyLen + valLen) * 2 : null;               // one layer, one token, in fp16
  const T = Object.prototype.hasOwnProperty.call(KV, arch) ? KV[arch] : null;
  const ratio = nums(g('attention.indexer.key_length')) && nums(g('attention.indexer.head_count')) ? Math.max(1, ...(Array.isArray(g('attention.compress_ratios')) ? g('attention.compress_ratios').filter(nums) : [])) : 0;
  const index = ratio ? g('attention.indexer.head_count') * g('attention.indexer.key_length') / ratio * (kvLayers || 0) : 0;
  const token = T && T.token ? T.token : cell && kvLayers ? cell * kvLayers : null;
  // a window layer keeps twice its window, in fp16, whatever the context is
  const fixed = windowed && cell && nums(g('attention.sliding_window')) ? windowed.filter(Boolean).length * 2 * g('attention.sliding_window') * cell : 0;
  const t = meta.tensors && typeof meta.tensors === 'object' ? meta.tensors['per_layer_token_embd.weight'] : null;
  const loads = Object.entries(S).filter(([n]) => n !== 'meta' && !/^(tokenizer|vision)\//.test(n)).reduce((a, [, s]) => a + s.bytes, 0) - (t && nums(t.bytes) ? t.bytes : 0);
  const experts = nums(g('expert_count')) ? g('expert_count') : null; const x = S.experts ? S.experts.bytes : 0;
  const sampling = {}; for (const [a, k] of [['temperature', 'temp'], ['top_k', 'top_k'], ['top_p', 'top_p'], ['min_p', 'min_p'], ['repetition_penalty', 'penalty_repeat']]) { const v = kv[`general.sampling.${k}`]; if (typeof v === 'number' && Number.isFinite(v)) sampling[a] = +v.toPrecision(6); }   // (kept in 32 bits: 0.95 is written 0.949999988)
  return { source: 'basalt', arch, layers, kvLayers, heads, kvHeads, keyLen, valLen, embd, ctxTrain: nums(g('context_length')) ? g('context_length') : null, slidingWindow: null, mla: null, ssm: false, experts,
    ...(experts && x && loads > x ? { expertShare: x / loads } : {}), ...(loads > 0 ? { loads } : {}), ...(Object.keys(sampling).length ? { sampling } : {}),
    ...(token ? { kv: { token, index: T && T.token ? 0 : index, fixed: (T && T.fixed) || fixed, types: T ? T.types : null, own: T ? T.own : 'fp16' } } : {}) };
}

module.exports = { open, shape, KV };
