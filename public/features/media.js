// ---------- Try: images, videos (features/videos.js), speech both ways, embeddings (lib/features/media.js) ----------
// One page, after Chat, for running models that do something other than chat. Every request goes through the shared
// address except audio uploads, which go through /api/media/transcribe (the shared address routes by a JSON "model").
I.try = 'M9 3h6|M10 3v6.5L4.6 18.4A1.8 1.8 0 0 0 6.2 21h11.6a1.8 1.8 0 0 0 1.6-2.6L14 9.5V3|M7.3 15h9.4';
I.mic = 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z|M5 11a7 7 0 0 0 14 0|M12 18v3';
I.save = 'M12 4v11|m7 10 5 5 5-5|M5 20h14';
NAV.splice(NAV.findIndex(n => n[0] === 'chat') + 1, 0, ['try', 'Try']);

// Tabs with files of their own (media-music.js, media-documents.js). They are always there: with no model running for one,
// it says what to start, so a person can find out that RoundHouse does it
const mediaMore = window.SBTryTabs || [];
const mediaExtra = tab => mediaMore.find(t => t.id === tab) || null;
// The row of tabs, in this order; a tab from another file that is not named here comes last. Speech holds two kinds of
// its own, chosen below the row: S.media.tab is then 'speech' or 'speak'.
const MEDIA_VOICE = [['speech', 'Speech to text'], ['speak', 'Text to speech']];
const mediaVoice = tab => MEDIA_VOICE.some(([id]) => id === tab);
const MEDIA_TABS = [['images', 'Images'], ['videos', 'Videos'], ['speech', 'Speech'], ['music'], ['documents'], ['embeddings', 'Embeddings']]
  .map(([id, label]) => [id, label || (mediaExtra(id) || {}).label]).filter(([, label]) => label);
MEDIA_TABS.push(...mediaMore.filter(t => !MEDIA_TABS.some(([id]) => id === t.id)).map(t => [t.id, t.label]));
S.media = { tab: 'images', voice: null, inst: {}, busy: null,
  emb: { mode: 'compare', texts: ['A cat sat on the mat.', 'A kitten rested on the rug.', 'The stock market fell sharply today.'], query: 'Where did the cat sit?', docs: 'A cat sat on the mat.\nThe stock market fell sharply today.\nCats like warm places to sleep.', out: null },
  stt: { language: '', audio: null, out: null },
  img: { prompt: '', negative: '', size: '', steps: '', cfg: '', seed: '', count: '', shown: false, images: [] },
  tts: { text: 'Hello. This voice comes from a model running on this computer.', voice: '', format: 'mp3', speed: '', out: null, sample: { data: null, name: '', words: '' } } };

// What a running model can be tried with: from its engine's plug-in "tasks" and the model's own kind
// (public/features/media-kinds.js, shared with the server).
const mediaKinds = i => window.SBMediaKinds.kindsOf(i, S.lib.models.find(m => m.id === i.model) || null, S.engines.find(e => e.id === i.engine) || null);
const mediaReady = () => S.status.instances.filter(i => i.status === 'ready');
// The installed engines that would give a library model this tab, in the order they are offered for it.
const mediaEngines = (m, tab) => enginesFor(m).filter(e => e.found && window.SBMediaKinds.byEngine(m, e).includes(tab));
// Models in the library that could serve a tab, with an installed engine that runs them, best first.
function mediaCandidates(tab) {
  const ok = m => (tab === 'embeddings' ? m.category === 'embedding' && enginesFor(m).some(e => e.found) : mediaEngines(m, tab).length > 0);
  return S.lib.models.filter(ok).sort((a, b) => !!a.service - !!b.service || a.size - b.size);
}
const mediaWhat = { embeddings: 'turn text into vectors', speech: 'turn speech into text', images: 'make images', videos: 'make videos', speak: 'read text aloud', ...Object.fromEntries(mediaMore.map(t => [t.id, t.what])) };

// The model chooser for one tab: only running models that can do it. A model that cannot is never offered, so a request
// is never sent where it can only fail.
function mediaPicker(tab) {
  // a person's own ComfyUI workflows are chosen like a running model (public/features/workflows.js)
  const flows = mediaFlows(tab);
  const M = S.media; const fit = [...mediaReady().filter(i => mediaKinds(i).has(tab)), ...flows];
  if (!fit.some(i => i.id === M.inst[tab])) M.inst[tab] = (fit[0] || {}).id || null;
  if (!fit.length) return { picker: null, chosen: null };
  const picker = h('select', { class: 'field', 'aria-label': 'Model', onchange: e => { M.inst[tab] = e.target.value; renderMain(); } },
    fit.map(i => h('option', { value: i.id, selected: i.id === M.inst[tab] }, `${i.modelName} on ${i.engineName}`)));
  return { picker, chosen: fit.find(i => i.id === M.inst[tab]) };
}

