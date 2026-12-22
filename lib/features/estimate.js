// Memory estimate before starting: the shape of a model that decides how much its context needs (layers, attention heads,
// head size), read from the GGUF header or a Hugging Face folder's config.json. The window does the sum as settings change.
'use strict';
const fs = require('fs');
const path = require('path');

// Reads the GGUF key/value header until the tensor list, in pieces, so a long token list does not stop it.
function ggufShape(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size; const LIMIT = Math.min(size, 64 << 20);
    let buf = Buffer.alloc(0), base = 0;                   // buf holds the file from "base"
    const need = (o, n) => {
      if (o + n <= base + buf.length) return;
      if (o + n > LIMIT) throw new Error('short');
      const want = Math.max(o + n - base, buf.length * 2, 1 << 20); const nb = Buffer.alloc(Math.min(want, LIMIT - base));
      fs.readSync(fd, nb, 0, nb.length, base); buf = nb;
    };
    let o = 0;
    const u32 = () => { need(o, 4); const v = buf.readUInt32LE(o - base); o += 4; return v; };
    const u64 = () => { need(o, 8); const v = Number(buf.readBigUInt64LE(o - base)); o += 8; return v; };
    const str = () => { const n = u64(); need(o, n); const s = buf.toString('utf8', o - base, o - base + n); o += n; return s; };
    const skipStr = () => { const n = u64(); o += n; };
    const SZ = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
    const num = t => { need(o, SZ[t]); const a = o - base; o += SZ[t];
      return t === 0 ? buf.readUInt8(a) : t === 1 ? buf.readInt8(a) : t === 2 ? buf.readUInt16LE(a) : t === 3 ? buf.readInt16LE(a) : t === 4 ? buf.readUInt32LE(a) : t === 5 ? buf.readInt32LE(a)
        : t === 6 ? buf.readFloatLE(a) : t === 7 ? !!buf[a] : t === 10 ? Number(buf.readBigUInt64LE(a)) : t === 11 ? Number(buf.readBigInt64LE(a)) : buf.readDoubleLE(a); };
    need(0, 24);
    if (buf.toString('latin1', 0, 4) !== 'GGUF') return null;
    o = 8; const tensors = u64(); const count = u64();
    const kv = {};
    for (let i = 0; i < count; i++) {
      const key = str(); const t = u32();
      if (t === 8) { if (/^general\.architecture$/.test(key)) kv[key] = str(); else skipStr(); }
      else if (t === 9) {
        const it = u32(); const n = u64();
        const small = it !== 8 && n <= 1024 && /\.(head_count|head_count_kv|attention\.sliding_window_pattern)$/.test(key);
        if (small) { const a = []; for (let k = 0; k < n; k++) a.push(num(it)); kv[key] = a; }
        else if (it === 8) { for (let k = 0; k < n; k++) skipStr(); }
        else o += n * SZ[it];
      } else kv[key] = num(t);
    }
    const arch = kv['general.architecture']; if (!arch) return null;
    // how much of the file is the experts of a mixture-of-experts model (each tensor's place in the file gives its size)
    let expertShare = null;
    if (kv[`${arch}.expert_count`] > 0 && tensors > 1 && tensors < 100000) {
      try {
        const at = [];
        for (let i = 0; i < tensors; i++) { const name = str(); const dims = u32(); if (dims > 8) throw new Error('odd'); for (let d = 0; d < dims; d++) u64(); u32(); at.push({ x: /_exps\./.test(name), at: u64() }); }
        at.sort((a, b) => a.at - b.at); let all = 0, exps = 0; const mean = at[at.length - 1].at / (at.length - 1);
        at.forEach((t, i) => { const n = i + 1 < at.length ? at[i + 1].at - t.at : mean; all += n; if (t.x) exps += n; });
        if (all > 0) expertShare = exps / all;
      } catch { expertShare = null; }
    }
    // the answer settings the model's makers put in the file (general.sampling.*)
    const S = k => { const v = kv[`general.sampling.${k}`]; return typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10000) / 10000 : undefined; };
    const sampling = Object.fromEntries(Object.entries({ temperature: S('temp'), top_k: S('top_k'), top_p: S('top_p'), min_p: S('min_p'), repetition_penalty: S('penalty_repeat') }).filter(([, v]) => v !== undefined));
    const g = k => kv[`${arch}.${k}`];
    const first = v => (Array.isArray(v) ? v : [v]);
    const layers = g('block_count');
    const heads = first(g('attention.head_count')).filter(x => x > 0);
    const kvHeadsArr = first(g('attention.head_count_kv') ?? g('attention.head_count'));
    // per layer: hybrid models list 0 key/value heads for the layers that have no attention, which then hold no cache
    const kvLayers = Array.isArray(g('attention.head_count_kv')) ? kvHeadsArr.filter(x => x > 0).length : layers;
    const kvHeads = kvHeadsArr.filter(x => x > 0).length ? Math.max(...kvHeadsArr.filter(x => x > 0)) : null;
    const embd = g('embedding_length');
    const keyLen = g('attention.key_length') || (embd && heads[0] ? embd / heads[0] : null);
    const valLen = g('attention.value_length') || keyLen;
    const mla = g('attention.kv_lora_rank');                 // DeepSeek-style: one small latent per token instead of full heads
    return { source: 'gguf', arch, layers: layers || null, kvLayers: kvLayers || layers || null, heads: heads[0] || null, kvHeads, keyLen, valLen, embd: embd || null,
      ctxTrain: g('context_length') || null, slidingWindow: g('attention.sliding_window') || null, mla: mla ? mla + (g('rope.dimension_count') || 64) : null,
      ssm: Object.keys(kv).some(k => k.startsWith(`${arch}.ssm.`)), experts: g('expert_count') || null, ...(expertShare != null ? { expertShare } : {}), ...(Object.keys(sampling).length ? { sampling } : {}) };
  } finally { fs.closeSync(fd); }
}

