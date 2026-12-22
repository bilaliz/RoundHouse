// Settings, Appearance: light or dark, ready-made themes, a person's own colours, and size and shape. What a theme is and
// how every colour is worked out from six is in theme-core.js; RoundHouse keeps the choices (lib/features/theme.js), so
// every window has the same. docs/DESIGN.md says what a page must do so that all of this works on it (nothing special).
{
  const T = window.SBTheme;
  // side: the colours being changed, 'light' or 'dark'. force: they are shown although the page is on the other side.
  const UI = { look: T.kept(), rev: '', side: null, force: false, undo: [], drag: false, last: '', dirty: false, busy: 0, edits: 0, box: null, refresh: null };
  const cur = () => T.find(UI.look), isOwn = t => !!t.from, side = () => UI.side || T.sideOf(UI.look);
  const other = s => (s === 'light' ? 'dark' : 'light');
  const RESET = '#appearance-reset';

  // ---- on every page ----
  // A larger text size enlarges the whole window, as a browser's own zoom does. Lengths measured in the window's width or
  // height, and the widths at which a page changes its layout, are corrected here for every style rule there is, so a page
  // or a feature needs to know nothing about it. Compact takes a third off the room above and below things the same way.
  const changed = [];
  function fit() {
    for (const [rule, prop, value, pri] of changed.splice(0).reverse()) { if (prop) rule.style.setProperty(prop, value, pri); else rule.media.mediaText = value; }
    const z = T.zoomOf(UI.look), compact = UI.look.spacing === 'compact'; if (z === 1 && !compact) return;
    const set = (r, p, v) => { changed.push([r, p, r.style.getPropertyValue(p), r.style.getPropertyPriority(p)]); r.style.setProperty(p, v, r.style.getPropertyPriority(p)); };
    const walk = (rules, narrow) => { for (const r of rules) {
      if (r.style && r.selectorText) {
        const lift = /^(absolute|fixed|sticky)$/.test(r.style.position);
        for (const p of [...r.style]) { const v = r.style.getPropertyValue(p); let m;
          if (z !== 1 && /\d[dsl]?v[hw]\b/.test(v)) set(r, p, v.replace(/([\d.]+[dsl]?v[hw])\b/g, 'calc($1 / var(--zoom))'));
          else if (compact && !lift && /^(padding|margin)-(top|bottom)$|^row-gap$/.test(p) && (m = /^(-?[\d.]+)px$/.exec(v)) && Math.abs(m[1]) >= 4) set(r, p, `${Math.round(m[1] * 0.66)}px`);
          else if (compact && !narrow && p === 'min-height' && (m = /^([\d.]+)px$/.exec(v)) && m[1] >= 40 && m[1] <= 64) set(r, p, `${Math.round(m[1] * 0.8)}px`); }
      }
      if (z !== 1 && r.media && /-width:/.test(r.media.mediaText)) { changed.push([r, null, r.media.mediaText]); r.media.mediaText = r.media.mediaText.replace(/(-width:\s*)([\d.]+)px/g, (_, a, n) => `${a}${Math.round(n * z)}px`); }
      if (r.cssRules && r.cssRules.length) walk(r.cssRules, narrow || !!r.media);
    } };
    for (const s of document.styleSheets || []) { try { walk(s.cssRules, false); } catch { /* a browser extension's own sheet */ } }
  }
  let fitted = '';
  function show() {
    T.show(UI.look, UI.force ? UI.side : null); if (window.SBRain) SBRain.set(T.baseOf(cur()).rain, UI.look.rain === 'moving');
    const sig = `${T.zoomOf(UI.look)} ${UI.look.spacing}`; if (sig !== fitted) { fitted = sig; fit(); }
  }
  // what RoundHouse keeps, taken over by this window
  function take(r) { UI.rev = r.rev || UI.rev; const before = UI.look.theme; UI.look = T.clean(r); T.keep(UI.look); if (UI.look.theme !== before) { UI.undo = []; UI.side = null; UI.force = false; } show(); }
  const repaint = () => { if (UI.box && UI.box.isConnected) UI.paint(); };
  const load = async () => { const n = UI.edits; const r = await api('theme'); if (!UI.dirty && !UI.busy && n === UI.edits) { take(r); repaint(); } };
  // while the group is on the page it may show the side that is being changed; elsewhere never
  const left = () => { if (UI.force && !(UI.box && UI.box.isConnected)) { UI.force = false; UI.side = null; show(); } };

  async function askReset() {
    history.replaceState(null, '', location.pathname + location.search);
    UI.force = false; T.show(T.clean(null)); const z = UI.look; UI.look = T.clean(null); show();     // in the start look already, so the question can be read
    const yes = await ask({ title: 'Go back to the look RoundHouse starts with?', text: 'Colours, text size, spacing, lettering and corners go back to the start. Themes you made yourself are kept.', action: 'Go back to the start look' });
    UI.look = z; if (!yes) { show(); return go('home'); }
    take(await api('theme/reset', 'POST')); go('settings'); toast('RoundHouse looks as it did at the start');
  }

  show();
  load().catch(() => {});                                                       // as early as can be, before the page's own data
  try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { show(); repaint(); }); } catch { /* an old browser */ }
  addEventListener('storage', e => { if (e.key === T.KEEP && !UI.dirty && !UI.busy) { UI.look = T.kept(); show(); repaint(); } });
  addEventListener('resize', () => { if (UI.look.size !== 'normal') show(); });
  addEventListener('hashchange', () => { if (location.hash === RESET && S.booted) attempt(askReset)(); });
  const asked = location.hash === RESET;
  HOOKS.boot.push(() => { new MutationObserver(left).observe(document.getElementById('main'), { childList: true }); if (asked) attempt(askReset)(); });
  HOOKS.poll.push(st => { const f = st.features && st.features.theme; if (f && f.rev !== UI.rev && !UI.dirty && !UI.busy) load().catch(() => {}); });

  // ---- a small picture of the app in a theme's colours ----
  const wedge = (i, n, r1, r2) => { const a = Math.PI * (i + 0.08) / n, b = Math.PI * (i + 0.92) / n; const at = (t, r) => `${(40 - Math.cos(t) * r).toFixed(1)} ${(40 - Math.sin(t) * r).toFixed(1)}`; return `M${at(a, r1)}L${at(a, r2)}L${at(b, r2)}L${at(b, r1)}Z`; };
  function picture(theme, s) {
    const row = (name, state, word, main) => h('div', { class: 'th-row' }, h('b', {}, name), h('span', {}, h('i', { class: `dot ${state}` }), word), h('em', { class: main ? 'main' : '' }, 'Run'));
    const el = h('div', { class: 'th-pic', 'aria-hidden': 'true' },
      h('div', { class: 'th-side' }, ['Home', 'Chat', 'Running', 'Models'].map((t, i) => h('span', { class: i ? '' : 'on' }, t, i === 2 ? h('b', {}, '1') : null))),
      h('div', { class: 'th-main' },
        h('div', { class: 'th-yard' }, h('span', {}, h('b', {}, 'Aurora'), h('small', {}, 'up 0:25')),
          h('svg', { viewBox: '0 0 80 40' }, Array.from({ length: 9 }, (_, i) => h('path', { d: wedge(i, 9, 24, 39), class: i === 6 ? 'lit' : '' })), h('path', { d: wedge(6, 9, 13, 22), class: 'lit' }), h('path', { d: 'M30 40a10 10 0 0 1 20 0Z' }))),
        h('div', { class: 'th-list' }, row('Harbor', 'ready', 'Fits', true), row('Cedar', 'starting', 'Partly'))));
    T.paint(el, T.colours(theme, s)); return el;
  }

  // ---- the group in Settings ----
  const PART = { sidebar: ['Sidebar', 'And the panel of what is running'], background: ['Background', 'Behind everything'], panels: ['Lists and panels', 'And menus and boxes to type in'], text: ['Text', 'Quieter text follows it'], buttons: ['Buttons and links', 'Everything you can press'], running: ['Running highlight', 'The lamp of a running engine'] };
  const OPTIONS = {
    mode: ['Light or dark', 'Match this computer follows its own setting, also when that changes in the evening.', { light: 'Light', dark: 'Dark', auto: 'Match this computer' }],
    size: ['Text size', 'Enlarges everything on the page with it.', { small: 'Small', normal: 'Normal', large: 'Large', larger: 'Larger' }],
    spacing: ['Spacing', 'Compact fits more lines in the window.', { cosy: 'Cosy', compact: 'Compact' }],
    lettering: ['Lettering', '', { roundhouse: 'Roundhouse', system: 'This computer\'s own', easy: 'Easier to read' }],
    rain: ['Falling code', 'In the sidebar. It also stands still when your computer is set to less motion.', { moving: 'Moving', still: 'Standing still' }],
    corners: ['Corners', 'Of buttons, lists and panels.', { square: 'Square', soft: 'Soft', round: 'Round' }] };
  // the first font for easier reading that is on this computer (a font that is missing measures like the one it falls back to)
  let easyFont; const findEasy = () => { if (easyFont !== undefined) return easyFont; easyFont = null;
    try { const g = document.createElement('canvas').getContext('2d'); const w = f => { g.font = `40px ${f}`; return g.measureText('Illegible 1lI O0 mwb').width; }; easyFont = T.EASY.find(f => w(`"${f}", monospace`) !== w('monospace') || w(`"${f}", serif`) !== w('serif')) || null; } catch { /* cannot tell */ } return easyFont; };

  // anything of this group that opens over the page is as readable as the group itself
  const safely = el => { if (!el) return; const s = side(); if (T.problems(cur(), s).length) { T.paint(el, T.colours(T.READY[0], s)); el.style.color = 'var(--text)'; } };
  const askHere = o => { const p = ask(o); safely(document.body.lastElementChild); return p; };
  const sheetHere = o => { sheet(o); safely(document.getElementById('sheet-root').lastElementChild); };

  const choose = patch => attempt(async () => {
    UI.look = T.clean({ ...UI.look, ...patch }); if ('theme' in patch || 'mode' in patch) { UI.side = null; UI.force = false; } if ('theme' in patch) UI.undo = [];
    UI.edits++; show(); repaint(); await flush(); UI.busy++; let r; try { r = await api('theme', 'POST', patch); } finally { UI.busy--; } if (!UI.busy) take(r); })();
  const send = (path, body, method = 'POST') => async () => { await flush(); UI.busy++; let r; try { r = await api(path, method, body); } finally { UI.busy--; } take(r); repaint(); return r; };

  // own colours are kept as they are chosen, a moment after the last change
  let timer = 0;
  async function flush() { clearTimeout(timer); if (!UI.dirty) return; const t = UI.look.own.find(x => x.id === UI.dirty); UI.dirty = false; if (!t) return; UI.busy++; try { const r = await api(`theme/own/${t.id}`, 'POST', { light: t.light, dark: t.dark }); UI.rev = r.rev; } finally { UI.busy--; } }
  function change(next, { drag } = {}) {
    const was = cur(); if (!UI.drag) UI.undo.push({ light: was.light, dark: was.dark }); UI.drag = !!drag; if (UI.undo.length > 100) UI.undo.shift(); if (!drag && UI.settle) UI.settle();
    put_(next);
  }
  function put_(next) { UI.edits++; UI.look = { ...UI.look, own: UI.look.own.map(t => (t.id === next.id ? next : t)) }; T.keep(UI.look); show(); if (UI.refresh) UI.refresh(); UI.dirty = next.id; clearTimeout(timer); timer = setTimeout(attempt(flush), 350); }
  const lookAt = s => { UI.side = s; UI.force = s !== T.sideOf(UI.look); show(); };

  const seg = (key, list) => h('div', { class: 'seg', role: 'group', 'aria-label': OPTIONS[key][0] }, list.map(v => h('button', { type: 'button', class: UI.look[key] === v ? 'on' : '', 'aria-pressed': String(UI.look[key] === v), 'data-k': `${key}-${v}`, onclick: () => choose({ [key]: v }) }, OPTIONS[key][2][v])));
  const line = (key, list, note) => h('div', {}, h('div', { class: 'grow' }, h('div', {}, OPTIONS[key][0]), h('small', {}, note || OPTIONS[key][1])), seg(key, list));

  function tiles(list, label) {
    return h('div', { class: 'th-tiles', role: 'radiogroup', 'aria-label': label }, list.map(t => h('label', { class: 'th-tile', 'data-id': t.id },
      h('input', { type: 'radio', name: 'th-theme', value: t.id, checked: UI.look.theme === t.id, 'data-k': `theme-${t.id}`, onchange: () => choose({ theme: t.id }) }),
      picture(t, UI.side || T.sideOf(UI.look, t)), h('span', { class: 'th-name' }, t.name), h('small', {}, t.say || `Started from ${T.ready(t.from).name}`))));
  }

  function editor() {
    const t0 = cur(), base = T.ready(t0.from); const cells = {};
    const edit = (p, v, o) => { UI.last = p; change({ ...cur(), [side()]: { ...cur()[side()], [p]: v } }, o); };
    const typed = v => { let x = v.trim().toLowerCase().replace(/^#?/, '#'); if (/^#[0-9a-f]{3}$/.test(x)) x = '#' + [...x.slice(1)].map(c => c + c).join(''); return T.HEX.test(x) ? x : null; };
    const rows = T.PARTS.map(p => { const [name, use] = PART[p]; const say = h('div', { class: 'th-say', id: `th-say-${p}`, role: 'status' });
      const pick = h('input', { type: 'color', class: 'th-pick', 'aria-label': `Choose the colour: ${name}`, 'data-k': `pick-${p}`, oninput: e => edit(p, e.target.value.toLowerCase(), { drag: true }), onchange: () => { UI.drag = false; } });
      const code = h('input', { class: 'field mono th-code', 'aria-label': `Colour code: ${name}`, 'aria-describedby': `th-say-${p}`, 'data-k': `code-${p}`, spellcheck: false, autocomplete: 'off', maxLength: 9,
        oninput: () => { const v = typed(code.value); cells[p].bad = false; cells[p].typing = true; if (v && v !== cur()[side()][p]) edit(p, v, { drag: true }); else refresh(); },
        onblur: () => { UI.drag = false; cells[p].typing = false; cells[p].bad = !typed(code.value); refresh(); } });
      cells[p] = { pick, code, say, bad: false };
      return h('div', { class: 'th-part', 'data-part': p }, pick, h('div', { class: 'th-what' }, h('div', {}, name), h('small', {}, use)), code, say); });
    const undo = h('button', { class: 'btn', 'data-k': 'undo', onclick: () => { const u = UI.undo.pop(); if (u) { UI.drag = false; UI.settle(); put_({ ...cur(), ...u }); } } }, 'Undo');
    const back = h('button', { class: 'btn', 'data-k': 'back', onclick: () => { UI.drag = false; change({ ...cur(), light: base.light, dark: base.dark }); } }, `Back to ${base.name}`);
    const make = h('button', { class: 'btn', 'data-k': 'make', onclick: () => { UI.drag = false; const s = side(); change(T.counterpart(cur(), s)); lookAt(other(s)); UI.paint(); toast(`The ${other(s)} colours are made from your ${s} ones. Undo brings the old ones back.`); } });
    const sides = h('div', { class: 'seg', role: 'group', 'aria-label': 'Which colours to change' }, ['light', 'dark'].map(s => h('button', { type: 'button', class: side() === s ? 'on' : '', 'aria-pressed': String(side() === s), 'data-k': `side-${s}`, onclick: () => { UI.drag = false; lookAt(s); UI.paint(); } }, s === 'light' ? 'Light colours' : 'Dark colours')));
    const where = h('p', { class: 'th-where' });
    const name = h('input', { class: 'field th-title', 'aria-label': 'Name of this theme', 'data-k': 'name', maxLength: 40, value: t0.name, onkeydown: e => { if (e.key === 'Enter') e.target.blur(); }, onchange: attempt(async e => { const v = e.target.value.trim(); if (!v) { e.target.value = cur().name; return; } await send(`theme/own/${t0.id}`, { name: v })(); }) });

    function refresh() {
      const t = cur(), s = side(); if (!isOwn(t)) return; const bad = T.problems(t, s);
      const V = T.colours(t, s), least = (x, ...g) => Math.min(...g.map(k => T.contrast(x, V[k]))); const reads = { text: least(V.text, 'bg', 'surface'), buttons: least(V.accent, 'bg', 'surface'), running: least(V['yard-lit'], 'yard') };
      const at = {}; for (const b of bad) { const p = b.on.includes(UI.last) ? UI.last : b.part; (at[p] = at[p] || []).push(b); }     // beside the colour changed last, else beside the words' own
      for (const p of T.PARTS) { const c = cells[p], v = t[s][p]; if (c.pick.value !== v) c.pick.value = v; if (!c.typing && !c.bad) c.code.value = v;
        c.code.setAttribute('aria-invalid', String(c.bad));
        const n = b => b.ratio.toFixed(1); const low = at[p]; const good = reads[p] && !c.bad && !low && !bad.some(b => b.part === p) ? `Easy to read, contrast ${(Math.floor(reads[p] * 10) / 10).toFixed(1)}` : '';
        const text = c.bad ? 'Write it as # and six figures or letters, like #0f5247.' : low ? (low[0].part === p
          ? `Hard to read on the ${low[0].on.map(x => PART[x][0].toLowerCase()).join(' and the ')}: contrast ${n(low[0])}, and it needs 4.5.`
          : `${low.map(b => PART[b.part][0]).join(', and ').replace(/, and B/, ', and b')} ${low.length > 1 || low[0].part === 'buttons' ? 'are' : 'is'} hard to read on this: contrast ${n(low.reduce((a, b) => (b.ratio < a.ratio ? b : a)))}, and it needs 4.5.`) : '';
        const sig = `${text}|${good}|${!!low}`; if (c.sig !== sig) { c.sig = sig; c.say.classList.toggle('warn', !!text);
          put(c.say, text || good ? h('span', {}, text || good) : null, low && !c.bad ? h('button', { class: 'btn', 'data-k': `fix-${p}`, onclick: () => { UI.drag = false; change(T.fix(cur(), side(), p)); cells[p].code.focus(); } }, 'Fix it') : null); } }
      undo.disabled = !UI.undo.length; put(make, `Make the ${other(s)} ones from these`);
      back.disabled = ['light', 'dark'].every(x => T.PARTS.every(p => t[x][p] === base[x][p]));
      where.hidden = !UI.force && !bad.length;
      put(where, UI.force ? `You are looking at the ${s} colours while you change them. RoundHouse goes back to ${T.sideOf(UI.look)} when you leave this page. ` : '', bad.length ? 'This group shows its own readable colours until yours can be read.' : '');
      guard(); const tile = UI.box.querySelector(`[data-id="${t.id}"] .th-pic`); if (tile) T.paint(tile, V);
    }
    UI.refresh = refresh; UI.settle = () => { for (const p of T.PARTS) cells[p].bad = cells[p].typing = false; };       // a code half typed gives way to a button
    return h('div', { class: 'card th-editor' },
      h('div', { class: 'th-head' }, name, h('div', { class: 'th-acts' },
        h('button', { class: 'btn quiet', 'data-k': 'copy', onclick: attempt(send('theme/own', { from: t0.id })) }, 'Make a copy'),
        h('button', { class: 'btn quiet', 'data-k': 'share', onclick: shareIt }, 'Share'),
        h('button', { class: 'btn quiet th-del', 'data-k': 'delete', onclick: attempt(async () => { if (await askHere({ title: `Delete ${cur().name}?`, text: `RoundHouse goes back to ${base.name}. This cannot be undone.`, action: 'Delete', danger: true })) await send(`theme/own/${t0.id}`, undefined, 'DELETE')(); }) }, 'Delete'))),
      h('div', { class: 'th-sides' }, sides), where, h('div', { class: 'th-parts' }, rows),
      h('div', { class: 'th-foot' }, undo, back, make, h('small', {}, 'Kept as you choose.')));
  }

  function shareIt() {
    const t = cur(), text = T.share(t); const file = `${t.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'theme'}.roundhouse-theme.json`;
    sheetHere({ title: `Share ${t.name}`, sub: 'A theme is a name and its colours, nothing else about you or this computer.',
      body: h('textarea', { class: 'field mono th-text', readOnly: true, rows: 22, 'aria-label': 'The theme as text', onfocus: e => e.target.select() }, text),
      foot: [h('div', { class: 'grow' }), h('button', { class: 'btn', onclick: () => { const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: file }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); } }, 'Save as a file'), h('button', { class: 'btn primary', onclick: () => copy(text) }, 'Copy the text')] });
  }
  function addShared() {
    const box = h('textarea', { class: 'field mono th-text', rows: 12, 'aria-label': 'The text of a theme', spellcheck: false, placeholder: '{ "roundhouse-theme": 1, …', oninput: () => { put(say); } });
    const say = h('p', { class: 'th-err', role: 'alert' });
    const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, 'aria-label': 'Theme file', onchange: async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (f.size > T.MOST_TEXT) return put(say, 'This file is too large to be a RoundHouse theme.'); box.value = await f.text(); put(say); add(); } });
    const add = async () => { try { T.readShared(box.value); const r = await send('theme/import', { text: box.value })(); closeSheet(); toast(`${T.find(r).name} is added and in use`); } catch (e) { put(say, e.message); box.focus(); } };
    sheetHere({ title: 'Add a shared theme', sub: 'Paste its text, or open its file. Only colours and a name are taken from it.', body: [box, say, file],
      foot: [h('div', { class: 'grow' }), h('button', { class: 'btn', onclick: () => file.click() }, 'Open a file'), h('button', { class: 'btn primary', onclick: add }, 'Add this theme')] });
  }

  // the group keeps readable colours of its own while the page's cannot be read
  function guard() { const el = UI.box, s = side(), bad = T.problems(cur(), s).length > 0; if (bad === el.classList.contains('safe') && (!bad || el.dataset.side === s)) return;
    el.classList.toggle('safe', bad); el.dataset.side = s; if (bad) T.paint(el, T.colours(T.READY[0], s)); else el.removeAttribute('style'); }

  function section() {
    const box = h('section', { class: 'th', id: 'appearance', 'aria-label': 'Appearance' }); UI.box = box;
    UI.paint = () => {
      const a = document.activeElement, was = a && box.contains(a) ? a.dataset.k : null; const t = cur(), L = UI.look, easyHere = findEasy(); UI.refresh = null;
      put(box, h('div', { class: 'section-title' }, 'Appearance'),
        h('div', { class: 'card rows' }, line('mode', ['light', 'dark', 'auto'], T.baseOf(t).prefers ? `${T.baseOf(t).name} is made for dark, so Match this computer shows it dark.` : ''), T.baseOf(t).rain ? line('rain', ['moving', 'still']) : null),
        h('h3', {}, 'Themes'), tiles(T.READY, 'Ready-made themes'),
        h('div', { class: 'th-own' }, h('h3', {}, 'Your own'), isOwn(t) ? null : h('button', { class: 'btn', 'data-k': 'new', onclick: attempt(async () => { await send('theme/own', { from: L.theme })(); const n = UI.box.querySelector('.th-title'); if (n) { n.focus(); n.select(); n.scrollIntoView({ block: 'center' }); } }) }, `Change ${t.name}'s colours`), h('button', { class: 'btn quiet', 'data-k': 'import', onclick: addShared }, 'Add a shared theme')),
        L.own.length ? tiles(L.own, 'Your own themes') : h('p', { class: 'th-none' }, 'Start from the theme you have chosen above and change any of its colours. It becomes a theme of your own; the ready-made one stays as it is.'),
        isOwn(t) ? editor() : null,
        h('h3', {}, 'Size and shape'),
        h('div', { class: 'card rows' }, line('size', ['small', 'normal', 'large', 'larger']), line('spacing', ['cosy', 'compact']),
          line('lettering', ['roundhouse', 'system', ...(easyHere || L.lettering === 'easy' ? ['easy'] : [])], easyHere ? `Easier to read uses ${easyHere}, which is on this computer.` : 'Titles and figures use railway-sign letters, or everything your computer\'s own.'),
          line('corners', ['square', 'soft', 'round']),
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'The look RoundHouse starts with'), h('small', { class: 'th-wrap' }, 'If you ever cannot read the page, add ', h('code', {}, RESET), ' to the end of its address and press Enter twice.')),
            h('button', { class: 'btn', 'data-k': 'reset', onclick: attempt(askReset) }, 'Go back to it'))));
      guard(); if (UI.refresh) UI.refresh();
      const f = was && box.querySelector(`[data-k="${was}"]`); if (f) f.focus({ preventScroll: true });
    };
    UI.paint(); return box;
  }
  HOOKS.settings.unshift(() => section());
  window.SBAppearance = { UI, load, fit };                                      // for tests
}
