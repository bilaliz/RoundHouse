// Discover: one place to find new models on Hugging Face and ModelScope, on the Models page. Every result says which
// engines here can run it (by its format, the engine's own catalog tags and its "accepts" rules), and the list can be
// narrowed to one engine. Engines this computer's hardware cannot run are never offered. Signing in to Hugging Face is
// offered first, because gated models (Llama, Gemma…) cannot be downloaded without it, but searching works without.
(() => {
  const D = { q: '', task: 'text', source: 'huggingface', format: '', sort: 'trendingScore', engine: 'all', engQ: '', results: [], next: null, loading: false, error: null, seq: 0, signedIn: null, started: false, typed: false, all: { key: '', results: [] } };
  const K = () => window.SBKinds, TASKS = () => K().KINDS.map(k => [k.find, k.name]), kindOf = task => (K().KINDS.find(k => k.find === task) || {}).id;      // the same kinds as on the Engines page (loaded after this file)
  const FORMATS = [['', 'Any format'], ['gguf', 'GGUF'], ['safetensors', 'Safetensors'], ['onnx', 'ONNX'], ['openvino', 'OpenVINO'], ['mlx', 'MLX'], ['exl3', 'EXL3'], ['exl2', 'EXL2'], ['mlc', 'MLC']];
  const SORTS = [['downloads', 'Most downloaded'], ['trendingScore', 'Trending'], ['likes', 'Most liked'], ['lastModified', 'Recently updated']];
  const TEXT = new Set(['text-generation', 'image-text-to-text', 'conversational', 'text2text-generation', 'any-to-any', 'visual-question-answering']);
  const SKIP_DISMISS = 'sb.discover.noSignIn';
  let root = null, timer = null, pickTimer = null;

  // ---- which engines run a result ----
  function runs(e, r) {
    if (e.broken || !canRunHere(e)) return false;
    // seeing, hearing and talking are looked for in an engine too: one that only chats runs such a model without them
    const kinds = e.kinds || ['chat'], kind = kindOf(D.task); if (['sees', 'hears', 'live'].includes(kind) && !kinds.includes(kind)) return false;
    if (kind === 'live') { const rule = (r.formats || []).includes('gguf') ? K().TURNS : K().LIVE; if (e.ownModel || !rule.test([r.repo, ...(r.marks || [])].join(' '))) return false; }      // only the ones it is known to talk with
    else if (!r.task ? !!e.tasks : TEXT.has(r.task) ? (e.tasks ? !e.tasks.includes(r.task) : !kinds.includes('chat')) : !kinds.includes(K().ofTask(r.task))) return false;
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
      tries ? `started ${p.ready} of ${tries} time${tries === 1 ? '' : 's'}` : null, runsSimilar(e, name) ? 'runs a similar model in your library' : null, madeFor(e, name) ? 'made for this model' : null, e.found ? null : 'not installed'].filter(Boolean).join(', '); };
  const enginesOf = r => S.engines.filter(e => runs(e, r)).sort((a, b) => (tagged(b, r) - tagged(a, r)) || byScore(r.repo)(a, b));
  const inLibrary = r => S.lib.models.some(m => m.repo && m.repo.toLowerCase() === r.repo.toLowerCase());

  // ---- one engine's models ----
  // The engine chosen on the left stays chosen, whatever else is changed (the site, the format, the order, the words, the
  // kind of model), until the person chooses another or every engine. It is part of the search: the site is asked for that
  // engine's models, so they are not only looked for among the ones loaded so far.
  const chosen = () => (D.engine === 'all' ? null : S.engines.find(e => e.id === D.engine) || null);
  const canPick = e => !e.broken && !!e.finds && canRunHere(e);
  const does = (e, task = D.task) => (e.kinds || ['chat']).includes(kindOf(task));
  // what the site was asked for (its tag, or its file type) and nothing the plug-in rules out
  const fits = (e, r) => r.madeFor === e.id || runs(e, r) || (!(r.formats || []).some(f => e.formats.includes(f)) && (e.catalogTags || []).some(t => (r.formats || []).includes(t)) && does(e));
  const allKey = () => [D.source, D.q, D.sort, D.task, D.format].join('|');
  function pick(id, typed = false) {
    if (id === D.engine) { D.typed = D.typed && typed; return; }
    D.engine = id; D.typed = typed; const e = chosen();
    if (e && !does(e)) { const t = TASKS().find(([v]) => does(e, v)); if (t) D.task = t[0]; }
    if (!e && D.all.key === allKey()) { D.seq++; Object.assign(D, { results: D.all.results, next: D.all.next, loading: false, error: null }); paint(); } else reload();
  }

  // ---- loading ----
  async function load(more, tries = 0) {
    const e = chosen(); if (e && !does(e)) { D.seq++; Object.assign(D, { results: [], next: null, loading: false, error: null }); return paint(); }
    const mine = ++D.seq; D.loading = true; D.error = null; if (!more) { D.results = []; D.next = null; } paint();
    const u = new URLSearchParams({ source: D.source, q: D.q, sort: D.sort, task: D.task, format: D.format, ...(e ? { engine: e.id } : {}) }); if (more && D.next) u.set('cursor', D.next);
    try { const r = await api(`hub/discover?${u}`); if (mine !== D.seq) return; D.results = more ? D.results.concat(r.results) : r.results; D.next = r.next; D.signedIn = r.signedIn; if (window.SBGlossary) window.SBGlossary.prepare(D.results); }
    catch (err) { if (mine !== D.seq) return; D.error = err.message; }
    if (!e && !D.error) D.all = { key: allKey(), results: D.results, next: D.next };
    // a plug-in may take only some of what the site has for it: a few more pages are read before the list looks empty
    if (e && !D.error && D.next && tries < 3 && D.results.filter(r => fits(e, r)).length < 5) return load(true, tries + 1);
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
    return h('div', { class: 'quiet-line dsc-banner', role: 'note' },
      h('p', {}, 'You are not signed in to Hugging Face. You can search, but models that ask you to accept terms (Llama, Gemma and others) will not download.'),
      h('button', { class: 'btn', onclick: signIn }, 'Sign in'),
      h('button', { class: 'btn quiet', onclick: () => { localStorage.setItem(SKIP_DISMISS, '1'); paint(); } }, 'Not now'));
  }

  // ---- one result ----
  function row(r) {
    const only = chosen(), found = enginesOf(r), engs = only ? [only, ...found.filter(e => e !== only)] : found; const have = inLibrary(r);
    const body = h('div', { class: 'hub-choices' }); let open = false;
    const shown = engs.slice(0, engs.length > 2 ? 1 : 2);
    const runsOn = engs.length ? [shown.map((e, k) => [k ? ', ' : '', explained(h('span', { class: e.found ? '' : 'off', title: e.found ? `${e.name} is installed` : `${e.name} can run it, but is not installed` }, e.name), `engine:${e.id}`)]),
      engs.length > shown.length ? h('span', { class: 'off', title: engs.slice(shown.length).map(e => e.name).join(', ') }, ` and ${engs.length - shown.length} more`) : null]
      : h('span', { class: 'off', title: `Formats: ${(r.formats || []).join(', ') || 'not stated'}` }, 'No engine here');
    const headBtn = h('button', { class: 'hub-head', type: 'button', 'aria-expanded': 'false', onclick: () => {
      open = !open; el.classList.toggle('open', open); headBtn.setAttribute('aria-expanded', String(open));
      if (open && !body.dataset.loaded) choose(r, engs, body);
    } }, icon(I.chev),
      h('div', { class: 'grow' },
        h('div', { class: 'hub-name' }, h('span', { class: 'owner' }, explained(h('span', {}, r.repo.split('/')[0]), { owner: true, source: r.source }), '/'), nameEl(r.repo.split('/')[1], { repo: false, of: r }),
          r.gated ? h('small', { class: 'warn-text', title: 'You accept its terms on its page, and sign in here' }, 'Terms to accept') : null,
          have ? h('small', {}, 'In your library') : null, h('small', {}, (r.formats || []).map(f => f.toUpperCase()).join(', ')))),
      h('span', { class: 'hub-runs' }, runsOn), hubFigures(r));
    const el = h('div', { class: 'hub-row' }, headBtn, body);
    return el;
  }
  // which engine the download is for decides which files are offered (GGUF sizes, a whole folder, an engine's own file)
  function choose(r, engs, body) {
    if (!engs.length) { put(body, h('small', {}, `No engine on this computer loads ${(r.formats || []).map(f => f.toUpperCase()).join(' or ') || 'this kind of model'}. `, h('a', { href: '#engines', onclick: ev => { ev.preventDefault(); go('engines'); } }, 'See the engines'), ' or ', h('a', { href: r.page, target: '_blank', rel: 'noopener noreferrer' }, 'open its page'), '.')); return; }
    const first = engs.find(e => e.id === D.engine) || engs.find(e => e.found) || engs[0];
    const list = h('div', {});
    const sel = engs.length > 1 ? h('label', { class: 'dsc-for' }, h('span', {}, 'Get it for'), h('select', { class: 'field', onchange: ev => fill(engs.find(e => e.id === ev.target.value)) },
      engs.map(e => h('option', { value: e.id, selected: e === first }, `${e.name}${e.found ? '' : ' (not installed)'}`)))) : null; if (sel && window.SBGlossary) window.SBGlossary.select(sel, v => `engine:${v}`);
    put(body, sel, list);
    async function fill(e) {
      put(list, h('small', {}, 'Reading the file list…'));
      try { const c = await api(`hub/choices?${new URLSearchParams({ engine: e.id, source: r.source, repo: r.repo })}`); body.dataset.loaded = '1';
        put(list, e.found ? null : h('small', { class: 'dsc-help' }, `${e.name} is not installed yet. You can download now and install it later from the Engines page.`), hubChoiceList(e, r, c)); }
      catch (err) { put(list, h('small', { class: 'bad' }, err.message)); }
    }
    fill(first);
  }

  // ---- the engine rail: results grouped by the engines that run them ----
  function rail() {
    // how many of the results each engine runs: known for the list of every engine only, and left out when that is not the list this search gives
    const known = D.engine === 'all' || D.all.key === allKey(); const counts = new Map(); if (known) for (const r of D.engine === 'all' ? D.results : D.all.results) for (const e of enginesOf(r)) counts.set(e.id, (counts.get(e.id) || 0) + 1);
    const btn = (id, label, e) => { const on = D.engine === id, n = id === 'all' ? (D.engine === 'all' ? D.results.length : D.all.key === allKey() ? D.all.results.length : '') : on ? D.results.filter(r => fits(e, r)).length || '' : counts.get(id) || '';
      return h('button', { class: `dsc-eng${on ? ' on' : ''}${e && !e.found ? ' off' : ''}`, 'aria-pressed': String(on), title: e ? (e.found ? `Show only what ${e.name} runs` : `${e.name} is not installed. Show what it runs.`) : null,
        onclick: () => { if (id === 'all') D.engQ = ''; pick(id); } }, h('span', { class: 't' }, label), h('span', { class: 'n' }, n)); };
    const more = e => h('button', { class: `dsc-eng${e.found ? '' : ' off'}`, title: `${e.name} has a list of models of its own`, onclick: () => (e.browse ? browseModels(e) : findEngine(e.name)) },
      h('span', { class: 't' }, e.name), h('span', { class: 'n' }, e.browse ? 'Browse' : e.found ? 'Open' : 'Get it'));
    const one = e => (canPick(e) ? btn(e.id, e.name, e) : more(e));
    // every installed engine for this kind of model, those with most of the results first, then others that have some
    const byCount = (x, y) => (counts.get(y.id) || 0) - (counts.get(x.id) || 0) || x.name.localeCompare(y.name);
    const able = S.engines.filter(e => (canPick(e) && does(e) && (!D.format || e.formats.includes(D.format) || (e.catalogTags || []).includes(D.format))) || e.id === D.engine).sort(byCount);
    const installed = able.filter(e => e.found), other = able.filter(e => !e.found && (counts.has(e.id) || e.id === D.engine));
    const usual = () => [btn('all', 'Every engine'),
      installed.length ? [h('div', { class: 'dsc-rail-t' }, 'Installed'), installed.map(one)] : null,
      other.length ? [h('div', { class: 'dsc-rail-t' }, 'Not installed'), other.map(one)] : null];
    // finding an engine by name: every engine this computer can run, not only those with results
    const hits = q => { const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      return S.engines.filter(e => !e.broken && canRunHere(e) && words.every(w => `${e.name} ${e.id}`.toLowerCase().includes(w))).sort((x, y) => (y.found - x.found) || byCount(x, y)); };
    const found = q => { const list = hits(q);
      if (!list.length) return h('p', { class: 'dsc-rail-none' }, `No engine called "${q}". `, h('button', { class: 'linkish', onclick: () => findEngine(q) }, 'Look on the Engines page'));
      return list.map(one);
    };
    const listEl = h('div', { class: 'dsc-rail-list' });
    const fill = () => { const q = D.engQ.trim(); put(listEl, q ? found(q) : usual()); };
    // a name typed until one engine is left chooses it, as pressing it does; emptying the box again shows every engine
    const typedPick = now => { clearTimeout(pickTimer); const q = D.engQ.trim();
      if (!q) { if (D.typed) pick('all'); return; }
      const list = hits(q).filter(canPick), exact = list.filter(e => e.name.toLowerCase() === q.toLowerCase()), it = exact.length === 1 ? exact[0] : now || (list.length === 1 && q.length > 1) ? list[0] : null;
      if (it) { if (now) pick(it.id, true); else pickTimer = setTimeout(() => pick(it.id, true), 500); } };
    const input = h('input', { class: 'field', type: 'search', placeholder: 'Find an engine', 'aria-label': 'Find an engine', value: D.engQ, autocomplete: 'off',
      oninput: ev => { D.engQ = ev.target.value; fill(); typedPick(false); }, onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); typedPick(true); } if (ev.key === 'Escape' && D.engQ) { ev.preventDefault(); D.engQ = ''; ev.target.value = ''; fill(); typedPick(false); } } });
    fill();
    return h('div', { class: 'dsc-side' }, h('label', { class: 'search dsc-rail-q' }, icon(I.search), input),
      h('nav', { class: 'dsc-rail', 'aria-label': 'Show results for one engine' }, listEl));
  }

  // Nothing on the sites matched: say which engines here would run a model by that name, fastest and most reliable first,
  // so the next step is clear (browse that engine's own catalog, or install it).
  const GENERAL = ['gguf', 'safetensors', 'onnx', 'openvino', 'mlx', 'exl2', 'exl3', 'mlc', 'bin'];
  function candidates(name) {
    return S.engines.filter(e => !e.broken && canRunHere(e) && !e.ownModel && does(e) && (D.format ? e.formats.includes(D.format) : true)
      && (madeFor(e, name) || runsSimilar(e, name) || e.formats.some(f => GENERAL.includes(f) && !(e.accepts && e.accepts[f] && (e.accepts[f].nameMatches || e.accepts[f].configHas)))))
      .sort(byScore(name));
  }
  function noneFound() {
    const name = D.q.trim();
    const tips = h('p', {}, D.format ? 'Try Any format, other words, or another kind of model.' : 'Try other words, or another kind of model.');
    if (!name) return h('div', { class: 'empty' }, h('h3', {}, 'Nothing matches'), tips);
    const list = candidates(name).slice(0, 8);
    return h('div', { class: 'dsc-none' },
      h('div', { class: 'empty' }, h('h3', {}, `No model called "${name}" on ${D.source === 'modelscope' ? 'ModelScope' : 'Hugging Face'}`), tips),
      list.length ? [h('div', { class: 'section-title' }, `Engines on this computer that run a model like "${name}"`),
        h('p', { class: 'section-note' }, 'Fastest and most reliable first, from what each one has done on this computer. Open one to look through the models it runs.'),
        h('ol', { class: 'card rows dsc-rank' }, list.map((e, i) => h('li', {},
          h('span', { class: 'dsc-rank-n', 'aria-hidden': 'true' }, i + 1),
          h('div', { class: 'grow' }, h('b', {}, e.name), h('small', {}, why(e, name))),
          e.found && e.browse ? h('button', { class: 'btn quiet', onclick: () => browseModels(e) }, 'Browse its models')
            : !e.found ? h('button', { class: 'btn quiet', onclick: () => findEngine(e.name) }, 'How to get it') : null)))] : null);
  }

  function paint() {
    if (!root || !root.isConnected) return;
    const only = chosen(); if (!only) D.engine = 'all'; const shown = only ? D.results.filter(r => fits(only, r)) : D.results;
    const kind = (TASKS().find(([v]) => v === D.task) || [])[1], site = D.source === 'modelscope' ? 'ModelScope' : 'Hugging Face', every = () => { D.engQ = ''; pick('all'); };
    const listEl = h('div', { class: 'hub-list dsc-list', 'aria-live': 'polite', 'aria-busy': String(D.loading) },
      only ? h('p', { class: 'dsc-only' }, `Only models for ${only.name}${only.found ? '' : ', which is not installed yet'}. `, h('button', { class: 'linkish', onclick: every }, 'Show every engine')) : null,
      D.error ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'The search did not work'), D.error), h('button', { class: 'btn', onclick: reload }, 'Try again')) : null,
      shown.length || D.loading ? h('div', { class: 'card hub-table' }, hubCols('Runs on'), shown.map(row),
        D.loading ? Array.from({ length: D.results.length ? 2 : 8 }, () => h('div', { class: 'dsc-skel', 'aria-hidden': 'true' })) : null) : null,
      !D.loading && !D.error && !shown.length ? (only ? h('div', { class: 'empty' }, h('h3', {}, does(only) ? `No models for ${only.name} here` : `${only.name} does not run this kind of model`),
        h('p', {}, does(only) ? `${site} has none that match${D.q ? ` "${D.q}"` : ''}${D.format ? ' in this format' : ''}. Try ${D.source === 'modelscope' ? 'Hugging Face' : 'ModelScope'}${D.q ? ' or other words' : ''}.` : `Choose another kind than ${kind}, or show every engine.`)) : noneFound()) : null,
      D.next && !D.loading ? h('button', { class: 'btn hub-more', onclick: () => load(true) }, 'Show more') : null);
    put(root.querySelector('.dsc-banner-slot'), signInBanner());
    // what this kind is, and the engines that need no download from here, because they bring their own model
    const k = K().byId(kindOf(D.task)), own = S.engines.filter(e => e.ownModel && !e.broken && canRunHere(e) && does(e));
    put(root.querySelector('.dsc-say'), k.say, own.length ? [` ${listNames(own.map(e => e.name))} ${own.length === 1 ? 'brings its own model' : 'bring their own models'}. `, h('button', { class: 'linkish', onclick: () => enginesOfKind(k.id) }, 'See the engines')] : null);
    // results arriving while the engine search is being typed in keep it focused
    const typing = document.activeElement && document.activeElement.closest && document.activeElement.closest('.dsc-rail-q') ? document.activeElement.selectionStart : null;
    const side = D.results.length || D.loading || only || D.engQ; put(root.querySelector('.dsc-body'), side ? rail() : null, listEl);
    if (typing != null) { const i = root.querySelector('.dsc-rail-q input'); if (i) { i.focus(); i.setSelectionRange(typing, typing); } }
    root.querySelector('.dsc-body').classList.toggle('no-rail', !side);
    for (const b of root.querySelectorAll('.dsc-kinds button')) { const on = b.textContent === kind; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }
  }

  function view() {
    const field = (label, opts, key) => h('label', { class: 'dsc-sel' }, h('span', { class: 'sr' }, label), h('select', { class: 'field', 'aria-label': label, onchange: ev => { D[key] = ev.target.value; reload(); } },
      opts.map(([v, t]) => h('option', { value: v, selected: D[key] === v }, t))));
    const search = h('label', { class: 'search dsc-search' }, icon(I.search), h('input', { class: 'field', type: 'search', value: D.q, placeholder: 'Search Hugging Face and ModelScope, for example qwen or llama 8b', 'aria-label': 'Search for models',
      oninput: ev => { D.q = ev.target.value.trim(); clearTimeout(timer); timer = setTimeout(() => load(false), 350); }, onkeydown: ev => { if (ev.key === 'Enter') reload(); } }));
    const kinds = h('div', { class: 'seg kinds dsc-kinds', role: 'radiogroup', 'aria-label': 'Kind of model' }, TASKS().map(([v, t]) => h('button', { class: D.task === v ? 'on' : '', role: 'radio', 'aria-checked': String(D.task === v),
      onclick: ev => { D.task = v; [...ev.currentTarget.parentNode.children].forEach(b => { const on = b === ev.currentTarget; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }); reload(); } }, t)));
    const say = h('p', { class: 'section-note kind-say dsc-say' });
    root = h('div', { class: 'dsc' },
      h('div', { class: 'dsc-banner-slot' }),
      h('div', { class: 'dsc-bar' }, search, field('Site', [['huggingface', 'Hugging Face'], ['modelscope', 'ModelScope']], 'source'), window.SBGlossary ? window.SBGlossary.select(field('Format', FORMATS, 'format')) : field('Format', FORMATS, 'format'), field('Order', SORTS, 'sort')),
      h('div', { class: 'kinds-bar' }, kinds, say),
      h('div', { class: 'dl-strip' }),
      h('div', { class: 'dsc-body' }));
    if (!D.started) { D.started = true; queueMicrotask(() => load(false)); } else queueMicrotask(paint);
    queueMicrotask(paintDownloads);
    return root;
  }

  window.SBDiscover = { view, signIn, runs, state: D };
})();
