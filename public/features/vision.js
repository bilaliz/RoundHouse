// Vision projectors in a model's start sheet: when the chosen engine can take a projector (mmproj) and the library has
// the one that belongs to this model, it is filled in, with a line saying so and a way to turn it off. Settings the
// model was last started with, or the engine's saved starting point, always win. Server side: lib/features/vision.js.
I.vsEye = 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z|M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z';
const vsFile = f => String(f || '').split(/[\\/]/).pop();
// the engine's projector option: a path option named for mmproj or projector (not a URL, device or speech one)
const vsOption = options => {
  const all = (options || []).filter(o => o.type === 'path' && /mmproj|projector/i.test(o.flag) && !/url|device|tts|wav/i.test(o.flag));
  return all.find(o => o.flag === '--mmproj') || all[0] || null;
};

HOOKS.modelSheet.push(({ model, st, engine, apply }) => {
  if (model.format !== 'gguf' || model.category !== 'chat') return null;
  const box = h('div', { class: 'vs' });
  let info = null, doneFor = null, filled = false, sig = '', seen = false;
  api(`vision?model=${encodeURIComponent(model.id)}`).then(r => { info = r; tick(); }).catch(() => { /* no line */ });
  const has = (o, values) => [o.flag, ...(o.aliases || [])].some(k => k in values);
  const paint = o => {
    const p = info && info.pick;
    if (!o || !p) { put(box, null); return; }
    const on = st.values[o.flag] === p.file;
    if (!on && has(o, st.values)) { put(box, null); return; }   // the user chose something of their own
    const set = v => { const values = { ...st.values }; if (v) values[o.flag] = v; else for (const k of [o.flag, ...(o.aliases || [])]) delete values[k]; apply(values, st.extra); tick(); };
    const name = h('b', { title: p.file }, vsFile(p.file));
    put(box, on
      ? h('div', { class: 'vs-line on' }, icon(I.vsEye), h('span', { class: 'grow' }, 'Lets it read pictures: ', name, ` (${p.why})`),
        h('button', { class: 'btn quiet', title: 'Start without the vision projector. Uses less memory.', onclick: () => set(null) }, 'Turn off'))
      : p.sure
        ? h('div', { class: 'vs-line' }, icon(I.vsEye), h('span', { class: 'grow' }, 'Can read pictures with ', name, ` (${p.why}). Off for this start.`),
          h('button', { class: 'btn quiet', onclick: () => set(p.file) }, 'Turn on'))
        : h('div', { class: 'vs-line' }, icon(I.vsEye), h('span', { class: 'grow' }, name, ` may let it read pictures (${p.why}). It is not from this model's own download, so it is not chosen by itself.`),
          h('button', { class: 'btn quiet', onclick: () => set(p.file) }, 'Use it')));
  };
  const tick = () => {
    if (box.isConnected) seen = true; else if (seen) { clearInterval(timer); return; }
    const e = engine(); const o = e ? vsOption(st.options) : null;
    // once per engine, when its options have arrived: fill it in unless saved settings already name one or it was turned off
    if (e && info && st.options.length && doneFor !== e.id + '|' + st.options.length) {
      doneFor = e.id + '|' + st.options.length;
      const p = info.pick;
      if (o && p && p.sure && !info.off && !has(o, st.values)) { filled = true; apply({ ...st.values, [o.flag]: p.file }, st.extra); }
    }
    const now = [e && e.id, o && o.flag, o && st.values[o.flag], !!info, JSON.stringify(Object.keys(st.values))].join('¦');
    if (now !== sig) { sig = now; paint(o); }
  };
  const timer = setInterval(tick, 250); tick();
  box.vsState = () => ({ filled, info, option: vsOption(st.options) });
  return box;
});

// Remember a "Turn off" for next time: the saved settings no longer hold the projector, so without this it would come back.
HOOKS.modelSheetStart.push(async ({ model, st }) => {
  if (model.format !== 'gguf' || model.category !== 'chat') return;
  const box = document.querySelector('.sheet .vs'); const s = box && box.vsState && box.vsState();
  if (!s || !s.info || !s.info.pick || !s.info.pick.sure || !s.option) return;
  const off = !(s.option.flag in st.values);
  if (off === !!s.info.off) return;
  try { await api('vision/off', 'POST', { model: model.id, off }); s.info.off = off; } catch { /* not important enough to stop a start */ }
});
