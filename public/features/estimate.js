// Memory estimate in the start sheet: "Needs about 9.8 GB of 24 GB · fits", updated as the settings change.
// weights (times the share of layers on the GPU) + context cache (2 × layers × key/value heads × head size × tokens ×
// bytes per value) + about 0.8 GB of working memory, against the free graphics memory now.
(() => {
  const GB = 1024 ** 3, OVERHEAD = 0.8 * GB;
  const CTX = ['--ctx-size', '-c', '--max-model-len', '--contextsize', '--max-context', '--context', '--context-length', '--context-size', '--ctx_size', '--n_ctx', '--n-ctx', '--max-seq-len', '--max_seq_len', '--num-ctx', '--max-total-tokens'];
  const KV_BOTH = ['--quantkv', '--kv', '--kv-cache-dtype', '--kv-cache-type', '--cache-type', '--kv_cache_dtype'];
  const KV_K = ['--cache-type-k', '-ctk', ...KV_BOTH], KV_V = ['--cache-type-v', '-ctv', ...KV_BOTH];
  const NGL = ['--n-gpu-layers', '-ngl', '--gpu-layers', '--gpulayers', '--ngl', '--n_gpu_layers'];
  const NO_KV_GPU = ['--no-kv-offload', '-nkvo'];
  const UTIL = ['--gpu-memory-utilization', '--device-memory-utilization', '--gpu_memory_utilization', '--mem-fraction-static'];
  // bytes per cached value for each cache type (block types include their scale)
  const BYTES = { f32: 4, fp32: 4, f16: 2, fp16: 2, bf16: 2, half: 2, auto: 2, float16: 2, bfloat16: 2, q8_0: 34 / 32, q8: 34 / 32, int8: 1, fp8: 1, fp8_e4m3: 1, fp8_e5m2: 1, q6_k: 0.82, q5_1: 24 / 32, q5_0: 22 / 32, q4_1: 20 / 32, q4_0: 18 / 32, iq4_nl: 18 / 32, q4: 18 / 32 };
  const shapes = new Map();
  const sheets = new WeakMap();          // st -> the element's compute function, for the check before Start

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
  const namesOf = (st, flag) => { const o = (st.options || []).find(x => x.flag === flag || (x.aliases || []).includes(flag)); return o ? [o.flag, ...(o.aliases || [])] : [flag]; };
  function pick(st, vals, flags) {
    for (const [k, v] of Object.entries(vals)) if (v !== '' && v != null && v !== false && namesOf(st, k).some(n => flags.includes(n))) return { v, set: true, known: true };
    const o = (st.options || []).find(x => [x.flag, ...(x.aliases || [])].some(n => flags.includes(n)));
    return o ? { v: o.default, set: false, known: true } : { v: undefined, set: false, known: false };
  }

  function compute(model, st) {
    const sh = shapes.get(model.id); const shape = sh && sh.shape;
    const gpu = S.status.gpus[0]; if (!gpu || !st.engine) return null;
    const total = gpu.totalMb * 1048576, free = (gpu.totalMb - gpu.usedMb) * 1048576;
    const vals = chosen(st); const service = st.engine.kind === 'service';
    let rough = !shape || !shape.kvHeads || !shape.layers || !!shape.ssm || !!shape.slidingWindow;
    const trained = (shape && shape.ctxTrain) || (model.meta && model.meta.ctx) || null;

    // context length: what was set, else the engine's own default, else all the model was trained for
    const c = pick(st, vals, CTX); let ctx = parseInt(c.v, 10), ctxNote = '';
    if (!(ctx > 0)) {
      const d = c.set ? NaN : parseInt(c.v, 10);
      if (!c.set && d > 0) { ctx = d; ctxNote = 'its default'; }
      else if (service) { ctx = 4096; ctxNote = 'the app\'s own setting, guessed'; rough = true; }
      else { ctx = trained || 4096; ctxNote = trained ? 'all it was trained for' : 'a guess'; if (!trained) rough = true; }
    }
    // cache type, for keys and for values
    const ty = flags => { const x = pick(st, vals, flags); const t = String(x.v || 'f16').toLowerCase(); return { t: BYTES[t] ? t : 'f16', b: BYTES[t] || 2 }; };
    const k = ty(KV_K), v = ty(KV_V);
    // layers on the GPU
    const layers = (shape && shape.layers) || (model.meta && model.meta.layers) || null;
    const g = pick(st, vals, NGL); let frac = 1, nglNote = '';
    const n = parseInt(g.v, 10);
    if (g.set && /^\d+$/.test(String(g.v).trim())) {
      if (n === 0) frac = 0;
      else if (layers && n < layers) { frac = n / layers; nglNote = `${n} of ${layers} layers`; }
      else if (!layers && n < 200) { rough = true; nglNote = `${n} layers`; frac = 0.5; }
    }
    const kvOnGpu = !Object.keys(vals).some(f => NO_KV_GPU.includes(f)) && !/lowvram/i.test(String(vals['--usecuda'] || vals['--usecublas'] || ''));

    // the cache: per token, every attention layer keeps a key and a value for each key/value head
    let perToken;
    if (shape && shape.mla) perToken = (shape.kvLayers || layers) * shape.mla * k.b;
    else if (shape && shape.kvHeads && (shape.kvLayers || layers)) perToken = (shape.kvLayers || layers) * shape.kvHeads * ((shape.keyLen || 128) * k.b + (shape.valLen || shape.keyLen || 128) * v.b);
    else { perToken = (layers || 32) * 1024 * (k.b + v.b); rough = true; }   // rule of thumb: 8 key/value heads of 128
    const kv = perToken * ctx;
    const weights = model.size || 0;

    const util = pick(st, vals, UTIL);
    if (util.known && !service) {                             // vLLM and the like take a fixed share of the card
      const share = parseFloat(util.v) > 0 && parseFloat(util.v) <= 1 ? parseFloat(util.v) : 0.9;
      const need = weights + kv + OVERHEAD, reserve = share * total;
      return { kind: 'reserve', share, reserve, need, total, free, fits: reserve <= free && need <= reserve, tight: reserve <= free && need > reserve * 0.9, rough, ctx, ctxNote, k, v, weights, kv, onGpu: true };
    }
    if (frac === 0) {
      const ram = S.status.ram; const freeRam = ram ? ram.freeMb * 1048576 : 0;
      const need = weights + kv + OVERHEAD / 2;
      return { kind: 'cpu', need, freeRam, totalRam: ram ? ram.totalMb * 1048576 : 0, fits: !ram || need <= freeRam, rough, ctx, ctxNote, k, v, weights, kv, onGpu: false };
    }
    const gpuNeed = weights * frac + (kvOnGpu ? kv * frac : 0) + OVERHEAD;
    const cpuPart = weights * (1 - frac) + (kvOnGpu ? kv * (1 - frac) : kv);
    return { kind: 'gpu', need: gpuNeed, cpuPart, total, free, fits: gpuNeed <= free * 0.95, tight: gpuNeed > free * 0.95 && gpuNeed <= free, rough, ctx, ctxNote, k, v, weights: weights * frac, kv: kvOnGpu ? kv * frac : 0, kvAll: kv, kvOnGpu, frac, nglNote, onGpu: true };
  }

  function paint(el, e) {
    if (!e) { put(el, ); el.hidden = true; return; }
    el.hidden = false;
    const cache = e.k.t === e.v.t ? e.k.t : `${e.k.t} and ${e.v.t}`;
    const ctxText = `${kctx(e.ctx)} tokens${e.ctxNote ? `, ${e.ctxNote}` : ''}`;
    let state, title, parts;
    if (e.kind === 'cpu') {
      state = e.fits ? 'fits' : 'no'; title = [h('b', {}, `Runs on the processor · needs about ${gbs(e.need)} of system memory`), e.fits ? ' · fits' : ' · probably will not fit'];
      parts = [`Model ${gbs(e.weights)}`, `context ${gbs(e.kv)} for ${ctxText} (${cache})`, e.freeRam ? `${gbs(e.freeRam)} of memory free now` : null];
    } else if (e.kind === 'reserve') {
      state = e.fits ? (e.tight ? 'tight' : 'fits') : 'no';
      title = [h('b', {}, `Sets aside ${gbs(e.reserve)} of ${gbs(e.total)}`), e.reserve > e.free ? ` · only ${gbs(e.free)} is free` : e.need > e.reserve ? ' · too little for this model' : e.tight ? ' · just fits' : ' · fits'];
      parts = [`${st0(e.share)} of the card is taken whatever the model needs`, `model ${gbs(e.weights)}`, `context ${gbs(e.kv)} for ${ctxText} (${cache})`];
    } else {
      state = e.fits ? 'fits' : e.tight ? 'tight' : 'no';
      title = [h('b', {}, `Needs about ${gbs(e.need)} of ${gbs(e.total)}`), e.fits ? ' · fits' : e.tight ? ' · just fits' : ' · probably will not fit'];
      parts = [`Model ${gbs(e.weights)}${e.nglNote ? ` (${e.nglNote})` : ''}`, e.kvOnGpu ? `context ${gbs(e.kv)} for ${ctxText} (${cache})` : `context kept in system memory`, 'working memory 0.8 GB',
        `${gbs(e.free)} free now`, e.cpuPart > 0.05 * GB ? `plus ${gbs(e.cpuPart)} in system memory` : null];
    }
    put(el, h('span', { class: `est-dot ${state}` }), h('div', { class: 'grow' }, h('div', { class: 'est-main' }, title, e.rough ? h('span', { class: 'chip', title: 'Some of the model\'s shape is not in its file, so the context part uses a rule of thumb' }, 'rough') : null),
      h('div', { class: 'est-sub' }, parts.filter(Boolean).join(' · '))));
    el.className = `est ${state}`;
  }
  const st0 = s => `${Math.round(s * 100)}%`;

  HOOKS.modelSheet.push(({ model, st }) => {
    if (model.category === 'projector' || model.category === 'media') return null;
    const el = h('div', { class: 'est', hidden: true, 'aria-live': 'polite' });
    let sig = '', seen = false;
    const run = () => {
      if (el.isConnected) seen = true; else if (seen) return clearInterval(timer);
      const gpu = S.status.gpus[0];
      const s = JSON.stringify([st.engine && st.engine.id, st.values, st.extra, (st.options || []).length, gpu && Math.round(gpu.usedMb / 256), !!shapes.get(model.id)]);
      if (s === sig) return; sig = s;
      paint(el, compute(model, st));
    };
    const timer = setInterval(run, 300);
    sheets.set(st, () => compute(model, st));
    if (!shapes.has(model.id)) api(`estimate/model/${encodeURIComponent(model.id)}`).then(r => { shapes.set(model.id, r); run(); }).catch(() => shapes.set(model.id, { shape: null }));
    run();
    return el;
  });

  // Before Start: ask when it probably will not fit, unless the core has just asked about the file size already.
  HOOKS.modelSheetStart.push(async ({ model, st }) => {
    const f = sheets.get(st); const e = f && f();
    if (!e || e.fits || e.tight) return true;
    const gpu = S.status.gpus[0];
    const coreAsked = gpu && model.size > (gpu.totalMb - gpu.usedMb) * 1048576 * 1.05;
    if (coreAsked) return true;
    const text = e.kind === 'cpu' ? `It runs on the processor and needs about ${gbs(e.need)} of system memory, and ${gbs(e.freeRam)} is free. It may be very slow or fail. A shorter context length helps.`
      : e.kind === 'reserve' ? (e.reserve > e.free ? `${st.engine.name} sets aside ${gbs(e.reserve)} of graphics memory, and only ${gbs(e.free)} is free, so it will likely stop while starting. Lower GPU memory share, or stop other models first.`
        : `${st.engine.name} sets aside ${gbs(e.reserve)}, but the model and its context need about ${gbs(e.need)}. A shorter context length or a larger GPU memory share helps.`)
        : `With these settings it needs about ${gbs(e.need)} of graphics memory, and ${gbs(e.free)} is free. It may fail to load, or run slowly from system memory. A shorter context length, a smaller cache type or fewer GPU layers lowers it.`;
    return ask({ title: 'Probably will not fit', text, action: 'Start anyway' });
  });
})();