// ---- no running model can do it: what to start, here ----
const mediaStarting = tab => S.status.instances.filter(i => i.status === 'starting' && mediaKinds(i).has(tab));
// Engines for a tab that are not installed and can be, best first: one that runs a model already in the library, then one
// that runs directly on this computer.
function mediaInstallable(tab) {
  const K = window.SBMediaKinds; const runs = e => S.lib.models.find(m => enginesFor(m).includes(e) && K.byEngine(m, e).includes(tab)) || null;
  const boxed = e => (/-(docker|wsl)$/.test(e.id) ? 1 : 0);
  return S.engines.filter(e => !e.found && !e.broken && canRunHere(e) && (e.tasks || []).some(t => K.TAB_TASKS[tab].includes(t)))
    .map(e => ({ e, model: runs(e) })).sort((a, b) => !!b.model - !!a.model || boxed(a.e) - boxed(b.e));
}
const MEDIA_DISCOVER = { embeddings: 'embed', speech: 'speech', images: 'image', speak: 'voice' };
function mediaStart(tab) {
  const how = {
    embeddings: 'Start an embedding model. On llama.cpp RoundHouse turns on embeddings for it by itself.',
    speech: 'Start a Whisper model with whisper.cpp, or KoboldCpp with a Whisper model.',
    images: 'Start an image model with stable-diffusion.cpp, ComfyUI, SGLang diffusion or vLLM-Omni, or KoboldCpp with an image model.',
    videos: 'Start a video model, such as Wan or LTX-Video, with ComfyUI, vLLM-Omni or SGLang diffusion.',
    speak: 'Start Kokoro TTS, a text-to-speech model with vLLM-Omni, or KoboldCpp with a text-to-speech model.',
    ...Object.fromEntries(mediaMore.map(t => [t.id, t.how])),
  }[tab];
  const ready = mediaReady(), coming = mediaStarting(tab); const can = mediaWhat[tab];
  const title = ready.length ? `${ready.length === 1 ? 'The running model cannot' : 'None of the running models can'} ${can}` : `Start a model that can ${can}`;
  const running = ready.length ? `Running now: ${listNames(ready.map(i => i.modelName))}. ` : '';
  const kept = tab === 'speech' && S.media.stt.audio && !S.media.stt.out ? h('p', {}, 'Your recording is kept. You can turn it into text here once such a model is running.') : null;
  const card = (say, rows, ...acts) => h('div', { class: 'card try-start' }, h('div', { class: 'try-start-say' }, h('h2', {}, title), h('p', {}, running, say), kept),
    rows && rows.length ? h('div', { class: 'rows' }, rows) : null, h('div', { class: 'try-start-more' }, acts));
  if (coming.length) return card(`${coming[0].modelName} is loading. It opens here when it is ready.`, null, h('button', { class: 'btn primary', onclick: () => go('running') }, 'Show progress'));

  const find = MEDIA_DISCOVER[tab] ? h('button', { class: 'btn quiet', onclick: () => { window.SBDiscover.state.task = MEDIA_DISCOVER[tab]; S.modelsTab = 'discover'; localStorage.setItem('sb.modelsTab', 'discover'); go('models'); } }, 'Find models') : null;
  const all = h('button', { class: 'btn quiet', onclick: () => go('engines') }, 'All engines');
  const row = (name, say, act) => h('div', {}, h('div', { class: 'grow' }, h('div', {}, name), h('small', {}, say)), act);
  // models in the library that an installed engine can start for this
  const engineFor = m => mediaEngines(m, tab)[0] || (pickEngine(m) || {}).engine || null;
  const cands = mediaCandidates(tab).slice(0, 4);
  if (cands.length) return card(`${cands.length === 1 ? 'Start this one' : 'Start one of these'}, and it opens here when it is ready.`,
    cands.map((m, k) => { const e = engineFor(m); return row(m.name, [e && `On ${e.name}`, m.size ? gb(m.size) : null].filter(Boolean).join(', '),
      h('button', { class: k ? 'btn' : 'btn primary', 'aria-label': `Start ${m.name}`, onclick: () => openRun(m, e && e.id) }, 'Start')); }), find, all);
  // else engines that are here and only lack a model, or are not running
  const have = S.engines.filter(e => e.found && !e.broken && (e.tasks || []).some(t => window.SBMediaKinds.TAB_TASKS[tab].includes(t))).slice(0, 2)
    .map(e => row(e.name, e.service && !e.service.up ? `Installed, but not running. Start ${e.name}, and its models appear here.` : `Installed. It needs a model that can ${can}.`,
      e.browse ? h('button', { class: 'btn', 'aria-label': `Browse models for ${e.name}`, onclick: () => browseModels(e) }, 'Browse models') : null));
  // and engines that do it, with the same Install as on the Engines page (it says first what it downloads)
  const rows = mediaInstallable(tab).map(({ e, model }) => ({ e, model, get: hook('availableRow', e).flat(Infinity).filter(Boolean) })).filter(x => x.get.some(n => n.childNodes.length)).slice(0, 3)
    .map(({ e, model, get }) => row(e.name, model ? `Runs ${model.name}, which is in your library` : e.tagline, get));
  if (have.length) return card(rows.length ? 'Get one of these ready. Before an install you see what it downloads.' : how, [...have, ...rows].slice(0, 4), find, all);
  return rows.length ? card('Install an engine that can. You see what it downloads before anything starts.', rows, find, all) : card(how, null, find, all);
}

const mediaErr = async r => { const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not JSON */ }
  const e = j && (j.error || j.detail); return Object.assign(new Error((e && (e.message || (typeof e === 'string' ? e : JSON.stringify(e)))) || t.trim().slice(0, 300) || `The engine answered ${r.status}.`), { status: r.status }); };
