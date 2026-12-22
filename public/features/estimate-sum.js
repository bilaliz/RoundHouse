// How much memory a model needs with the settings chosen: the one sum, used by the window ("Needs about 9.8 GB of 24 GB")
// and by the ready-made presets on the server (lib/startpresets, spec section 40), so the two never disagree.
//   weights (times the share of layers on the graphics card)
//   + context cache: 2 × layers × key/value heads × head size × tokens × bytes per value
//   + about 0.8 GB of working memory
// against the memory that is free now. Nothing of the page in it.
(() => {
  const GB = 1024 ** 3, MB = 1048576, OVERHEAD = 0.8 * GB;
  // what is kept free when RoundHouse says that something fits: a twentieth of the free graphics memory
  const MARGIN = 0.95;
  const CTX = ['--ctx-size', '-c', '--max-model-len', '--contextsize', '--max-context', '--context', '--context-length', '--context-size', '--ctx_size', '--n_ctx', '--n-ctx', '--max-seq-len', '--max_seq_len', '--num-ctx', '--max-total-tokens'];
  const KV_BOTH = ['--quantkv', '--kv', '--kv-cache-dtype', '--kv-cache-type', '--cache-type', '--kv_cache_dtype'];
  const KV_K = ['--cache-type-k', '-ctk', ...KV_BOTH], KV_V = ['--cache-type-v', '-ctv', ...KV_BOTH];
  const NGL = ['--n-gpu-layers', '-ngl', '--gpu-layers', '--gpulayers', '--ngl', '--n_gpu_layers'];
  const NO_KV_GPU = ['--no-kv-offload', '-nkvo'];
  const UTIL = ['--gpu-memory-utilization', '--device-memory-utilization', '--gpu_memory_utilization', '--mem-fraction-static'];
  const CPU_MOE = ['--n-cpu-moe', '-ncmoe'], ALL_CPU_MOE = ['--cpu-moe', '-cmoe'];
  // bytes per cached value for each cache type (block types include their scale)
  const BYTES = { f32: 4, fp32: 4, f16: 2, fp16: 2, bf16: 2, half: 2, auto: 2, float16: 2, bfloat16: 2, q8_0: 34 / 32, q8: 34 / 32, int8: 1, fp8: 1, fp8_e4m3: 1, fp8_e5m2: 1, q6_k: 0.82, q5_1: 24 / 32, q5_0: 22 / 32, q4_1: 20 / 32, q4_0: 18 / 32, iq4_nl: 18 / 32, q4: 18 / 32 };
  const gbs = n => `${(n / GB).toFixed(n >= 10 * GB ? 0 : 1)} GB`;

  // every value the user set: the settings plus anything typed under Extra arguments
  function chosen(st) {
    const out = { ...(st.values || {}) };
    const words = [...String(st.extra || '').matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
    for (let k = 0; k < words.length; k++) {
      const w = words[k]; if (!/^-/.test(w)) continue;
      const eq = w.indexOf('=');
      if (eq > 0) out[w.slice(0, eq)] = w.slice(eq + 1);
      else if (words[k + 1] != null && !/^--?[a-z]/i.test(words[k + 1])) out[w] = words[++k];
      else out[w] = true;
    }
    return out;
  }
  // Settings a preset's value cannot stand beside (a plug-in's "unless", spec section 43.6). rules: [{ flag, names }], names:
  // every name of the settings that rule it out. Gives { flag: the name that is switched on } for each value to leave out.
  const OFF = /^(?:off|false|no|none|disabled?|0)?$/i;
  function ruledOut(rules, st) {
    const out = {}; if (!rules || !rules.length) return out; const all = chosen(st);
    for (const r of rules) { const hit = r.names.find(n => all[n] != null && !OFF.test(String(all[n]).trim())); if (hit) out[r.flag] = hit; }
    return out;
  }
  const namesOf = (st, flag) => { const o = (st.options || []).find(x => x.flag === flag || (x.aliases || []).includes(flag)); return o ? [o.flag, ...(o.aliases || [])] : [flag]; };
  function pick(st, vals, flags) {
    for (const [k, v] of Object.entries(vals)) if (v !== '' && v != null && v !== false && namesOf(st, k).some(n => flags.includes(n))) return { v, set: true, known: true };
    const o = (st.options || []).find(x => [x.flag, ...(x.aliases || [])].some(n => flags.includes(n)));
    return o ? { v: o.default, set: false, known: true } : { v: undefined, set: false, known: false };
  }
  // the cache of one token, in bytes, for a key and a value type of so many bytes each. rough: by a rule of thumb.
  function perToken(shape, layers, kb, vb) {
    if (shape && shape.mla && (shape.kvLayers || layers)) return { bytes: (shape.kvLayers || layers) * shape.mla * kb, rough: false };
    if (shape && shape.kvHeads && (shape.kvLayers || layers)) return { bytes: (shape.kvLayers || layers) * shape.kvHeads * ((shape.keyLen || 128) * kb + (shape.valLen || shape.keyLen || 128) * vb), rough: false };
    return { bytes: (layers || 32) * 1024 * (kb + vb), rough: true };       // rule of thumb: 8 key/value heads of 128
  }
  // The same for a shape, by the cache type's name: { bytes a token, fixed: bytes whatever the context is, type, rough }. A
  // model file that lists its own cache types (shape.kv, lib/basaltfile.js) is worked out from those.
  function cacheOf(shape, layers, k, v) {
    const own = shape && shape.kv;
    if (own) { const type = own.types && own.types[k] ? k : own.own; const part = (own.types && own.types[type]) || 1; return { bytes: own.token * part + (own.index || 0), fixed: own.fixed || 0, type, rough: !own.types }; }
    return { ...perToken(shape, layers, BYTES[k] || 2, BYTES[v] || 2), fixed: 0, type: null };
  }
  // Whether an engine shortens a context nobody set until the model fits: llama.cpp's --fit ("whether to adjust unset
  // arguments to fit in device memory", on by default) with --fit-ctx, the least it goes to, known by those two settings.
  const FIT = ['--fit'], FIT_CTX = ['--fit-ctx'], FIT_KEEP = ['--fit-target'];
  function shortens(st, vals) {
    const f = pick(st, vals, FIT), least = pick(st, vals, FIT_CTX); if (!f.known || !least.known || (f.set && /^(off|false|0)$/i.test(String(f.v)))) return null;
    return { least: parseInt(least.v, 10) || 4096, keep: (parseInt(pick(st, vals, FIT_KEEP).v, 10) || 1024) * MB };
  }
  // Whether it maps the model's file into memory, so that what fits nowhere is read from the disk while it answers:
  // llama.cpp's --load-mode (auto, its default, maps it), or the older --no-mmap that turns it off.
  function mapsFile(st, vals = chosen(st)) {
    const l = pick(st, vals, ['--load-mode']); if (l.known) return !l.v || /^(auto|mmap)$/i.test(String(l.v));
    const o = pick(st, vals, ['--no-mmap']); return o.known && !o.set;
  }
  const isRough = shape => !shape || !shape.kvHeads || !shape.layers || !!shape.ssm || !!shape.slidingWindow;

  // The graphics memory one start can use, from the cards there are. An engine with a setting for how it divides a model
  // over the cards (llama.cpp's --split-mode, --tensor-split) uses all of them by itself; one that takes the number of
  // cards (--tensor-parallel-size) uses that many, each for an equal part; every other one uses the first card.
  // cards: [{ totalMb, freeMb }]. Gives { totalMb, freeMb, cards } or null without a card.
  const TP = ['--tensor-parallel-size', '--tp-size'];
  function cardFor(cards, st) {
    const list = (cards || []).filter(c => c && c.totalMb > 0); if (!list.length) return null;
    const has = names => (st.options || []).some(o => [o.flag, ...(o.aliases || [])].some(n => names.includes(n))); const vals = chosen(st);
    if (list.length > 1 && has(['--split-mode', '--tensor-split']) && String(pick(st, vals, ['--split-mode']).v || '').toLowerCase() !== 'none') return { totalMb: list.reduce((a, c) => a + c.totalMb, 0), freeMb: list.reduce((a, c) => a + c.freeMb, 0), cards: list.length };
    const n = Math.min(list.length, Math.max(1, parseInt(pick(st, vals, TP).v, 10) || 1));
    if (n > 1) return { totalMb: n * Math.min(...list.slice(0, n).map(c => c.totalMb)), freeMb: n * Math.min(...list.slice(0, n).map(c => c.freeMb)), cards: n };
    return { totalMb: list[0].totalMb, freeMb: list[0].freeMb, cards: 1 };
  }

  // model: { size, meta }; shape: lib/features/estimate.js; st: { values, extra, options }; service: a service engine;
  // card: { totalMb, freeMb } or null; ram: { totalMb, freeMb } or null; overhead: working memory, when a past run showed
  // that it takes more; roles: the engine's flags for { context, kvType, gpuLayers, gpuMemory } where they are known;
  // setup: { context, kv } of the engine's own settings file for this model, where it has one, or { missing: true } when that
  // still has to be made; how: { offload, disk }, what the engine does with a model larger than the card (section 40.1).
  // "place" says where it ends up: card | tight | ram (the rest in main memory) | disk (read from there while it answers) | no.
  function compute({ model, shape = null, st, service = false, card = null, ram = null, overhead = OVERHEAD, roles = {}, setup = null, how = null }) {
    const F = (id, list) => (roles[id] && roles[id].length ? [...roles[id], ...list] : list);
    const total = card ? card.totalMb * MB : 0, free = card ? card.freeMb * MB : 0;
    const vals = chosen(st);
    let rough = isRough(shape);
    const trained = (shape && shape.ctxTrain) || (model.meta && model.meta.ctx) || null;

    // context length: what was set, else the engine's own default, else all the model was trained for
    const c = pick(st, vals, F('context', CTX)); const size = v => { const m = /^\s*(\d+)\s*k\s*$/i.exec(String(v)); return m ? +m[1] * 1024 : parseInt(v, 10); };
    let ctx = size(c.v), ctxNote = '';
    const mine = c.set && ctx > 0;                             // somebody set it, here or at the setup
    if (!mine && setup && setup.context > 0) { ctx = setup.context; ctxNote = 'from its setup'; }
    else if (!mine && setup && setup.missing) { ctx = 0; ctxNote = 'chosen at its setup'; }
    else if (!(ctx > 0)) {
      if (service) { ctx = 4096; ctxNote = 'the app\'s own setting, guessed'; rough = true; }
      else { ctx = trained || 4096; ctxNote = trained ? 'all it was trained for' : 'a guess'; if (!trained) rough = true; }
    } else if (!c.set) ctxNote = 'its default';
    // cache type, for keys and for values
    const from = setup && setup.kv && !Object.keys(vals).some(f => KV_BOTH.includes(f)) ? String(setup.kv).toLowerCase() : null;
    const ty = flags => { if (from) return { t: BYTES[from] ? from : 'f16', b: BYTES[from] || 2 }; const x = pick(st, vals, flags); const t = String(x.v || 'f16').toLowerCase(); return { t: BYTES[t] ? t : 'f16', b: BYTES[t] || 2 }; };
    const kvR = roles.kvType || []; const k = ty(kvR.length ? [kvR[0], ...KV_K] : KV_K), v = ty(kvR.length ? [kvR[1] || kvR[0], ...KV_V] : KV_V);
    // layers on the GPU
    const layers = (shape && shape.layers) || (model.meta && model.meta.layers) || null;
    const g = pick(st, vals, F('gpuLayers', NGL)); let frac = card ? 1 : 0, nglNote = '';
    const n = parseInt(g.v, 10);
    if (card && g.set && /^\d+$/.test(String(g.v).trim())) {
      if (n === 0) frac = 0;
      else if (layers && n < layers) { frac = n / layers; nglNote = `${n} of ${layers} layers`; }
      else if (!layers && n < 200) { rough = true; nglNote = `${n} layers`; frac = 0.5; }
    }
    const kvOnGpu = !Object.keys(vals).some(f => NO_KV_GPU.includes(f)) && !/lowvram/i.test(String(vals['--usecuda'] || vals['--usecublas'] || ''));

    if (shape && shape.kv) { const t = String(from || pick(st, vals, KV_BOTH).v || '').toLowerCase(); k.t = v.t = cacheOf(shape, layers, t).type; }
    const per = cacheOf(shape, layers, k.t, v.t); if (per.rough) rough = true;
    const weights = (shape && shape.loads) || model.size || 0;
    // the experts of a mixture-of-experts model kept in main memory
    let away = 0; const xb = ((shape && shape.expertShare) || 0) * weights;
    if (xb && frac > 0) { const some = pick(st, vals, CPU_MOE), all = pick(st, vals, ALL_CPU_MOE); if (all.set) away = xb; else if (some.set && layers && +some.v > 0) away = xb * Math.min(1, +some.v / layers); }

    // a context nobody set, on an engine that shortens it until it fits
    const auto = card && frac > 0 && !mine && !setup && shortens(st, vals); let fitted = false;
    if (auto && ctx > auto.least) { const n = Math.floor((free - auto.keep - weights * frac + away * frac - overhead - per.fixed) / per.bytes / 256) * 256; if (n < ctx) { ctx = Math.max(auto.least, n); fitted = true; ctxNote = 'shortened to fit'; } }
    const kv = per.bytes * ctx + (ctx ? per.fixed : 0);

    const util = pick(st, vals, F('gpuMemory', UTIL));
    if (util.known && !service && card) {                      // vLLM and the like take a fixed share of the card
      const share = parseFloat(util.v) > 0 && parseFloat(util.v) <= 1 ? parseFloat(util.v) : 0.9;
      // SGLang's share is for the weights and the cache; the working memory comes on top of it
      const fixed = (st.options || []).some(o => [o.flag, ...(o.aliases || [])].includes('--mem-fraction-static'));
      const reserve = share * total, need = weights + kv + (fixed ? 0 : overhead), takes = reserve + (fixed ? overhead : 0);
      return { kind: 'reserve', share, reserve, need, total, free, fits: takes <= free && need <= reserve * 1.0001, tight: takes <= free && need > reserve * 0.9, rough, ctx, ctxNote, k, v, weights, kv, overhead, onGpu: true };
    }
    if (frac === 0) {
      const freeRam = ram ? ram.freeMb * MB : 0;
      const need = weights + kv + overhead / 2;
      return { kind: 'cpu', need, freeRam, totalRam: ram ? ram.totalMb * MB : 0, fits: !ram || need <= freeRam, rough, ctx, ctxNote, k, v, weights, kv, overhead: overhead / 2, onGpu: false };
    }
    const gpuNeed = weights * frac - away * frac + (kvOnGpu ? kv * frac : 0) + overhead;
    const cpuPart = weights * (1 - frac) + away * frac + (kvOnGpu ? kv * (1 - frac) : kv);
    // larger than what is free: an engine that keeps the rest in main memory, or reads it from the disk, still starts, as
    // long as nobody put more on the card than it holds, and the cache itself has room
    const fits = gpuNeed <= free * (fitted ? 1 : MARGIN), tight = !fits && gpuNeed <= free; let place = fits ? 'card' : tight ? 'tight' : 'no';
    const forced = g.set && !/^(auto|-\d+)$/i.test(String(g.v).trim()) && !(n < (layers || 0));
    if (place === 'no' && how && how.offload === 'auto' && !forced && !(shape && shape.source === 'basalt' && !shape.experts)) {
      const ramFree = ram ? ram.freeMb * MB * 0.9 : Infinity; const onCard = (kvOnGpu ? kv : 0) + overhead <= free * MARGIN;
      if (onCard || g.known) { if (gpuNeed + cpuPart - free * MARGIN <= ramFree) place = 'ram'; else if ((how.disk || mapsFile(st, vals)) && kv + overhead <= free * MARGIN + (g.known ? ramFree : 0)) place = 'disk'; }
    }
    return { kind: 'gpu', place, fitted, need: gpuNeed, cpuPart, total, free, fits, tight, rough, ctx, ctxNote, k, v, weights: weights * frac - away * frac, kv: kvOnGpu ? kv * frac : 0, kvAll: kv, kvOnGpu, frac, nglNote, overhead, onGpu: true };
  }

  const api = { GB, MB, OVERHEAD, MARGIN, BYTES, compute, cardFor, TP, perToken, cacheOf, mapsFile, isRough, chosen, ruledOut, gbs };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SBFit = api;
})();
