// Memory estimate in the start sheet's foot, beside Start: "Fits. Needs about 9.8 GB. 17.0 GB of 24.0 GB is free.", updated
// as the settings change. The sum itself is in estimate-sum.js, which the ready-made presets use too.
(() => {
  const F = window.SBFit, GB = F.GB, gbs = F.gbs;
  const shapes = new Map();
  const sheets = new WeakMap();          // st -> the element's compute function, for the check before Start

  function compute(model, st) {
    const sh = shapes.get(model.id); const gpus = S.status.gpus; if (!gpus.length || !st.engine) return null;
    // what the engine's own settings file for this model says, where it has one, and what it does with a larger model
    const own = st.setupSettings && st.setupSettings.items; const of = key => (own.find(i => i.key === key) || {}).value; const setup = own ? { context: Number(of('context')) || null, kv: of('kv') || null } : null;
    return F.compute({ model, shape: sh && sh.shape, st, setup, how: st.engine.whenLarger || null, service: st.engine.kind === 'service', card: F.cardFor(gpus.map(g => ({ totalMb: g.totalMb, freeMb: freeGpuMb(g) })), st), ram: S.status.ram });
  }

  function paint(el, e) {
    if (!e) { put(el, ); el.hidden = true; return; }
    el.hidden = false;
    const cache = e.k.t === e.v.t ? e.k.t : `${e.k.t} and ${e.v.t}`;
    const ctxText = `${kctx(e.ctx)} tokens${e.ctxNote ? `, ${e.ctxNote}` : ''}`;
    let state, word, title, parts;
    if (e.kind === 'cpu') {
      state = e.fits ? 'fits' : 'no'; word = e.fits ? 'Fits' : 'Probably will not fit'; title = `Runs on the processor and needs about ${gbs(e.need)} of memory${e.freeRam ? `. ${gbs(e.freeRam)} is free` : ''}.`;
      parts = [`Model ${gbs(e.weights)}`, `context ${gbs(e.kv)} for ${ctxText} (${cache})`];
    } else if (e.kind === 'reserve') {
      state = e.fits ? (e.tight ? 'tight' : 'fits') : 'no';
      word = e.reserve > e.free ? `Only ${gbs(e.free)} is free` : e.need > e.reserve ? 'Too little for this model' : e.tight ? 'Just fits' : 'Fits'; title = `Sets aside ${gbs(e.reserve)} of ${gbs(e.total)}.`;
      parts = [`${st0(e.share)} of the card is taken whatever the model needs`, `model ${gbs(e.weights)}`, `context ${gbs(e.kv)} for ${ctxText} (${cache})`];
    } else {
      const spill = e.place === 'ram' || e.place === 'disk';
      state = e.fits ? 'fits' : e.tight || spill ? 'tight' : 'no'; word = e.fits ? 'Fits' : e.tight ? 'Just fits' : spill ? 'Partly on the card' : 'Probably will not fit';
      title = `Needs about ${gbs(e.need)}. ${gbs(e.free)} of ${gbs(e.total)} is free.${e.fits || e.tight ? '' : e.place === 'ram' ? ' The rest stays in system memory, which is slower.' : e.place === 'disk' ? ' The rest is read from the disk, which is very slow.' : ''}`;
      parts = [`Model ${gbs(e.weights)}${e.nglNote ? ` (${e.nglNote})` : ''}`, e.kvOnGpu ? `context ${gbs(e.kv)} for ${ctxText} (${cache})` : 'context in system memory', 'working memory 0.8 GB', e.cpuPart > 0.05 * GB ? `${gbs(e.cpuPart)} in system memory` : null];
    }
    put(el, h('div', { class: 'est-main' }, h('span', { class: `est-word ${state}` }, h('span', { class: 'est-dot' }), word), h('span', {}, title)),
      h('div', { class: 'est-sub' }, `${parts.filter(Boolean).join(', ')}.${e.rough ? ' A rough figure: some of the model\'s shape is not in its file.' : ''}`));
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
      const s = JSON.stringify([st.engine && st.engine.id, st.values, st.extra, (st.options || []).length, !!st.setupSettings, gpu && Math.round(freeGpuMb(gpu) / 256), !!shapes.get(model.id)]);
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
    if (!e || e.fits || e.tight || e.place === 'ram' || e.place === 'disk') return true;
    const gpu = S.status.gpus[0];
    const coreAsked = gpu && model.size > freeGpuMb(gpu) * 1048576 * 1.05;
    if (coreAsked) return true;
    const text = e.kind === 'cpu' ? `It runs on the processor and needs about ${gbs(e.need)} of system memory, and ${gbs(e.freeRam)} is free. It may be very slow or fail. A shorter context length helps.`
      : e.kind === 'reserve' ? (e.reserve > e.free ? `${st.engine.name} sets aside ${gbs(e.reserve)} of graphics memory, and only ${gbs(e.free)} is free, so it will likely stop while starting. Lower GPU memory share, or stop other models first.`
        : `${st.engine.name} sets aside ${gbs(e.reserve)}, but the model and its context need about ${gbs(e.need)}. A shorter context length or a larger GPU memory share helps.`)
        : `With these settings it needs about ${gbs(e.need)} of graphics memory, and ${gbs(e.free)} is free. It may fail to load, or run slowly from system memory. A shorter context length, a smaller cache type or fewer GPU layers lowers it.`;
    return ask({ title: 'Probably will not fit', text, action: 'Start anyway' });
  });
})();