async function mediaPost(path, body) {
  const r = await fetch(`/v1/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw await mediaErr(r);
  return r;
}
// The same with a picture to start from, as a form
async function mediaForm(path, body, file) {
  const f = new FormData(); for (const [k, v] of Object.entries(body)) if (v != null) f.append(k, String(v)); f.append('image', file, file.name || 'picture.png');
  const r = await fetch(`/v1/${path}`, { method: 'POST', body: f });
  if (!r.ok) throw await mediaErr(r);
  return r;
}
const fmtMs = ms => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
// Why a request failed. An answer that only says the engine did not know what it was sent ("Not Found", a decoding error)
// is put in plain words, with the engine's own words after them.
const MEDIA_LOST = /can't decode|invalid start byte|^\W*(\{"detail":\s*")?not found|method not allowed|unsupported media type|no such (route|endpoint)|unknown (route|endpoint|url)/i;
function mediaFailed(e) {
  const on = S.view === 'try' && S.media.on; const lost = on && (e.status === 405 || e.status === 501 || MEDIA_LOST.test(e.message));
  return h('div', { class: 'notice warn try-err', role: 'alert' }, h('div', { class: 'grow' }, h('b', {}, 'That did not work'),
    lost ? [`${on.modelName} on ${on.engineName} did not understand the request, so it probably cannot ${mediaWhat[S.media.tab]}. Try another model.`, h('small', { class: 'try-said' }, `${on.engineName} said: ${e.message}`)] : e.message));
}
// A button that shows it is working, and puts any error in the box given (not a toast: the reason belongs beside the result)
function mediaRun(btn, busyText, errBox, fn) {
  return async () => {
    if (btn.disabled) return;
    const was = [...btn.childNodes]; btn.disabled = true; put(btn, busyText); put(errBox, null);
    // the place for the result says what is going on until it is there
    const cols = btn.closest('.try-cols'), wait = cols && cols.querySelector('.try-wait'); if (wait) put(wait, h('span', { class: 'dot starting' }), busyText);
    // 499: the person cancelled it (the Cancel beside a ComfyUI picture), which is not a failure
    try { await fn(); } catch (e) { put(errBox, e.status === 499 ? h('div', { class: 'notice try-err', role: 'status' }, h('div', { class: 'grow' }, h('b', {}, 'Cancelled'), e.message)) : mediaFailed(e)); }
    if (wait) put(wait, null);
    if (btn.isConnected) { btn.disabled = false; put(btn, was); }
  };
}

window.SBMedia = { post: mediaPost, form: mediaForm, run: mediaRun, refresh: () => mediaRefresh() };   // for the workflows page (each feature file has its own scope)

// ---- Embeddings: compare texts, rank documents ----
function tryEmbeddings(inst) {
  const E = S.media.emb; const out = h('div', {}), errBox = h('div', {});
  const cos = (a, b) => { let d = 0, x = 0, y = 0; for (let k = 0; k < a.length; k++) { d += a[k] * b[k]; x += a[k] * a[k]; y += b[k] * b[k]; } return x && y ? d / Math.sqrt(x * y) : 0; };
  const short = (t, n = 34) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
  const paintCompare = () => {
    const o = E.out; if (!o || o.mode !== 'compare') return put(out, null);
    const n = o.texts.length; let best = null;
    const off = o.sim.flatMap((r, a) => r.filter((v, b) => a !== b)); const lo = Math.min(...off), hi = Math.max(...off);
    const pct = v => Math.round(hi - lo > 0.02 ? 8 + (v - lo) / (hi - lo) * 52 : Math.max(0, v) * 60);   // spread over the range seen, so small differences show
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) if (!best || o.sim[a][b] > best[2]) best = [a, b, o.sim[a][b]];
    put(out, h('div', { class: 'try-result' },
      h('div', { class: 'try-facts' }, h('span', {}, h('b', {}, String(o.dims)), ' numbers per text'), h('span', {}, h('b', {}, String(n)), ` texts`), h('span', {}, h('b', {}, fmtMs(o.ms)), ' to compute'), o.tokens ? h('span', {}, h('b', {}, String(o.tokens)), ' tokens') : null),
      best ? h('p', { class: 'try-lede' }, 'Most alike: ', h('b', {}, `“${short(o.texts[best[0]], 40)}”`), ' and ', h('b', {}, `“${short(o.texts[best[1]], 40)}”`), ` (${best[2].toFixed(2)}).`) : null,
      h('div', { class: 'try-matrix-wrap' }, h('table', { class: 'try-matrix' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), o.texts.map((t, k) => h('th', { scope: 'col', title: t }, String(k + 1))))),
        h('tbody', {}, o.texts.map((t, a) => h('tr', {}, h('th', { scope: 'row', title: t }, h('span', { class: 'n' }, String(a + 1)), short(t)),
          o.sim[a].map((v, b) => h('td', { class: a === b ? 'self' : '', style: { '--v': a === b ? null : `${pct(v)}%` }, title: `${short(t, 60)} ↔ ${short(o.texts[b], 60)}: ${v.toFixed(4)}` }, v.toFixed(2)))))))),
      h('p', { class: 'try-note' }, 'Cosine similarity: 1 means the same meaning, around 0 unrelated. What counts as close differs from model to model, so the shading runs from the least to the most alike pair here.'),
      h('details', { class: 'try-vectors' }, h('summary', {}, 'The vectors'), o.vecs.map((v, k) => h('div', { class: 'mono' }, h('b', {}, `${k + 1}  `), `[${v.slice(0, 8).map(x => x.toFixed(4)).join(', ')}, … ${v.length - 8} more]`)))));
  };
  const paintRank = () => {
    const o = E.out; if (!o || o.mode !== 'rank') return put(out, null);
    const top = Math.max(...o.rows.map(r => r.score), 0.0001), low = Math.min(...o.rows.map(r => r.score), 0);
    put(out, h('div', { class: 'try-result' },
      h('div', { class: 'try-facts' }, h('span', {}, h('b', {}, String(o.rows.length)), ' documents'), h('span', {}, h('b', {}, fmtMs(o.ms)), ' to rank'), h('span', {}, o.how)),
      h('div', { class: 'try-rank' }, o.rows.map((r, k) => h('div', {}, h('span', { class: 'pos' }, String(k + 1)), h('div', { class: 'grow' }, h('div', {}, r.text), h('div', { class: 'bar' }, h('i', { style: { width: `${Math.max(2, (r.score - low) / (top - low || 1) * 100)}%` } }))), h('span', { class: 'score mono' }, r.score.toFixed(3)))))));
  };
  const compare = async () => {
    const texts = E.texts.map(t => t.trim()).filter(Boolean);
    if (texts.length < 2) throw new Error('Type at least two texts to compare.');
    const t0 = performance.now();
    const j = await (await mediaPost('embeddings', { model: inst.alias, input: texts })).json();
    const vecs = (j.data || []).sort((a, b) => a.index - b.index).map(d => d.embedding);
    if (vecs.length !== texts.length || !vecs.every(v => Array.isArray(v) && v.length)) throw new Error('The engine did not send one vector per text. It may not be serving an embedding model.');
    E.out = { mode: 'compare', texts, vecs, dims: vecs[0].length, ms: performance.now() - t0, tokens: j.usage && j.usage.prompt_tokens, sim: vecs.map(a => vecs.map(b => cos(a, b))) }; paintCompare();
  };
  // A reranker when the engine has one (/v1/rerank); otherwise the same ranking from embeddings, said plainly
  const rank = async () => {
    const docs = E.docs.split('\n').map(s => s.trim()).filter(Boolean);
    if (!E.query.trim() || !docs.length) throw new Error('Type a question and at least one document, one per line.');
    const t0 = performance.now();
    const r = await fetch('/v1/rerank', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: inst.alias, query: E.query.trim(), documents: docs, top_n: docs.length }) });
    let rows, how;
    if (r.ok) { const j = await r.json(); rows = (j.results || j.data || []).map(x => ({ text: docs[x.index], score: +(x.relevance_score ?? x.score ?? 0) })); how = 'by the reranker'; }
    if (!rows || !rows.length) {
      const j = await (await mediaPost('embeddings', { model: inst.alias, input: [E.query.trim(), ...docs] })).json();
      const v = (j.data || []).sort((a, b) => a.index - b.index).map(d => d.embedding);
      if (v.length !== docs.length + 1) throw new Error('The engine did not send one vector per text.');
      rows = docs.map((text, k) => ({ text, score: cos(v[0], v[k + 1]) })); how = 'by embedding similarity (this engine has no reranker)';
    }
    E.out = { mode: 'rank', rows: rows.sort((a, b) => b.score - a.score), ms: performance.now() - t0, how }; paintRank();
  };

  const body = h('div', { class: 'try-form' });
  const paintForm = () => {
    if (E.mode === 'compare') {
      const list = h('div', { class: 'try-texts' }, E.texts.map((t, k) => h('div', { class: 'try-text' }, h('span', { class: 'n' }, String(k + 1)),
        h('textarea', { class: 'field', rows: 2, value: t, placeholder: 'A sentence or paragraph', 'aria-label': `Text ${k + 1}`, oninput: e => { E.texts[k] = e.target.value; } }),
        E.texts.length > 2 ? h('button', { class: 'x', 'aria-label': `Remove text ${k + 1}`, onclick: () => { E.texts.splice(k, 1); paintForm(); } }, icon(I.x)) : null)));
      const go_ = h('button', { class: 'btn primary' }, 'Compare'); go_.addEventListener('click', mediaRun(go_, 'Comparing…', errBox, compare));
      put(body, list, h('div', { class: 'try-actions' }, E.texts.length < 12 ? h('button', { class: 'btn', onclick: () => { E.texts.push(''); paintForm(); body.querySelector('.try-text:last-child textarea').focus(); } }, 'Add text') : null), h('div', { class: 'try-go' }, go_));
    } else {
      const go_ = h('button', { class: 'btn primary' }, 'Rank'); go_.addEventListener('click', mediaRun(go_, 'Ranking…', errBox, rank));
      put(body, h('label', { class: 'try-field' }, 'Question', h('input', { class: 'field', value: E.query, placeholder: 'What are you looking for?', oninput: e => { E.query = e.target.value; } })),
        h('label', { class: 'try-field' }, 'Documents, one per line', h('textarea', { class: 'field', rows: 5, value: E.docs, oninput: e => { E.docs = e.target.value; } })),
        h('div', { class: 'try-go' }, go_), h('small', { class: 'try-note' }, 'Uses the engine\'s reranker at /v1/rerank when it has one (llama.cpp with Reranking on and a reranker model), else embedding similarity.'));
    }
  };
  const seg = h('div', { class: 'seg', role: 'tablist' }, [['compare', 'Compare texts'], ['rank', 'Rank documents']].map(([id, t]) => h('button', { class: E.mode === id ? 'on' : '', role: 'tab', 'aria-selected': String(E.mode === id),
    onclick: ev => { E.mode = id; [...seg.children].forEach(b => { b.classList.toggle('on', b === ev.currentTarget); b.setAttribute('aria-selected', String(b === ev.currentTarget)); }); put(errBox, null); paintForm(); if (E.mode === 'compare') paintCompare(); else paintRank(); } }, t)));
  paintForm(); if (E.mode === 'compare') paintCompare(); else paintRank();
  return [h('div', { class: 'try-form' }, seg, body), h('div', { class: 'try-out' }, errBox, out, h('p', { class: 'try-empty' }, 'How alike the texts are, or the best matching documents, appears here.'))];
}

// ---- Speech to text: record or choose a file, convert to 16 kHz WAV here, send in pieces of under a minute ----
// The audio helpers are shared with the Chat page (public/features/assist.js)
const mediaDecode = blob => AX.decode(blob), mediaPieces = pcm => AX.pieces(pcm), mediaWav = pcm => AX.wav(pcm), mediaB64 = bytes => AX.b64(bytes);
let mediaRec = null;   // { rec, stream, started, timer } while recording
function trySpeech(inst) {
  const T = S.media.stt; const out = h('div', {}), errBox = h('div', {}), state = h('div', { class: 'try-state' });
  const paintOut = () => put(out, T.out ? h('div', { class: 'try-result' },
    h('div', { class: 'try-facts' }, h('span', {}, h('b', {}, clock(T.out.secs * 1000)), ' of audio'), h('span', {}, h('b', {}, fmtMs(T.out.ms)), ' to transcribe'), T.out.pieces > 1 ? h('span', {}, `${T.out.pieces} parts`) : null, h('span', {}, T.out.model)),
    h('div', { class: 'try-transcript' }, T.out.text || '(No speech was heard.)'),
    h('div', { class: 'try-actions' }, h('button', { class: 'btn', onclick: () => copy(T.out.text) }, 'Copy text'))) : null);
  const player = h('div', {});
  const showAudio = () => put(player, T.audio ? h('div', { class: 'try-clip' }, h('audio', { controls: true, src: T.audio.url, preload: 'metadata' }), h('small', {}, T.audio.name),
    // a recording that has no text yet (it failed, or was made before this model ran) can be sent without recording it again
    T.out || recBtn.disabled ? null : h('button', { class: 'btn', onclick: () => transcribe() }, 'Turn into text')) : null);
  const transcribe = async () => {
    if (!T.audio) return;
    put(errBox, null); recBtn.disabled = fileBtn.disabled = true; showAudio();
    try {
      put(state, h('span', { class: 'dot starting' }), 'Reading the audio…');
      const pcm = await mediaDecode(T.audio.blob); const pieces = mediaPieces(pcm); const texts = []; const t0 = performance.now();
      for (let k = 0; k < pieces.length; k++) {
        put(state, h('span', { class: 'dot starting' }), pieces.length > 1 ? `Transcribing part ${k + 1} of ${pieces.length}…` : 'Transcribing…');
        const r = await api('media/transcribe', 'POST', { instance: inst.id, audio: mediaB64(mediaWav(pieces[k])), language: T.language.trim() });
        texts.push(String(r.text).split('\n').map(l => l.trim()).filter(Boolean).join(' '));   // Whisper puts each segment on its own line
      }
      T.out = { text: texts.filter(Boolean).join(' '), secs: pcm.length / 16000, ms: performance.now() - t0, pieces: pieces.length, model: inst.modelName };
      put(state, null); paintOut();
    } catch (e) { put(state, null); put(errBox, mediaFailed(e)); }
    if (recBtn.isConnected) recBtn.disabled = fileBtn.disabled = false;
    showAudio();
  };
  const take = (blob, name) => { if (T.audio) URL.revokeObjectURL(T.audio.url); T.audio = { blob, name, url: URL.createObjectURL(blob) }; T.out = null; paintOut(); transcribe(); };
  const file = h('input', { type: 'file', accept: 'audio/*,.wav,.mp3,.m4a,.ogg,.webm,.flac', hidden: true, onchange: e => { const f = e.target.files[0]; if (f) take(f, f.name); e.target.value = ''; } });
  const fileBtn = h('button', { class: 'btn', onclick: () => file.click() }, 'Choose an audio file');
  const recBtn = h('button', { class: 'btn primary try-rec', onclick: () => (mediaRec ? stopRec() : startRec()) }, icon(I.mic), 'Record');
  const paintRec = () => { if (!recBtn.isConnected) return; put(recBtn, mediaRec ? [h('span', { class: 'try-live' }), `Stop, ${clock(Date.now() - mediaRec.started)}`] : [icon(I.mic), 'Record']); recBtn.classList.toggle('on', !!mediaRec); };
  async function startRec() {
    if (!navigator.mediaDevices || !window.MediaRecorder) return toast('This window cannot record audio. Choose a file instead.', true);
    let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast('The microphone is not available. Allow it for this page, or choose a file.', true); }
    const rec = new MediaRecorder(stream); const chunks = [];
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => { stream.getTracks().forEach(t => t.stop()); clearInterval(mediaRec && mediaRec.timer); mediaRec = null; paintRec();
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' }); if (!blob.size) return; const name = `Recording, ${new Date().toLocaleTimeString()}`;
      if (recBtn.isConnected) take(blob, name); else { T.audio = { blob, name, url: URL.createObjectURL(blob) }; T.out = null; } };
    mediaRec = { rec, stream, started: Date.now(), timer: setInterval(paintRec, 500) }; rec.start(); paintRec();
  }
  function stopRec() { if (mediaRec && mediaRec.rec.state !== 'inactive') mediaRec.rec.stop(); }
  paintRec(); showAudio(); paintOut();
  return [h('div', { class: 'try-form' },
    h('div', { class: 'try-actions' }, recBtn, fileBtn, file), player,
    h('label', { class: 'try-field' }, 'Language', h('input', { class: 'field', value: T.language, placeholder: 'As started', 'aria-label': 'Language', title: 'A language code such as en or de, or auto. Empty uses what the model was started with.', oninput: e => { T.language = e.target.value; } })),
    h('small', { class: 'try-note' }, 'Audio is converted to 16 kHz WAV in this window and sent to the model in parts of under a minute. Nothing leaves this computer.')),
  h('div', { class: 'try-out' }, errBox, state, out, h('p', { class: 'try-empty' }, 'The words appear here once you record something or choose a file.'))];
}

// ---- Images ----
const MEDIA_SIZES = ['512x512', '768x768', '1024x1024', '512x768', '768x512', '832x1216', '1216x832'];
// What the running picture engine uses for a setting nobody set (spec section 31, "usual"), asked once per running model.
const mediaUsual = {};
function pictureUsual(inst, eng, perModel) {
  if (perModel && perModel.usual) return { usual: perModel.usual, words: {}, offers: {} };          // ComfyUI: the workflow's own values
  if (!eng.pictures) return { usual: { size: '512x512' }, words: {}, offers: {}, ours: ['size'] };   // nothing is known of it: it always gets a size
  if (!eng.pictures.usual && !eng.pictures.ask) return { usual: {}, words: {}, offers: {} };
  if (!mediaUsual[inst.id]) {
    mediaUsual[inst.id] = { usual: {}, words: {}, offers: {} };
    api(`pictures/usual?instance=${encodeURIComponent(inst.id)}`).then(r => { mediaUsual[inst.id] = r; if (S.view === 'try' && S.media.tab === 'images') renderMain(); }, () => { /* the boxes say it in words */ });
  }
  return mediaUsual[inst.id];
}
function tryImages(inst) {
  const G = S.media.img; const errBox = h('div', {}), gallery = h('div', { class: 'try-gallery' });
  const paintGallery = () => put(gallery, G.images.map(im => h('figure', { class: 'try-image' },
    h('img', { src: im.url, alt: im.prompt, width: im.w || null, height: im.h || null, loading: 'lazy' }),
    h('figcaption', {}, h('div', { class: 'grow' }, h('div', { class: 'p', title: im.prompt }, im.prompt), h('div', { class: 'try-facts' }, [im.w && im.h && `${im.w} × ${im.h}`, im.steps && `${im.steps} steps`, im.seed !== '' && im.seed != null && `Seed ${im.seed}`, fmtMs(im.ms), im.model].filter(Boolean).map(t => h('span', {}, t)))),
      h('a', { class: 'btn', href: im.url, download: `roundhouse-${im.at}.${im.ext}`, title: 'Save the image' }, 'Save')))));
  // how this engine (and, for ComfyUI, this model's workflow) takes each setting: spec section 31, public/features/media-pictures.js
  const P = window.SBPictures; const eng = S.engines.find(e => e.id === inst.engine) || { id: inst.engine, name: inst.engineName };
  const libModel = S.lib.models.find(m => m.id === inst.model) || null;
  const perModel = inst.pictures || (libModel && libModel.services && libModel.services[inst.engine] && libModel.services[inst.engine].pictures) || null;
  const own = pictureUsual(inst, eng, perModel);
  const generate = async () => {
    const prompt = G.prompt.trim(); if (!prompt) throw new Error('Describe the image first.');
    const values = { steps: G.steps, guidance: G.cfg, negative: G.negative.trim(), seed: G.seed, size: G.size || ((own.ours || []).includes('size') ? own.usual.size : ''), count: G.count || 1 };
    const [w, hgt] = (values.size || own.usual.size || '').split('x').map(Number);
    const { body } = P.request({ model: inst.alias, prompt, values }, eng, perModel);
    const start = perModel && perModel.image ? G.picture : null;
    if (perModel && perModel.image === 'required' && !start) throw new Error('Choose the picture to start from.');
    const t0 = performance.now();
    // ComfyUI: its queue and steps while it works, with Cancel for this picture only (public/features/comfyui.js)
    const prog = /^comfyui(-own)?$/.test(inst.engine) && window.SBComfy ? window.SBComfy.progress(inst) : null;
    if (prog) errBox.before(prog.el);
    let j; try { j = await (await (start ? mediaForm('images/edits', body, start) : mediaPost('images/generations', body))).json(); } finally { if (prog) prog.stop(); }
    const ext = j.output_format || 'png'; const ms = performance.now() - t0;
    const steps = P.state('steps', eng, perModel).on && G.steps !== '' ? +G.steps : null, seed = P.state('seed', eng, perModel).on && body.seed != null ? body.seed : '';
    const got = (j.data || []).map(d => {
      if (d.b64_json) { const bin = atob(d.b64_json); const bytes = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k); return { url: URL.createObjectURL(new Blob([bytes], { type: `image/${ext}` })), seed: d.seed ?? seed }; }
      return d.url ? { url: d.url, seed: d.seed ?? seed } : null;
    }).filter(Boolean);
    if (!got.length) throw new Error('The engine sent no image.');
    for (const g of got.reverse()) G.images.unshift({ url: g.url, prompt, w, h: hgt, steps, seed: g.seed, ms, model: inst.modelName, at: Date.now(), ext });
    while (G.images.length > 24) { const old = G.images.pop(); if (old.url.startsWith('blob:')) URL.revokeObjectURL(old.url); }
    paintGallery();
  };
  const go_ = h('button', { class: 'btn primary' }, 'Generate'); go_.addEventListener('click', mediaRun(go_, 'Generating…', errBox, generate));
  const prompt = h('textarea', { class: 'field', rows: 3, value: G.prompt, placeholder: 'Describe the image. For example: a lighthouse on a cliff at sunset, oil painting', 'aria-label': 'Prompt',
    oninput: e => { G.prompt = e.target.value; }, onkeydown: e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go_.click(); } } });
  // the engine's own value stands in the box until it is changed, and only a changed one is sent
  const box = (key, setting, label, title, sizes = null) => (P.state(setting, eng, perModel).on ? window.SBAsk.box(setting, { label, title, get: () => G[key], set: v => { G[key] = v; }, usual: own.usual[setting], words: own.words[setting], ours: (own.ours || []).includes(setting), who: eng.name || inst.engineName, range: P.limits(setting, eng, perModel), sizes })
    : field(key, setting, label, {}));
  // a setting this engine does not take is greyed, with the reason (as "How it answers" does)
  const field = (key, setting, label, attrs, wide) => {
    const st = P.state(setting, eng, perModel); const lim = P.limits(setting, eng, perModel);
    const id = `try-img-${setting}`;
    const input = h('input', { class: 'field', id, value: st.on ? G[key] : '', disabled: !st.on, 'aria-describedby': st.on ? null : `${id}-why`, ...attrs,
      title: st.on ? [attrs.title, lim && `${eng.name || 'This engine'} takes ${lim[0].toLocaleString()} to ${lim[1].toLocaleString()}.`].filter(Boolean).join(' ') : st.why,
      oninput: e => { G[key] = setting === 'negative' ? e.target.value : e.target.value.trim(); } });
    return h('label', { class: `try-field${wide ? ' wide' : ''}${st.on ? '' : ' off'}` }, label, input, st.on ? null : h('small', { class: 'try-off', id: `${id}-why` }, st.why));
  };
  const more = h('div', { class: 'try-grid', hidden: !G.shown },
    box('steps', 'steps', 'Steps', 'Turbo models need 1 to 4, ordinary ones 20 to 30.'),
    box('cfg', 'guidance', 'Prompt strength', 'Turbo models want 1; ordinary ones 5 to 8.'),
    field('seed', 'seed', 'Seed', { placeholder: 'Random', inputMode: 'numeric', title: 'The same seed and settings give the same image.' }),
    field('count', 'count', 'Pictures', { placeholder: '1', inputMode: 'numeric', title: 'How many pictures one request makes.' }),
    field('negative', 'negative', 'Leave out', { placeholder: 'Optional. For example: blurry, text, watermark' }, true),
    eng.pictures ? null : h('small', { class: 'try-note wide' }, `${eng.name || inst.engineName}'s plug-in does not say how it takes picture settings, so RoundHouse sends steps, cfg_scale, negative_prompt, seed and n as most engines name them.`));
  const moreBtn = h('button', { class: 'btn quiet', 'aria-expanded': String(G.shown), onclick: () => { G.shown = !G.shown; more.hidden = !G.shown; moreBtn.textContent = G.shown ? 'Fewer settings' : 'More settings'; moreBtn.setAttribute('aria-expanded', String(G.shown)); } }, G.shown ? 'Fewer settings' : 'More settings');
  paintGallery();
  // a workflow that starts from a picture
  const from = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, onchange: e => { G.picture = e.target.files[0] || null; paintFrom(); } });
  const fromName = h('small', { class: 'grow' }); const paintFrom = () => put(fromName, G.picture ? G.picture.name : perModel && perModel.image === 'required' ? 'This workflow starts from a picture.' : 'Optional: a picture to start from.'); paintFrom();
  return [h('div', { class: 'try-form' }, h('label', { class: 'try-field' }, 'Prompt', prompt),
    perModel && perModel.image ? h('div', { class: 'try-actions' }, h('button', { class: 'btn', onclick: () => from.click() }, 'Choose a picture'), from, fromName) : null,
    perModel && perModel.noSize ? h('small', { class: 'try-note' }, 'The size is set in the workflow.') : box('size', 'size', 'Size', 'Width x height in pixels, such as 1024x1024. Any size can be typed.', (own.offers && own.offers.sizes) || MEDIA_SIZES),
    more, moreBtn, h('div', { class: 'try-go' }, go_)),
  h('div', { class: 'try-out' }, errBox, gallery, h('p', { class: 'try-empty' }, 'Your images appear here, newest first. They stay until you close this window; save the ones you want to keep.'))];
}

