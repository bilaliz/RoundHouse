// ---------- Try, Videos: make a video with a running video model (spec section 34) ----------
// The page asks the shared address (/v1/videos) as any app does, so what works here works there. RoundHouse follows the
// video whether this page is open or not: coming back, or loading the page again, finds it by asking for the list.
// The words of a request stay in this window; RoundHouse does not write them down.
(() => {
  const X = window.SBVideos, A = window.SBAsk;
  S.vid = { prompt: '', negative: '', size: '', seconds: '', fps: '', seed: '', steps: '', guidance: '', picture: null, shown: false, limits: {}, list: null, said: {} };
  const SIZES = ['832x480', '480x832', '640x640', '1280x720', '720x1280'];   // offered where the engine names none
  const TERM = { seconds: 'video-length', fps: 'video-fps', seed: 'video-seed', steps: 'video-steps', guidance: 'cfg-scale', negative: 'video-leave-out' };   // dictionary entries
  const failed = async r => { let j = null; try { j = await r.json(); } catch { /* not JSON */ } const e = j && j.error; return new Error((e && e.message) || `RoundHouse answered ${r.status}.`); };
  let shownCards = null;   // the list on screen: { el, cards: id -> { el, sig, paint } }
  let timer = null;

  // What the running model takes, asked once per running model: { limits } or { none: why }.
  function limitsOf(inst) {
    const L = S.vid.limits;
    if (!L[inst.id]) {
      L[inst.id] = { loading: true };
      api(`videos/limits?instance=${encodeURIComponent(inst.id)}`).then(r => { L[inst.id] = r; }, e => { L[inst.id] = { none: e.message }; })
        .finally(() => { if (S.view === 'try' && S.media.tab === 'videos') renderMain(); });
    }
    return L[inst.id];
  }

  async function refresh() {
    clearTimeout(timer);
    try { const r = await fetch('/v1/videos?limit=50'); if (r.ok) S.vid.list = (await r.json()).data; } catch { /* the next look tries again */ }
    if (!shownCards || !shownCards.el.isConnected) return;      // another page is open; RoundHouse goes on by itself
    paintList();
    if ((S.vid.list || []).some(X.active)) timer = setTimeout(refresh, 1500);
  }
  async function remove(v) {
    if (!X.active(v) && v.status === 'completed' && !await ask({ title: 'Remove this video?', text: 'Its file is deleted from this computer. Download it first if you want to keep it.', action: 'Remove video', danger: true })) return;
    const r = await fetch(`/v1/videos/${v.id}`, { method: 'DELETE' }); if (!r.ok && r.status !== 404) return toast((await failed(r)).message, true);
    const j = await r.json().catch(() => ({})); if (X.active(v)) toast(j.note ? `Cancelled. ${j.note}` : 'Cancelled'); delete S.vid.said[v.id]; refresh();
  }

  // One video. Its card is changed in place while it is made, so a player beside it goes on playing.
  function card(v) {
    const words = S.vid.said[v.id] || ''; const state = h('div', { class: 'vid-state' }), bar = h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('i', {}));
    const facts = h('div', { class: 'try-facts' }, [...X.facts(v).split(' · '), v.model].filter(Boolean).map(t => h('span', {}, t))); const url = `/v1/videos/${v.id}/content`;
    const title = words ? h('div', { class: 'p', title: words }, words) : h('div', { class: 'p' }, `Video from ${new Date(v.created_at * 1000).toLocaleString()}`);
    if (X.active(v)) {
      const cancel = h('button', { class: 'btn', onclick: attempt(async () => { cancel.disabled = true; try { await remove(v); } finally { cancel.disabled = false; } }) }, 'Cancel');
      const el = h('div', { class: 'vid-card' }, h('div', { class: 'vid-row' }, h('div', { class: 'grow' }, title, facts), cancel), state, bar);
      return { el, paint: n => { const p = n.status === 'in_progress' ? n.progress : 0; state.textContent = X.stateText(n, Date.now()); bar.firstChild.style.width = `${Math.max(2, p)}%`; bar.setAttribute('aria-valuenow', String(p)); } };
    }
    const drop = h('button', { class: 'btn quiet', onclick: attempt(() => remove(v)) }, 'Remove');
    if (v.status !== 'completed') return { el: h('div', { class: 'vid-card' }, h('div', { class: 'vid-row' }, h('div', { class: 'grow' }, title, facts), drop), h('div', { class: 'notice warn vid-why' }, h('div', { class: 'grow' }, h('b', {}, 'This video was not made'), (v.error && v.error.message) || ''))) };
    return { el: h('div', { class: 'vid-card' },
      h('video', { controls: true, preload: 'metadata', playsInline: true, src: url, 'aria-label': words || 'The finished video' }),
      h('div', { class: 'vid-row' }, h('div', { class: 'grow' }, title, facts), h('a', { class: 'btn', href: url, download: '' }, 'Download'), drop)) };
  }
  function paintList() {
    const { el, cards } = shownCards; const list = S.vid.list || []; const ids = new Set(list.map(v => v.id));
    for (const [id, c] of cards) if (!ids.has(id)) { c.el.remove(); cards.delete(id); }
    list.forEach((v, k) => {
      const sig = X.active(v) ? 'active' : v.status; let c = cards.get(v.id);
      if (!c || c.sig !== sig) { const n = card(v); n.sig = sig; if (c) c.el.replaceWith(n.el); cards.set(v.id, c = n); }
      if (el.children[k] !== c.el) el.insertBefore(c.el, el.children[k] || null);
      if (c.paint) c.paint(v);
    });
  }

  function panel(inst) {
    const V = S.vid; const keep = (S.status.features && S.status.features.videos && S.status.features.videos.keep) || null;
    const errBox = h('div', { role: 'alert' }), list = h('div', { class: 'vid-list' }); shownCards = { el: list, cards: new Map() }; if (V.list) paintList(); setTimeout(refresh, 0);
    const out = h('div', { class: 'try-out' }, errBox, list, h('p', { class: 'try-empty' }, 'Your videos appear here. A video goes on being made if you leave this page.'), keep ? h('p', { class: 'try-note' }, `Finished videos are kept for ${keep.text}, in RoundHouse's data folder on this computer, up to ${gb(keep.maxMb * 1048576)} in all; the oldest go first. Download the ones you want to keep.`) : null);
    const got = limitsOf(inst);
    if (got.loading) return [h('div', { class: 'try-form' }, h('small', { class: 'try-note' }, `Asking ${inst.engineName} what this model takes…`)), out];
    if (!got.limits) return [h('div', { class: 'try-form' }, h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, `${inst.modelName} cannot make a video`), got.none || ''))), out];
    const L = got.limits;

    const chosen = h('div', { class: 'vid-start' });
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      if (f.size > 20 * 1048576) return toast('The start picture can be up to 20 MB. Choose a smaller one.', true);
      if (V.picture) URL.revokeObjectURL(V.picture.url); V.picture = { file: f, url: URL.createObjectURL(f) }; paintPicture(); } });
    const paintPicture = () => put(chosen, V.picture ? [h('img', { src: V.picture.url, alt: 'The start picture' }), h('span', { class: 'grow' }, V.picture.file.name), h('button', { class: 'btn quiet', onclick: () => { URL.revokeObjectURL(V.picture.url); V.picture = null; paintPicture(); } }, 'Take out')]
      : [h('button', { class: 'btn', onclick: () => file.click() }, 'Choose a start picture'), explained(h('small', { class: 'try-note' }, L.image === 'required' ? 'This model starts from a picture.' : 'Optional. The video starts from it.'), 'start-picture')]);
    paintPicture();

    const make = async () => {
      if (!V.prompt.trim()) throw new Error('Describe the video first.');
      const values = {}; for (const k of ['size', ...X.RANGED, 'seed', 'negative']) if (X.takes(k, L)) values[k] = String(V[k]).trim();
      const pic = X.takes('image', L) && V.picture ? V.picture.file : null;
      const job = X.clean({ ...values, image: pic }, L, inst.engineName);
      const fields = { model: inst.alias, prompt: V.prompt.trim(), size: job.size, seconds: job.seconds == null ? undefined : String(job.seconds), fps: job.fps, seed: job.seed, steps: job.steps, guidance_scale: job.guidance, negative_prompt: job.negative };
      let r;
      if (pic) { const f = new FormData(); for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.append(k, String(v)); f.append('input_reference', pic); r = await fetch('/v1/videos', { method: 'POST', body: f }); }
      else r = await fetch('/v1/videos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) });
      if (!r.ok) throw await failed(r);
      const v = await r.json(); V.said[v.id] = V.prompt.trim(); V.list = [v, ...(V.list || [])]; if (list.isConnected) paintList(); refresh();
    };
    const go_ = h('button', { class: 'btn primary', onclick: async () => {
      if (go_.disabled) return; go_.disabled = true; put(go_, 'Asking…'); put(errBox, null);
      try { await make(); } catch (e) { put(errBox, h('div', { class: 'notice warn try-err' }, h('div', { class: 'grow' }, h('b', {}, 'That did not work'), e.message))); }
      go_.disabled = false; put(go_, 'Make video');
    } }, 'Make video');
    const prompt = h('textarea', { class: 'field', rows: 3, value: V.prompt, placeholder: 'Describe the video. For example: waves roll onto a beach at sunrise, slow camera move', 'aria-label': 'Prompt',
      oninput: e => { V.prompt = e.target.value; }, onkeydown: e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go_.click(); } } });

    // only what this model's engine takes, with its limits
    const U = L.usual || {}, W = L.words || {}, sizes = Array.isArray(L.sizes) ? L.sizes : (L.offers && L.offers.sizes) || SIZES; if (V.size && Array.isArray(L.sizes) && !sizes.includes(V.size)) V.size = '';
    const field = (k, label, title, wide) => (X.takes(k, L) ? explained(h('label', { class: `try-field${wide ? ' wide' : ''}` }, label, h('input', { class: 'field', value: V[k], placeholder: wide ? 'Optional. For example: blurry, text, watermark' : 'Random', inputMode: wide ? 'text' : 'numeric',
      title, oninput: e => { V[k] = e.target.value; } })), TERM[k]) : null);
    // the engine's own value stands in the box until it is changed, and only a changed one is sent
    const box = (k, label, title) => (X.takes(k, L) ? A.box(k, { label, title, get: () => V[k], set: v => { V[k] = v; }, usual: U[k], words: W[k], ours: (L.ours || []).includes(k), who: inst.engineName, range: Array.isArray(L[k]) ? L[k] : null, stated: String(L[k]) !== String(X.WIDE[k]), sizes: k === 'size' ? sizes : null, term: TERM[k] }) : null);
    const more = h('div', { class: 'try-grid', hidden: !V.shown }, field('seed', 'Seed', 'The same seed and settings give the same video.'), box('steps', 'Steps', 'More steps take longer. Turbo and distilled models need few.'),
      box('guidance', 'Prompt strength', 'How closely the video keeps to the words. Distilled models want 1.'), field('negative', 'Leave out', '', true));
    const moreBtn = more.children.length ? h('button', { class: 'btn quiet', 'aria-expanded': String(V.shown), onclick: () => { V.shown = !V.shown; more.hidden = !V.shown; moreBtn.textContent = V.shown ? 'Fewer settings' : 'More settings'; moreBtn.setAttribute('aria-expanded', String(V.shown)); } }, V.shown ? 'Fewer settings' : 'More settings') : null;
    return [h('div', { class: 'try-form' }, h('label', { class: 'try-field' }, 'Prompt', prompt), X.takes('image', L) ? [chosen, file] : null,
      h('div', { class: 'try-pair' },
        box('size', 'Size', `Width x height in pixels. ${Array.isArray(L.sizes) ? 'This model takes the sizes in the list.' : 'Any size can be typed.'}`),
        box('seconds', 'Length in seconds', 'Longer videos need more time and graphics memory.'), box('fps', 'Frames per second', 'More frames make smoother motion and take longer.')),
      more, moreBtn, h('div', { class: 'try-go' }, go_)), out];
  }
  window.SBTryVideos = panel;
})();
