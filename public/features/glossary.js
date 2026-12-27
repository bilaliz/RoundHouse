// Explanations on hover: what each part of a model's name means (Q4_K_M, UD, unsloth, 30B-A3B, GGUF…), what an engine
// is, what a setting does. The words come from the knowledge dictionary (lib/glossary, served at /api/glossary); the
// name reader is public/features/glossary-reader.js. docs/FEATURES.md, "Explanations", says how to use it anywhere.
//
//   SBGlossary.name(text, { repo, focus, of }) a model or file name as an element, each part explained: by the
//                                            dictionary, else by the model's own page (lib/names.js), read when it is
//                                            pointed at. repo: false when a "/" is not owner/name. of: the model it
//                                            belongs to, { source, repo, base, updated }; a model in the library is
//                                            found by its name.
//   SBGlossary.prepare(models)               reads those pages ahead for a list, so the explanations are there at once
//   SBGlossary.explain(el, key, { focus })   explain an element. key: a dictionary id ('temperature',
//                                            'engine:llama-cpp'), { token: 'Q4_K_M' }, { owner: true } for a Hugging
//                                            Face account, or nothing to read the element's own text as one part.
//   SBGlossary.flag(el, flag)                explain an engine option's row or label by its flag (--ctx-size, -ngl…)
//   SBGlossary.text(id) / brief(label)       an entry's plain text, or the one-line summary of a download choice,
//                                            as a span that fills in once the dictionary is here
//   SBGlossary.select(selectEl, value => key) a native drop-down explains its chosen value on hover and on focus
// The core's own short forms: nameEl(text, opts) and explained(el, key, opts) (public/app.js).
//
// One popover for the whole window (role="tooltip"): it opens on hover after a short wait, on keyboard focus (for a
// part inside a button or row, focusing that control shows all its parts), and on a tap on a touch screen (the first
// tap explains, the next one reaches the button). Escape, leaving, scrolling or a click closes it. It never takes focus.
(() => {
  const R = window.SBGlossaryReader; if (!R) return;
  let G = null;
  const waiting = new Set();          // parts drawn before the dictionary came: filled in when it does
  const entryOf = new WeakMap();      // element -> its entry, or { list } for a control that holds several
  const later = fn => { if (G) fn(); else waiting.add(fn); };
  let engineSig = '';
  api('glossary').then(d => {
    G = R.makeGlossary(d, { engines: () => S.engines }); engineSig = String(S.engines.length);
    for (const fn of waiting) { try { fn(); } catch (e) { console.error('Glossary:', e); } }
    waiting.clear();
  }).catch(() => { waiting.clear(); });
  // a plug-in added or removed later: its name and its own file type are read again
  HOOKS.poll.push(() => { if (G && String(S.engines.length) !== engineSig) { engineSig = String(S.engines.length); G.clear(); parsed.clear(); } });

  const resolve = key => {
    if (!G) return null;
    if (typeof key === 'string') return G.entry(key);
    if (key && key.owner) { const who = String(key.token || '').trim(), e = G.lookup(who, { owner: true }); return e && e.id === 'publisher' && key.source !== 'modelscope' && /^[\w.-]+$/.test(who) ? makerEntry(who, e) : e; }
    if (key && key.token) return G.lookup(String(key.token).trim());
    return null;
  };
  const mark = (el, entry, focus) => { el.classList.add('gl-term'); el.dataset.gl = ''; entryOf.set(el, entry); if (focus && el.tabIndex < 0) el.tabIndex = 0; return el; };

  // ---- words the dictionary does not know: the model's own page says (lib/names.js) ----
  // An entry of this kind has "ask", which reads the page once, and "is", what it says so far.
  const asked = new Map();
  const SITE = { huggingface: 'Hugging Face', modelscope: 'ModelScope' };
  const short = repo => repo.split('/')[1], maker = repo => repo.split('/')[0];
  function lazy(key, start, get) {
    let e = asked.get(key); if (e) return e;
    if (asked.size > 3000) asked.clear();
    e = { id: `name:${key}`, ...start, state: 'new', ask: null }; let going = null;
    e.ask = () => going || (going = (async () => { e.state = 'reading'; try { Object.assign(e, await get(), { state: 'done' }); } catch { e.state = 'failed'; going = null; } })());
    asked.set(key, e); return e;
  }
  // what the model does, for a word nobody explains
  const DOES = { 'text-generation': 'writes text', 'image-text-to-text': 'writes text and understands pictures', 'text-to-image': 'makes pictures from a description', 'image-to-image': 'changes pictures', 'text-to-video': 'makes videos from a description', 'image-to-video': 'makes videos from a picture', 'automatic-speech-recognition': 'turns speech into text', 'text-to-speech': 'turns text into speech', 'feature-extraction': 'turns text into numbers, for search', 'sentence-similarity': 'compares texts, for search' };
  const UNKNOWN = 'RoundHouse has not met this word, and the file does not say where it came from. It is usually a name its maker chose.';
  function wordEntry(word, of) {
    if (!of || !of.repo) return lazy(`:${word}`, { title: word, kind: 'Name', text: '' }, async () => {
      const x = await api(`names?${new URLSearchParams({ word })}`);
      return x.quote ? { title: x.word, kind: 'Model family', text: 'The name of a family of models.', quote: x.quote, from: x.from } : { text: UNKNOWN };
    });
    const low = s => s.toLowerCase().replace(/[^\p{L}\d]+/gu, ''), inFile = !low(short(of.repo)).includes(low(word));   // a word of one file only, not of the model
    const by = maker(of.repo), known = inFile ? `A mark ${by} put in the name of this file.` : of.base ? `A name ${by} gave to this version of ${short(of.base)}.` : `A name ${by} gave to this model.`;
    return lazy(`${of.source}:${of.repo}:${word}`, { title: word, kind: 'Name', text: known }, async () => {
      const x = await api(`names?${new URLSearchParams({ source: of.source, repo: of.repo, word, ...(of.updated ? { updated: of.updated } : {}), ...(of.base ? { base: of.base } : {}) })}`);
      const text = x.role === 'original' ? `From the name of ${short(x.from.repo)} by ${maker(x.from.repo)}, which this model was made from.` : x.made && !inFile ? `A name ${by} gave to this version of ${short(x.made)}.` : known;
      return { kind: x.role === 'original' ? 'Name of the original' : 'Name', text: x.quote ? text : `${text}${DOES[of.task] ? ` The model ${DOES[of.task]}.` : ''} ${x.none ? 'RoundHouse could not read its page: it may ask you to accept its terms first.' : 'Its page does not say what the name means.'}`, quote: x.quote, from: x.from, about: x.about };
    });
  }
  const makerEntry = (who, base) => lazy(`maker:${who}`, { ...base, id: `maker:${who}`, title: who }, async () => { const x = await api(`names/maker?${new URLSearchParams({ name: who })}`); return x.models.length ? { forYou: `Best liked there: ${x.models.join(', ')}.` } : {}; });
  // the model a name belongs to, when the page that shows it did not say: one in the library
  function ofLibrary(text) {
    const m = ((S.lib && S.lib.models) || []).find(x => x.name === text); if (!m || !/^[\w.-]+\/[\w.-]+$/.test(m.repo || '')) return null;
    return m.source === 'Hugging Face' ? { source: 'huggingface', repo: m.repo } : null;
  }
  let turn = 0;
  // Three at a time, in the order of the list; another list, or another page, ends it.
  function prepare(models) {
    const mine = ++turn, view = S.view;
    later(async () => {
      const list = models.flatMap(r => parts(r.repo.split('/')[1] || '', { repo: false, of: r }).filter(p => p.unknown).map(p => p.entry)).filter(e => e.state === 'new');
      const go = async () => { while (list.length && mine === turn && S.view === view) await list.shift().ask(); };
      await Promise.all([go(), go(), go()]);
    });
  }

  // ---- names ----
  const parsed = new Map();
  function parts(text, o) {
    const of = o.of || ofLibrary(text), k = `${o.repo === false ? 0 : 1}${of ? `${of.source}:${of.repo}` : ''}:${text}`;
    let p = parsed.get(k); if (!p) { p = G.parts(text, { repo: o.repo, base: of && of.base ? short(of.base) : '' }).map(x => (x.unknown && /[\p{L}\d]/u.test(x.text) ? { ...x, entry: wordEntry(x.text, of) } : x)); if (parsed.size > 3000) parsed.clear(); parsed.set(k, p); }
    return p;
  }
  function name(text, o = {}) {
    const s = String(text == null ? '' : text); const span = h('span', { class: 'gl-name' }, s);
    if (s) later(() => { const ps = parts(s, o); if (ps.some(p => p.entry)) put(span, ps.map(p => (p.entry ? mark(h('span', {}, p.text), p.entry, o.focus) : p.text))); });
    return span;
  }
  function explain(el, key, o = {}) {
    if (!el || !el.nodeType) return el;
    later(() => { const e = resolve(key == null ? { token: el.textContent } : key && key.owner && !key.token ? { ...key, token: el.textContent } : key); if (e) mark(el, e, o.focus); });
    return el;
  }
  const flag = (el, f) => { if (el && el.nodeType) later(() => { const e = G.forFlag(f); if (e) mark(el, e); }); return el; };
  const text = id => { const s = h('span', {}); later(() => { const e = G.entry(id); if (e) s.textContent = e.text; }); return s; };
  const brief = label => { const s = h('span', { class: 'gl-brief' }); later(() => { const b = G.summary(label); if (b) s.textContent = b; else s.remove(); }); return s; };
  function select(sel, keyOf = v => ({ token: v })) {
    if (!sel || !sel.nodeType) return sel;
    const el = sel.tagName === 'SELECT' ? sel : sel.querySelector('select'); if (!el) return sel;
    const set = () => later(() => { const v = el.value; const e = v ? resolve(keyOf(v)) : null; if (e) { entryOf.set(el, e); el.dataset.gl = ''; } else { entryOf.delete(el); delete el.dataset.gl; } });
    el.addEventListener('change', set); set();
    return sel;
  }

  // ---- the popover ----
  const pop = h('div', { class: 'gl-pop', role: 'tooltip', id: 'gl-pop', hidden: true });
  let shownFor = null, describedBy = null, titled = null, openTimer = 0, closeTimer = 0, tapTerm = null;
  const catName = e => { if (e.kind) return e.kind; const c = G && G.categories.get(e.category); return c ? c.name : ''; };
  // a label read from its pieces (UD-Q4_K_XL): one lead line (the label and its summary), what it means for you, then one
  // short line per piece, so it reads in a few seconds; its full sentences stay in the dictionary
  const lead = e => `${String(e.title).split(':')[0]}: ${e.brief}`;
  const one = (e, note) => (e.lines && e.lines.length && e.brief
    ? [h('div', { class: 'gl-cat' }, catName(e)), h('div', { class: 'gl-title' }, lead(e)), e.forYou ? h('div', { class: 'gl-text' }, e.forYou) : null,
      h('ul', { class: 'gl-pieces' }, e.lines.map(l => h('li', {}, l))), note ? h('div', { class: 'gl-for' }, note) : null]
    : oneFull(e, note));
  // what the page says, in its maker's words, and where that was read
  const said = e => [e.quote ? h('div', { class: 'gl-quote' }, e.quote) : null, e.from ? h('div', { class: 'gl-from' }, `${e.about ? 'About the model, from' : 'From'} the page of ${e.from.repo} on ${SITE[e.from.source] || e.from.source}`) : null,
    e.kind && e.state === 'reading' ? h('div', { class: 'gl-from' }, 'Reading its page…') : e.kind && e.state === 'failed' ? h('div', { class: 'gl-from' }, 'Its page could not be read right now.') : null];
  const oneFull = (e, note) => [h('div', { class: 'gl-cat' }, catName(e)), h('div', { class: 'gl-title' }, e.title), e.text ? h('div', { class: 'gl-text' }, e.text) : null, said(e), e.forYou ? h('div', { class: 'gl-for' }, e.forYou) : null, note ? h('div', { class: 'gl-for' }, note) : null];
  function show(anchor, list, describe = anchor) {
    clearTimeout(openTimer); clearTimeout(closeTimer);
    if (!list.length) return hide();
    // a page still to be read: shown at once with what is known, and again when the page is here
    const open = list.filter(e => e.ask && (e.state === 'new' || e.state === 'failed'));
    if (open.length) Promise.all(open.map(e => e.ask())).then(() => { if (shownFor === anchor && !pop.hidden && anchor.isConnected) draw(list); });
    if (!pop.isConnected) document.body.append(pop);
    if (shownFor !== anchor) unmark();
    // the browser's own tooltip (a title on the part or the row around it) would cover this one: held back while it shows,
    // and a part's own title is said here instead
    let note = null; const t = anchor.closest('[title]');
    if (t && !titled) { titled = { el: t, text: t.getAttribute('title') }; t.removeAttribute('title'); }
    if (titled && titled.el === anchor && titled.text !== anchor.textContent.trim()) note = titled.text;
    lastNote = note; draw(list);
    pop.hidden = false; pop.classList.toggle('many', list.length > 1);
    shownFor = anchor; anchor.classList.add('gl-on');
    if (describe && !describedBy) { describedBy = { el: describe, was: describe.getAttribute('aria-describedby') }; describe.setAttribute('aria-describedby', [describedBy.was, 'gl-pop'].filter(Boolean).join(' ')); }
    place(anchor);
  }
  let lastNote = null;
  function draw(list) {
    const note = lastNote;
    put(pop, list.length === 1 ? one(list[0], note) : h('div', { class: 'gl-list' }, list.map(e => h('div', { class: 'gl-item' }, h('div', { class: 'gl-title' }, e.title, h('span', { class: 'gl-cat' }, catName(e))), h('div', { class: 'gl-text' }, e.lines && e.lines.length && e.brief ? [e.brief, '. ', e.lines.join('; '), '.'] : e.quote && !e.about ? e.quote : e.text)))));
    if (shownFor) place(shownFor);
  }
  function place(anchor) {
    const r = anchor.getBoundingClientRect(); pop.style.left = '0px'; pop.style.top = '0px';
    const w = pop.offsetWidth, ht = pop.offsetHeight, gap = 6;
    const below = innerHeight - r.bottom >= ht + gap + 8 || r.top < ht + gap + 8;
    pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    pop.style.top = `${Math.max(8, below ? Math.min(r.bottom + gap, innerHeight - ht - 8) : r.top - ht - gap)}px`;
  }
  function unmark() {
    if (shownFor) shownFor.classList.remove('gl-on');
    if (titled) { titled.el.setAttribute('title', titled.text); titled = null; }
    if (describedBy) { if (describedBy.was) describedBy.el.setAttribute('aria-describedby', describedBy.was); else describedBy.el.removeAttribute('aria-describedby'); describedBy = null; }
  }
  function hide() { clearTimeout(openTimer); clearTimeout(closeTimer); if (pop.hidden && !shownFor) return; pop.hidden = true; unmark(); shownFor = null; }
  const hideSoon = () => { clearTimeout(closeTimer); closeTimer = setTimeout(hide, 150); };

  const termOf = t => (t && t.closest ? t.closest('[data-gl]') : null);
  // the parts a focused control holds, or the explained label of the field it is in (three levels up at most)
  function termsNear(t) {
    if (entryOf.has(t)) return [entryOf.get(t)];
    for (let el = t, i = 0; el && el !== document.body && i < 4; el = el.parentElement, i++) {
      const found = [...el.querySelectorAll('[data-gl]')].filter(x => x !== t && entryOf.has(x));
      if (found.length) {
        if (found.length > 16) return [];
        const seen = new Set(); return found.map(x => entryOf.get(x)).filter(e => !seen.has(e.id) && seen.add(e.id)).slice(0, 6);
      }
      if (el.tagName === 'LABEL') break;
    }
    return [];
  }
  document.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch' || !G) return;
    const t = termOf(e.target);
    if (t) {
      clearTimeout(closeTimer); if (t === shownFor) return;
      clearTimeout(openTimer);
      const go = () => { if (t.isConnected && entryOf.has(t)) show(t, [entryOf.get(t)]); };
      if (shownFor && !pop.hidden) go(); else openTimer = setTimeout(go, 350);
    } else if (pop.contains(e.target)) clearTimeout(closeTimer);
    else { clearTimeout(openTimer); if (shownFor && !pop.hidden && !shownFor.contains(e.target) && document.activeElement !== shownFor) hideSoon(); }
  });
  document.addEventListener('pointerdown', e => {
    tapTerm = e.pointerType === 'touch' ? termOf(e.target) : null;
    if (!pop.contains(e.target) && e.pointerType !== 'touch') hide();
  }, true);
  // on a touch screen the first tap on a part explains it; a tap on the part already explained goes on to its button
  document.addEventListener('click', e => {
    if (!tapTerm) { if (!pop.contains(e.target) && shownFor && !shownFor.contains(e.target)) hide(); return; }
    const t = tapTerm; tapTerm = null;
    if (termOf(e.target) !== t || !entryOf.has(t)) return;
    if (shownFor === t && !pop.hidden) { hide(); return; }
    e.preventDefault(); e.stopPropagation(); show(t, [entryOf.get(t)]);
  }, true);
  document.addEventListener('focusin', e => {
    const t = e.target; if (!G || !t || !t.matches) return;
    let visible = false; try { visible = t.matches(':focus-visible'); } catch { visible = true; }
    if (!visible || t.matches('.row-name[aria-expanded="true"]')) return;   // a line just opened: the explanation would cover what it shows
    const list = termsNear(t);
    if (list.length) show(t, list, t); else if (shownFor) hide();
  });
  document.addEventListener('focusout', e => { if (e.target === shownFor) hide(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && shownFor && !pop.hidden) { e.preventDefault(); e.stopImmediatePropagation(); hide(); }
  }, true);
  document.addEventListener('scroll', () => { if (shownFor) hide(); }, { capture: true, passive: true });
  addEventListener('resize', () => { if (shownFor) hide(); });
  pop.addEventListener('pointerleave', hideSoon);

  window.SBGlossary = { name, prepare, explain, flag, text, brief, select, entry: id => (G ? G.entry(id) : null), forFlag: f => (G ? G.forFlag(f) : null),
    summary: label => (G ? G.summary(label) : null), ready: () => !!G, hide };
})();