// ---- Text to speech ----
const MEDIA_VOICES = [['af_heart', 'Kokoro, warm'], ['af_bella', 'Kokoro'], ['am_adam', 'Kokoro'], ['bf_emma', 'Kokoro, British'], ['kobo', 'KoboldCpp'], ['cheery', 'KoboldCpp'], ['alloy', 'OpenAI name']];
// The voices an engine lists itself (spec section 31, "voices"), fetched once per running model: { list, def } or
// { none: why }. Engines that list none keep the page's own suggestions.
const mediaVoices = {};
function speakVoices(inst) {
  const eng = S.engines.find(e => e.id === inst.engine);
  if (!eng || !eng.voices) return null;
  if (!mediaVoices[inst.id]) {
    mediaVoices[inst.id] = { loading: true };
    api(`media/voices?instance=${encodeURIComponent(inst.id)}`).then(r => { mediaVoices[inst.id] = r.voices && r.voices.length ? { list: r.voices, def: r.default || r.voices[0] } : { none: `${eng.name} listed no voices.` }; })
      .catch(e => { mediaVoices[inst.id] = { none: e.message }; }).finally(() => { if (S.media.tab === 'speak') renderMain(); });
  }
  return mediaVoices[inst.id];
}
function trySpeak(inst) {
  const V = S.media.tts; const own = speakVoices(inst);
  const eng = S.engines.find(e => e.id === inst.engine) || {}; const can = eng.speech || {};   // what an adapter's engine answers in (spec section 36)
  const formats = [['mp3', 'MP3'], ['wav', 'WAV'], ['opus', 'Opus']].filter(([v]) => !can.formats || can.formats.includes(v));
  if (!formats.some(([v]) => v === V.format)) V.format = formats[0][0];
  const fallback = own && own.def ? own.def : inst.engine === 'kokoro-fastapi-docker' ? 'af_heart' : 'alloy'; const out = h('div', {}), errBox = h('div', {});
  const paintOut = () => put(out, V.out ? h('div', { class: 'try-result' },
    h('div', { class: 'try-facts' }, h('span', {}, h('b', {}, fmtMs(V.out.ms)), ' to make'), h('span', {}, `${Math.round(V.out.bytes / 1024)} KB ${V.out.ext.toUpperCase()}`), V.out.voice ? h('span', {}, `Voice ${V.out.voice}`) : null, h('span', {}, V.out.model)),
    h('div', { class: 'try-clip' }, h('audio', { controls: true, src: V.out.url, autoplay: !!V.out.fresh }), h('a', { class: 'btn', href: V.out.url, download: `roundhouse-speech-${V.out.at}.${V.out.ext}` }, 'Save'))) : null);
  const speak = async () => {
    const text = V.text.trim(); if (!text) throw new Error('Type something to read aloud.');
    const body = { model: inst.alias, input: text, response_format: V.format };
    body.voice = V.voice.trim() || fallback;
    if (can.speed !== false && V.speed !== '' && +V.speed > 0) body.speed = +V.speed;
    Object.assign(body, window.SBVoiceSample.fields(V.sample, eng.cloning));
    const t0 = performance.now();
    const blob = await (await mediaPost('audio/speech', body)).blob();
    if (!blob.size) throw new Error('The engine sent no audio.');
    if (V.out) URL.revokeObjectURL(V.out.url);
    const ext = /wav/.test(blob.type) ? 'wav' : /mpeg|mp3/.test(blob.type) ? 'mp3' : /ogg|opus/.test(blob.type) ? 'ogg' : V.format;
    V.out = { url: URL.createObjectURL(blob), bytes: blob.size, ms: performance.now() - t0, ext, voice: body.voice_sample ? 'from your sample' : body.voice, model: inst.modelName, at: Date.now(), fresh: true };
    paintOut(); V.out.fresh = false;
  };
  const go_ = h('button', { class: 'btn primary' }, 'Speak'); go_.addEventListener('click', mediaRun(go_, 'Making speech…', errBox, speak));
  const voice = h('input', { class: 'field', value: V.voice, placeholder: own && own.loading ? 'Reading voices…' : fallback, 'aria-label': 'Voice', title: own && own.none ? `${own.none} Type a voice the model knows.` : own && own.list ? `${own.list.length} voices from ${inst.engineName}` : 'A voice name the model knows', oninput: e => { V.voice = e.target.value; } });
  const choices = own && own.list ? own.list.map(v => [v, `${inst.engineName}${v === own.def ? ', default' : ''}`]) : MEDIA_VOICES;
  paintOut();
  return [h('div', { class: 'try-form' },
    h('label', { class: 'try-field' }, 'Text', h('textarea', { class: 'field', rows: 6, value: V.text, placeholder: 'Type what to read aloud', 'aria-label': 'Text to read aloud', oninput: e => { V.text = e.target.value; } })),
    h('label', { class: 'try-field' }, 'Voice', combo(voice, choices, v => { voice.value = v; V.voice = v; })),
    h('div', { class: 'try-pair' },
      h('label', { class: 'try-field' }, 'Format', h('select', { class: 'field', onchange: e => { V.format = e.target.value; } }, formats.map(([v, t]) => h('option', { value: v, selected: v === V.format }, t)))),
      can.speed === false ? null : h('label', { class: 'try-field' }, 'Speed', h('input', { class: 'field', value: V.speed, placeholder: '1, normal', inputMode: 'decimal', oninput: e => { V.speed = e.target.value.trim(); } }))),
    window.SBVoiceSample.row(V.sample, eng.cloning), h('div', { class: 'try-go' }, go_)),
  h('div', { class: 'try-out' }, errBox, out, h('p', { class: 'try-empty' }, 'The recording appears here, ready to play and save.'))];
}