function configShape(dir) {
  let cfg; try { cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch { return null; }
  const c = cfg.text_config && cfg.text_config.num_hidden_layers ? { ...cfg, ...cfg.text_config } : cfg;
  const layers = c.num_hidden_layers || c.n_layer || c.num_layers; const heads = c.num_attention_heads || c.n_head;
  const kvHeads = c.num_key_value_heads || c.multi_query_group_num || heads; const embd = c.hidden_size || c.n_embd;
  const headDim = c.head_dim || (embd && heads ? embd / heads : null);
  const dtype = String(c.torch_dtype || c.dtype || '').toLowerCase();
  return { source: 'config', arch: c.model_type || null, layers: layers || null, kvLayers: layers || null, heads: heads || null, kvHeads: kvHeads || null, keyLen: headDim, valLen: headDim, embd: embd || null,
    ctxTrain: c.max_position_embeddings || null, slidingWindow: c.use_sliding_window === false ? null : c.sliding_window || null, mla: c.kv_lora_rank ? c.kv_lora_rank + (c.qk_rope_head_dim || 64) : null,
    ssm: !!(c.ssm_cfg || c.mamba_d_state || /mamba|jamba|next/i.test(c.model_type || '')), weightBytes: /float32/.test(dtype) ? 4 : 2, experts: c.num_local_experts || c.num_experts || c.n_routed_experts || c.moe_num_experts || null };
}
// The answer settings a model's makers ship beside it (generation_config.json), as numbers.
function samplingOf(dir) {
  let g; try { const f = path.join(dir, 'generation_config.json'); if (fs.statSync(f).size > 1 << 20) return null; g = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
  if (!g || typeof g !== 'object' || g.do_sample === false) return null;
  const out = {}; for (const k of ['temperature', 'top_k', 'top_p', 'min_p', 'repetition_penalty']) if (typeof g[k] === 'number' && Number.isFinite(g[k])) out[k] = g[k];
  return Object.keys(out).length ? out : null;
}
// The shape of a library model, read once per file: null when it has none RoundHouse can read.
const cache = new Map();
function shapeOf(model) {
  if (!model || !model.file) return null;
  let st; try { st = fs.statSync(model.file); } catch { return null; }
  const key = `${model.file}|${st.mtimeMs}`; if (cache.has(key)) return cache.get(key);
  let s = null;
  // any other file is asked too: some engines' own files are GGUF inside (anything else gives null after four bytes)
  try { s = model.format === 'basalt' ? require('../basaltfile').shape(model.file) : st.isDirectory() ? configShape(model.file) : ggufShape(model.file); } catch { s = null; }
  if (st.isDirectory()) { const g = samplingOf(model.file); if (g) s = { ...(s || {}), sampling: g }; }
  cache.set(key, s); return s;
}

module.exports = ctx => {
  return {
    shape: model => (model && model.file ? shapeOf(model) : null),
    api: async ({ p, M, res }) => {
      if (p[0] !== 'estimate') return false;
      if (p[1] === 'model' && p[2] && M === 'GET') {
        const model = ctx.lib().models.find(x => x.id === p[2]);
        if (!model) { ctx.fail(res, 404, 'That model is no longer in the library.'); return true; }
        ctx.send(res, 200, { id: model.id, size: model.size, format: model.format, shape: model.file ? shapeOf(model) : null });
        return true;
      }
      ctx.fail(res, 404, 'Not found.');
      return true;
    },
  };
};
module.exports.shapeOf = shapeOf;
module.exports.ggufShape = ggufShape;
