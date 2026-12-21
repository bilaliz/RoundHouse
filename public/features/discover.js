// Discover: one place to find new models on Hugging Face and ModelScope, on the Models page. Every result says which
// engines here can run it (by its format, the engine's own catalog tags and its "accepts" rules), and the list can be
// narrowed to one engine. Engines this computer's hardware cannot run are never offered. Signing in to Hugging Face is
// offered first, because gated models (Llama, Gemma…) cannot be downloaded without it, but searching works without.
(() => {
  const D = { q: '', task: 'text', source: 'huggingface', format: '', sort: 'trendingScore', engine: 'all', engQ: '', results: [], next: null, loading: false, error: null, seq: 0, signedIn: null, started: false };
  const TASKS = [['text', 'Chat & text'], ['vision', 'Sees pictures'], ['image', 'Makes pictures'], ['speech', 'Speech to text'], ['voice', 'Text to speech'], ['embed', 'Embeddings']];
  const FORMATS = [['', 'Any format'], ['gguf', 'GGUF'], ['safetensors', 'Safetensors'], ['onnx', 'ONNX'], ['openvino', 'OpenVINO'], ['mlx', 'MLX'], ['exl3', 'EXL3'], ['exl2', 'EXL2'], ['mlc', 'MLC']];
  const SORTS = [['downloads', 'Most downloaded'], ['trendingScore', 'Trending'], ['likes', 'Most liked'], ['lastModified', 'Recently updated']];
  const TEXT = new Set(['text-generation', 'image-text-to-text', 'conversational', 'text2text-generation', 'any-to-any', 'visual-question-answering']);
  const SKIP_DISMISS = 'sb.discover.noSignIn';
  let root = null, timer = null;

  // ---- which engines run a result ----
  function runs(e, r) {
    if (e.broken || !canRunHere(e)) return false;
    if (e.tasks ? !(r.task && e.tasks.includes(r.task)) : (r.task && !TEXT.has(r.task))) return false;
    const marks = r.marks || [];
    const tagHit = (e.catalogTags || []).some(t => !['gguf', 'safetensors'].includes(t) && marks.includes(String(t).toLowerCase()));
    const fmts = (r.formats || []).filter(f => e.formats.includes(f));
    if (!tagHit && !fmts.length) return false;
    if (tagHit) return true;
    // the engine's own narrowing for this format: a name pattern; a rule that needs the model's config file is only
    // trusted when the result carries the engine's catalog tag (checked above)
    return fmts.some(f => { const rule = e.accepts && e.accepts[f]; if (!rule || typeof rule !== 'object') return true;
      if (Array.isArray(rule.configHas) && rule.configHas.length) return false;
      if (rule.nameMatches) { try { return new RegExp(rule.nameMatches, 'i').test(r.repo); } catch { return true; } }
      return true; });
  }
  // installed first; among those, an engine whose own catalog tag the model carries (built for it) before general ones
  const tagged = (e, r) => (e.catalogTags || []).some(t => !['gguf', 'safetensors'].includes(t) && (r.marks || []).includes(String(t).toLowerCase()));
  // A name pattern an engine lists for a format ("accepts") that this model name matches: the engine was made for it.
  const madeFor = (e, name) => Object.values(e.accepts || {}).some(rule => { if (!rule || !rule.nameMatches) return false; try { return new RegExp(rule.nameMatches, 'i').test(name); } catch { return false; } });
  // How well an engine will do here, from what it has done on this computer: measured speed first, then how often its
  // starts worked. An engine never measured ranks after measured ones; one made for the model ranks ahead of general ones.
  // Library models with a name like this one ("qwen4 35b a3b" in Qwen4-35B-A3B-Unbound-NVFP4): most of the words match.
  const words = t => String(t || '').toLowerCase().split(/[^a-z0-9.]+/).filter(w => w.length > 1 && !/^(gguf|q\d.*|iq\d.*|bf16|f16|fp8|nvfp4|awq|gptq|instruct|it|chat)$/.test(w));
  function similarInLibrary(name) {
    const q = words(name); if (q.length < 2) return [];
    return S.lib.models.filter(m => { const w = new Set(words(`${m.name} ${m.repo || ''}`)); const hit = q.filter(x => w.has(x)).length; return hit >= 2 && hit / q.length >= 0.6; });
  }
  const runsSimilar = (e, name) => similarInLibrary(name).some(m => (m.runs ? m.runs.includes(e.id) : e.formats.includes(m.format)));
  function score(e, name) {
    const p = e.proof || {}; const tries = (p.ready || 0) + (p.failed || 0); const reliable = tries ? p.ready / tries : null;
    return [e.found ? 1 : 0, runsSimilar(e, name) ? 1 : 0, p.tps != null && (reliable == null || reliable >= 0.5) ? 1 : 0, madeFor(e, name) ? 1 : 0, p.tps || 0, reliable ?? 0.5];
  }
  const byScore = name => (a, b) => { const x = score(a, name), y = score(b, name); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i]; return a.name.localeCompare(b.name); };
  const why = (e, name) => { const p = e.proof || {}; const tries = (p.ready || 0) + (p.failed || 0);
    return [p.tps != null ? `${Math.round(p.tps)} tokens/s measured here` : e.found ? 'Not measured here yet' : null,
      tries ? `started ${p.ready} of ${tries} time${tries === 1 ? '' : 's'}` : null, runsSimilar(e, name) ? 'runs a similar model in your library' : null, madeFor(e, name) ? 'made for this model' : null, e.found ? null : 'not installed'].filter(Boolean).join(' · '); };
  const enginesOf = r => S.engines.filter(e => runs(e, r)).sort((a, b) => (tagged(b, r) - tagged(a, r)) || byScore(r.repo)(a, b));
  const inLibrary = r => S.lib.models.some(m => m.repo && m.repo.toLowerCase() === r.repo.toLowerCase());

  // ---- loading ----
  async function load(more) {
    const mine = ++D.seq; D.loading = true; D.error = null; if (!more) { D.results = []; D.next = null; } paint();
    const u = new URLSearchParams({ source: D.source, q: D.q, sort: D.sort, task: D.task, format: D.format }); if (more && D.next) u.set('cursor', D.next);
    try { const r = await api(`hub/discover?${u}`); if (mine !== D.seq) return; D.results = more ? D.results.concat(r.results) : r.results; D.next = r.next; D.signedIn = r.signedIn; }
    catch (err) { if (mine !== D.seq) return; D.error = err.message; }
    D.loading = false; paint();
  }
  const reload = () => { clearTimeout(timer); load(false); };

  // ---- signing in: a Read token from Hugging Face, pasted here; the token page opens with Read already chosen ----
  function signIn() {
    const input = h('input', { class: 'field mono', type: 'password', autocomplete: 'off', spellcheck: false, placeholder: 'hf_…', 'aria-label': 'Hugging Face token', 'aria-describedby': 'dsc-tok-help' });
    const msg = h('small', { id: 'dsc-tok-help', class: 'dsc-help' }, 'The token stays on this computer. RoundHouse uses it only to search and download.');
    const save = h('button', { class: 'btn primary big', type: 'submit' }, 'Sign in');
    const form = h('form', { class: 'dsc-signin', onsubmit: async ev => {
      ev.preventDefault(); if (!input.value.trim()) { msg.textContent = 'Paste the token from Hugging Face first.'; msg.classList.add('bad'); input.focus(); return; }
      save.disabled = true; save.textContent = 'Checking…';
      try { const r = await api('accounts/huggingface', 'POST', { token: input.value.trim() }); const a = r.accounts.find(x => x.id === 'huggingface');
        S.accounts = null; D.signedIn = true; closeSheet(); toast(a && a.user ? `Signed in to Hugging Face as ${a.user}` : 'Signed in to Hugging Face'); reload(); }
      catch (err) { msg.textContent = err.message; msg.classList.add('bad'); save.disabled = false; save.textContent = 'Sign in'; input.focus(); } } },
      h('ol', { class: 'dsc-steps' },
        h('li', {}, h('b', {}, 'Sign in on Hugging Face and make a Read token.'), h('span', {}, 'The page opens with the right kind of token already chosen. Press Create token, then Copy.'),
          h('a', { class: 'btn', href: 'https://huggingface.co/settings/tokens/new?tokenType=read&description=RoundHouse', target: '_blank', rel: 'noopener noreferrer' }, 'Open Hugging Face')),
        h('li', {}, h('b', {}, 'Paste it here.'), h('label', { class: 'dsc-tok' }, input), msg)),
      h('div', { class: 'dsc-signin-foot' }, h('span', { class: 'grow' }, 'No account yet? ', h('a', { href: 'https://huggingface.co/join', target: '_blank', rel: 'noopener noreferrer' }, 'Make one for free'), '.'), save));
    sheet({ title: 'Sign in to Hugging Face', sub: 'Needed for gated models such as Llama and Gemma, and for higher search limits', body: form });
    setTimeout(() => input.focus(), 50);
  }
  function signInBanner() {
    if (D.signedIn !== false || D.source !== 'huggingface' || localStorage.getItem(SKIP_DISMISS)) return null;
    return h('div', { class: 'notice dsc-banner', role: 'note' },
      h('div', { class: 'grow' }, h('b', {}, 'Sign in to Hugging Face for the full catalog'), 'Without it you can search, but models that ask you to accept terms (Llama, Gemma and others) will not download.'),
      h('button', { class: 'btn primary', onclick: signIn }, 'Sign in'),
      h('button', { class: 'btn quiet', onclick: () => { localStorage.setItem(SKIP_DISMISS, '1'); paint(); } }, 'Not now'));
  }

  // ---- one result ----
  function row(r) {
    const engs = enginesOf(r); const have = inLibrary(r);
    const body = h('div', { class: 'hub-choices' }); let open = false;
    const shown = engs.slice(0, 4);
    const chips = engs.length ? [...shown.map(e => explained(h('span', { class: `chip engine${e.found ? '' : ' off'}`, style: { '--tint': e.tint }, title: e.found ? `${e.name} is installed` : `${e.name} can run it, but is not installed` }, e.name), `engine:${e.id}`)),
      engs.length > shown.length ? h('span', { class: 'chip', title: engs.slice(4).map(e => e.name).join(', ') }, `+${engs.length - shown.length}`) : null]
      : h('span', { class: 'chip warn', title: `Formats: ${(r.formats || []).join(', ') || 'not stated'}` }, 'No engine here');
    const headBtn = h('button', { class: 'hub-head', 'aria-expanded': 'false', onclick: () => {
      open = !open; el.classList.toggle('open', open); headBtn.setAttribute('aria-expanded', String(open));
      if (open && !body.dataset.loaded) choose(r, engs, body);
    } },
      h('div', { class: 'grow' },
        h('div', { class: 'hub-name' }, h('span', { class: 'owner' }, explained(h('span', {}, r.repo.split('/')[0]), { owner: true }), '/'), nameEl(r.repo.split('/')[1]),
          r.gated ? h('span', { class: 'chip warn', title: 'You accept its terms on its page, and sign in here' }, 'Terms to accept') : null,
          have ? h('span', { class: 'chip fit' }, 'In your library') : null),
        h('small', {}, [`${count(r.downloads)} downloads`, r.likes ? `${count(r.likes)} likes` : null, r.updated ? `updated ${ago(r.updated)}` : null, (r.formats || []).map(f => f.toUpperCase()).join(', ') || null].filter(Boolean).join(' · '))),
      h('div', { class: 'dsc-runs' }, chips), icon(I.chev));
    const el = h('div', { class: 'hub-row' }, headBtn, body);
    return el;
  }
  // which engine the download is for decides which files are offered (GGUF sizes, a whole folder, an engine's own file)
  function choose(r, engs, body) {
    if (!engs.length) { put(body, h('small', {}, `No engine on this computer loads ${(r.formats || []).map(f => f.toUpperCase()).join(' or ') || 'this kind of model'}. `, h('a', { href: '#engines', onclick: ev => { ev.preventDefault(); go('engines'); } }, 'See the engines'), ' · ', h('a', { href: r.page, target: '_blank', rel: 'noopener noreferrer' }, 'Open its page'))); return; }
    const pick = (D.engine !== 'all' && engs.find(e => e.id === D.engine)) || engs.find(e => e.found) || engs[0];
    const list = h('div', {});
    const sel = engs.length > 1 ? h('label', { class: 'dsc-for' }, h('span', {}, 'Get it for'), h('select', { class: 'field', onchange: ev => fill(engs.find(e => e.id === ev.target.value)) },
      engs.map(e => h('option', { value: e.id, selected: e === pick }, `${e.name}${e.found ? '' : ' (not installed)'}`)))) : null; if (sel && window.SBGlossary) window.SBGlossary.select(sel, v => `engine:${v}`);
    put(body, sel, list);
    async function fill(e) {
      put(list, h('small', {}, 'Reading the file list…'));
      try { const c = await api(`hub/choices?${new URLSearchParams({ engine: e.id, source: r.source, repo: r.repo })}`); body.dataset.loaded = '1';
        put(list, e.found ? null : h('small', { class: 'dsc-help' }, `${e.name} is not installed yet. You can download now and install it later from the Engines page.`), hubChoiceList(e, r, c)); }
      catch (err) { put(list, h('small', { class: 'bad' }, err.message)); }
    }
    fill(pick);
  }

  // ---- the engine rail: results grouped by the engines that run them ----
  function rail() {
    const counts = new Map(); for (const r of D.results) for (const e of enginesOf(r)) counts.set(e.id, (counts.get(e.id) || 0) + 1);
    const list = S.engines.filter(e => counts.has(e.id)).sort((a, b) => (b.found - a.found) || counts.get(b.id) - counts.get(a.id) || a.name.localeCompare(b.name));
    const btn = (id, label, n, e) => h('button', { class: `dsc-eng${D.engine === id ? ' on' : ''}${e && !e.found ? ' off' : ''}`, 'aria-pressed': String(D.engine === id), title: e ? (e.found ? `Show what ${e.name} runs` : `${e.name} is not installed`) : null,
      onclick: () => { D.engine = id; paint(); } }, e ? h('span', { class: 'swatch', style: { '--tint': e.tint || 'var(--text-3)' } }) : null, h('span', { class: 't' }, label), h('span', { class: 'n' }, n));
    // every installed engine that can run this kind of model is listed, also when none of the results loaded so far suits
    // it (an engine for a few model families, or with its own format): it shows 0, and opens its own models instead
    const task = PIPE[D.task] || null;
    const able = S.engines.filter(e => e.found && !e.broken && canRunHere(e) && !counts.has(e.id) && (e.tasks ? e.tasks.includes(task) : TEXT.has(task)) && (!D.format || e.formats.includes(D.format)))
      .sort((a, b) => a.name.localeCompare(b.name));
    const zero = e => h('button', { class: 'dsc-eng zero', title: `None of these results are for ${e.name}. Browse the models it runs.`, onclick: () => browseModels(e) },
      h('span', { class: 'swatch', style: { '--tint': e.tint || 'var(--text-3)' } }), h('span', { class: 't' }, e.name), h('span', { class: 'n' }, '0'));
    const installed = list.filter(e => e.found), other = list.filter(e => !e.found);
    const usual = () => [btn('all', 'All results', D.results.length),
      installed.length || able.length ? [h('div', { class: 'dsc-rail-t' }, 'Installed'), installed.map(e => btn(e.id, e.name, counts.get(e.id), e)), able.map(zero)] : null,
      other.length ? [h('div', { class: 'dsc-rail-t' }, 'Not installed'), other.map(e => btn(e.id, e.name, counts.get(e.id), e))] : null];
    // finding an engine by name: every engine this computer can run, not only those in the results. One with results
    // narrows the list to them; one without opens the models it runs (its own catalog, then the sites)
    const found = q => {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = S.engines.filter(e => !e.broken && canRunHere(e) && words.every(w => `${e.name} ${e.id}`.toLowerCase().includes(w)))
        .sort((a, b) => (counts.has(b.id) - counts.has(a.id)) || (b.found - a.found) || a.name.localeCompare(b.name));
      if (!hits.length) return h('p', { class: 'dsc-rail-none' }, `No engine called "${q}". `, h('button', { class: 'linkish', onclick: () => { S.engQ = q; go('engines'); } }, 'Look on the Engines page'));
      return hits.map(e => counts.has(e.id) ? btn(e.id, e.name, counts.get(e.id), e)
        : h('button', { class: `dsc-eng zero${e.found ? '' : ' off'}`, title: `None of these results are for ${e.name}${e.found ? '' : ' (not installed)'}. Browse the models it runs.`, onclick: () => (e.browse ? browseModels(e) : (S.engQ = e.name, go('engines'))) },
          h('span', { class: 'swatch', style: { '--tint': e.tint || 'var(--text-3)' } }), h('span', { class: 't' }, e.name), h('span', { class: 'n' }, e.found ? 'Browse' : 'Get it')));
    };
    const listEl = h('div', { class: 'dsc-rail-list' });
    const fill = () => { const q = D.engQ.trim(); put(listEl, q ? found(q) : usual()); };
    const input = h('input', { class: 'field', type: 'search', placeholder: 'Find an engine', 'aria-label': 'Find an engine', value: D.engQ, autocomplete: 'off',
      oninput: ev => { D.engQ = ev.target.value; fill(); }, onkeydown: ev => { if (ev.key === 'Escape' && D.engQ) { ev.preventDefault(); D.engQ = ''; ev.target.value = ''; fill(); } } });
    fill();
    return h('div', { class: 'dsc-side' }, h('label', { class: 'search dsc-rail-q' }, icon(I.search), input),
      h('nav', { class: 'dsc-rail', 'aria-label': 'Show results for one engine' }, listEl));
  }

  // Nothing on the sites matched: say which engines here would run a model by that name, fastest and most reliable first,
  // so the next step is clear (browse that engine's own catalog, or install it).
  const PIPE = { text: 'text-generation', vision: 'image-text-to-text', image: 'text-to-image', speech: 'automatic-speech-recognition', voice: 'text-to-speech', embed: 'feature-extraction' };
  const GENERAL = ['gguf', 'safetensors', 'onnx', 'openvino', 'mlx', 'exl2', 'exl3', 'mlc', 'bin'];
  function candidates(name) {
    const task = PIPE[D.task] || null;
    return S.engines.filter(e => !e.broken && canRunHere(e) && (e.tasks ? e.tasks.includes(task) : TEXT.has(task)) && (D.format ? e.formats.includes(D.format) : true)
      && (madeFor(e, name) || runsSimilar(e, name) || e.formats.some(f => GENERAL.includes(f) && !(e.accepts && e.accepts[f] && (e.accepts[f].nameMatches || e.accepts[f].configHas)))))
      .sort(byScore(name));
  }
  function noneFound() {
    const name = D.q.trim();
    const tips = h('p', {}, D.format ? 'Try Any format, other words, or another kind of model.' : 'Try other words, or another kind of model.');
    if (!name) return h('div', { class: 'empty' }, icon(I.search), h('h3', {}, 'Nothing matches'), tips);
    const list = candidates(name).slice(0, 8);
    return h('div', { class: 'dsc-none' },
      h('div', { class: 'empty' }, icon(I.search), h('h3', {}, `No model called "${name}" on ${D.source === 'modelscope' ? 'ModelScope' : 'Hugging Face'}`), tips),
      list.length ? [h('div', { class: 'section-title' }, `Engines on this computer that run a model like "${name}"`),
        h('p', { class: 'section-note' }, 'Fastest and most reliable first, from what each one has done on this computer. Open one to look through the models it runs.'),
        h('ol', { class: 'card rows dsc-rank' }, list.map((e, i) => h('li', {},
          h('span', { class: 'dsc-rank-n', 'aria-hidden': 'true' }, i + 1), h('span', { class: 'swatch', style: { '--tint': e.tint || 'var(--text-3)' } }),
          h('div', { class: 'grow' }, h('b', {}, e.name), h('small', {}, why(e, name))),
          e.found && e.browse ? h('button', { class: 'btn quiet', onclick: () => browseModels(e) }, 'Browse its models')
            : !e.found ? h('button', { class: 'btn quiet', onclick: () => { S.engQ = e.name; go('engines'); } }, 'How to get it') : null)))] : null);
  }

  function paint() {
    if (!root || !root.isConnected) return;
    if (D.engine !== 'all' && !D.results.some(r => enginesOf(r).some(e => e.id === D.engine)) && !D.loading) D.engine = 'all';
    const shown = D.engine === 'all' ? D.results : D.results.filter(r => enginesOf(r).some(e => e.id === D.engine));
    const listEl = h('div', { class: 'hub-list dsc-list', 'aria-live': 'polite', 'aria-busy': String(D.loading) },
      D.error ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'The search did not work'), D.error), h('button', { class: 'btn', onclick: reload }, 'Try again')) : null,
      shown.map(row),
      D.loading ? Array.from({ length: D.results.length ? 2 : 6 }, () => h('div', { class: 'dsc-skel', 'aria-hidden': 'true' })) : null,
      !D.loading && !D.error && !shown.length ? noneFound() : null,
      D.next && !D.loading ? h('button', { class: 'btn', style: { alignSelf: 'center', marginTop: '10px' }, onclick: () => load(true) }, 'Show more') : null);
    put(root.querySelector('.dsc-banner-slot'), signInBanner());
    // results arriving while the engine search is being typed in keep it focused
    const typing = document.activeElement && document.activeElement.closest && document.activeElement.closest('.dsc-rail-q') ? document.activeElement.selectionStart : null;
    put(root.querySelector('.dsc-body'), D.results.length || D.loading ? rail() : null, listEl);
    if (typing != null) { const i = root.querySelector('.dsc-rail-q input'); if (i) { i.focus(); i.setSelectionRange(typing, typing); } }
    root.querySelector('.dsc-body').classList.toggle('no-rail', !D.results.length && !D.loading);
  }

  function view() {
    const field = (label, opts, key) => h('label', { class: 'dsc-sel' }, h('span', { class: 'sr' }, label), h('select', { class: 'field', 'aria-label': label, onchange: ev => { D[key] = ev.target.value; D.engine = 'all'; reload(); } },
      opts.map(([v, t]) => h('option', { value: v, selected: D[key] === v }, t))));
    const search = h('label', { class: 'search dsc-search' }, icon(I.search), h('input', { class: 'field', type: 'search', value: D.q, placeholder: 'Search Hugging Face and ModelScope, for example qwen or llama 8b', 'aria-label': 'Search for models',
      oninput: ev => { D.q = ev.target.value.trim(); clearTimeout(timer); timer = setTimeout(() => load(false), 350); }, onkeydown: ev => { if (ev.key === 'Enter') reload(); } }));
    const kinds = h('div', { class: 'seg dsc-kinds', role: 'radiogroup', 'aria-label': 'Kind of model' }, TASKS.map(([v, t]) => h('button', { class: D.task === v ? 'on' : '', role: 'radio', 'aria-checked': String(D.task === v),
      onclick: ev => { D.task = v; D.engine = 'all'; [...ev.currentTarget.parentNode.children].forEach(b => { const on = b === ev.currentTarget; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }); reload(); } }, t)));
    root = h('div', { class: 'dsc' },
      h('div', { class: 'dsc-banner-slot' }),
      h('div', { class: 'dsc-bar' }, search, field('Site', [['huggingface', 'Hugging Face'], ['modelscope', 'ModelScope']], 'source'), window.SBGlossary ? window.SBGlossary.select(field('Format', FORMATS, 'format')) : field('Format', FORMATS, 'format'), field('Order', SORTS, 'sort')),
      kinds,
      h('div', { class: 'dl-strip' }),
      h('div', { class: 'dsc-body' }));
    if (!D.started) { D.started = true; queueMicrotask(() => load(false)); } else queueMicrotask(paint);
    queueMicrotask(paintDownloads);
    return root;
  }

  window.SBDiscover = { view, signIn, runs, state: D };
})();