// ---- the page ----
// What the page was drawn from: the running models, and while there is none for this tab also what loads and what is installed
let mediaSig = '', mediaFound = null;
const mediaFlows = tab => (window.SBWorkflows && ['images', 'videos'].includes(tab) ? window.SBWorkflows.instances(tab) : []);
const mediaNow = tab => JSON.stringify([mediaReady().map(i => i.id), mediaFlows(tab).map(i => [i.id, i.modelName]), S.media.on ? null : [mediaStarting(tab).map(i => i.id), S.engines.filter(e => e.found).map(e => e.id)]]);
// Speech opens on the kind used last, else on the one a running model can do
const mediaVoiceTab = () => S.media.voice || (MEDIA_VOICE.find(([id]) => mediaReady().some(i => mediaKinds(i).has(id))) || MEDIA_VOICE[0])[0];
VIEWS.try = () => {
  const M = S.media;
  const tab = M.tab, extra = mediaExtra(tab);
  const voice = mediaVoice(tab); if (voice) M.voice = tab;
  const row = (label, list, on, pick) => h('div', { class: 'seg', role: 'tablist', 'aria-label': label }, list.map(([id, t]) => h('button', { class: id === on ? 'on' : '', role: 'tab', 'aria-selected': String(id === on), onclick: () => { M.tab = pick(id); renderMain(); } }, t)));
  const seg = row('What to try', MEDIA_TABS, voice ? 'speech' : tab, id => (id === 'speech' ? mediaVoiceTab() : id));
  const bar = h('div', { class: 'try-bar' }, seg, voice ? row('Speech', MEDIA_VOICE, tab, id => id) : null);
  // in a narrow window the row of tabs scrolls: the chosen one is brought into view
  requestAnimationFrame(() => { const on = seg.querySelector('.on'); if (on && seg.scrollWidth > seg.clientWidth) seg.scrollLeft = on.offsetLeft - seg.offsetLeft - 12; });
  const { picker, chosen } = mediaPicker(tab); M.on = chosen;
  mediaSig = mediaNow(tab);
  const LEDE = 'Models that do more than chat: make pictures, videos, music and speech, or turn sound, documents and texts into something you can use.';
  if (!chosen) return h('div', { class: 'page try' }, head('Try', LEDE), bar, mediaStart(tab));
  const panel = extra ? extra.panel(chosen, { run: mediaRun, post: mediaPost, ms: fmtMs }) : { embeddings: tryEmbeddings, speech: trySpeech, images: tryImages, videos: window.SBTryVideos, speak: trySpeak }[tab](chosen);
  // every kind is laid out alike: the model and what is asked of it, then the result beside it
  const [form, out] = panel;
  form.prepend(h('label', { class: 'try-field' }, 'Model', picker));
  form.append(h('small', { class: 'try-route' }, 'Sent to ', h('span', { class: 'mono' }, tab === 'speech' ? `${chosen.endpoint}/audio/transcriptions` : `${S.status.endpoint}/${{ embeddings: 'embeddings', images: 'images/generations', videos: 'videos', speak: 'audio/speech', ...(extra ? { [tab]: extra.path } : {}) }[tab]}`), ` as model ${chosen.alias}`));
  out.prepend(h('div', { class: 'try-state try-wait', role: 'status' }));
  return h('div', { class: 'page try' }, head('Try', LEDE), bar,
    h('div', { class: 'try-cols' }, form, out));
};
// Running models or workflows changed: redraw the page, unless the user is in the middle of something there
function mediaRefresh() {
  if (mediaNow(S.media.tab) === mediaSig || mediaRec || sheetClose || document.querySelector('.dialog') || document.querySelector('.try .btn:disabled') || [...document.querySelectorAll('.try video')].some(v => !v.paused)) return;
  renderMain();
}
HOOKS.poll.push(() => {
  if (S.view !== 'try') { if (mediaRec && mediaRec.rec.state !== 'inactive') mediaRec.rec.stop(); return; }
  // an engine installed from here may bring a model of its own: the library says so again
  const found = S.engines.filter(e => e.found).length; if (mediaFound != null && found > mediaFound) api('library').then(l => { S.lib = l; mediaSig = ''; }).catch(() => {}); mediaFound = found;
  mediaRefresh();
});
// A running model that does something other than chat gets a Try button on its card
HOOKS.runningCard.push(i => {
  if (i.status !== 'ready') return null; const k = [...mediaKinds(i)]; if (!k.length) return null;
  return h('button', { class: 'btn', onclick: () => { S.media.tab = k[0]; S.media.inst[k[0]] = i.id; go('try'); } }, 'Try');
});
// A model its engine brings itself ("ownModel", spec section 36): what the first start downloads is said before Start
HOOKS.modelSheet.push(({ model }) => (model.own && model.own.note ? h('div', { class: 'notice try-sheet-note' }, h('div', { class: 'grow' }, h('b', {}, `The first start downloads ${model.name}`), model.own.note)) : null));
// Starting a model: an embedding model gets the engine's embedding switch; an image model starts on stable-diffusion.cpp
HOOKS.modelSheet.push(({ model, st, apply }) => {
  const emb = model.category === 'embedding' || /rerank/i.test(model.name);
  const sd = (model.runs || []).includes('sd-cpp') && S.engines.some(e => e.id === 'sd-cpp' && e.found);
  if (!emb && !sd) return null;
  const note = h('div', { class: 'notice try-sheet-note', hidden: true });
  let seen = null, mounted = false, switched = false, was = null; const t0 = Date.now();
  const tick = () => {
    if (note.isConnected) mounted = true; else if (mounted || Date.now() - t0 > 10000) return clearInterval(timer);
    if (st.engine !== was) { was = st.engine; note.hidden = true; }    // another engine: its options are still being read
    if (!st.engine || st.options === seen) return;
    seen = st.options;
    if (sd && !switched && st.engine.id !== 'sd-cpp') {   // once: an image model belongs on the image engine
      switched = true; const b = document.querySelector('.engine-opt[data-id="sd-cpp"]'); if (b) { b.click(); return; }
    }
    if (sd && st.engine.id === 'sd-cpp') { put(note, h('div', { class: 'grow' }, h('b', {}, 'An image model'), 'stable-diffusion.cpp makes images with it. Once it is ready, open Try to make one.')); note.hidden = false; return; }
    if (!emb) { note.hidden = true; return; }
    const find = f => st.options.find(o => o.flag === f || (o.aliases || []).includes(f));
    const add = {};
    if (find('--embedding')) add[find('--embedding').flag] = true;
    if (/rerank/i.test(model.name) && find('--rerank')) add[find('--rerank').flag] = true;
    const runner = find('--runner'); if (runner && (runner.choices || []).includes('pooling')) add[runner.flag] = 'pooling';
    if (!Object.keys(add).length) { note.hidden = true; return; }
    if (Object.entries(add).some(([k, v]) => st.values[k] !== v)) apply({ ...st.values, ...add }, st.extra);
    const flags = Object.entries(add).map(([k, v]) => (v === true ? k : `${k} ${v}`)).join(' and ');
    put(note, h('div', { class: 'grow' }, h('b', {}, 'An embedding model'), `RoundHouse set ${flags}, so ${st.engine.name} answers at /v1/embeddings${add['--rerank'] ? ' and /v1/rerank' : ''} instead of chat. Try it on the Try page.`));
    note.hidden = false;
  };
  const timer = setInterval(tick, 200);
  return note;
});
