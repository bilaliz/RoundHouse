'use strict';
// ---------- small helpers ----------
const h = (tag, attrs, ...kids) => {
  const el = tag === 'svg' || tag === 'path' || tag === 'circle' ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.setAttribute('class', v);
    else if (k === 'style' && typeof v === 'object') { for (const [p, x] of Object.entries(v)) { if (x == null) continue; if (p.startsWith('--')) el.style.setProperty(p, x); else el.style[p] = x; } }
    else if (k in el && tag !== 'svg' && tag !== 'path' && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
};
// replaceChildren that skips empty slots (the DOM's own would print "null")
const put = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false));
const icon = d => h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, d.split('|').map(p => h('path', { d: p })));
const I = {
  sliders: 'M4 6h9|M17 6h3|M15 4v4|M4 12h3|M11 12h9|M9 10v4|M4 18h10|M18 18h2|M16 16v4',
  models: 'M12 3 3 7.5l9 4.5 9-4.5L12 3Z|M3 12l9 4.5 9-4.5|M3 16.5 12 21l9-4.5',
  running: 'M13 2 4 14h7l-1 8 9-12h-7l1-8Z', chat: 'M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12Z',
  engines: 'M9 3v3|M15 3v3|M9 18v3|M15 18v3|M3 9h3|M3 15h3|M18 9h3|M18 15h3|M6 6h12v12H6Z', help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z|M9.5 9.3a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.1-2.5 3.8|M12 17h.01', settings: 'M4 6h10|M18 6h2|M4 12h2|M10 12h10|M4 18h8|M16 18h4|M16 4v4|M8 10v4|M14 16v4',
  accounts: 'M15 9a4 4 0 1 1-3.5 5.9L8 18.5H5.5V16l5-5A4 4 0 0 1 15 9Z|M16.2 12.8h.01',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z|m20 20-4-4', x: 'M5 5l14 14|M19 5 5 19', chev: 'm9 5 7 7-7 7', send: 'M12 19V5|m6 11 6-6 6 6', stop: 'M7 7h10v10H7Z',
  copy: 'M9 9h10v10H9Z|M5 15V5h10', plus: 'M12 5v14|M5 12h14', undo: 'M4 9h10a5 5 0 0 1 0 10h-3|m8 5-4 4 4 4', box: 'M4 8l8-4 8 4v8l-8 4-8-4V8Z|m4 8 8 4 8-4|M12 12v8',
};
const gb = n => (n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const mb = n => (n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${n} MB`);
const kctx = n => (n >= 1e6 ? `${+(n / 1048576).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1024)}K` : String(n));
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`; };
const prettyFlag = f => { const s = f.replace(/^-+/, '').replace(/[-_]+/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };
// Explanations on hover (public/features/glossary.js): a model's name with each part it knows explained, and one element
// explained by a dictionary id ('temperature', 'engine:llama-cpp') or by its own text. Plain, unchanged, without it.
const nameEl = (t, o) => (window.SBGlossary ? window.SBGlossary.name(t, o) : t);
const explained = (el, key, o) => (window.SBGlossary ? window.SBGlossary.explain(el, key, o) : el);

// Signing in: the launcher and tray icon open this window with a one-time #code=…, traded here for a session that this
// window keeps (it belongs to this address and port only). Every API call then carries it.
const SESSION_KEY = 'roundhouse-session';
let session = (() => { try { return localStorage.getItem(SESSION_KEY) || ''; } catch { return ''; } })();
const signingIn = (async () => {
  const m = location.hash.match(/(?:^#|&)code=([\w-]+)/), kept = location.hash.match(/&kept=([^&]*)/); if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);   // the code is used once; keep it out of the address bar
  try {
    const r = await fetch('/api/auth/redeem', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: m[1] }) });
    const j = await r.json().catch(() => ({}));
    if (j.session) {
      session = j.session; try { localStorage.setItem(SESSION_KEY, session); } catch { /* private window: this window only */ }
      // after a change of port: what this window remembered at the old address (public/features/port.js). Only with a code
      // that was good, so no other page can put anything here.
      if (kept) { try { for (const [k, v] of Object.entries(JSON.parse(decodeURIComponent(kept[1])))) if (k.startsWith('sb.')) localStorage.setItem(k, String(v)); location.reload(); await new Promise(() => {}); } catch { /* it starts with nothing remembered */ } }
    }
  } catch { /* signed-out screen follows */ }
})();
// a sign-in link opened in this same window changes only the part after #, which does not load the page again
addEventListener('hashchange', () => { if (/(?:^#|&)code=/.test(location.hash)) location.reload(); });
let signedOutShown = false;
function signedOut(text) {
  if (signedOutShown) return; signedOutShown = true;
  document.body.append(h('div', { class: 'signin', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'signin-title' },
    h('div', { class: 'signin-card' },
      h('img', { src: '/icon.svg', alt: '', width: 40, height: 40 }),
      h('h1', { id: 'signin-title' }, 'Open RoundHouse from this computer'),
      h('p', null, text || 'Open RoundHouse from its desktop shortcut, Start menu entry or tray icon. This window then stays signed in.'),
      h('p', null, 'Started it from a terminal? Run ', h('code', null, 'npm run sign-in'), ' in its folder and open the link it shows.'),
      h('p', { class: 'signin-why' }, 'This keeps other programs, websites and containers on this computer from controlling it.'),
      h('button', { class: 'btn primary', onclick: () => location.reload() }, 'Try again'))));
}
async function api(path, method = 'GET', body) {
  await signingIn;
  const headers = body || method !== 'GET' ? { 'Content-Type': 'application/json' } : {};
  if (session) headers['X-RoundHouse-Session'] = session;
  const r = await fetch(`/api/${path}`, { method, headers, body: body ? JSON.stringify(body) : (method === 'GET' ? undefined : '{}') });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && j.signin) { signedOut(); throw new Error(j.error); }
  // a start refused because the engine needs its one-time setup for the model (409) carries what to set up
  if (!r.ok) throw Object.assign(new Error(j.error || `Something went wrong (${r.status}).`), { status: r.status, setup: j.setup || null, body: j });
  return j;
}
function toast(text, bad) { const t = h('div', { class: `toast${bad ? ' bad' : ''}` }, text); document.getElementById('toasts').append(t); setTimeout(() => t.remove(), bad ? 6000 : 2600); }
const attempt = fn => async (...a) => { try { return await fn(...a); } catch (e) { if (e.setup) offerSetup(e); else toast(e.message, true); } };
const copy = text => navigator.clipboard.writeText(text).then(() => toast('Copied'), () => toast('Could not copy', true));

// A text box with a drop-down of values; anything can still be typed. items: [[value, note, kind], …], or a function that
// gives them each time it opens. Values that stand for something ("-1, no limit": kind 'special') are set apart from the
// others. say: { label, note } names the list for a screen reader, and puts a line above it.
let menuClose = null;
function combo(input, items, pick, say = {}) {
  const btn = h('button', { class: 'combo-btn', type: 'button', title: 'Values to choose from', 'aria-label': say.label ? `Values for ${say.label}` : 'Values to choose from', 'aria-haspopup': 'listbox' }, icon('m6 9 6 6 6-6'));
  const wrap = h('div', { class: 'combo' }, input, btn);
  const open = () => {
    if (menuClose) { const mine = menuClose.owner === btn; menuClose(); if (mine) return; }
    const list = typeof items === 'function' ? items() : items; const apart = (x, i) => i > 0 && (x[2] === 'special') !== (list[i - 1][2] === 'special');
    const menu = h('div', { class: 'combo-menu', role: 'listbox', 'aria-label': say.label ? `Values for ${say.label}` : 'Values to choose from' }, say.note ? h('p', { class: 'combo-note', role: 'presentation' }, say.note) : null, list.map((x, i) => [x, i]).map(([[v, t], i]) => h('button', { type: 'button', role: 'option', class: [input.value === v ? 'on' : '', apart(list[i], i) ? 'apart' : ''].join(' ').trim(), 'aria-selected': input.value === v ? 'true' : 'false',
      onclick: () => { pick(v); close(); input.focus(); } }, h('span', { class: 'mono' }, v), t ? h('small', {}, t) : null)));
    document.body.append(menu);
    const r = wrap.getBoundingClientRect(), mh = menu.offsetHeight, below = innerHeight - r.bottom > mh + 12 || r.top < mh + 12;
    menu.style.minWidth = `${r.width}px`;
    menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - Math.max(menu.offsetWidth, r.width) - 8))}px`;
    menu.style.top = `${below ? r.bottom + 4 : r.top - mh - 4}px`;
    const away = e => { if (!menu.contains(e.target) && !btn.contains(e.target)) close(); };
    const moved = e => { if (!menu.contains(e.target)) close(); };
    const key = e => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); btn.focus(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const all = [...menu.querySelectorAll('button')]; const at = all.indexOf(document.activeElement); all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length].focus(); }
      else if (e.key === 'Tab') close();
    };
    function close() { menu.remove(); document.removeEventListener('mousedown', away, true); document.removeEventListener('keydown', key, true); document.removeEventListener('scroll', moved, true); removeEventListener('resize', close); menuClose = null; btn.setAttribute('aria-expanded', 'false'); }
    close.owner = btn; menuClose = close; btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', away, true); document.addEventListener('keydown', key, true); document.addEventListener('scroll', moved, true); addEventListener('resize', close);
    (menu.querySelector('.on') || menu.querySelector('button')).focus();
  };
  btn.addEventListener('click', open);
  input.addEventListener('keydown', e => { if (e.key === 'ArrowDown' && !menuClose) { e.preventDefault(); open(); } });
  return wrap;
}

// The Tests page: a box for the longest answer. It says "As long as the model allows" until a length is chosen;
// set(null) is that, set(n) a number of tokens.
const ROOMY = 'As long as the model allows';
function lengthBox(list, value, set) {
  const number = v => { const n = window.SBSettings.numberOf(v); return n > 0 ? Math.round(n) : null; };
  const input = h('input', { class: 'field len-box', value: value || ROOMY, 'aria-label': 'Longest answer, in tokens', onfocus: e => e.target.select(), oninput: e => set(number(e.target.value)),
    onchange: e => { e.target.value = number(e.target.value) || ROOMY; } });
  return combo(input, () => [[ROOMY, 'the usual choice', 'special'], ...window.SBSettings.withCurrent(list, number(input.value) || '')], v => { input.value = v; set(number(v)); }, { label: 'the longest answer, in tokens' });
}

// ---------- state ----------
const S = { view: location.hash.slice(1) || 'home', engines: [], lib: { models: [], roots: [], problems: [], missing: [] }, status: { instances: [], gpus: [], ram: null, endpoint: '' },
  q: '', filter: 'chat', tails: {}, chat: { messages: [], inst: null, busy: null, show: false, system: '', temperature: '', max_tokens: '' } };
const live = () => S.status.instances.filter(i => i.status === 'ready' || i.status === 'starting');
// engines told apart in a chart: each keeps its colour in the order given, whatever is sorted or left out later
const seriesOf = ids => { const u = [...new Set(ids)]; return id => { const k = u.indexOf(id); return k >= 0 && k < 5 ? `var(--c${k + 1})` : 'var(--text-3)'; }; };
const engineById = id => S.engines.find(e => e.id === id);
// every engine that can run a model (the server works it out, with each plug-in's "accepts"), installed or not
// an engine whose hardware this computer lacks (a CUDA-only engine without an NVIDIA card) is never offered
const canRunHere = e => !e.fit || e.fit.ok !== false;
const enginesFor = m => S.engines.filter(e => !e.broken && canRunHere(e) && (m.runs ? m.runs.includes(e.id) : e.formats.includes(m.format)));
// How a model sits on this computer, in plain words, for the library: its file, an 8K-token context and working memory,
// against the graphics card (and the system memory an engine can spill into). The start sheet works out the exact
// figure for the settings chosen (public/features/estimate.js).
const GIB = 1024 ** 3;
// in the units the rest of the app shows memory in (24 GB for a 24 GB card)
const freeGpuMb = g => g.freeMb ?? g.totalMb - g.usedMb;       // one memory for everything (Apple silicon): what is really left of it
const gib = n => `${(n / GIB).toFixed(n >= 10 * GIB ? 0 : 1)} GB`;
function fitOf(m) {
  if (!m.size || m.category === 'projector' || m.category === 'media') return null;
  const gpu = S.status.gpus[0], ram = S.status.ram;
  const need = m.size + 0.8 * GIB + ((m.meta && m.meta.layers) || 32) * 4096 * 8192;
  const ramTotal = ram ? ram.totalMb * 1048576 : 0;
  if (!gpu) return !ram || need <= ramTotal * 0.8
    ? { state: 'cpu', need, label: 'Runs on the processor', why: `About ${gib(need)}. There is no graphics card, so it runs on the processor, which is slower.` }
    : { state: 'no', need, label: 'Too big', why: `About ${gib(need)}, more than this computer's ${gib(ramTotal)} of memory.` };
  const vram = gpu.totalMb * 1048576, card = gpu.name.replace(/^NVIDIA\s+(GeForce\s+)?/i, '');
  if (need <= vram * 0.95) return { state: 'fits', need, label: 'Fits your GPU', why: `About ${gib(need)} with an 8K-token context. Your ${card} has ${gib(vram)}.` };
  // one memory for everything: what does not fit the graphics part's share runs on the processor, from the same memory
  if (gpu.unified) return need <= ramTotal * 0.8 ? { state: 'part', need, label: 'Partly on the processor', why: `About ${gib(need)}. macOS lets the graphics part of your ${card} use ${gib(vram)} of its memory, so part of the model runs on the processor, which is slower.` }
    : { state: 'no', need, label: 'Too big', why: `About ${gib(need)}, more than this Mac's ${gib(ramTotal)} of memory leaves room for.` };
  if (need <= vram + ramTotal * 0.7) return { state: 'part', need, label: 'Partly in RAM', why: `About ${gib(need)}, more than your ${card}'s ${gib(vram)}. Part of it runs from system memory, which is slower.` };
  return { state: 'no', need, label: 'Too big', why: `About ${gib(need)}, more than your graphics memory and system memory together.` };
}
const fitTag = f => f && h('span', { class: `fit-tag ${f.state}`, title: f.why }, h('span', { class: 'fit-dot', 'aria-hidden': 'true' }), f.label);
// The engine Start uses, and why: the fastest measured here, else the one used last, else the reference engine for the
// format, else one that runs directly on this system rather than inside WSL or Docker.
const REFERENCE = { gguf: 'llama-cpp' };
const inVm = e => /^(wsl|docker)(\.exe)?$/i.test(String(e.exe || '').split(/[\\/]/).pop());
const tps = v => `${v >= 100 ? Math.round(v) : (+v).toFixed(1)} tokens a second`;
// Engines never picked by themselves for a model: one that needs its one-time setup for it first (the library says
// "setup": { id: "needed" }), and one RoundHouse has not run yet (spec section 25). The start sheet still offers them.
const needsSetup = (m, e) => !!(m && e && m.setup && m.setup[e.id] === 'needed');
const holdOf = (m, e) => (needsSetup(m, e) ? 'setup' : e.unverified ? 'unverified' : null);
const setupChip = e => h('span', { class: 'chip warn', title: `${e.name} needs a one-time setup for this model before it can start it` }, `Needs setup in ${e.name}`);
const unrunText = e => `RoundHouse has not started a model with ${e.name} on this computer yet, so it never picks it by itself. You can still choose it in the start sheet.`;
const unrunChip = e => h('span', { class: 'chip warn', title: unrunText(e) }, 'Not yet run by RoundHouse');
// pick.hold: the only engines here are such engines, so Start opens the sheet instead of starting
function pickEngine(m) {
  const found = enginesFor(m).filter(e => e.found); if (!found.length) return null;
  const free = found.filter(e => !holdOf(m, e));
  if (!free.length) {
    const e = found.find(x => holdOf(m, x) === 'setup') || found[0]; const hold = holdOf(m, e);
    return { engine: e, hold, why: hold === 'setup' ? `${e.name} needs a one-time setup for this model first` : `${e.name} has not been run by RoundHouse yet` };
  }
  const usable = free;
  const sum = (window.SBPerf && window.SBPerf.sum(m.id)) || {}; const per = sum.engines || {};
  const measured = usable.filter(e => per[e.id] && per[e.id].tps != null).sort((a, b) => per[b.id].tps - per[a.id].tps);
  if (measured.length > 1) return { engine: measured[0], why: `Fastest here: ${tps(per[measured[0].id].tps)}` };
  const last = sum.lastEngine && usable.find(e => e.id === sum.lastEngine);
  if (last) return { engine: last, why: per[last.id] && per[last.id].tps != null ? `You used it last: ${tps(per[last.id].tps)}` : 'You used it last' };
  if (usable.length === 1) return { engine: usable[0], why: found.length === 1 ? `The only engine here for ${m.format.toUpperCase()} files` : 'The only engine here that can start it now' };
  const ref = usable.find(e => e.id === REFERENCE[m.format]);
  if (ref) return { engine: ref, why: `The reference engine for ${m.format.toUpperCase()} files` };
  const direct = usable.filter(e => !inVm(e));
  if (direct.length && direct.length < usable.length) return { engine: direct[0], why: 'Runs directly on this computer, not inside WSL or Docker' };
  return { engine: usable[0], why: `One of ${usable.length} engines here that can run it` };
}
const NEEDS = { windows: 'Windows', linux: 'Linux', mac: 'macOS', wsl: 'WSL', docker: 'Docker', python: 'Python' };
const onLinux = () => !!(S.status.system && S.status.system.os && S.status.system.os !== 'windows');   // Linux and macOS write paths the same way
const onMac = () => !!(S.status.system && S.status.system.os === 'mac');
const listNames = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

// ---------- frame ----------
const NAV = [['models', 'Models'], ['running', 'Running'], ['chat', 'Chat'], ['engines', 'Engines'], ['accounts', 'Accounts'], ['settings', 'Settings'], ['help', 'Help']];
// The order the sidebar shows them in, whichever feature added them: what you use every day first, then the rest under "More".
const NAV_MAIN = ['home', 'chat', 'try', 'running', 'models', 'engines'];
const NAV_MORE = ['tests', 'requests', 'disk', 'accounts', 'settings', 'help'];
function renderNav() {
  const n = live().length;
  const on = id => S.view === id || (id === 'models' && /^(model|perf-compare)$/.test(S.view));   // a model's page belongs to Models
  const item = ([id, label]) => h('button', { class: `nav-item${on(id) ? ' on' : ''}`, 'data-id': id, onclick: () => go(id), 'aria-current': on(id) ? 'page' : null },
    icon(I[id] || I.box), h('span', { class: 't' }, label), id === 'running' && n ? h('span', { class: 'count' }, n) : null);
  const rank = (list, id) => { const i = list.indexOf(id); return i < 0 ? list.length : i; };
  const main = NAV.filter(([id]) => !NAV_MORE.includes(id)).sort((a, b) => rank(NAV_MAIN, a[0]) - rank(NAV_MAIN, b[0]));
  const more = NAV.filter(([id]) => NAV_MORE.includes(id)).sort((a, b) => rank(NAV_MORE, a[0]) - rank(NAV_MORE, b[0]));
  put(document.getElementById('nav'), ...main.map(item), more.length ? h('div', { class: 'nav-group', role: 'presentation' }, h('span', { class: 't' }, 'More')) : null, ...more.map(item));
}
// The one address every app is given (all engines, all models, routed by model name), always in view in the sidebar.
// The Running page lists it with its other forms, so there it is not said a second time.
function renderAddress() {
  const el = document.getElementById('address'); if (!el || !S.status.endpoint) return;
  el.hidden = S.view === 'running';
  if (el.dataset.url === S.status.endpoint) return; el.dataset.url = S.status.endpoint;
  put(el, h('button', { class: 'address-url', title: 'Copy. Give this to any app that asks for an OpenAI-compatible address or "base URL". It reaches every model here; the app picks one by its model name.', onclick: () => copy(S.status.endpoint) },
      h('span', { class: 'address-label' }, 'Address for your apps', icon(I.copy)), h('span', { class: 'mono' }, S.status.endpoint)),
    h('small', {}, 'Any key works, or leave it empty'));
}
// One meter: what it is and how full, the bar, then the amounts on the left and what it is doing on the right.
const meter = (name, pct, warm, amount, doing, title) => h('div', { class: 'meter', title }, h('div', { class: 'row' }, h('span', { class: 'name' }, name), h('span', { class: 'val' }, `${Math.round(pct)}%`)),
  h('div', { class: 'bar' }, h('i', { class: pct > 92 ? 'hot' : pct > warm ? 'warm' : '', style: { width: `${pct}%` } })),
  h('div', { class: 'sub' }, h('span', {}, amount), doing ? h('span', {}, doing) : null));
function renderMeters() {
  renderAddress();
  const of = (used, total) => (total >= 1024 ? `${(used / 1024).toFixed(1)} of ${(total / 1024).toFixed(total % 1024 ? 1 : 0)} GB` : `${used} of ${total} MB`);
  const out = S.status.gpus.map(g => meter(g.name, g.usedMb / g.totalMb * 100, 75, of(g.usedMb, g.totalMb), `${g.util}% busy${g.unified || g.temp == null ? '' : `, ${g.temp}°C`}`,
    g.unified ? `${g.name}: ${mb(g.usedMb)} of the ${mb(g.totalMb)} it may use` : `${g.name}: graphics memory in use, how busy it is and how warm`));
  if (S.status.ram) { const r = S.status.ram, used = r.totalMb - r.freeMb; out.push(meter('Memory', used / r.totalMb * 100, 80, of(used, r.totalMb), null, 'System memory in use')); }
  put(document.getElementById('meters'), ...out);
}
function go(view) { S.view = view; history.replaceState(null, '', `#${view}`); renderNav(); renderAddress(); renderMain(); document.getElementById('main').scrollTop = 0; }
let shownView = null;
function renderMain() { const main = document.getElementById('main');
  // a field being typed in keeps focus and caret when the page is drawn again (background refreshes, live search)
  const a = document.activeElement; const keep = a && main.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName) && a.getAttribute('aria-label') ? { label: a.getAttribute('aria-label'), at: a.selectionStart, end: a.selectionEnd } : null;
  const el = VIEWS[S.view] ? VIEWS[S.view]() : (VIEWS.home || VIEWS.models)(); if (shownView === S.view && el && el.classList) el.classList.add('still'); shownView = S.view; put(main, el);
  if (keep) { const b = [...main.querySelectorAll('input, textarea')].find(x => x.getAttribute('aria-label') === keep.label); if (b) { b.focus({ preventScroll: true }); try { b.setSelectionRange(keep.at, keep.end); } catch { /* not a text field */ } } } runSig = null; if (S.view === 'running') paintRunning(); }
const head = (title, lede, ...right) => h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, title), lede && h('p', { class: 'lede' }, lede)), ...right);

// A long page read from top to bottom: one column in groups, and beside it a list of the groups (above it, as a box to
// choose from, in a narrow window). The list is read from the headings, so what a feature adds later is in it too.
function docPage(top, cls, ...groups) {
  const body = h('div', { class: 'doc-body' }, groups); const links = h('div', { class: 'doc-links' });
  const jump = h('select', { class: 'field', 'aria-label': 'Go to a part of this page', onchange: e => { const x = heads()[e.target.value]; e.target.value = ''; if (x) show(x); } });
  const heads = () => [...body.querySelectorAll('.section-title, .help-sec > h2')];
  const show = x => { x.setAttribute('tabindex', '-1'); x.scrollIntoView({ behavior: 'instant', block: 'start' }); x.focus({ preventScroll: true }); };
  let sig = '';
  const paint = () => {
    const list = heads(); for (const x of list) if (x.tagName === 'DIV') { x.setAttribute('role', 'heading'); x.setAttribute('aria-level', '2'); }
    const now = list.map(x => x.textContent).join('|'); if (now === sig) return; sig = now;
    put(links, list.map(x => h('button', { type: 'button', class: 'doc-link', onclick: () => { const y = heads().find(z => z.textContent === x.textContent); if (y) show(y); } }, x.textContent)));
    put(jump, h('option', { value: '' }, 'On this page…'), list.map((x, i) => h('option', { value: i }, x.textContent)));
  };
  paint(); new MutationObserver(paint).observe(body, { childList: true, subtree: true });
  return h('div', { class: `page doc ${cls}` }, top, h('div', { class: 'doc-cols' }, h('nav', { class: 'doc-nav', 'aria-label': 'On this page' }, links, jump), body));
}
// A setting's help: what matters first, and the rest behind More, so nothing is cut off without a way to read it.
function helpText(text) {
  const t = String(text || '').trim(); const el = h('div', { class: 'hint' }); if (t.length <= 170) { put(el, t); return el; }
  let at = 0; for (const m of t.slice(0, 170).matchAll(/[.!?](?=\s)/g)) if (m.index > 50) at = m.index + 1;
  const whole = at > 0; if (!whole) at = Math.max(t.lastIndexOf(' ', 150), 100);
  const rest = h('span', { hidden: true }, t.slice(at)); const lead = h('span', { class: whole ? '' : 'cut' }, t.slice(0, at));
  const more = h('button', { class: 'linkish', type: 'button', 'aria-expanded': 'false', onclick: e => { e.stopPropagation(); rest.hidden = !rest.hidden; lead.classList.toggle('cut', !whole && rest.hidden); more.textContent = rest.hidden ? 'More' : 'Less'; more.setAttribute('aria-expanded', String(!rest.hidden)); } }, 'More');
  put(el, lead, rest, ' ', more); return el;
}
// A heading inside a sheet, with what belongs to it at its right.
const sheetHead = (title, ...right) => h('div', { class: 'sheet-sec' }, h('h3', {}, title), right);

// ---------- sheets and dialogs ----------
let sheetClose = null;
function sheet({ title, sub, wide, body, foot, onclose, cls = '' }) {
  closeSheet();
  const root = document.getElementById('sheet-root');
  const subEl = h('div', { class: 'sub' }, sub || '');
  const el = h('div', { class: `sheet${wide ? ' wide' : ''}${cls ? ` ${cls}` : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'sheet-head' }, h('div', { class: 'grow' }, h('h2', {}, title), subEl), h('button', { class: 'x', 'aria-label': 'Close', onclick: () => closeSheet() }, icon(I.x))),
    h('div', { class: 'sheet-body' }, body), foot && h('div', { class: 'sheet-foot' }, foot));
  root.append(h('div', { class: 'backdrop', onclick: () => closeSheet() }), el);
  sheetClose = () => { put(root, ); sheetClose = null; onclose && onclose(); };
  const first = el.querySelector('.sheet-body input, .sheet-body button'); (first || el.querySelector('.x')).focus({ preventScroll: true });
  return { el, subEl };
}
function closeSheet() { if (sheetClose) sheetClose(); }
function ask({ title, text, action, danger, detail, wide, safe }) {
  return new Promise(resolve => {
    const done = v => { wrap.remove(); resolve(v); };
    const wrap = h('div', {}, h('div', { class: 'backdrop over', onclick: () => done(false) }),
      h('div', { class: `dialog card${wide ? ' wide' : ''}`, role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title }, h('h3', {}, title), h('p', {}, text), detail,
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onclick: () => done(false) }, 'Cancel'), h('button', { class: `btn ${danger ? 'danger-solid' : 'primary'}`, onclick: () => done(true) }, action))));
    document.body.append(wrap); wrap.querySelector(safe ? '.dialog-actions .btn:first-child' : '.dialog-actions .btn:last-child').focus();
  });
}
// A path typed by hand, for a computer where RoundHouse cannot open a "choose a folder / file" window.
function askPath({ title, text, placeholder, action }) {
  return new Promise(resolve => {
    const done = v => { wrap.remove(); resolve(v || null); };
    const input = h('input', { class: 'field mono dialog-field', placeholder, spellcheck: false, 'aria-label': title, onkeydown: e => { if (e.key === 'Enter') done(input.value.trim()); } });
    const wrap = h('div', {}, h('div', { class: 'backdrop over', onclick: () => done(null) }),
      h('div', { class: 'dialog card', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('h3', {}, title), h('p', {}, text), input,
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'), h('button', { class: 'btn primary', onclick: () => done(input.value.trim()) }, action))));
    document.body.append(wrap); input.focus();
  });
}
// The system's own chooser when there is one, else a box to type the path in. Gives the path, or null.
async function choosePath(kind) {
  const typed = () => askPath(kind === 'file'
    ? { title: 'Type the program path', text: 'RoundHouse cannot open a file chooser here. Type or paste the full path of the engine program.', placeholder: onLinux() ? '~/llama.cpp/build/bin/llama-server' : 'C:\\path\\to\\engine.exe', action: 'Use this program' }
    : { title: 'Type the folder path', text: 'RoundHouse cannot open a folder chooser here. Type or paste the full path of a folder that holds models.', placeholder: onLinux() ? '~/models or /mnt/data/models' : 'D:\\models', action: 'Add folder' });
  if (S.status.system && S.status.system.canPick === false) return typed();
  const r = await api('pick', 'POST', { kind });
  return r.path || (r.manual ? typed() : null);
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { const d = document.querySelector('.dialog'); if (d) d.parentNode.querySelector('.backdrop').click(); else closeSheet(); }
  if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { const s = document.querySelector('.search input'); if (s) { e.preventDefault(); s.focus(); } }
});

// ---------- Models ----------
// The row of buttons that sorts by what an engine or a model can do (public/features/kinds.js), each with how many it shows.
function kindBar(label, on, count, choose) {
  const btn = (id, name, title) => h('button', { class: on === id ? 'on' : '', role: 'tab', 'aria-selected': String(on === id), 'data-kind': id, title: title || null, onclick: () => choose(id) }, name, count ? [' ', h('span', { class: 'n' }, count(id))] : null);
  return h('div', { class: 'seg kinds', role: 'tablist', 'aria-label': label }, btn('all', 'Everything'), window.SBKinds.KINDS.map(k => btn(k.id, k.name, k.say)));
}
// drawn again after a press, with the pressed button still focused
const kindFocus = (id, draw) => { draw(); const b = document.querySelector(`.kinds [data-kind="${id}"]`); if (b) b.focus(); };
const kindNames = list => list.map(window.SBKinds.nameOf).join(', ');
const kindSay = (id, engines) => { const k = window.SBKinds.byId(id); return k ? h('p', { class: 'section-note kind-say' }, k.say, engines && k.needs ? ` ${k.needs}` : null) : null; };
// Discover, looking for one kind of model
function findModels(id) {
  Object.assign(window.SBDiscover.state, { task: window.SBKinds.byId(id).find, engine: 'all', started: false });
  S.modelsTab = 'discover'; localStorage.setItem('sb.modelsTab', 'discover'); go('models');
}
const ofKind = (x, id) => id === 'all' || (x.kinds || []).includes(id);
const VIEWS = {};
// Places where a feature (public/features/*.js) adds to the core's screens. Each entry is a function that gives
// something to show (an element, a list of them, or nothing). docs/FEATURES.md says what each one is handed.
const HOOKS = { modelSheet: [], modelSheetStart: [], modelRow: [], modelRowEl: [], modelsHead: [], engineCard: [], engineCardEl: [], engineState: [], engineMain: [], availableRow: [], runningCard: [], runningHead: [], settings: [], poll: [], boot: [] };
const hook = (name, ...args) => HOOKS[name].map(f => { try { return f(...args); } catch (e) { console.error(`A feature failed in ${name}:`, e); return null; } });
// The Models page has two parts: what is on this computer, and Discover (public/features/discover.js) for new ones.
S.modelsTab = localStorage.getItem('sb.modelsTab') === 'discover' ? 'discover' : 'library';
// Tables: a row opens in place. Its name is the button (keyboard, screen reader); a click anywhere else on the row that is
// not on something of its own does the same. more(): what the opened row shows, as one wide cell.
const rowName = (name, attrs, ...rest) => h('div', { class: 'c-model', role: 'cell' }, h('button', { class: 'row-name', type: 'button', ...attrs }, icon(I.chev), h('span', { class: 't' }, name)), rest);
const rowMore = (cls, cols, ...kids) => h('div', { class: `row-more ${cls}`, role: 'row' }, h('div', { role: 'cell', 'aria-colspan': String(cols) }, kids));
const rowClick = open => ev => { if (ev.target.closest && ev.target.closest('button, a, input, select, textarea, label, summary, .row-more')) return; if (typeof getSelection === 'function' && String(getSelection() || '')) return; open(ev); };
const colHeads = (cls, list) => h('div', { class: `tbl-row tbl-cols ${cls}`, role: 'row' }, list.map(([c, w]) => h('div', { class: c, role: 'columnheader', ...(w ? {} : { 'aria-label': 'Actions' }) }, w)));
// facts: [[name, value, { title, mono, wide }], …], two beside each other where there is room
// narrow: said only where the table is too narrow for its column
const factList = rows => h('dl', { class: 'facts' }, rows.filter(r => r && r[1] != null && r[1] !== '').map(([k, v, o = {}]) => h('div', { class: o.wide ? 'wide' : o.narrow ? 'narrow' : '' }, h('dt', {}, k), h('dd', { class: o.mono ? 'mono' : '', title: o.title || '' }, v))));
const modelsTabs = () => h('div', { class: 'seg models-tabs', role: 'tablist', 'aria-label': 'Models' },
  [['library', 'On this computer'], ['discover', 'Discover']].map(([v, t]) => h('button', { class: S.modelsTab === v ? 'on' : '', role: 'tab', 'aria-selected': String(S.modelsTab === v),
    onclick: () => { S.modelsTab = v; localStorage.setItem('sb.modelsTab', v); renderMain(); } }, t)));
VIEWS.models = () => {
  if (S.modelsTab === 'discover' && window.SBDiscover) return h('div', { class: 'page' },
    head('Models', 'Find models on Hugging Face and ModelScope. Each one shows the engines here that can run it.', modelsTabs()), window.SBDiscover.view());
  const barEl = h('div', { class: 'kinds-bar' });
  const listEl = h('div', { class: 'card tbl models-tbl', role: 'table', 'aria-label': 'Models on this computer' });
  const paint = () => {
    const q = S.q.trim().toLowerCase();
    const hits = S.lib.models.filter(m => (!q || `${m.name} ${m.repo || ''} ${m.format} ${m.quant || ''} ${m.source} ${m.meta.arch || ''}`.toLowerCase().includes(q)));
    put(barEl, kindBar('What the models can do', S.filter, id => hits.filter(m => ofKind(m, id)).length, id => { S.filter = id; kindFocus(id, paint); }), kindSay(S.filter));
    const rows = hits.filter(m => ofKind(m, S.filter));
    if (!rows.length) {
      const none = !S.lib.models.length, kind = window.SBKinds.byId(S.filter);
      if (!none && !q && kind) return put(listEl, h('div', { class: 'empty' }, h('h3', {}, `No model here for "${kind.name}" yet`), h('p', {}, 'Find one to download, or see the engines that do it. Some engines bring their own model.'),
        h('div', { class: 'empty-acts' }, h('button', { class: 'btn primary', onclick: () => findModels(kind.id) }, 'Find models'),
          h('button', { class: 'btn', onclick: () => enginesOfKind(kind.id) }, 'See the engines'))));
      put(listEl, h('div', { class: 'empty' }, h('h3', {}, none ? 'No models yet' : 'Nothing matches'),
        h('p', {}, none ? 'Add the folders where your models already live. RoundHouse reads them in place and never moves or copies anything.' : 'Try a different search, or switch to Everything.'),
        none && h('div', { class: 'empty-acts' }, h('button', { class: 'btn primary', onclick: () => go('settings') }, 'Add a model folder'),
          h('button', { class: 'btn', onclick: () => { S.modelsTab = 'discover'; localStorage.setItem('sb.modelsTab', 'discover'); renderMain(); } }, 'Discover models'))));
      return;
    }
    put(listEl, colHeads('models-row', [['c-model', 'Model'], ['c-quant', 'Quantisation'], ['c-engine', 'Runs on'], ['c-fit', 'Graphics card'], ['c-num c-size', 'Size'], ['c-num c-ctx', 'Context'], ['c-num c-speed', 'Last speed'], ['c-acts', '']]), ...rows.map(modelRow));
  };
  const search = h('label', { class: 'search' }, icon(I.search), h('input', { class: 'field', type: 'search', placeholder: 'Search models', value: S.q, 'aria-label': 'Search models', oninput: e => { S.q = e.target.value; paint(); } }));
  paint();
  const total = S.lib.models.reduce((a, m) => a + m.size, 0);
  return h('div', { class: 'page' }, head('Models', S.lib.models.length ? `${S.lib.models.length} model${S.lib.models.length === 1 ? '' : 's'}, ${gb(total)}, shared by every engine.` : null, modelsTabs()),
    h('div', { class: 'models-bar' }, search), barEl,
    hook('modelsHead'),
    h('div', { class: 'dl-strip' }, S.downloads.length ? [h('div', { class: 'section-title' }, 'Downloads'), h('div', { class: 'card dl-list' }, S.downloads.map(downloadRow))] : null),
    S.lib.missing.length ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'A model folder is not available'), S.lib.missing.join(', ')), h('button', { class: 'btn', onclick: () => go('settings') }, 'Review')) : null,
    listEl);
};
// Start with one click: the picked engine and the remembered settings when it fits the graphics card, else the sheet.
function quickStart(m) {
  const pick = pickEngine(m), fit = fitOf(m); const auto = !live().some(i => i.model === m.id) && !!pick && !pick.hold && (!fit || fit.state === 'fits' || fit.state === 'cpu');
  openRun(m, pick && pick.engine.id, { auto });
}
// One line of the Models table; opened, it shows its last runs (public/features/history.js) and the facts that have no column.
// said beside a model's name: what it can do beyond chat
const kindTag = m => (m.category === 'projector' ? 'Vision add-on' : kindNames((m.kinds || []).filter(k => k !== 'chat')) || null);
function modelRow(m) {
  const all = enginesFor(m); const run = live().find(i => i.model === m.id);
  const pick = pickEngine(m), fit = fitOf(m), seen = window.SBPerf && window.SBPerf.sum(m.id);
  const engs = all.filter(e => e.found);
  // one click: start with the picked engine when it fits the graphics card; otherwise the sheet, which shows why
  const auto = !run && pick && !pick.hold && (!fit || fit.state === 'fits' || fit.state === 'cpu');
  const goTitle = run ? 'Open the start sheet' : auto ? `Start with ${pick.engine.name}. ${pick.why}.` : pick && pick.hold ? `Choose how to start it. ${pick.why}.` : pick ? `Choose how to start it. ${fit ? fit.why : ''}` : 'See which engine can run it';
  // the row opens its last runs in place, else the model's page (public/features/perf.js); Start opens the start sheet
  const open = () => (window.SBHistory ? window.SBHistory.toggleModel(m) : window.SBPerf ? window.SBPerf.open(m.id) : openRun(m));
  const cannot = !engs.length && m.cannot && Object.keys(m.cannot).length ? m.cannot : null;
  const on = run ? S.engines.find(e => e.id === run.engine) : pick && pick.engine;
  const engine = on ? explained(h('span', { title: run ? 'Running on it now' : pick.why }, on.name), `engine:${on.id}`)
    : cannot ? h('span', { title: Object.values(cannot)[0] }, `In ${(engineById(Object.keys(cannot)[0]) || { name: Object.keys(cannot)[0] }).name} only`)
    : all.some(e => e.checking) ? h('span', { title: `Checking that ${listNames(all.filter(e => e.checking).map(e => e.name))} works` }, 'Checking…')
    : h('span', { title: all.length ? `Runs on ${listNames(all.map(e => e.name))}, which ${all.length > 1 ? 'are' : 'is'} not installed` : 'No engine here runs this format' }, 'No engine');
  const row = h('div', { class: 'tbl-row models-row model-row', role: 'row', onclick: rowClick(open) },
    rowName(nameEl(m.name), { 'aria-label': `${m.name}: details and performance`, onclick: open },
      run ? h('small', { class: 'state' }, h('span', { class: `dot ${run.status}`, 'aria-hidden': 'true' }), run.status === 'ready' ? 'Running' : 'Starting') : null,
      kindTag(m) ? h('small', { class: 'kind-tag', title: kindTag(m) }, kindTag(m)) : null, hook('modelRow', m)),
    h('div', { class: 'c-quant', role: 'cell' }, m.quant ? explained(h('span', { title: m.quant }, m.quant)) : '–'),
    h('div', { class: 'c-engine', role: 'cell' }, engine),
    h('div', { class: 'c-fit', role: 'cell' }, fitTag(fit)),
    h('div', { class: 'c-num c-size', role: 'cell' }, m.size ? gb(m.size) : '–'),
    h('div', { class: 'c-num c-ctx', role: 'cell', title: m.meta.ctx ? `It can read up to ${m.meta.ctx.toLocaleString()} tokens at once` : '' }, m.meta.ctx ? kctx(m.meta.ctx) : '–'),
    h('div', { class: 'c-num c-speed', role: 'cell', title: seen && seen.tps != null ? `Last measured on ${seen.engineName || 'an engine'}` : 'Not measured yet' }, seen && seen.tps != null ? [h('b', {}, seen.tps >= 100 ? Math.round(seen.tps) : seen.tps.toFixed(1)), ' tok/s'] : '–'),
    // a model only a service holds and RoundHouse cannot start (spec section 30) has no Start: its sheet says why
    h('div', { class: 'c-acts', role: 'cell' }, settingsStartBtn(m, pick && pick.engine.id),
      h('button', { class: 'btn go', title: cannot ? Object.values(cannot)[0] : goTitle, onclick: e => { e.stopPropagation(); openRun(m, pick && pick.engine.id, { auto, share: !run && !cannot && !!window.SBShareRun && window.SBShareRun.take() }); } }, run ? 'Open' : cannot ? 'Details' : 'Start')));
  return h('div', { class: 'tbl-item model-item', role: 'rowgroup' }, row, hook('modelRowEl', m, row).flat(Infinity).filter(Boolean).map(x => (x.matches('.hist-panel') ? rowMore('', 8, x) : h('div', { class: 'row-note', role: 'row' }, h('div', { role: 'cell', 'aria-colspan': '8' }, x)))));   // a feature may add a part shown under the row
}
// what a model is, beyond the columns of its row: shown when the row is opened
function modelFacts(m) {
  const all = enginesFor(m), engs = all.filter(e => e.found), ready = engs.filter(e => !needsSetup(m, e)), setup = engs.filter(e => needsSetup(m, e));
  const on = pickEngine(m), seen = window.SBPerf && window.SBPerf.sum(m.id), keeper = m.service && engineById(m.service.engine);
  return factList([
    ['Size', m.size ? gb(m.size) : null, { narrow: true }],
    ['From', m.repo || (m.source === 'Folder' ? 'Your model folder' : m.source)],
    ['Format', [explained(h('span', {}, m.format.toUpperCase()), { token: m.format }), m.parts > 1 && m.format === 'gguf' ? `, in ${m.parts} parts` : '', m.meta.arch ? `, ${m.meta.arch} family` : '', keeper ? `, kept by ${keeper.name}` : '']],
    ['Quantisation', m.quant, { narrow: true }], ['Context', m.meta.ctx ? `Up to ${m.meta.ctx.toLocaleString()} tokens` : null, { narrow: true }],
    ['Graphics card', fitOf(m) && fitOf(m).why, { wide: true }],
    ['Graphics memory', seen && seen.vramMb != null ? `About ${mb(Math.round(seen.vramMb))} the last time it ran` : null, { wide: true }],
    ['Default for', listNames(Object.entries((S.presets || {}).defaults || {}).filter(([, d]) => d && d.model === m.id).map(([id]) => (engineById(id) || { name: id }).name)), { wide: true }],
    ['Starts on', on ? `${on.engine.name}. ${on.why}.` : null, { wide: true }],
    ['Can run on', ready.length ? listNames(ready.map(e => e.name)) : all.length ? `${listNames(all.slice(0, 6).map(e => e.name))}${all.length > 6 ? ` and ${all.length - 6} more` : ''}, not installed` : null, { wide: true }],
    ['After a setup', setup.length ? `${listNames(setup.map(e => e.name))}, with a one-time setup for this model` : null, { wide: true }],
  ]);
}

// ---------- Start a model ----------
// The words of the extra arguments that give one of these flags ("-c 4096", "--ctx-size=4096"), or null: the engine
// gets that value, since the extra arguments come last and a flag they give is not passed a second time.
function extraGives(names, extra) {
  const w = String(extra || '').split(/\s+/).filter(Boolean); let out = null;
  w.forEach((x, i) => { for (const n of names) { if (x === n) out = i + 1 < w.length && !/^-[^\d]/.test(w[i + 1]) ? `${n} ${w[i + 1]}` : n; else if (x.startsWith(`${n}=`)) out = x; } });
  return out;
}
// What an engine does with a request that names no temperature, top-p and so on: what the running model was started with,
// else its own (spec section 42). Gives { temperature: '0.8, llama.cpp\'s default', … }; nothing for what nobody says.
const answerUsuals = new Map();
async function usualAnswers(engine, modelId, inst) {
  const key = `${engine.id}::${modelId || ''}`; const P = window.SBSettings; const out = {};
  if (!answerUsuals.has(key)) answerUsuals.set(key, api(`engines/${encodeURIComponent(engine.id)}/options${modelId ? `?model=${encodeURIComponent(modelId)}` : ''}`).then(r => r.options || [], () => { answerUsuals.delete(key); return []; }));
  const options = await answerUsuals.get(key);
  for (const [k, re] of [['temperature', /^-+temp(erature)?$/], ['top_p', /^-+top[-_]p$/], ['top_k', /^-+top[-_]k$/], ['min_p', /^-+min[-_]p$/], ['repetition_penalty', /^-+repe(at|tition)[-_]penalty$/]]) {
    const o = options.find(x => [x.flag, ...(x.aliases || [])].some(n => re.test(n))); if (!o) continue;
    const began = inst && inst.values && inst.values[o.flag]; const u = P.usualOf(o, engine.name);
    if (P.set(began)) out[k] = `${began}, as it was started`; else if (u.from !== 'none') out[k] = u.value !== undefined ? `${u.value}, ${u.from === 'model' ? 'from the model\'s makers' : `${engine.name}'s default`}` : u.text;
  }
  return out;
}
// Puts them in the empty boxes of `el` marked data-usual="temperature" and so on.
function fillUsual(el, engine, modelId, inst, words = t => t) {
  if (engine) usualAnswers(engine, modelId, inst).then(u => el.querySelectorAll('[data-usual]').forEach(x => { const t = u[x.dataset.usual] && words(u[x.dataset.usual]); if (t) { x.setAttribute('placeholder', t); x.title = t; } }), () => {});
}
// One setting's row in the start sheet, and in a running model's Change settings sheet (public/features/live.js): its
// control, where its value comes from (with a button to clear it), its hint and its dictionary hover. c: { values() (the
// sheet's values, read and changed in place), engine, model, changed(key, value) (after each change), layers and scope
// (public/features/settings-list.js "sourceOf"; none: nothing is said about where a value comes from), everywhere (a set
// of the flags that are shared load settings), keep(key) (a value the running model has: said outright even when it is
// what the engine uses anyway) }. A box nobody set shows what the engine then uses (spec section 42): read, never sent.
function optionControl(o, f = {}, c) {
  const P = window.SBSettings;
  const key = o.flag; const engineName = c.engine.name; const model = c.model;
  const usual = f.usual || P.usualOf(o, engineName);
  const set = v => {
    const vals = c.values(); const none = v === '' || v == null || v === false || (P.isUsual(usual, v) && !P.saidBelow(o, c.layers, c.scope) && !(c.keep && c.keep(key)));
    if (none) delete vals[key]; else vals[key] = v; row.classList.toggle('set', key in vals); paintSource(); c.changed(key, none ? '' : v);
  };
  function makeCtl() {
  const cur = c.values()[key]; let ctl;
  const mine = () => P.set(c.values()[key]); const free = !mine();
  // a preset for every model that gives each its own value: the box stays empty and shows those, not the engine's default
  const each = (((c.layers || {}).preset || {}).each || {})[key]; const byModel = each && P ? P.eachShort(each) : null;
  // a featured setting the engine's help did not confirm, of a kind RoundHouse cannot tell: shown, never typed into
  if (o.type === 'unknown') ctl = h('div', { class: 'hint' }, `RoundHouse cannot tell what kind of setting this is until it can read ${engineName}'s settings. You can still pass it in the extra arguments box.${usual.from !== 'none' ? ` When nobody sets it: ${usual.text}.` : ''}`);
  else if (o.type === 'bool' && o.negate) {
    // on or off, whoever says so; neither is lit when nobody knows, and the line under it says that
    const now = () => { const v = c.values()[key]; return P.set(v) ? (v === true || v === 'on' ? 'on' : 'off') : each || typeof usual.value !== 'boolean' ? null : usual.value ? 'on' : 'off'; };
    const show = () => [...ctl.children].forEach(b => { const on = b.dataset.v === now(); b.classList.toggle('on', on); b.classList.toggle('usual', on && !mine()); b.setAttribute('aria-pressed', String(on)); });
    ctl = h('div', { class: 'seg', role: 'group', 'aria-label': f.label || o.flag }, [['on', 'On'], ['off', 'Off']].map(([v, t]) => h('button', { type: 'button', 'data-v': v, onclick: () => { set(v); show(); } }, t)));
    show();
  } else if (o.type === 'bool') {
    const always = free && usual.value === true;       // on by itself, and the engine has no way to turn it off
    ctl = h('input', { type: 'checkbox', class: `switch${free ? ' usual' : ''}`, checked: always || (!!cur && cur !== 'off'), disabled: always, title: always ? `${engineName} has no setting that turns this off` : null, 'aria-label': f.label || o.flag,
      onchange: e => { set(e.target.checked); if (!e.target.checked && usual.value === true) put(ctlEl, makeCtl()); else e.target.classList.toggle('usual', !mine()); } });
  }
  else if (o.choices) {
    const known = usual.value !== undefined && o.choices.map(String).includes(String(usual.value));
    ctl = h('select', { class: 'field', 'aria-label': f.label || o.flag, onchange: e => { set(e.target.value); e.target.classList.toggle('usual', !mine()); } }, byModel || !known ? h('option', { value: '', selected: free }, byModel ? `For each model: ${byModel}` : usual.text) : null,
      (!free && !o.choices.map(String).includes(String(cur)) ? [String(cur), ...o.choices] : o.choices).map(x => h('option', { value: x, selected: free ? !byModel && known && P.same(x, usual.value) : String(cur) === String(x) }, known && P.same(x, usual.value) ? `${x} (${usual.from === 'model' ? 'from the model\'s makers' : `${engineName}'s default`})` : x)));
    if (free) ctl.classList.add('usual');
  }
  else {
    const isProj = /mmproj|projector/.test(o.flag);
    const note = v => ((o.typical || []).find(t => t[0] === String(v)) || [])[1] || '';
    let sugg = isProj ? S.lib.models.filter(m => m.category === 'projector').map(m => [m.file, m.name]) : o.range && o.typical ? o.typical : f.suggest ? f.suggest.map(s => [String(s), note(s)]) : (o.typical || []);
    // a word the program names beside a number ("auto|N"): offered first
    if (o.words && !isProj && !o.range) sugg = [...o.words.map(w => [String(w), '']), ...sugg.filter(([v]) => !o.words.map(String).includes(String(v)))];
    // the engine's own value stands in the box as text; choosing the box selects it, so typing replaces it, and an
    // emptied box gets it back when it is left
    const own = !byModel && usual.value !== undefined ? String(usual.value) : '';
    const paint = () => { input.classList.toggle('usual', !mine() && !!own && input.value === own); input.title = mine() ? '' : byModel || usual.text; };
    let fresh = false;
    ctl = h('input', { class: `field${byModel ? ' by-model' : ''}`, value: free ? own : cur, placeholder: byModel || (own ? '' : usual.text), spellcheck: false, 'aria-label': f.label || o.flag, oninput: e => { set(e.target.value.trim()); limit(); paint(); },
      onfocus: () => { fresh = !mine() && !!own && input.value === own; if (fresh) input.select(); }, onclick: () => { if (fresh && !mine()) input.select(); fresh = false; },
      onblur: () => { if (!mine() && own && input.value !== own) { input.value = own; limit(); paint(); } } });
    // past a limit somebody documented, or that the model or this computer sets: said, never refused
    const input = ctl; const past = h('div', { class: 'past', role: 'status', hidden: true });
    const limit = () => { const t = mine() ? P.limitNote(o, input.value, engineName) : null; past.hidden = !t; past.textContent = t || ''; };
    if (sugg.length) ctl = combo(input, () => { const l = byModel ? sugg : P.withUsual(sugg, usual, engineName); return o.range && mine() ? P.withCurrent(l, input.value) : l; }, v => { input.value = v; set(v); limit(); paint(); }, { label: f.label || o.flag, note: o.range && o.range.common ? 'Common values. Any other can be typed.' : null });
    if (o.range) { ctl = h('div', {}, ctl, past); limit(); }
    paint();
  }
  return ctl;
  }
  const ctlEl = h('div', { class: 'ctl' });
  // where the value comes from, and the button that clears it
  const srcEl = h('div', { class: 'src', hidden: true });
  function paintSource() {
    let s = c.layers && o.type !== 'unknown' ? P.sourceOf(o, c.values(), c.layers, { scope: c.scope, engine: engineName, everywhere: !!(c.everywhere && c.everywhere.has(key)) }) : null;
    if (!s && o.type !== 'unknown') s = P.set(c.values()[key]) ? (c.scope === 'live' ? { text: 'Set for this run', clear: { label: 'Clear', value: undefined } } : null) : P.usualLine({ ...o, usual }, engineName);
    srcEl.hidden = !s; if (!s) { put(srcEl, null); return; }
    put(srcEl, s.url ? h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', title: 'Where it says so' }, s.text) : h('span', {}, s.text), s.each ? eachLine(s.each) : null, s.clear ? h('button', { class: 'linkish', type: 'button', 'aria-label': `${s.clear.label}: ${f.label || o.flag}`,
      onclick: () => { set(s.clear.value); put(ctlEl, makeCtl()); const x = ctlEl.querySelector('input, select, button'); if (x) x.focus(); } }, s.clear.label) : null);
  }
  // the models here with what each gets; choosing one opens its own settings on this engine
  function eachLine(list) {
    const some = list.length > 5 ? list.slice(0, 4) : list;
    return h('span', { class: 'each' }, some.map(x => { const m = S.lib.models.find(y => y.id === x.id); return h('span', {}, m ? h('button', { class: 'linkish', type: 'button', title: `Settings of ${x.name} on ${engineName}`, onclick: () => { closeSheet(); openAnswers(m, c.engine.id); } }, x.name) : x.name, ` ${P.shownValue(x.value)}`); }),
      list.length > some.length ? h('span', {}, `and ${list.length - some.length} more`) : null);
  }
  const viaAnswers = [o.flag, ...(o.aliases || [])].some(x => ANSWER_FLAG.test(x));
  const hint = helpText(`${viaAnswers ? 'You can also set this for each model under How it answers. RoundHouse then sends it with each request, which most engines let win over this setting. ' : ''}${f.hint || o.desc || ''}`);
  const when = P ? P.timing(o, c.engine) : null;
  const row = h('div', { class: `opt${key in c.values() ? ' set' : ''}`, 'data-flag': o.flag },
    h('div', { class: 'name' }, f.label ? [f.label, h('span', { class: 'flag' }, o.flag)] : h('code', {}, o.flag),
      o.unconfirmed ? [' ', h('span', { class: 'chip', title: `RoundHouse could not confirm this setting with ${engineName} itself: it is offered because the plug-in lists it.` }, 'listed by the plug-in')] : null,
      when ? h('span', { class: 'chip', title: when.title }, when.chip) : null), ctlEl, hint, srcEl);
  put(ctlEl, makeCtl()); paintSource();
  if (window.SBGlossary) window.SBGlossary.flag(row.querySelector('.name'), o.flag);
  return row;
}

// The flags on this engine of the settings that follow a model to every engine (spec section 28).
const sharedFlags = how => new Set(((how && how.shared) || SHARED_ROLES).flatMap(id => { const e = how && how.roles && how.roles[id]; return e && e.state === 'option' ? e.flags : []; }));
// Every start setting of an engine, in the start sheet, in Start settings, in a model's Settings and in Change
// settings: a search and "Changed only" over all of them, How it loads and the plug-in's featured settings first, then the
// rest in groups. When there are none, or not all, it says why (public/features/settings-list.js has the rules).
// c: { engine, r (GET engines/<id>/options), values(), row(option, featured, role) -> element, how(row) -> howItLoads'
// result or null, fold (the rest behind "All options"), drop (a set: no longer offered settings to forget), reread() }.
function settingsPanel(c) {
  const P = window.SBSettings; const { engine, r } = c; const options = r.options || []; const featured = r.featured || [];
  let q = '', only = false, unfolded = !c.fold, how = null;
  const topEl = h('div', {}), restEl = h('div', {}), foundEl = h('div', { 'aria-live': 'polite' });
  const card = rows => h('div', { class: 'card opts' }, rows);
  const paintGroups = (el, v) => {
    const out = [];
    for (const { name, options: list } of v.groups) {
      const rows = () => list.map(o => c.row(o, v.label(o) || {}, null));
      if (v.groups.length === 1 && !v.filtering && !c.fold && list.length > 30) { out.push(card(rows())); continue; }
      if (v.groups.length === 1) { out.push(card(rows())); continue; }
      const open = v.filtering || list.some(o => P.set(c.values()[o.flag]));
      const body = h('div', { class: 'card opts', hidden: !open }); let filled = false;
      const fill = () => { if (!filled) { body.append(...rows()); filled = true; } };
      if (open) fill();
      const btn = h('button', { class: `group-head${open ? ' open' : ''}`, type: 'button', 'aria-expanded': String(open), onclick: () => { fill(); body.hidden = !body.hidden; btn.classList.toggle('open', !body.hidden); btn.setAttribute('aria-expanded', String(!body.hidden)); } }, icon(I.chev), name, h('span', { class: 'n' }, list.length));
      out.push(btn, body);
    }
    put(el, ...out);
  };
  const paint = () => {
    const values = c.values(); const probe = P.rows(options, featured, { q, changedOnly: only, values });
    if (probe.filtering) {
      put(topEl, null); put(restEl, null);
      if (probe.shown) paintGroups(foundEl, probe);
      else put(foundEl, h('p', { class: 'sheet-none' }, only && !q ? 'Nothing is changed.' : 'No setting matches.'));
      return;
    }
    put(foundEl, null);
    how = c.how ? c.how((o, f, id) => c.row(o, f, id)) : null;
    const v = P.rows(options, featured, { values, hide: how ? how.flags : new Set() });
    put(topEl, how ? how.el : null, v.featured.length ? [how ? sheetHead(`More for ${engine.name}`) : null, card(v.featured.map(([o, f]) => c.row(o, f, null)))] : null);
    const n = v.groups.reduce((a, g) => a + g.options.length, 0);
    const box = h('div', { hidden: !unfolded }); let built = false;
    const build = () => { if (!built) { paintGroups(box, v); built = true; } };
    if (n && !unfolded && v.groups.some(g => g.options.some(o => P.set(values[o.flag])))) { unfolded = true; box.hidden = false; }
    if (unfolded) build();
    const toggle = h('button', { class: `group-head all-options${unfolded ? ' open' : ''}`, type: 'button', 'aria-expanded': String(unfolded),
      onclick: () => { build(); unfolded = box.hidden; box.hidden = !unfolded; toggle.classList.toggle('open', unfolded); toggle.setAttribute('aria-expanded', String(unfolded)); } }, icon(I.chev), 'All options', h('span', { class: 'n' }, n));
    put(restEl, n ? [c.fold ? toggle : how || v.featured.length ? sheetHead('All other settings') : null, box] : null);
  };
  const gone = () => Object.entries(r.gone || {}).filter(([k]) => !(c.drop && c.drop.has(k)));
  const goneEl = h('div', {});
  const paintGone = () => put(goneEl, gone().length ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, `No longer offered by this version of ${engine.name}`), 'RoundHouse does not send these any more.',
    gone().map(([k, v]) => h('div', { class: 'gone-row' }, h('code', {}, v === true ? k : `${k} ${v}`), c.drop ? h('button', { class: 'linkish', type: 'button', 'aria-label': `Forget ${k}`, onclick: () => { c.drop.add(k); if (c.onDrop) c.onDrop(k); paintGone(); } }, 'Forget it') : null)))) : null);
  const say = P.notice(engine, r);
  const search = options.length > 5 ? h('div', { class: 'settings-find' },
    h('label', { class: 'search' }, icon(I.search), h('input', { class: 'field', type: 'search', placeholder: `Search ${options.length} settings`, 'aria-label': `Search ${engine.name}'s settings`, oninput: e => { q = e.target.value; paint(); } })),
    h('label', { class: 'only' }, h('input', { type: 'checkbox', class: 'switch', onchange: e => { only = e.target.checked; paint(); } }), 'Changed only')) : null;
  paintGone(); paint();
  const ready = c.preset && r.state?.state !== 'broken' ? window.SBStartPresets.row(engine, r, c.preset, () => paint()) : null;   // the ready-made presets (section 40)
  const el = h('div', { class: 'settings-panel', 'data-count': options.length },
    say ? h('div', { class: `notice${say.tone ? ` ${say.tone}` : ''} settings-why` }, h('div', { class: 'grow' }, h('b', {}, say.title), say.text),
      say.act === 'read' && c.reread ? h('button', { class: 'btn', onclick: attempt(async ev => { ev.currentTarget.disabled = true; await readSettings(engine); S.engines = (await api('engines')).engines; c.reread(); }) }, 'Read settings again')
        : say.act === 'repair' ? h('button', { class: 'btn primary', onclick: async ev => { if (await repairEngine(engine, ev.currentTarget)) { closeSheet(); go('engines'); } } }, 'Repair…')
        : say.act === 'engines' && S.view !== 'engines' ? h('button', { class: 'btn', onclick: () => { closeSheet(); go('engines'); } }, 'Engines') : null) : null,
    goneEl, ready && ready.el, c.head || null, search, foundEl, topEl, restEl);
  return { el, paint: () => { paint(); if (ready) ready.paint(); }, touched: () => { if (ready) ready.paint(); }, keys: () => (how ? how.keys : null), flags: () => (how ? how.flags : new Set()) };
}

async function openRun(model, preferred, { auto = false, after = null, from = null, share = false } = {}) {
  const startedFrom = from || (auto ? 'one-click' : 'sheet');       // for the run history: where the start came from
  const engs = enginesFor(model);
  const pick = pickEngine(model);
  const usable = engs.filter(e => e.found).sort((a, b) => (pick && b === pick.engine) - (pick && a === pick.engine));
  const checking = engs.filter(e => !e.found && e.checking);                  // installed; its check is still running
  const failed = engs.filter(e => !e.found && !e.checking && e.exe && e.detectFailed);   // installed, but its check did not pass
  const absent = engs.filter(e => !e.found && !checking.includes(e) && !failed.includes(e));
  const running = live().filter(i => i.model === model.id);
  const first = (preferred && usable.find(e => e.id === preferred)) || usable[0];
  if (running.length || (first && holdOf(model, first))) auto = false;   // never by itself on an engine that is held back
  const st = { engine: null, options: [], featured: [], values: {}, extra: '', defaults: null, setup: null, how: null, r: null, drop: new Set() };
  const shared = window.SBShareRun ? window.SBShareRun.box(model, share) : null;      // the tick "Share how this run goes…" (public/features/community.js)
  const optsEl = h('div', {}), cmdEl = h('div', { class: 'cmd', hidden: true }), footNote = h('div', { class: 'grow' });
  const startBtn = h('button', { class: 'btn primary big', disabled: true, onclick: attempt(() => (st.setup ? setUp() : start())) }, 'Start');
  const meta = [model.size ? gb(model.size) : null, model.service || model.own ? `Kept by ${model.source}` : model.format.toUpperCase(), model.quant, model.meta.params, model.meta.ctx && `trained for ${kctx(model.meta.ctx)} tokens`].filter(Boolean).join(', ');

  // the engine: the chosen one in a line of its own, the others (and the ones not installed) behind one button
  const best = e => pick && !pick.hold && e === pick.engine && usable.length > 1;
  const optBtn = e => h('button', { class: 'engine-opt', type: 'button', 'data-id': e.id, 'aria-pressed': 'false', onclick: () => { paintPick(e, false); if (st.engine !== e) choose(e); } },
    h('b', {}, explained(h('span', {}, e.name), `engine:${e.id}`)),
    h('small', {}, needsSetup(model, e) ? [setupChip(e), ' '] : null, e.unverified ? [unrunChip(e), ' '] : null, best(e) ? `Recommended. ${pick.why}.` : e.tagline));
  const optEls = usable.map(optBtn); let pickOpen = false;
  const absentEl = absent.length ? h('p', { class: 'also', title: absent.map(e => e.name).join(', ') }, `${absent.length > 3 ? `${absent.length} other engines` : listNames(absent.map(e => e.name))} can also run it, but ${absent.length > 1 ? 'they are' : 'it is'} not installed. `, h('button', { class: 'linkish', onclick: () => toEngines() }, 'See engines')) : null;
  const moreBtn = h('button', { class: 'btn quiet', type: 'button', 'aria-expanded': 'false', onclick: () => paintPick(st.engine, !pickOpen) });
  const pickEl = h('div', { class: 'engine-list' }, optEls);
  const paintPick = (on, open) => {
    pickOpen = open; const n = usable.length - 1;
    for (const b of optEls) { const mine = !!on && b.dataset.id === on.id; b.hidden = !open && !mine; b.classList.toggle('on', mine); b.setAttribute('aria-pressed', String(mine)); }
    if (absentEl) absentEl.hidden = !open;
    moreBtn.hidden = !n && !absent.length; moreBtn.textContent = open ? 'Show only this one' : n ? `Change engine (${n} more)` : 'Other engines'; moreBtn.setAttribute('aria-expanded', String(open));
  };
  const toEngines = () => { closeSheet(); go('engines'); };
  const reopen = id => { closeSheet(); openRun(model, id || preferred, { share: !!shared && shared.on() }); };
  const recheck = async (e, btn) => {
    btn.disabled = true; btn.textContent = 'Checking…';
    try { await api(`engines/${e.id}/check`, 'POST'); S.engines = (await api('engines')).engines; }
    catch (err) { toast(err.message); btn.disabled = false; btn.textContent = 'Check again'; return; }
    if (S.engines.find(x => x.id === e.id && x.found)) reopen(e.id); else { toast(`${e.name} still does not pass its check`); reopen(e.id); }
  };

  let cmdTimer;
  const refreshCmd = () => { clearTimeout(cmdTimer); cmdTimer = setTimeout(async () => {
    if (!st.engine) return;
    // a value that looks like a key, token or password comes masked; "Show" asks again for it (lib/secrets.js)
    try { const { command, secret, vars } = await api('launch', 'POST', { dry: true, engine: st.engine.id, model: model.id, values: st.values, extra: st.extra, ...st.sp.body(), reveal: !!st.showSecret });
      put(cmdEl, varLines(vars), h('b', {}, command[0].split(/[\\/]/).pop()), ' ', command.slice(1).map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' '),
        secret ? [' ', h('button', { class: 'linkish', type: 'button', onclick: () => { st.showSecret = !st.showSecret; refreshCmd(); } }, st.showSecret ? 'Hide' : 'Show')] : null); } catch { /* shown on start */ }
  }, 200); };
  let panelNow = null;
  const changed = () => { const n = Object.keys(st.values).length; countEl.textContent = n ? `${n} changed` : ''; if (panelNow) panelNow.touched(); refreshCmd(); };
  const countEl = h('span', { class: 'n-changed' });

  // the sheet's rows (optionControl, above openRun); a row of How it loads (id: its role) says when the extra arguments
  // give its flag themselves, since the engine then gets that value instead (spec section 28)
  let extraNotes = [];
  const paintExtraNotes = () => { for (const n of extraNotes) { const t = extraGives(n.names, st.extra); n.el.hidden = !t; n.el.textContent = t ? `The extra arguments give ${t}, which is used instead.` : ''; } };
  function control(o, f = {}, id = null) {
    const row = optionControl(o, f, { values: () => st.values, engine: st.engine, model, changed, layers: st.r && st.r.layers ? { ...st.r.layers, from: st.how && st.how.loadsFrom } : null, scope: 'start', everywhere: sharedFlags(st.how) });
    if (id) { const el = h('div', { class: 'hint extra-note', hidden: true }); row.append(el); extraNotes.push({ el, names: [o.flag, ...(o.aliases || [])] }); }
    return row;
  }

  function paintOptions() {
    const find = flag => st.options.find(o => o.flag === flag || o.aliases.includes(flag));
    // "How it loads" (spec section 28): the same rows for every engine; the options that became rows are not repeated
    extraNotes = [];
    const howOf = row => howItLoads(st.engine, st.how, st.setupSettings, find, row, st.featured);
    const setHead = sheetHead('Settings', countEl,
        st.options.length > 0 && h('button', { class: 'btn quiet', title: `Save these as ${st.engine.name}'s startup settings, used for every model started with it`, onclick: attempt(async () => { await api(`engines/${st.engine.id}/defaults`, 'POST', { values: st.values, extra: st.extra, ...st.sp.body() }); if (st.r.layers) st.r.layers.engine = { values: { ...st.values }, extra: st.extra }; paintOptions(); toast(`Saved as ${st.engine.name}'s startup settings`); }) }, 'Use for every model'),
        st.options.length > 0 && h('button', { class: 'btn quiet', title: `Back to ${st.engine.name}'s startup settings`, onclick: () => { const d = (st.r.layers && st.r.layers.engine) || {}; st.values = st.sp.reset(d.values || {}); st.extra = d.extra || ''; paintOptions(); changed(); } }, 'Reset'));
    const panel = settingsPanel({ engine: st.engine, r: st.r, values: () => st.values, row: control, how: howOf, fold: true, drop: st.drop, reread: () => reopen(st.engine.id), head: setHead,
      preset: { sp: st.sp, model, layers: st.r.layers || (st.r.layers = {}), values: () => st.values, extra: () => st.extra, apply: (v, x) => { st.values = v; st.extra = x; extra.value = x; changed(); } } });
    panelNow = panel; st.redrawPresets = () => panel.touched();
    const keys = panel.keys();
    const extra = h('input', { class: 'field mono wide-field', value: st.extra, placeholder: 'Anything else to pass, exactly as you would type it', 'aria-label': 'Extra arguments', spellcheck: false, oninput: e => { st.extra = e.target.value; refreshCmd(); paintExtraNotes(); } });
    const cmdToggle = h('button', { class: 'btn quiet', onclick: () => { cmdEl.hidden = !cmdEl.hidden; cmdToggle.textContent = cmdEl.hidden ? 'Show command' : 'Hide command'; } }, 'Show command');
    const svc = st.engine.kind === 'service' ? st.engine.service || {} : null;
    const held = model.services && model.services[st.engine.id];
    put(optsEl,
      svc && !svc.up ? h('div', { class: 'notice' }, `${st.engine.name} is not answering${svc.url ? ` at ${svc.url}` : ''} right now. RoundHouse tries to start it when you press Start.`) : null,
      held && held.listed === false ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, `${st.engine.name} does not list this model`), `It may be set to use a different models folder than this one, so loading it is likely to fail.`)) : null,
      st.engine.notes ? h('div', { class: 'sheet-note' }, helpText(st.engine.notes)) : null,
      panel.el,
      setupSettingsBlock(st.engine, st.setupSettings, keys),
      model.category === 'chat' || !model.category ? answersSection({ model, engine: st.engine, engineOwn: st.setupSettings && st.setupSettings.answers }) : null,
      sheetHead(svc ? 'Command' : 'Extra arguments and the command', cmdToggle), svc ? null : extra, cmdEl);
    paintExtraNotes();
  }

  // The engine needs its one-time setup for this model: its reason, in the server's words, and Set up this model
  // instead of Start.
  function showSetup(e, message) {
    st.setup = { engine: e, message };
    put(optsEl, h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, `Needs setup in ${e.name}`), message)));
    startBtn.disabled = false; startBtn.textContent = 'Set up this model';
  }
  async function setUp() {
    const e = st.setup.engine; startBtn.disabled = true;
    try { if (await setUpModel(e, model, st.setup.message)) closeSheet(); } finally { if (startBtn.isConnected) startBtn.disabled = false; }
  }
  async function choose(e) {
    st.engine = e; st.setup = null; st.setupSettings = null; paintPick(e, pickOpen); if (shared) shared.engine(e);
    put(optsEl, h('p', { class: 'sheet-none', role: 'status' }, `Reading ${e.name}'s options…`)); startBtn.disabled = true;
    // the library says it needs a setup: the server's reason (a preview answers with it), unless the file is there by now
    if (needsSetup(model, e)) {
      try { const d = await api('launch', 'POST', { dry: true, engine: e.id, model: model.id }); if (st.engine !== e) return; if (d.setup) { showSetup(e, d.setup.message); return; } }
      catch (err) { if (st.engine !== e) return; if (err.setup) { showSetup(e, err.message); return; } }
    }
    try {
      const [r, su] = await Promise.all([api(`engines/${e.id}/options?model=${model.id}`), e.setupSettings ? api(`engines/${e.id}/setup-settings?model=${encodeURIComponent(model.id)}`).catch(() => ({ settings: null })) : { settings: null }]);
      if (st.engine !== e) return;
      st.setupSettings = su.settings;
      // the starting values by the precedence rule (spec section 28); an older RoundHouse answers without "start"
      const saved = r.start || r.last || r.defaults || { values: {}, extra: '' };
      st.how = r.loads || null; st.r = r; st.drop = new Set(); st.sp = window.SBStartPresets.state(r);
      Object.assign(st, { options: r.options, featured: r.featured, optionsError: r.error, helpError: r.helpError || null, readFrom: r.from || null, readAt: r.readAt || null, values: { ...saved.values }, extra: saved.extra || '', initial: { ...saved.values } });
      paintOptions(); changed(); startBtn.disabled = false; startBtn.textContent = `Start with ${e.name}`;
      // one click from the library: the sheet's own parts (vision projector, the memory check) settle, then it starts
      if (auto && e === first) { auto = false; startBtn.textContent = `Starting with ${e.name}…`; startBtn.disabled = true;
        setTimeout(() => { if (st.engine === e && startBtn.isConnected) { startBtn.disabled = false; attempt(start)(); } }, 700); }
    } catch (err) { put(optsEl, h('div', { class: 'notice warn' }, err.message)); }
  }

  async function start() {
    const gpu = S.status.gpus[0];
    if (gpu) { const free = freeGpuMb(gpu) * 1048576;
      if (model.size > free * 1.05 && !await ask({ title: 'The GPU is nearly full', text: `This model is ${gb(model.size)} and only ${gb(free)} of ${gpu.unified ? 'memory' : 'VRAM'} is free. It may load slowly, run from system memory, or fail. Stopping other models or GPU apps first usually helps.`, action: 'Start anyway' })) return; }
    for (const f of HOOKS.modelSheetStart) { if (await f({ model, st, engine: st.engine }) === false) return; }
    startBtn.disabled = true; startBtn.textContent = 'Starting…';
    try { const r = await api('launch', 'POST', { engine: st.engine.id, model: model.id, values: st.values, extra: st.extra, from: startedFrom, cleared: clearedRoles(st.how, st.initial, st.values), ...st.sp.body(), ...(st.drop.size ? { drop: [...st.drop] } : {}), ...(shared && shared.on() ? { share: true } : {}) }); closeSheet(); for (const w of (r && r.warnings) || []) toast(w, true); await poll(); if (after) after(r, st.engine); else go('running'); }
    catch (e) { startBtn.disabled = false; startBtn.textContent = `Start with ${st.engine.name}`; if (e.setup) { showSetup(st.engine, e.message); return; } throw e; }
  }

  const gpu = S.status.gpus[0];
  if (gpu) { const free = freeGpuMb(gpu) * 1048576, V = gpu.unified ? 'memory' : 'VRAM'; const tight = model.size > free * 1.05;
    footNote.textContent = tight ? `Only ${gb(free)} of ${V} is free for this ${gb(model.size)} model.` : `${(free / 2 ** 30).toFixed(free < 10 * 2 ** 30 ? 1 : 0)} GB of ${V} free`; footNote.classList.toggle('warn', tight); }

  // what features add: what matters before the settings goes above them, the rest below, and the memory line in the foot
  const added = hook('modelSheet', { model, st, engine: () => st.engine, apply: (values, extra) => { st.values = { ...values }; st.initial = { ...values }; st.extra = extra || ''; if (st.engine) { paintOptions(); changed(); } } }).flat(Infinity).filter(x => x && x.nodeType === 1);
  const is = (x, ...names) => names.some(n => x.classList.contains(n)); const mem = added.find(x => is(x, 'est')); const below = added.filter(x => is(x, 'pz', 'cv-offer')); const above = added.filter(x => x !== mem && !below.includes(x));
  const body = [
    running.length ? h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, running[0].status === 'ready' ? 'This model is running' : 'This model is starting'), `On ${running[0].engineName}. You can start it again with another engine to compare.`), h('button', { class: 'btn', onclick: () => { closeSheet(); go('running'); } }, 'Show')) : null,
    model.category === 'projector' ? h('div', { class: 'notice' }, 'This is a helper file that lets a chat model read images. Start the chat model and choose this file as its vision projector.') : null,
    model.category === 'media' && !model.service ? h('div', { class: 'notice warn' }, 'This looks like an image or video model, or a part of one. Chat engines usually cannot run it.') : null,
    sheetHead('Engine', usable.length ? moreBtn : null),
    usable.length ? [pickEl, absentEl] : checking.length ? h('div', { class: 'notice', role: 'status' }, h('div', { class: 'grow' },
      h('b', {}, `Checking that ${listNames(checking.map(e => e.name))} works`),
      'This takes a few seconds after an engine is installed or updated. This sheet updates by itself.'))
    : model.cannot && Object.keys(model.cannot).length ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' },
      h('b', {}, `${(S.engines.find(e => e.id === Object.keys(model.cannot)[0]) || { name: Object.keys(model.cannot)[0] }).name} has this model, but RoundHouse cannot start it`), Object.values(model.cannot)[0]))
    : failed.length ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' },
      h('b', {}, failed[0].incomplete ? `${failed[0].name} cannot start it yet` : `${failed[0].name} is installed, but it did not pass its check`),
      failed[0].problem || 'Its check did not pass.'),
      failed[0].repair ? h('button', { class: 'btn primary', onclick: async ev => { if (await repairEngine(failed[0], ev.currentTarget)) toEngines(); } }, 'Repair…') : null,
      h('button', { class: 'btn', onclick: () => { closeSheet(); openAnswers(model, failed[0].id); } }, 'See the settings'),
      h('button', { class: 'btn', onclick: ev => recheck(failed[0], ev.currentTarget) }, 'Check again'))
    : h('div', { class: 'notice warn' }, h('div', { class: 'grow' },
      h('b', {}, absent.length ? `No installed engine runs this model` : `No engine here runs ${model.format.toUpperCase()} models`),
      absent.length ? `${listNames(absent.map(e => e.name))} can. The Engines page says how to get ${absent.length > 1 ? 'them' : 'it'}.` : 'Add one and it will appear for every model of this format.'),
      absent.length ? h('button', { class: 'btn', onclick: () => { closeSheet(); openAnswers(model); } }, 'See the settings') : null,
      h('button', { class: 'btn', onclick: toEngines }, 'Engines')),
    above,
    optsEl,
    below,
    model.file ? [sheetHead('File', h('button', { class: 'btn quiet', onclick: () => copy(model.file) }, 'Copy path')), h('p', { class: 'sheet-path mono' }, model.file),
      model.alsoAt.length ? h('p', { class: 'sheet-note' }, `Also linked from ${model.alsoAt.length} other place${model.alsoAt.length > 1 ? 's' : ''}. One file on disk.`) : null]
      : [sheetHead('Model'), h('p', { class: 'sheet-note' }, `${model.source} keeps this model itself${model.repo ? `, as ${model.repo}` : ''}.`)],
    model.file ? h('div', { class: 'sheet-danger' }, h('small', {}, 'No longer want this model? Deleting it frees its space on disk for good.'), h('button', { class: 'btn danger', onclick: attempt(() => deleteModel(model)) }, 'Delete model…')) : null,
  ];
  const { el: sheetEl } = sheet({ title: model.name, sub: meta, body, cls: 'form start', foot: [shared && shared.el, mem || null, footNote, h('button', { class: 'btn big', onclick: closeSheet }, 'Cancel'), startBtn] });
  // an engine still being checked: ask again until the answer is in, then draw the sheet again with it
  if (!usable.length && checking.length) (async () => {
    for (let i = 0; i < 90; i++) {
      await new Promise(r => setTimeout(r, 2000));
      if (!sheetEl.isConnected) return;
      try { S.engines = (await api('engines')).engines; } catch { continue; }
      if (!sheetEl.isConnected) return;
      const now = enginesFor(model);
      if (now.some(e => e.found) || !now.some(e => e.checking)) { reopen(); return; }
    }
  })();
  if (first) choose(first);
}

// Set up this model: the engine's own setup for one model (public/features/updates.js asks first, with its steps).
// why: the reason in the server's words, shown with the steps. Gives true once the setup has started.
async function setUpModel(e, model, why) {
  if (window.SBSetup) return window.SBSetup(e, model, why);
  await api('updates/models', 'POST', { engine: e.id, model: model.id }); toast(`${e.name}'s setup window is opening…`); return true;
}
// A start refused with 409 and "setup" (from any start path): the reason and Set up this model, never a bare error.
async function offerSetup(err) {
  const e = engineById(err.setup.engine), model = S.lib.models.find(m => m.id === err.setup.model);
  if (!e || !model) { toast(err.message, true); return; }
  try { await setUpModel(e, model, err.message); } catch (x) { toast(x.message, true); }
}

// ---------- Running ----------
// One table of addresses for apps, then one list of models: a line for each, which opens in place to its own address,
// what the engine reports, its log and its other buttons.
let runSig = null;
const RUN = { open: new Set(), rows: new Map() };
VIEWS.running = () => { for (const r of RUN.rows.values()) r.stop(); RUN.rows.clear();
  return h('div', { class: 'page running' }, head('Running', 'The models that are loaded now, and the address your apps use for all of them.'), addressTable(), hook('runningHead'), h('div', { id: 'run-body' })); };
function addressTable() {
  const more = window.SBCompat; const line = ([label, value, note]) => h('div', { class: 'addr-row' }, h('div', { class: 'addr-for' }, label, note ? h('small', {}, note) : null),
    h('div', { class: 'mono addr-value', title: value }, value), h('button', { class: 'btn', 'aria-label': `Copy the address for ${label}`, onclick: () => copy(value) }, icon(I.copy), 'Copy'));
  return h('section', { class: 'addr', 'aria-labelledby': 'addr-title' }, h('h2', { class: 'section-title', id: 'addr-title' }, 'Address for your apps'),
    h('div', { class: 'card' }, line(['OpenAI apps', S.status.endpoint, 'Most apps']), more ? more.rows().map(line) : null),
    h('p', { class: 'addr-note' }, 'It reaches every model here. The app chooses one by its name, and one that is not running starts by itself. Any key works, or none. ', more ? h('button', { class: 'linkish', onclick: more.help }, 'How to set up an app') : null));
}
const RUN_ORDER = { failed: 0, starting: 1, ready: 2, stopped: 3 };
function paintRunning() {
  const box = document.getElementById('run-body'); if (!box) return;
  const list = S.status.instances.slice().sort((a, b) => (RUN_ORDER[a.status] ?? 3) - (RUN_ORDER[b.status] ?? 3));
  const sig = JSON.stringify(list.map(i => i.id));
  for (const [id, r] of RUN.rows) if (!list.some(i => i.id === id)) { r.stop(); RUN.rows.delete(id); RUN.open.delete(id); }
  for (const i of list) { if (!RUN.rows.has(i.id)) RUN.rows.set(i.id, runCard(i)); RUN.rows.get(i.id).paint(i); }
  if (sig !== runSig) {
    runSig = sig;
    if (!list.length) put(box, h('div', { class: 'card empty' }, h('h3', {}, 'Nothing is running'), h('p', {}, 'Start a model and it shows here, with its speed, its log and Stop.'), h('button', { class: 'btn primary', onclick: () => go('models') }, 'Choose a model')));
    else put(box, h('h2', { class: 'section-title' }, 'Models'), h('div', { class: 'card run-list', role: 'list' },
      h('div', { class: 'run-row run-cols', 'aria-hidden': 'true' }, ['Model', 'Engine', 'State', 'Speed', 'Context', ''].map((t, k) => h('div', { class: k === 3 || k === 4 ? 'num' : '' }, t))), list.map(i => RUN.rows.get(i.id).el)));
  }
  for (const el of box.querySelectorAll('[data-since]')) el.textContent = clock(Date.now() - +el.dataset.since);
}
const runState = i => (i.status === 'ready' ? 'Ready' : i.status === 'starting' ? 'Loading' : i.status === 'failed' ? (i.readyAt ? 'Stopped by itself' : 'Did not start') : 'Stopped');
// the context length a model runs with, in the row: what the engine reports, else what was asked; amber when they differ
function runContext(i) {
  const r = i.reported && i.reported.context, a = i.asked && i.asked.context; const n = r != null && a != null && i.reported.parallel > 1 && r * i.reported.parallel === a ? a : r != null ? r : a;
  if (n == null) return h('span', { class: 'quiet', title: 'The engine does not say' }, '–');
  const off = r != null && a != null && r !== a && n !== a;
  return h('span', { class: off ? 'warn' : '', title: off ? `You asked for ${fmtNum(a)} tokens` : `${fmtNum(n)} tokens` }, typeof n === 'number' ? kctx(n) : String(n));
}
// The log of a run, kept up to date in `pre` (scroller: what scrolls). Gives the function that ends it.
function tailLog(i, pre, scroller) {
  let from = '', timer, open = true;
  const tick = async () => {
    try { const r = await api(`instances/${i.id}/logs?from=${from}`); if (!open || pre.isConnected === false) return;   // closed, or the page was left
      if (r.text) { const stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60; pre.append(r.text); from = r.next; if (stick) scroller.scrollTop = scroller.scrollHeight; } } catch { /* instance dismissed */ }
    if (open) timer = setTimeout(tick, 1000);
  };
  tick(); return () => { open = false; clearTimeout(timer); };
}
// One model: { el, paint(instance), stop() }. The line and what is under it are drawn again when something about the model
// changed; the log in an opened one goes on where it was.
function runCard(i0) {
  let i = i0, sig = '', stopLog = null;
  const line = h('div', { class: 'run-row' }), say = h('div', { class: 'run-say', hidden: true }), facts = h('div', {}), sharing = h('div', { class: 'run-share' }); const pre = h('pre', { class: 'log', tabIndex: 0, 'aria-label': `Log of ${i.modelName}` });
  const bodyEl = h('div', { class: 'run-open', id: `run-${i.id}`, hidden: true }, facts,
    h('div', { class: 'run-log' }, sheetHead('Log', h('button', { class: 'btn quiet', onclick: () => copy(pre.textContent) }, 'Copy all'), h('button', { class: 'btn quiet', onclick: () => openLog(i) }, 'Open larger')), pre));
  const el = h('section', { class: 'run-card', role: 'listitem', 'aria-label': i.modelName }, line, say, sharing, bodyEl);
  const showOpen = () => { const on = RUN.open.has(i.id); bodyEl.hidden = !on; const b = line.querySelector('.run-more'); if (b) { b.setAttribute('aria-expanded', String(on)); b.setAttribute('aria-label', `${on ? 'Hide' : 'Show'} details of ${i.modelName}`); }
    if (on && !stopLog) { put(pre); stopLog = tailLog(i, pre, pre); } else if (!on && stopLog) { stopLog(); stopLog = null; } };
  const toggle = () => { if (RUN.open.has(i.id)) RUN.open.delete(i.id); else RUN.open.add(i.id); showOpen(); };
  const f = () => S.status.features || {};
  function paint(now) {
    i = now;
    const tail = say.querySelector('[data-tail]'); if (tail && S.tails[i.id]) tail.textContent = S.tails[i.id];
    const s = JSON.stringify([i.status, i.reason, i.detail, i.liveNote, i.restartFailed, !!i.previous, !!i.incomplete, i.reported, i.lastDefaults, i.alias, i.serviceModel, i.endpoint, i.readyAt, window.SBShareRun && window.SBShareRun.state(i), !!((f().ondemand || {}).started || {})[i.id], ((f().ondemand || {}).aside || []).some(a => a.engine === i.engine && a.model === i.model), !!((f().assist || {}).started || {})[i.id]]);
    if (s === sig) return; sig = s; fill();
  }
  function fill() {
    const a = document.activeElement; const had = a && el.contains(a) && (line.contains(a) || say.contains(a) || facts.contains(a)) ? a.getAttribute('aria-label') || a.textContent : null;
    const e = engineById(i.engine) || {}; const model = S.lib.models.find(m => m.id === i.model); const up = i.status === 'ready', ended = !up && i.status !== 'starting';
    // what features add: a measured speed, a note on who started it, and buttons
    const added = hook('runningCard', i).flat(Infinity).filter(x => x && x.nodeType === 1); const has = c => x => x.classList.contains(c);
    const speed = added.find(has('mx-line')); const notes = added.filter(has('od-note')); const away = added.find(has('aside-note')); const btns = added.filter(x => x !== speed && x !== away && !notes.includes(x));
    const kind = (model && model.category) || 'chat'; const chats = up && kind === 'chat' && window.SBMediaKinds.canChat(i, model || null, e);
    const set = btns.find(x => x.getAttribute('data-live')); const tries = btns.find(x => x.textContent === 'Try');
    const main = chats ? h('button', { class: 'btn', onclick: () => { S.chat.inst = i.id; go('chat'); } }, 'Chat') : up ? tries : null;
    const back = !!(i.liveNote && (i.restartFailed || i.previous));     // a restart with changed settings that did not come up: the way back comes first (public/features/live.js)
    const lead = back || btns.some(x => ended && x.classList.contains('primary'));
    const stop = h('button', { class: 'btn danger', onclick: attempt(async ev => { ev.currentTarget.disabled = true; await api(`instances/${i.id}/stop`, 'POST'); await poll(); toast(`${i.modelName} stopped`); }) }, 'Stop');
    const more = h('button', { class: 'btn quiet run-more', 'aria-expanded': 'false', 'aria-controls': bodyEl.id, title: 'Address, details and log', onclick: toggle }, icon(I.chev));
    // one that was simply stopped has nothing to say: its line is enough, and the rest is in what the arrow opens
    const plain = i.status === 'stopped' && !i.reason && !i.detail && !i.liveNote && !back;
    const again = ended && model ? h('button', { class: `btn${lead || i.status !== 'failed' ? '' : ' primary'}`, onclick: () => openRun(model, i.engine) }, back ? 'Choose settings…' : 'Start again') : null;
    put(line, h('div', { class: 'run-name' }, h('h3', { title: i.modelName }, nameEl(i.modelName))),
      h('div', { class: 'run-engine' }, explained(h('span', {}, i.engineName), `engine:${i.engine}`)),
      h('div', { class: `run-state ${i.status}` }, h('span', { class: `dot ${i.status}` }), h('span', {}, runState(i)),
        ended ? (i.endedAt - i.startedAt >= 1000 ? h('small', { title: 'How long it ran' }, `after ${clock(i.endedAt - i.startedAt)}`) : null) : h('small', { 'data-since': (up && i.readyAt) || i.startedAt, title: up ? 'How long it has been ready' : 'How long it has been loading' }, clock(Date.now() - ((up && i.readyAt) || i.startedAt)))),
      h('div', { class: 'num run-speed' }, speed || h('span', { class: 'quiet' }, '–')),
      h('div', { class: 'num run-ctx' }, ended ? h('span', { class: 'quiet' }, '–') : runContext(i)),
      h('div', { class: 'run-acts' }, up ? [main, set, stop] : ended ? [plain ? again : null, h('button', { class: 'btn quiet', onclick: attempt(async () => { await api(`instances/${i.id}`, 'DELETE'); await poll(); }) }, 'Dismiss')] : stop, more));
    // under the line, always in view: how a start is going, or why it ended
    if (i.status === 'starting') put(say, h('div', { class: 'indet' }), h('div', { class: 'lastline mono', 'data-tail': i.id }, S.tails[i.id] || 'Waiting for the engine…'));
    else if (ended && !plain) {
      put(say, i.liveNote ? h('p', { class: 'why', role: 'status' }, i.liveNote) : i.reason ? h('p', { class: 'why' }, i.reason) : null,
        i.detail ? h('pre', { class: 'why-detail', title: 'The last lines the engine wrote about it' }, i.detail) : null, h('div', { class: 'run-next' }, btns, again));
    } else put(say, away || null);
    put(sharing, window.SBShareRun ? window.SBShareRun.running(i, ended) : null);
    line.classList.toggle('ended', ended); say.hidden = (up && !away) || plain; el.classList.toggle('failed', i.status === 'failed');
    const row = (label, value, side) => h('div', { class: 'run-fact' }, h('div', { class: 'run-label' }, label), h('div', { class: 'run-value' }, value), side || null);
    const copied = (label, value) => row(label, h('span', { class: 'mono' }, value), h('button', { class: 'btn quiet', 'aria-label': `Copy ${label.toLowerCase()}`, onclick: () => copy(value) }, 'Copy'));
    const began = Object.entries(i.values || {}).filter(([, v]) => v !== '' && v != null && v !== false).map(([k, v]) => (v === true ? k : `${k} ${v}`)).concat(i.extra || []).join('  ');
    const rest = [up || ended ? null : model ? h('button', { class: 'btn', onclick: () => openAnswers(model, i.engine) }, 'Settings') : null, up ? btns.filter(x => x !== set && x !== main) : plain ? btns : null].flat().filter(Boolean);
    put(facts, up ? [copied('Name for apps', i.serviceModel || i.alias), i.endpoint ? copied('Its own address', i.endpoint) : null] : null,
      up && readbackLine(i) ? row('As it runs', readbackLine(i)) : null,
      up ? row('Requests', h('div', { 'data-mx-more': i.id }, window.SBMetrics ? window.SBMetrics.more(i.id) : ''), null) : null, lastAnswersLine(i) ? row('Answers', lastAnswersLine(i)) : null,
      notes.length || i.adopted ? row('Started', [notes, i.adopted ? h('div', {}, 'Kept running through a restart of RoundHouse.') : null]) : null,
      began && !i.secret ? row('Started with', h('span', { class: 'mono run-began' }, began)) : null,
      rest.length ? h('div', { class: 'run-next' }, rest) : null);
    showOpen();
    if (had) { const b = [...el.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') || x.textContent) === had); if (b) b.focus({ preventScroll: true }); }
  }
  return { el, paint, stop: () => { if (stopLog) { stopLog(); stopLog = null; } } };
}
function openLog(i) {
  const pre = h('pre', { class: 'log' }); let stop = null;
  const { el } = sheet({ title: 'Log', sub: `${i.modelName} on ${i.engineName}`, wide: true, cls: 'log-sheet', body: pre, onclose: () => { if (stop) stop(); },
    foot: [h('div', { class: 'grow mono path', title: i.log }, i.log), h('button', { class: 'btn', onclick: () => copy(pre.textContent) }, icon(I.copy), 'Copy all')] });
  stop = tailLog(i, pre, el.querySelector('.sheet-body'));
}
// ---------- Chat ----------
function md(text) {
  const out = []; const parts = text.split(/```/);
  const inline = s => { const nodes = []; let last = 0; for (const m of s.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*/g)) { if (m.index > last) nodes.push(s.slice(last, m.index)); nodes.push(m[1] != null ? h('code', {}, m[1]) : h('strong', {}, m[2])); last = m.index + m[0].length; } if (last < s.length) nodes.push(s.slice(last)); return nodes; };
  parts.forEach((part, n) => {
    if (n % 2) { out.push(h('pre', {}, h('code', {}, part.replace(/^[\w+-]*\n/, '').replace(/\n$/, '')))); return; }
    let list = null, para = [];
    const flush = () => { if (para.length) { out.push(h('p', {}, para.flatMap((l, k) => (k ? [h('br'), ...inline(l)] : inline(l))))); para = []; } };
    for (const line of part.split('\n')) {
      const li = line.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/), hd = line.match(/^#{1,6}\s+(.*)$/);
      if (li) { flush(); const tag = li[1] ? 'ol' : 'ul'; if (!list || list.tagName.toLowerCase() !== tag) { list = h(tag, {}); out.push(list); } list.append(h('li', {}, inline(li[2]))); continue; }
      list = null;
      if (hd) { flush(); out.push(h('h4', {}, inline(hd[1]))); } else if (!line.trim()) flush(); else para.push(line);
    }
    flush();
  });
  return out;
}
VIEWS.chat = () => {
  const C = S.chat; const ready = S.status.instances.filter(i => i.status === 'ready');
  if (!ready.some(i => i.id === C.inst)) C.inst = ready[0] ? ready[0].id : null;
  if (!ready.length) return h('div', { class: 'page' }, head('Chat'), h('div', { class: 'card empty' }, icon(I.chat), h('h3', {}, 'Start a model to chat'), h('p', {}, live().length ? 'A model is still loading. It will be ready here in a moment.' : 'Chat works with any model you have running.'), h('button', { class: 'btn primary', onclick: () => go(live().length ? 'running' : 'models') }, live().length ? 'Show progress' : 'Choose a model')));
  const thread = h('div', { class: 'thread' });
  const bubble = m => {
    if (m.role === 'user') return h('div', { class: 'msg user' }, m.content);
    const el = h('div', { class: `msg bot${m.error ? ' err' : ''}` });
    const fill = () => put(el, m.thinking ? h('details', { class: 'think', open: !m.content }, h('summary', {}, m.content ? 'Thinking' : 'Thinking…'), h('div', {}, m.thinking)) : null, ...md(m.content || (m.thinking || m.error ? '' : '…')), m.error ? h('div', {}, m.error) : null, m.stats ? h('div', { class: 'stats' }, m.stats) : null);
    m.paint = fill; fill(); return el;
  };
  thread.append(...(C.messages.length ? C.messages.map(bubble) : [h('div', { class: 'empty', style: { margin: 'auto' } }, h('h3', {}, 'Say something'), h('p', {}, 'This conversation stays on this computer.'))]));
  const input = h('textarea', { rows: 1, placeholder: 'Message', 'aria-label': 'Message', oninput: () => { input.style.height = 'auto'; input.style.height = `${Math.min(200, input.scrollHeight)}px`; sendBtn.disabled = !input.value.trim() && !C.busy; },
    onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } } });
  const sendBtn = h('button', { class: 'send', disabled: !C.busy, 'aria-label': 'Send', onclick: () => (C.busy ? C.busy.abort() : send()) }, icon(C.busy ? I.stop : I.send));
  const setBusy = ctl => { C.busy = ctl; put(sendBtn, icon(ctl ? I.stop : I.send)); sendBtn.setAttribute('aria-label', ctl ? 'Stop' : 'Send'); sendBtn.disabled = !ctl && !input.value.trim(); };
  const bottom = () => { thread.scrollTop = thread.scrollHeight; };
  async function send() {
    const text = input.value.trim(); if (!text || C.busy) return;
    const inst = S.status.instances.find(i => i.id === C.inst); if (!inst) return toast('That model is no longer running.', true);
    if (!C.messages.length) put(thread, );
    const user = { role: 'user', content: text }, bot = { role: 'assistant', content: '', thinking: '' };
    C.messages.push(user, bot); thread.append(bubble(user), bubble(bot)); input.value = ''; input.style.height = 'auto'; bottom();
    const ctl = new AbortController(); setBusy(ctl); const t0 = performance.now(); let tFirst = 0, usage = null, timings = null, frame;
    const body = { model: inst.alias, stream: true, stream_options: { include_usage: true },
      messages: [...(C.system.trim() ? [{ role: 'system', content: C.system.trim() }] : []), ...C.messages.slice(0, -1).filter(m => !m.error).map(({ role, content }) => ({ role, content }))] };
    if (C.temperature !== '' && !isNaN(+C.temperature)) body.temperature = +C.temperature;
    if (C.max_tokens !== '' && +C.max_tokens > 0) body.max_tokens = +C.max_tokens;
    try {
      const r = await fetch('/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error((j.error && (j.error.message || j.error)) || `The engine answered ${r.status}.`); }
      const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true }); const lines = buf.split('\n'); buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data:')) continue; const data = line.slice(5).trim(); if (!data || data === '[DONE]') continue;
          let j; try { j = JSON.parse(data); } catch { continue; }
          if (j.error) throw new Error(j.error.message || String(j.error));
          if (j.usage) usage = j.usage; if (j.timings) timings = j.timings;
          const d = j.choices && j.choices[0] && j.choices[0].delta; if (!d) continue;
          if ((d.content || d.reasoning_content || d.reasoning) && !tFirst) tFirst = performance.now();
          bot.thinking += d.reasoning_content || d.reasoning || ''; bot.content += d.content || '';
        }
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; const stick = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80; bot.paint(); if (stick) bottom(); });
      }
    } catch (e) { if (e.name !== 'AbortError') bot.error = e.message; else if (!bot.content) bot.content = '(stopped)'; }
    const secs = (performance.now() - (tFirst || t0)) / 1000; const n = usage && usage.completion_tokens;
    const speed = timings && timings.predicted_per_second ? timings.predicted_per_second : (n && secs > 0.2 ? n / secs : 0);
    bot.stats = [n && `${n} tokens`, speed && `${speed.toFixed(1)} tokens/s`, tFirst && `${((tFirst - t0) / 1000).toFixed(1)} s to first word`, inst.engineName].filter(Boolean).join(' · ');
    bot.paint(); setBusy(null); bottom(); input.focus();
  }
  const picker = h('select', { class: 'field', 'aria-label': 'Model', onchange: e => { C.inst = e.target.value; renderMain(); } }, ready.map(i => h('option', { value: i.id, selected: i.id === C.inst }, `${i.modelName} · ${i.engineName}`)));
  // the model's own answer settings (How it answers) show as the placeholders: what is used when these are left empty
  if (!S.answers) loadAnswers().then(() => { if (S.view === 'chat') renderMain(); }, () => {});
  const cur = S.status.instances.find(i => i.id === C.inst); const own = cur ? answersFor(cur.model) : {};
  const num = (key, label, ph) => h('label', {}, label, h('input', { class: 'field', value: C[key], placeholder: ph, 'data-usual': own[key] == null ? key : null, inputMode: 'decimal', oninput: e => { C[key] = e.target.value.trim(); } }));
  const opts = h('div', { class: 'card chat-opts', hidden: !C.show }, num('temperature', 'Temperature', own.temperature != null ? `${own.temperature}, this model's setting` : `${cur ? cur.engineName : 'The engine'} decides`),
    num('max_tokens', 'Longest reply, in tokens', own.max_tokens != null ? `${Number(own.max_tokens).toLocaleString('en-US')}, this model's setting` : 'No limit'), h('span', {}),
    h('label', { class: 'wide' }, 'Instructions for the model', h('textarea', { class: 'field', rows: 2, placeholder: own.system ? 'Empty: this model\'s system prompt from How it answers is used.' : 'Optional. For example: answer briefly.', oninput: e => { C.system = e.target.value; } }, C.system)));
  if (cur) fillUsual(opts, engineById(cur.engine), cur.model, cur);
  setTimeout(() => { bottom(); input.focus(); });
  return h('div', { class: 'chat' }, h('div', { class: 'chat-head' }, h('h1', {}, 'Chat'), picker,
    h('button', { class: 'btn', onclick: () => { C.show = !C.show; opts.hidden = !C.show; } }, 'Options'),
    h('button', { class: 'btn', onclick: () => { if (C.busy) C.busy.abort(); C.messages = []; go('chat'); } }, 'New chat')), opts, thread, h('div', { class: 'composer' }, input, sendBtn));
};

// ---------- Engines ----------
// Two tables: the engines on this computer, and those that can be added. A line opens in place for everything else about it.
// a check still running when the list comes back is asked about again a moment later
let engRecheck = null;
const reloadEngines = attempt(async () => { S.engines = (await api('engines')).engines; if (S.view === 'engines') renderMain();
  clearTimeout(engRecheck); if (S.engines.some(e => e.checking)) engRecheck = setTimeout(reloadEngines, 3000); });
const locate = e => attempt(async () => { const path = await choosePath('file'); if (!path) return; const r = await api(`engines/${e.id}/exe`, 'POST', { exe: path });
  toast(r.engine && r.engine.found ? `${e.name} is set` : `That program is set for ${e.name}, but its check did not pass`, !(r.engine && r.engine.found)); await reloadEngines(); });
// Sorting and filtering the Engines page: GitHub's stars, forks and last change (from lib/features/repos.js), and the
// systems each engine runs on. The choice is remembered in this browser.
S.repos = null; S.engSort = localStorage.getItem('sb.engSort') || 'updated'; S.engSys = localStorage.getItem('sb.engSys') || 'all'; S.engKind = 'all';
// the Engines page, showing one kind of engine; and one engine by its name
const enginesOfKind = id => { S.engKind = id; S.engQ = ''; go('engines'); };
const findEngine = name => { S.engKind = 'all'; S.engQ = name; go('engines'); };
const SYSTEMS = [['all', 'All'], ['windows', 'Windows'], ['wsl', 'WSL'], ['docker', 'Docker'], ['linux', 'Linux'], ['mac', 'macOS']];
const SORTS = [['updated', 'Recently updated'], ['stars', 'Most stars'], ['forks', 'Most forks'], ['name', 'Name']];
const repoInfo = id => (S.repos && S.repos.engines.find(x => x.id === id)) || null;
const short = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
const sinceText = iso => { const d = (Date.now() - new Date(iso).getTime()) / 864e5; return d < 1 ? 'today' : d < 2 ? 'yesterday' : d < 45 ? `${Math.round(d)} days ago` : d < 365 ? `${Math.round(d / 30)} months ago` : `${(d / 365).toFixed(1)} years ago`; };
function repoLine(id) {
  const r = repoInfo(id); if (!r) return null;
  if (r.closed) return 'Closed source: no public project to rate';
  if (!r.repo) return null;
  const say = [r.stars != null ? `${short(r.stars)} stars` : null, r.forks != null ? `${short(r.forks)} forks` : null, r.updated ? `last changed ${sinceText(r.updated)}` : null].filter(Boolean);
  return [h('a', { href: `https://github.com/${r.repo}`, target: '_blank', rel: 'noopener noreferrer', title: 'Open the project on GitHub' }, r.repo), say.length ? ` on GitHub, ${listNames(say)}` : '. Reading GitHub…', r.archived ? h('span', { class: 'warn-text' }, '. The project is archived') : null];
}
function sortEngines(list) {
  const key = e => { const r = repoInfo(e.id) || {}; return S.engSort === 'stars' ? r.stars : S.engSort === 'forks' ? r.forks : S.engSort === 'updated' ? (r.updated ? Date.parse(r.updated) : null) : null; };
  return list.slice().sort((a, b) => {
    if (S.engSort === 'name') return a.name.localeCompare(b.name);
    const x = key(a), y = key(b);
    if (x == null && y == null) return a.name.localeCompare(b.name);
    if (x == null) return 1; if (y == null) return -1;
    return y - x || a.name.localeCompare(b.name);
  });
}
const sysOf = e => { const r = repoInfo(e.id); return r ? r.systems : []; };
const sysMatch = e => S.engSys === 'all' || sysOf(e).includes(S.engSys);
async function loadRepos() {
  try { S.repos = await api('repos'); } catch { return; }
  if (S.view === 'engines' && !sheetClose) renderMain();
  if (S.repos.checking) setTimeout(loadRepos, 8000);
}
// Finding an engine by name, and pinning the ones you use to the top. Both are remembered in this browser.
S.engQ = ''; S.engPins = (() => { try { const a = JSON.parse(localStorage.getItem('sb.engPins') || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } })();
const isPinned = e => S.engPins.includes(e.id);
function pinBtn(e) {
  const on = isPinned(e);
  return h('button', { class: 'btn quiet', 'aria-pressed': String(on), 'aria-label': on ? `Unpin ${e.name}` : `Pin ${e.name} to the top`, title: on ? 'Unpin' : 'Keep it at the top of this page',
    onclick: ev => { ev.stopPropagation(); S.engPins = on ? S.engPins.filter(x => x !== e.id) : [...S.engPins, e.id]; localStorage.setItem('sb.engPins', JSON.stringify(S.engPins)); renderMain(); toast(on ? `${e.name} unpinned` : `${e.name} pinned to the top`); } }, on ? 'Unpin' : 'Pin to the top');
}
const engMatch = e => { const q = S.engQ.trim().toLowerCase(); if (!q) return true;
  return q.split(/\s+/).every(w => `${e.name} ${e.id} ${e.tagline || ''} ${(e.formats || []).join(' ')} ${(e.install && e.install.needs) || ''} ${(e.fit && e.fit.needs) || ''}`.toLowerCase().includes(w)); };
VIEWS.engines = () => {
  if (!S.repos) loadRepos();
  const hits = S.engines.filter(e => sysMatch(e) && engMatch(e)), shown = hits.filter(e => ofKind(e, S.engKind));
  const kind = window.SBKinds.byId(S.engKind), otherSys = S.repos && S.engSys !== 'all' ? S.repos.engines.filter(r => !r.here && r.systems.includes(S.engSys)) : [];
  const kinds = kindBar('What the engines can do', S.engKind, id => hits.filter(e => ofKind(e, id)).length + otherSys.filter(r => ofKind(r, id)).length, id => { S.engKind = id; kindFocus(id, renderMain); });
  const pinned = S.engPins.map(id => shown.find(e => e.id === id)).filter(Boolean);
  const rest = shown.filter(e => !isPinned(e));
  const here = rest.filter(e => canRunHere(e));
  const listed = e => (e.found || e.incomplete || (e.checking && e.exe)) && !e.broken;
  const ready = sortEngines(here.filter(listed)), other = sortEngines(here.filter(e => !listed(e)));
  const unfit = sortEngines(rest.filter(e => !canRunHere(e)));
  const pinCards = pinned.filter(e => listed(e) && canRunHere(e)), pinRows = pinned.filter(e => !pinCards.includes(e));
  const searchEl = h('label', { class: 'search eng-search' }, icon(I.search), h('input', { class: 'field', type: 'search', value: S.engQ, placeholder: 'Search engines', 'aria-label': 'Search engines',
    oninput: ev => { S.engQ = ev.target.value; renderMain(); } }));
  if (!S.hw) api('hardware').then(x => { S.hw = x; if (S.view === 'engines' && !sheetClose) renderMain(); }).catch(() => {});
  // engines for the other system (Linux-only plug-ins while on Windows): listed when that system is chosen
  const elsewhere = sortEngines(otherSys.filter(r => ofKind(r, S.engKind)));
  const setSys = v => { S.engSys = v; localStorage.setItem('sb.engSys', v); renderMain(); };
  const sys = h('select', { class: 'field', 'aria-label': 'Show engines that run on', onchange: ev => setSys(ev.target.value) }, SYSTEMS.map(([v, t]) => h('option', { value: v, selected: S.engSys === v }, v === 'all' ? 'Any system' : t)));
  const sort = h('select', { class: 'field', 'aria-label': 'Order', onchange: ev => { S.engSort = ev.target.value; localStorage.setItem('sb.engSort', S.engSort); renderMain(); } }, SORTS.map(([v, t]) => h('option', { value: v, selected: S.engSort === v }, t)));
  const none = !ready.length && !other.length && !elsewhere.length && !unfit.length && !pinned.length;
  const table = (label, cls, heads, rows) => h('div', { class: `card tbl engines-tbl ${cls}`, role: 'table', 'aria-label': label }, colHeads('engines-row', heads), rows);
  const mine = list => table('Engines on this computer', '', [['c-model', 'Engine'], ['c-for', 'What it runs'], ['c-in', 'Runs in'], ['c-state', 'State'], ['c-num', 'Models'], ['c-acts', '']], list.map(engineCard));
  const toAdd = (label, rows) => table(label, 'avail', [['c-model', 'Engine'], ['c-for', 'What it runs'], ['c-in', 'Runs in'], ['c-num c-stars', 'Stars'], ['c-num c-changed', 'Last changed'], ['c-acts', '']], rows);
  const title = (t, n) => h('h2', { class: 'section-title' }, t, n ? h('span', { class: 'n' }, n) : null);
  return h('div', { class: 'page engines' }, head('Engines', 'The programs that run your models.', h('div', { class: 'head-acts' }, h('button', { class: 'btn primary add-engine', title: 'A server already running, a program on this computer, or a project on GitHub. No settings file to write.', onclick: () => (window.SBAddEngine ? window.SBAddEngine.open() : openEngine()) }, 'Add an engine'))),
    hwLine(S.hw),
    h('div', { class: 'eng-bar' }, searchEl, h('label', { class: 'eng-sort' }, h('span', {}, 'Runs on'), sys), h('label', { class: 'eng-sort' }, h('span', {}, 'Sort by'), sort), S.repos && S.repos.checking ? h('small', { class: 'eng-note' }, 'Reading GitHub…') : null),
    h('div', { class: 'kinds-bar' }, kinds, kindSay(S.engKind, true)),
    none ? h('div', { class: 'card empty' }, h('h3', {}, `${S.engQ.trim() ? `No engine matches "${S.engQ.trim()}"` : 'No engine runs there'}${kind ? ` under ${kind.name}` : ''}`), h('p', {}, S.engQ.trim() ? 'Try part of its name, or a format such as gguf.' : 'Choose another system above.'),
      S.engQ.trim() ? h('button', { class: 'btn', onclick: () => { S.engQ = ''; renderMain(); } }, 'Clear the search') : null,
      kind ? h('button', { class: 'btn', onclick: () => { S.engKind = 'all'; renderMain(); } }, 'Show every kind') : null) : null,
    pinned.length ? [title('Pinned'), pinCards.length ? mine(pinCards) : null, pinRows.length ? toAdd('Pinned engines that are not installed', pinRows.map(e => (canRunHere(e) ? availRow(e) : unfitRow(e)))) : null] : null,
    ready.length ? [title('Installed', ready.length), mine(ready)]
      : !pinCards.length && S.engSys === 'all' && !S.engQ.trim() ? [title('Installed'), h('div', { class: 'card empty' }, h('h3', {}, kind ? `No engine for "${kind.name}" is installed yet` : 'No engine is installed yet'), h('p', {}, 'Press Install beside one below, or add one you already have.'))] : null,
    other.length ? [title('Available to add', other.length), toAdd('Engines available to add', other.map(availRow))] : null,
    unfit.length ? [title('Can\'t run on this computer', unfit.length),
      h('p', { class: 'section-note' }, 'These need hardware this computer does not have.'),
      toAdd('Engines this computer cannot run', unfit.map(unfitRow))] : null,
    elsewhere.length ? [title(S.engSys === 'linux' ? 'For when this computer runs Linux' : S.engSys === 'mac' ? 'For a Mac' : 'For the other system', elsewhere.length),
      toAdd('Engines for another system', elsewhere.map(elseRow))] : null);
};
// "This computer  Windows x64  24 GB graphics card  64 GB memory  WSL  Docker": what the engines it cannot run are measured against
function hwLine(hw) {
  if (!hw) return null;
  const OSN = { windows: 'Windows', linux: 'Linux', mac: 'macOS' };
  const cards = hw.gpus.map(g => `${g.name.replace(/^NVIDIA\s+(GeForce\s+)?|\(R\)|\(TM\)/gi, '').trim()}${g.vramMb >= 1024 ? (g.unified ? ` (up to ${Math.round(g.vramMb / 1024)} GB shared)` : g.capped ? '' : ` ${Math.round(g.vramMb / 1024)} GB`) : ''}`);
  const notes = hw.gpus.filter(g => g.setupNote).map(g => h('small', { class: 'hw-note' }, g.setupNote));
  const bits = [hw.inWsl ? 'Linux in WSL' : OSN[hw.os] || hw.os, hw.arch, ...(cards.length ? cards : ['No graphics card engines can use']), `${Math.round(hw.ramMb / 1024)} GB memory`,
    hw.os === 'windows' ? (hw.wsl ? 'WSL' : 'No WSL') : null, hw.docker ? 'Docker' : 'No Docker'].filter(Boolean); if (hw.macos) bits[0] = `macOS ${hw.macos}`;
  return h('div', { class: 'hw-line', title: 'What RoundHouse found on this computer. Engines that need something else are at the end of this page.' },
    h('b', {}, 'This computer'), ...bits.map(b => h('span', {}, b)), hw.pretend ? h('span', { class: 'warn-text' }, 'Pretend hardware (ROUNDHOUSE_HARDWARE)') : null, ...notes);
}
// Which line of the Engines page is open. Opening one closes the other; only those two are drawn again.
S.engOpen = null;
const engineLine = id => document.querySelector(`.engines-tbl [data-engine="${CSS.escape(id)}"]`);
function drawEngine(id, focus) { const old = id && engineLine(id); if (!old || !old.drawAgain) return; const el = old.drawAgain(); old.replaceWith(el); if (focus) el.querySelector('.row-name').focus(); }
function toggleEngine(id, { focus = false, open = S.engOpen !== id } = {}) { const was = S.engOpen; S.engOpen = open ? id : null; if (was && was !== id) drawEngine(was); drawEngine(id, focus); }
// one engine's line: its cells, what is always said under it (note), and what shows when it is open (more)
function engineLineEl(e, { cls = '', cells, note, more, again }) {
  const about = S.engKind !== 'all' && e.kindNotes && e.kindNotes[S.engKind]; if (about) note = [h('p', {}, about), note];      // what its plug-in adds about the kind being looked at
  const open = S.engOpen === e.id, id = `eng-${e.id}`; const flip = ev => toggleEngine(e.id, { focus: !!(ev && ev.currentTarget && ev.currentTarget.matches('.row-name')) });
  const el = h('div', { class: `tbl-item ${cls}${open ? ' open' : ''}`, role: 'rowgroup', 'data-engine': e.id },
    h('div', { class: 'tbl-row engines-row', role: 'row', onclick: rowClick(flip) },
      rowName(explained(h('span', {}, e.name), `engine:${e.id}`), { 'aria-expanded': String(open), 'aria-controls': open ? id : null, title: e.name, onclick: flip }), cells),
    note ? h('div', { class: 'row-note', role: 'row' }, h('div', { role: 'cell', 'aria-colspan': '6' }, note)) : null,
    open ? rowMore('eng-more', 6, more()) : null);
  if (open) el.querySelector('.row-more').id = id;
  el.drawAgain = again; return el;
}
// its description without the clauses that only repeat a column or add detail; the opened line has all of it
const brief = t => String(t || '').replace(/,? (run )?inside WSL 2$/, '').split(/, with | \(its own claims\)|, from (?:one|the) /)[0];
const forCell = e => h('div', { class: 'c-for', role: 'cell', title: e.tagline || '' }, brief(e.tagline));
// where it runs: inside WSL or Docker, or directly on this system
function placeOf(e) {
  const prog = String(e.exe || '').split(/[\\/]/).pop(), needs = e.install && e.install.needs;
  if (/^wsl/i.test(prog) || /-wsl$/.test(e.id)) return 'WSL'; if (/^docker/i.test(prog) || /-docker$/.test(e.id)) return 'Docker';
  const os = onMac() ? 'mac' : onLinux() ? 'linux' : 'windows', on = sysOf(e);
  return !e.found && NEEDS[needs] ? NEEDS[needs] : NEEDS[e.found || !on.length || on.includes(os) ? os : on.includes('wsl') ? 'wsl' : on[0]];
}
const canDo = e => ['What it can do', (e.kinds || []).length ? kindNames(e.kinds) : null, { wide: true }];
const inCell = t => h('div', { class: 'c-in', role: 'cell' }, t);
const starCells = id => { const r = repoInfo(id) || {}; return [h('div', { class: 'c-num c-stars', role: 'cell', title: r.stars != null ? `${r.stars.toLocaleString()} stars on GitHub` : '' }, r.stars != null ? short(r.stars) : '–'), h('div', { class: 'c-num c-changed', role: 'cell', title: r.updated ? new Date(r.updated).toLocaleString() : '' }, r.updated ? sinceText(r.updated) : '–')]; };
function unfitRow(e) {
  const r = repoInfo(e.id);
  return engineLineEl(e, { cls: 'unfit', again: () => unfitRow(engineById(e.id) || e),
    cells: [forCell(e), h('div', { class: 'c-needs', role: 'cell', title: e.fit.why }, e.fit.needs ? `Needs ${e.fit.needs}` : e.fit.why),
      h('div', { class: 'c-acts', role: 'cell' }, r && r.repo ? h('a', { class: 'btn quiet', href: `https://github.com/${r.repo}`, target: '_blank', rel: 'noopener noreferrer' }, 'Project page') : null)],
    more: () => [factList([['What it is', e.tagline, { wide: true }], canDo(e), ['Why not here', [e.fit.why, e.fit.note ? ` ${e.fit.note}` : ''], { wide: true }], ['Project', repoLine(e.id), { wide: true }]]), h('div', { class: 'actions' }, pinBtn(e))] });
}
// an engine only another system can run: RoundHouse knows its project, not a program here
function elseRow(r) {
  const get = r.install && r.install.url ? h('a', { class: 'btn quiet', href: r.install.url, target: '_blank', rel: 'noopener noreferrer' }, 'How to get it') : null;
  return engineLineEl(r, { again: () => elseRow(r), cells: [forCell(r), inCell(r.systems.map(x => NEEDS[x] || x).join(', ')), starCells(r.id), h('div', { class: 'c-acts', role: 'cell' }, get)],
    more: () => factList([['What it is', r.tagline, { wide: true }], canDo(r), ['Getting it', r.install && r.install.summary, { wide: true }], ['Project', repoLine(r.id), { wide: true }]]) });
}
// Spec section 1: an engine either installs in one click (the Install button the updates feature adds) or says why not,
// in a line under its own. A person's own plug-in that says neither: "No one-click install".
function oneClickWhy(e) {
  const oc = e.oneClick; if (!oc || e.broken) return null;
  if (oc.how === 'reason' && oc.reason) return h('p', { class: 'oc-why' }, h('b', {}, 'Why this one is not a one-click install:'), ' ', oc.reason);
  if (oc.how === 'none') return h('p', { class: 'oc-why' }, 'No one-click install');
  return null;
}
// Repair (spec section 38): says first exactly what it will do and download; Repair on the dialog is the approval. For a
// copy the person installed themselves RoundHouse changes nothing and shows the command to run. True once it has started.
async function repairEngine(e, btn) {
  if (btn) btn.disabled = true;
  try {
    const { plan: p } = await api(`engines/${e.id}/repair`, 'POST', { dry: true });
    if (p.theirs) {
      await ask({ title: `Repair ${p.name} yourself`, wide: true, safe: false, action: 'Done', text: p.say,
        detail: p.command ? h('button', { class: 'cmd upd-cmd', type: 'button', title: 'Copy this command', onclick: () => copy(p.command) }, p.command) : null });
      await api(`engines/${e.id}/check`, 'POST'); await reloadEngines(); return false;
    }
    const ok = await ask({ title: `Repair ${p.name}?`, wide: true, safe: false, action: 'Repair',
      text: `RoundHouse puts back only what is missing, then checks ${p.name} again. Your models and settings stay as they are.${p.size ? ` Download: ${typeof p.size === 'number' ? gb(p.size) : p.size}.` : ''}`,
      detail: h('div', { class: 'upd-plan' }, h('ol', { class: 'upd-steps' }, p.steps.map(x => h('li', {}, h('span', {}, x.say), h('code', { class: 'mono', title: x.cmd }, x.cmd)))),
        p.notes.map(n => h('p', { class: 'del-note warn' }, n))) });
    if (!ok) return false;
    await api(`engines/${e.id}/repair`, 'POST'); toast(`Repairing ${p.name}…`); await reloadEngines(); return true;
  } catch (err) { toast(err.message, true); return false; } finally { if (btn && btn.isConnected) btn.disabled = false; }
}
// what an engine's line says when it is not complete, or runs with something missing
function completeLine(e) {
  if (e.broken || !(e.incomplete || e.warning)) return null;
  return h('div', { class: 'eng-warn', role: 'status' }, h('p', {}, e.incomplete ? e.problem : e.warning),
    e.repair && !e.incomplete ? h('button', { class: 'btn', onclick: ev => repairEngine(e, ev.currentTarget) }, 'Repair…') : null,
    h('button', { class: 'btn', onclick: attempt(async ev => { ev.currentTarget.disabled = true; await api(`engines/${e.id}/check`, 'POST'); await reloadEngines(); }) }, 'Check again'));
}
const startupBtn = (e, title) => h('button', { class: 'btn quiet', title, 'aria-haspopup': 'dialog', onclick: () => openStartup(e) }, 'Start settings');
// an engine that can be added: Install, or the reason there is none, always in view
function availRow(e) {
  const why = e.broken ? e.broken : e.checking ? 'Checking whether it is set up…' : e.detectFailed ? (e.problem || 'Its check did not pass, so it is not set up on this computer yet.') : null;
  const reason = e.oneClick && e.oneClick.how === 'reason' ? oneClickWhy(e) : null;
  const get = cls => e.install && e.install.url ? h('a', { class: `btn ${cls}`, href: e.install.url, target: '_blank', rel: 'noopener noreferrer' }, 'How to get it') : null;
  const find = cls => h('button', { class: `btn ${cls}`, disabled: e.checking, title: 'Already have it? Choose its program', onclick: locate(e) }, 'Locate program');
  const remove = () => h('button', { class: 'btn danger', onclick: attempt(async () => { if (await ask({ title: `Remove ${e.name}?`, text: 'This puts the plug-in file aside. No program or model is touched.', action: 'Remove', danger: true })) { await api(`engines/${e.id}`, 'DELETE'); await reloadEngines(); } }) }, 'Remove');
  const added = hook('availableRow', e).flat(Infinity).filter(Boolean); const oneClick = added.some(x => x.childNodes.length); const url = !!(e.install && e.install.url);
  return engineLineEl(e, { again: () => availRow(engineById(e.id) || e),
    cells: [forCell(e), inCell(placeOf(e)), starCells(e.id),
      h('div', { class: 'c-acts', role: 'cell' }, startupBtn(e, `The start settings of ${e.name} that are known before it is installed`), added, oneClick ? null : e.broken ? remove() : get('') || find(''))],
    note: why || reason ? [why ? h('p', { class: e.broken ? 'bad' : '' }, why) : null, reason] : null,
    more: () => [factList([['What it is', e.tagline, { wide: true }], canDo(e), ['Getting it', e.install && e.install.summary, { wide: true }], ['Formats', (e.formats || []).map(f => f.toUpperCase()).join(', ')], ['Project', repoLine(e.id), { wide: true }]]),
      reason ? null : oneClickWhy(e),
      h('div', { class: 'actions' }, e.browse ? h('button', { class: 'btn', onclick: () => browseModels(e) }, 'Browse models') : null, oneClick ? get('') : null, !e.broken && (oneClick || url) ? find('') : null, e.broken && oneClick ? remove() : null, pinBtn(e))] });
}
// ---------- How it loads (spec section 28) ----------

// The rows, in the same order for every engine: [heading, roles]. Graphics card use is one heading over whichever
// kind the engine has (layers, memory share, offload ratio, card list), each shown as the engine's own setting.
const HOW_ROWS = [['Context length', ['context']], ['Graphics card use', ['gpuLayers', 'gpuMemory', 'gpuOffload', 'gpuDevices']], ['Requests at once', ['parallel']],
  ['KV cache', ['kvType']], ['CPU threads', ['threads']], ['Picture reader', ['projector']], ['Draft model', ['draftModel']], ['Thinking budget', ['thinkingBudget']], ['Unload when idle', ['idleUnload']]];
const fmtNum = v => (typeof v === 'number' ? v.toLocaleString('en-US') : String(v));
// The section for one engine: { el, flags } (the flags shown as rows), or null when nothing about how a model loads is
// known for it, so the sheet looks as it always did. control(o, f): the sheet's own control for an option.
function howItLoads(engine, how, setupSettings, find, control, featured) {
  if (!engine || !how || !how.known) return null;
  const R = how.roles || {}; const flags = new Set(); const keys = new Set(); const name = engine.name;
  const said = key => { const it = setupSettings && setupSettings.items && setupSettings.items.find(x => x.key === key); return it ? fmtSetup(it) : null; };
  const textRow = (label, text, { off = false, hint = null, flag = null, extra = null } = {}) => {
    const row = h('div', { class: `opt${off ? ' off' : ''}` }, h('div', { class: 'name' }, label, flag ? h('span', { class: 'flag' }, flag) : null), h('div', { class: 'ctl' }, h('span', { class: 'said' }, text), extra), hint ? helpText(hint) : null);
    if (flag && window.SBGlossary) window.SBGlossary.flag(row.querySelector('.name'), flag);
    return row;
  };
  // a service (spec section 28.1): its own settings for all its models, shown with the value it reports where it shows
  // one, and the one line on how the person changes it themselves; RoundHouse never sets them
  const svc = how.service || null; const attached = svc && svc.attached;
  const wideRow = (label, setting, value, why) => textRow(label, `Set in ${name} itself, for ${svc && svc.perModel ? 'this model' : 'all its models'}`, { flag: setting,
    extra: h('span', { class: 'chip wide-now' }, value == null ? `Not shown by ${name}` : `Now ${fmtNum(value)}`),
    hint: [why, svc && svc.how ? svc.how.split('{name}').join(setting) : null].filter(Boolean).join(' ') || null });
  const reportedRow = (label, id) => { const v = attached.reported && attached.reported[id];
    return textRow(label, v != null ? `${fmtNum(v)}${id === 'context' ? ' tokens' : ''}, as ${name} reports` : 'Chosen where it was loaded', { hint: `The app that loaded it chose this. RoundHouse did not set it and sends nothing.` }); };
  const rows = HOW_ROWS.map(([label, ids]) => {
    const es = ids.map(id => [id, R[id]]).filter(([, e]) => e);
    const opts = es.filter(([, e]) => e.state === 'option').flatMap(([id, e]) => e.flags.map(fl => [id, e, find(fl) || (e.options || []).find(o => o.flag === fl)])).filter(([, , o]) => o);
    if (opts.length && attached) { opts.forEach(([, , o]) => flags.add(o.flag)); return reportedRow(label, opts[0][0]); }
    if (opts.length) return opts.map(([id, e, o]) => {
      flags.add(o.flag);
      const f = (featured || []).find(x => x.flag === o.flag || (o.aliases || []).includes(x.flag)) || {};
      const own = f.label || prettyFlag(o.flag);
      const fromFile = e.setting && said(e.setting.key); if (fromFile) keys.add(e.setting.key);
      const row = control(o, { ...f, label: opts.length > 1 || ids.length > 1 ? `${label}: ${own}` : label, ...(fromFile ? { usual: { text: String(fromFile).slice(0, 60), from: 'file' } } : {}), hint: f.hint || o.desc || '' }, id);
      return row;
    });
    const set = es.find(([, e]) => e.state === 'setting');
    if (set) { const v = said(set[1].key); keys.add(set[1].key); return textRow(label, v ? `Set in ${name}'s settings: ${v}` : `Set in ${name}'s settings for this model`, { hint: v ? null : `${name}'s own setup chose it; RoundHouse could not read the value.` }); }
    const wide = es.find(([, e]) => e.state === 'service');
    if (wide && attached && attached.reported && attached.reported[wide[0]] != null) return reportedRow(label, wide[0]);
    if (wide) return wideRow(label, wide[1].where, svc && svc.current ? svc.current[wide[0]] : null, wide[1].why);
    const unsure = es.find(([, e]) => e.state === 'unsure');
    if (unsure) return textRow(label, `Not sure which of ${name}'s settings`, { off: true, hint: `${unsure[1].flags.join(', ')} could each be it. They are under All options.` });
    const why = es.map(([, e]) => e.why).find(Boolean);
    return textRow(label, engine.incomplete || !engine.found && !engine.attach ? `Not known until ${name} is ${engine.incomplete ? 'complete' : 'installed'}` : `Not offered by ${name}`, { off: true, hint: why });
  });
  // the service's other settings for all its models, after the shared rows
  for (const s of (svc && svc.settings) || []) rows.push(wideRow(s.label, s.name, null, s.hint || null));
  if (attached && attached.reported && attached.reported.memory) rows.push(textRow('Where it sits', memoryText(attached.reported.memory), { hint: `As ${name} reports.` }));
  const notes = attached ? [] : (how.notApplied || []).map(x => x.text);
  const from = !attached && (how.fromLoads || []).length ? `From this model's load settings: ${HOW_ROWS.filter(([, ids]) => ids.some(id => how.fromLoads.includes(id))).map(([l]) => l).join(', ')}. They follow the model to every engine that has them.` : null;
  return { flags, keys, attached: !!attached, el: [
    // (attached.note: another sheet's own words for it, such as Change settings')
    attached ? h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, `Already loaded in ${name} by another app`), attached.note || `RoundHouse will use it as it is and send nothing from this sheet. Its settings were chosen in that app; RoundHouse did not set them.`)) : null,
    notes.length ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, `Not sent to ${name}`), notes.join(' '))) : null,
    h('div', { class: 'card opts how-loads' }, rows.flat()), from ? h('small', { class: 'how-from' }, from) : null] };
}
// The shared roles whose row showed a value when the sheet opened and that the user emptied or changed to one that
// does not carry: only these take the model's load setting out (spec section 28). A changed value that carries is
// simply saved, so listing it too does no harm.
function clearedRoles(how, initial, values) {
  if (!how || !how.roles) return [];
  const has = v => v !== undefined && v !== null && v !== '' && v !== false;
  return (how.shared || []).filter(id => { const e = how.roles[id]; if (!e || e.state !== 'option') return false;
    const names = (e.options || []).flatMap(o => [o.flag, ...(o.aliases || [])]);
    const was = names.find(n => has((initial || {})[n])); if (!was) return false;
    return String((values || {})[was] ?? '') !== String(initial[was]) || !names.some(n => has((values || {})[n])); });
}
// The Running card: what the engine says it uses, beside what was asked (amber when they differ). llama.cpp reports
// the context of one request slot: that many slots times it is what was asked, so it is a match.
// How much of a model a service holds in graphics memory (spec section 28.1): the one fact that most often explains a
// slow model.
function memoryText(mem) {
  const share = mem.total > 0 ? mem.gpu / mem.total : 0; const pct = Math.round(share * 100);
  return share >= 0.995 ? 'All in graphics memory' : mem.gpu <= 0 ? 'All in main memory, none in graphics memory'
    : `${Math.min(99, Math.max(1, pct))}% in graphics memory, the rest in main memory`;
}
function readbackLine(i) {
  const lines = [contextLine(i)];
  const mem = i.reported && i.reported.memory;
  if (mem) lines.push(h('small', { class: `readback${mem.gpu < mem.total * 0.995 ? ' warn' : ''}`, title: mem.gpu < mem.total * 0.995 ? 'The part in main memory runs on the processor, which is much slower. A shorter context or a smaller model can fit all of it on the graphics card.' : '' }, `${memoryText(mem)} (as ${i.engineName} reports)`));
  if (i.attached && i.reported) lines.push(h('small', { class: 'readback' }, 'Another app loaded it with these settings. RoundHouse did not set them.'));
  return lines.some(Boolean) ? lines : null;
}
function contextLine(i) {
  const r = i.reported, a = i.asked || {}; if (!r || r.context == null) return null;
  const slots = r.parallel > 1 && a.context != null && r.context * r.parallel === a.context ? r.parallel : 0;
  if (a.context != null && a.context !== r.context && !slots) {
    const per = r.parallel > 1 && r.context < a.context ? ` for each of its ${r.parallel} request slots` : '';
    return h('small', { class: 'readback warn' }, `You asked for ${fmtNum(a.context)} tokens; ${i.engineName} reports ${fmtNum(r.context)}${per}.`);
  }
  if (slots) return h('small', { class: 'readback' }, `Context ${fmtNum(a.context)} tokens, ${fmtNum(r.context)} for each of ${slots} request slots (as ${i.engineName} reports)`);
  return h('small', { class: 'readback' }, `Context ${fmtNum(r.context)} tokens (as ${i.engineName} reports)`);
}

// ---------- How it answers (spec section 27) ----------
// The answer settings for a model, or for every model: filled into each request at RoundHouse's own address where the
// app sent none of its own, so they work with every engine.
S.answers = null;
const loadAnswers = async () => { S.answers = await api('answers'); return S.answers; };
const ANSWER_ROWS = [['temperature', 'Temperature'], ['top_p', 'Top-p'], ['top_k', 'Top-k'], ['min_p', 'Min-p'], ['repeat_penalty', 'Repeat penalty'],
  ['max_tokens', 'Longest reply'], ['seed', 'Seed'], ['stop', 'Stop words'], ['system', 'System prompt'], ['reasoning_effort', 'Thinking']];
const ANSWER_NAMES = { temperature: 'temperature', top_p: 'top-p', top_k: 'top-k', min_p: 'min-p', repeat_penalty: 'repeat penalty', presence_penalty: 'presence penalty',
  frequency_penalty: 'frequency penalty', max_tokens: 'longest reply', seed: 'seed', stop: 'stop words', system: 'system prompt', reasoning_effort: 'thinking' };
// what each one does: the knowledge dictionary's own words for it (lib/glossary/terms/settings.json, under the same key);
// they come with the answer settings (GET /api/answers "hints"), so they show even when the dictionary itself could not load
const answerHint = k => (S.answers && S.answers.hints && S.answers.hints[k]) || null;
const fmtAnswer = (k, v) => (k === 'max_tokens' ? Number(v).toLocaleString('en-US') : k === 'stop' ? v.join(', ') : k === 'system' ? 'on' : String(v));
// Effective settings for a model: its own over the ones for every model.
function answersFor(modelId) {
  const a = S.answers || { all: {}, models: {} }; const own = (modelId && a.models[modelId]) || {};
  const out = {}; for (const [k] of ANSWER_ROWS) { const v = own[k] ?? a.all[k]; if (v != null) out[k] = v; } return out;
}
function answersLine(set, scope) {
  const parts = ANSWER_ROWS.filter(([k]) => set[k] != null).map(([k, label]) => (k === 'system' ? 'System prompt on' : `${label} ${fmtAnswer(k, set[k])}`));
  return `${parts.length ? parts.join(', ') : 'Nothing set: each app decides, else the engine\'s own'}. ${scope.charAt(0).toUpperCase()}${scope.slice(1)}.`;
}
// Whether the engine chosen takes a setting: from its plug-in's "answers" block.
function answerMark(engine, k, value) {
  if (!engine) return null;
  const a = engine.answers;
  if (!a) return h('span', { class: 'chip', title: `${engine.name}'s plug-in does not say how it takes answer settings. RoundHouse sends the standard field.` }, `not checked with ${engine.name} yet`);
  if ((a.ignores || []).includes(k)) return h('span', { class: 'chip warn', title: `${engine.name}'s plug-in says the engine ignores it${a.checked ? ` (checked with version ${a.checked})` : ''}, so RoundHouse does not send it.` }, `ignored by ${engine.name}`);
  const levels = k === 'reasoning_effort' && a.thinking && a.thinking.effort && a.thinking.effort.values;
  if (levels && value != null && !levels.includes(String(value))) return h('span', { class: 'chip warn', title: `${engine.name} knows: ${levels.join(', ')}` }, `${engine.name} does not know this level`);
  return h('span', { class: 'chip fit', title: a.checked ? `Checked with ${engine.name} ${a.checked}` : '' }, `works with ${engine.name}`);
}
// The section: one summary line that opens to a row per setting. model: the model whose settings these are (null: every
// model). engine: the engine chosen in the start sheet, for its marks. only: the rows to show.
function answersSection({ model = null, engine = null, only = null, open = false, label = true, engineOwn = null } = {}) {
  const box = h('div', { class: 'answers' });
  const paint = () => {
    if (!S.answers) { put(box, label ? sheetHead('How it answers') : null, h('p', { class: 'sheet-none' }, 'Reading…')); return; }
    const a = S.answers; const own = model ? { ...(a.models[model.id] || {}) } : { ...a.all }; const above = model ? a.all : {};
    const rows = ANSWER_ROWS.filter(([k]) => !only || only.includes(k));
    const scope = model ? 'for this model, on every engine, for every app' : 'for every model, on every engine, for every app';
    const eff = model ? answersFor(model.id) : Object.fromEntries(Object.entries(own).filter(([k]) => rows.some(([r]) => r === k)));
    const vals = {}; for (const [k] of rows) vals[k] = own[k] == null ? '' : k === 'stop' ? own[k].join('\n') : String(own[k]);
    const body = h('div', { class: 'card opts', hidden: !open });
    const head = h('button', { class: `group-head${open ? ' open' : ''}`, 'aria-expanded': String(open), onclick: () => { body.hidden = !body.hidden; head.classList.toggle('open', !body.hidden); head.setAttribute('aria-expanded', String(!body.hidden)); } },
      icon(I.chev), h('span', { class: 'answers-now' }, answersLine(eff, scope)));
    const theirs = k => (engineOwn && engineOwn[k] != null ? ` ${fmtAnswer(k, engineOwn[k])}` : '');   // the engine's own setting file says (spec section 23)
    const empty = k => (above[k] != null ? `For every model: ${fmtAnswer(k, above[k])}` : `Empty: the app decides, else ${engine ? engine.name : 'the engine'}'s own${theirs(k)}`);
    for (const [k, label] of rows) {
      const set = v => { vals[k] = v; };
      let ctl;
      if (k === 'system' || k === 'stop') ctl = h('textarea', { class: 'field', rows: k === 'system' ? 3 : 2, placeholder: empty(k), 'aria-label': label, spellcheck: k === 'system', oninput: e => set(e.target.value) }, vals[k]);
      else {
        const input = h('input', { class: 'field', value: vals[k], placeholder: empty(k), 'data-usual': engine && above[k] == null && !(engineOwn && engineOwn[k] != null) ? k : null, 'aria-label': label, inputMode: k === 'reasoning_effort' ? 'text' : 'decimal', spellcheck: false, oninput: e => set(e.target.value.trim()) });
        const levels = engine && engine.answers && engine.answers.thinking && engine.answers.thinking.effort && engine.answers.thinking.effort.values;
        const sugg = k === 'reasoning_effort' ? (levels || ['none', 'low', 'medium', 'high']).map(v => [v, v === 'none' ? 'no thinking' : '']) : (a.typical && a.typical[k]) || [];
        ctl = sugg.length ? combo(input, () => (window.SBSettings && k !== 'reasoning_effort' ? window.SBSettings.withCurrent(sugg, input.value) : sugg), v => { input.value = v; set(v); }, { label }) : input;
      }
      body.append(h('div', { class: 'opt' }, h('div', { class: 'name' }, explained(h('span', {}, label), k), answerMark(engine, k, own[k] ?? above[k])), h('div', { class: 'ctl' }, ctl), helpText(answerHint(k))));
    }
    const save = async settings => {
      S.answers = await api(model ? `answers/models/${encodeURIComponent(model.id)}` : 'answers/all', 'POST', { settings });
      toast(model ? `Saved for ${model.name}` : 'Saved for every model'); paint();
      const b = box.querySelector('.card.opts'); if (b) { b.hidden = false; const hd = box.querySelector('.group-head'); hd.classList.add('open'); hd.setAttribute('aria-expanded', 'true'); }
    };
    body.append(h('div', { class: 'opts-save' },
      h('small', {}, 'An app\'s own value always wins. Requests that turn these off, and embeddings, speech and pictures, are left as they are.'),
      h('button', { class: 'btn quiet', onclick: attempt(() => save(Object.fromEntries(rows.map(([k]) => [k, ''])))) }, 'Clear'),
      h('button', { class: 'btn', onclick: attempt(() => save(Object.fromEntries(rows.map(([k]) => [k, k === 'stop' ? vals[k].split('\n') : vals[k]])))) }, 'Save')));
    if (engine) fillUsual(body, engine, model && model.id, null, t => `Empty: the app decides, else ${t}`);
    put(box, label ? sheetHead('How it answers') : null, head, body);
  };
  paint();
  if (!S.answers) loadAnswers().then(paint, e => put(box, h('div', { class: 'notice warn' }, e.message)));
  return box;
}
// What an engine's own settings file for this model holds (spec section 23): shown, not changed here.
const fmtSetup = it => (Array.isArray(it.value) ? it.value.join(', ') : typeof it.value === 'number' ? `${it.value.toLocaleString('en-US')}${it.unit ? ` ${it.unit}` : ''}` : String(it.value));
// skip: the keys already shown as rows of How it loads, so they are not shown twice.
function setupSettingsBlock(engine, s, skip = null) {
  const items = s && Array.isArray(s.items) ? s.items.filter(it => !(skip && skip.has(it.key))) : [];
  if (!items.length) return null;
  return h('div', { class: 'setup-settings', 'data-engine': engine.id }, sheetHead(`Set in ${engine.name}'s settings for this model`),
    h('div', { class: 'card opts' }, items.map(it => h('div', { class: 'opt', 'data-key': it.key }, h('div', { class: 'name' }, it.label), h('div', { class: 'ctl' }, h('span', { class: 'mono' }, fmtSetup(it))), it.hint ? helpText(it.hint) : null)),
      h('div', { class: 'opts-save' }, h('small', {}, `From ${s.name}. These were chosen in ${engine.name}'s own setup and cannot be changed from RoundHouse yet.`))));
}
// Models page → a model → Settings: how it loads (with an engine chosen there), its answer settings, and what each
// engine set up for it holds.
const SHARED_ROLES = ['context', 'threads', 'kvType', 'thinkingBudget', 'idleUnload'];   // when the hub does not say (r.loads.shared)
// Every start setting for this model on an engine chosen here, saved without starting it (spec section 26).
function loadsSettings(model, preferred) {
  const box = h('div', {}); const all = window.SBSettings.enginesOf(model, enginesFor(model));
  if (!all.engines.length) { put(box, sheetHead('How it starts'), h('div', { class: 'notice settings-why' }, all.why)); return box; }
  const engs = all.engines;
  const pickEl = h('select', { class: 'field', 'aria-label': 'Engine', onchange: e => paint(engs.find(x => x.id === e.target.value)) }, engs.map(e => h('option', { value: e.id }, e.found ? e.name : `${e.name} (${e.incomplete ? 'not complete' : 'not installed'})`)));
  const rowsEl = h('div', {});
  async function paint(e) {
    put(rowsEl, h('p', { class: 'sheet-none', role: 'status' }, `Reading ${e.name}'s settings…`));
    let r, su;
    try { [r, su] = await Promise.all([api(`engines/${e.id}/options?model=${encodeURIComponent(model.id)}`), e.setupSettings ? api(`engines/${e.id}/setup-settings?model=${encodeURIComponent(model.id)}`).catch(() => ({ settings: null })) : { settings: null }]); }
    catch (err) { put(rowsEl, h('div', { class: 'notice warn' }, err.message)); return; }
    if (pickEl.value !== e.id) return;
    const engineOwn = (r.layers && r.layers.engine) || { values: {}, extra: '' };
    const v = { values: { ...((r.start && r.start.values) || {}) }, extra: (r.start && r.start.extra) || '' }; const initial = { ...v.values }; const drop = new Set();
    const find = flag => r.options.find(o => o.flag === flag || o.aliases.includes(flag));
    const saveBtn = h('button', { class: 'btn primary', disabled: true, onclick: attempt(async () => {
      await api(`loads/${encodeURIComponent(model.id)}`, 'POST', { engine: e.id, own: true, values: v.values, extra: v.extra, cleared: clearedRoles(r.loads, initial, v.values), ...sp.body(), ...(drop.size ? { drop: [...drop] } : {}) });
      toast(`Saved for ${model.name} on ${e.name}`); paint(e); }) }, 'Save');
    const sp = window.SBStartPresets.state(r); const touched = () => { saveBtn.disabled = false; panel.touched(); };
    const c = { values: () => v.values, engine: e, model, changed: touched, layers: { ...(r.layers || {}), from: r.loads && r.loads.loadsFrom }, scope: 'model', everywhere: sharedFlags(r.loads) };
    const panel = settingsPanel({ engine: e, r, values: () => v.values, row: (o, f) => optionControl(o, f, c), how: row => howItLoads(e, r.loads, su.settings, find, row, r.featured), drop, onDrop: touched, reread: () => paint(e),
      preset: { sp, model, layers: c.layers, values: () => v.values, extra: () => v.extra, apply: (x, t) => { v.values = x; v.extra = t; if (extra) extra.value = t; touched(); } } });
    if (panel.keys()) { shownRows = { engine: e.id, keys: panel.keys() }; hideShownItems(); }
    const extra = e.kind === 'service' ? null : h('input', { class: 'field mono wide-field', value: v.extra, placeholder: 'Anything else to pass, exactly as you would type it', 'aria-label': 'Extra arguments', spellcheck: false, oninput: ev => { v.extra = ev.target.value; touched(); } });
    put(rowsEl, panel.el, extra ? [sheetHead('Extra arguments'), extra] : null,
      r.options.length || extra ? h('div', { class: 'save-bar' },
        h('small', {}, `Used every time ${model.name} starts on ${e.name}. Context length, KV cache, CPU threads, thinking budget and unload when idle go with the model to every engine that counts them the same way.`),
        h('button', { class: 'btn quiet', title: `Take out what was set for this model, so it follows ${e.name}'s startup settings`, onclick: () => { v.values = sp.reset(engineOwn.values); v.extra = engineOwn.extra || ''; if (extra) extra.value = v.extra; panel.paint(); touched(); } }, 'Reset'), saveBtn) : null);
  }
  put(box, sheetHead('How it starts', engs.length > 1 ? pickEl : h('span', { class: 'flag' }, `On ${engs[0].name}`)), rowsEl);
  const mine = pickEngine(model); const first = engs.find(e => e.id === preferred) || (mine && engs.find(e => e.id === mine.engine.id)) || all.first;
  pickEl.value = first.id; paint(first);
  return box;
}
// Start settings: every start setting of one engine, used for every model started with it (spec section 26).
async function openStartup(e) {
  const body = h('div', { class: 'startup' }, h('p', { class: 'sheet-none', role: 'status' }, `Reading ${e.name}'s settings…`));
  const v = { values: {}, extra: '' }; let showSecret = false, sp = null;
  const status = h('div', { class: 'grow', role: 'status' });
  const saveBtn = h('button', { class: 'btn primary big', disabled: true, onclick: attempt(async () => { await api(`engines/${e.id}/defaults`, 'POST', { values: v.values, extra: v.extra, ...(sp ? sp.body() : {}) }); toast(`Saved. Every model started with ${e.name} uses these.`); closeSheet(); }) }, 'Save');
  const resetBtn = h('button', { class: 'btn', disabled: true, title: `Back to ${e.name}'s own defaults`, onclick: attempt(async () => {
    if (!await ask({ title: `Reset ${e.name}'s startup settings?`, text: `Every setting here goes back to ${e.name}'s own default. What you set for one model stays with that model.`, action: 'Reset' })) return;
    await api(`engines/${e.id}/defaults`, 'POST', {}); toast(`${e.name} starts with its own defaults again`); closeSheet(); }) }, 'Reset');
  sheet({ title: 'Start settings', sub: `${e.name}, for every model started with it`, cls: 'form', body, foot: [status, resetBtn, h('button', { class: 'btn', onclick: closeSheet }, 'Cancel'), saveBtn] });
  let r; try { r = await api(`engines/${e.id}/options`); } catch (err) { put(body, h('div', { class: 'notice warn' }, err.message)); return; }
  if (!body.isConnected) return;
  const saved = (r.layers && r.layers.engine) || { values: {}, extra: '' }; sp = window.SBStartPresets.state(r); v.values = { ...sp.shown, ...saved.values }; v.extra = saved.extra || '';
  resetBtn.disabled = !Object.keys(v.values).length && !v.extra && !sp.id;
  const cmdEl = h('div', { class: 'cmd' }); let timer;
  const showCmd = () => { clearTimeout(timer); timer = setTimeout(async () => {
    try { const x = await api(`engines/${e.id}/defaults`, 'POST', { dry: true, values: v.values, extra: v.extra, reveal: showSecret }); if (!body.isConnected) return;
      put(cmdEl, varLines(x.vars), x.command && x.command.length ? [h('b', {}, String(x.command[0]).split(/[\\/]/).pop()), ' ', x.command.slice(1).map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ')] : 'Nothing to show.',
        x.secret ? [' ', h('button', { class: 'linkish', type: 'button', onclick: () => { showSecret = !showSecret; showCmd(); } }, showSecret ? 'Hide' : 'Show')] : null); } catch { /* the next change asks again */ }
  }, 200); };
  const paintStatus = () => { const n = Object.keys(v.values).length; status.textContent = n ? `${n} changed` : ''; };
  const changed = () => { saveBtn.disabled = false; paintStatus(); panel.touched(); showCmd(); };
  const find = flag => r.options.find(o => o.flag === flag || o.aliases.includes(flag));
  const c = { values: () => v.values, engine: e, model: null, changed, layers: r.layers || (r.layers = {}), scope: 'engine' };
  const drop = new Set();
  const panel = settingsPanel({ engine: e, r, values: () => v.values, row: (o, f) => optionControl(o, f, c), drop, onDrop: k => { delete v.values[k]; changed(); }, reread: () => { closeSheet(); openStartup(engineById(e.id) || e); },
    how: row => (r.loads && r.loads.known ? howItLoads(e, { ...r.loads, fromLoads: [], notApplied: [] }, null, find, row, r.featured) : null),
    preset: { sp, model: null, layers: c.layers, values: () => v.values, extra: () => v.extra, apply: (x, t) => { v.values = x; v.extra = t; changed(); } } });
  put(body, h('p', { class: 'startup-lede' }, `What you set here is used every time a model starts with ${e.name}, also when an app asks for it by name. A model's own settings come first.`),
    panel.el,
    e.kind === 'service' ? null : [sheetHead('Extra arguments'), h('input', { class: 'field mono wide-field', value: v.extra, placeholder: 'Anything else to pass, exactly as you would type it', 'aria-label': 'Extra arguments', spellcheck: false, oninput: ev => { v.extra = ev.target.value; changed(); } })],
    r.options.length || e.kind !== 'service' ? [sheetHead('The command this gives'), cmdEl] : null);
  paintStatus(); showCmd();
}
// The model's Settings view: an engine's settings-file items that How it loads shows as rows for the engine chosen
// there are not listed a second time in that engine's block below (they come back when another engine is chosen).
let shownRows = { engine: null, keys: new Set() };
function hideShownItems() {
  for (const b of document.querySelectorAll('.setup-settings[data-engine]')) {
    const mine = b.getAttribute('data-engine') === shownRows.engine; let left = 0;
    for (const it of b.querySelectorAll('[data-key]')) { it.hidden = mine && shownRows.keys.has(it.getAttribute('data-key')); if (!it.hidden) left++; }
    b.hidden = left === 0;
  }
}
// preferred: the engine to show first; answers: open on How it answers.
function openAnswers(model, preferred, { answers = false } = {}) {
  const setupBox = h('div', {}); shownRows = { engine: null, keys: new Set() };
  sheet({ title: model.name, sub: 'Settings', cls: 'form', body: h('div', {}, answersSection({ model, open: answers }), loadsSettings(model, preferred), setupBox) });
  const set = enginesFor(model).filter(e => e.found && e.setupSettings);
  Promise.all(set.map(e => api(`engines/${e.id}/setup-settings?model=${encodeURIComponent(model.id)}`).then(r => setupSettingsBlock(e, r.settings), () => null)))
    .then(blocks => { put(setupBox, ...blocks.filter(Boolean)); hideShownItems(); });
}
// "Start settings": the start sheet opens first, with every setting, beside each one-click Start and Run.
function settingsStartBtn(model, engine, { text = false, from = null } = {}) {
  const label = `Start ${model.name} with settings`;
  return h('button', { class: 'btn quiet with-settings', type: 'button', title: 'Start settings', 'aria-label': label, 'aria-haspopup': 'dialog',
    onclick: ev => { ev.stopPropagation(); openRun(model, engine || null, from ? { from } : {}); } }, icon(I.sliders), h('span', { class: text ? '' : 'word' }, text ? 'Start settings' : 'Start settings'));
}
// What the last request to a running model took from its answer settings, for its Running card.
function lastAnswersLine(i) {
  const d = i.lastDefaults; if (!d) return null;
  const text = d.off ? 'Last request: the app turned the answer settings off.' : d.applied && d.applied.length ? `Last request used: ${d.applied.map(k => ANSWER_NAMES[k] || k).join(', ')}` : null;
  return text ? h('small', { class: 'readback', title: 'From How it answers, for the fields the app did not send itself' }, text) : null;
}
// An engine flag that does what an answer setting does: its row says so.
// Settings an engine takes as variables, not as words of its command ("place": "env", spec section 36), above the command.
const varLines = vars => (vars && Object.keys(vars).length ? [Object.entries(vars).map(([k, v]) => h('div', { class: 'cmd-var' }, h('b', {}, k), `=${v}`)), h('small', { class: 'cmd-note' }, 'These are passed as environment variables, beside the command:')] : null);
const ANSWER_FLAG = /^--?(temp|temperature|top[-_]?p|top[-_]?k|min[-_]?p|repeat[-_]penalty|repetition[-_]penalty|presence[-_]penalty|frequency[-_]penalty|seed|n[-_]predict|predict|max[-_]tokens|reasoning[-_]effort)$/;
// What an engine's opened line says about its start settings (spec section 26): one of Not installed, Reading its settings…,
// Could not read its settings: <why>, No start settings: <reason>, or N settings.
function settingsLine(e) {
  const s = e.settings || { state: 'reading', count: 0 }; const svc = e.kind === 'service';
  const n = c => `${c} ${svc ? 'load ' : ''}setting${c === 1 ? '' : 's'}`;
  if (s.state === 'incomplete') return s.count ? `${n(s.count)}, used once it is complete` : 'Shown once it is complete';
  if (s.state === 'absent' || s.state === 'broken') return 'Not installed';
  if (s.state === 'reading') return 'Reading its settings…';
  if (s.state === 'none') return `No start settings: ${s.why}`;
  if (s.state === 'ok') return n(s.count);
  return h('span', {}, h('span', { class: 'bad-text' }, `Could not read its settings: ${s.why}`),
    s.count ? h('small', {}, s.from === 'earlier' ? `Showing the ${n(s.count)} read on ${new Date(s.readAt).toLocaleDateString()}.` : `Showing the ${n(s.count)} the plug-in lists.`) : null);
}
// Read settings again: the engine's help is run now, and the toast says what came of it.
async function readSettings(e) {
  const r = await api(`engines/${e.id}/options`, 'POST');
  if (r.helpError) toast(`Could not read ${e.name}'s settings: ${r.helpError.why}`, true);
  else toast(`${r.options.filter(o => !o.unconfirmed).length} settings read from ${e.name}`);
  return r;
}
// How an engine stands, as a dot and a word: first what a feature has to say (an update, a run that failed), then this.
function engineState(e) {
  const svc = e.kind === 'service' ? e.service || {} : null, on = live().some(i => i.engine === e.id);
  const [dot, word, title] = e.broken ? ['failed', 'Plug-in problem', e.broken] : e.incomplete ? ['failed', 'Not complete', e.problem] : e.checking ? ['checking', 'Checking…', 'Checking that it is set up']
    : !e.found ? ['', 'Not found', 'Its program is not on this computer'] : on ? ['ready', 'Running a model', '']
    : e.warning || (e.fit && e.fit.warn) ? ['starting still', 'Worth a look', e.warning || e.fit.warn]
    : svc && e.attach && !svc.up ? ['', e.id === 'comfyui' ? 'Not running' : 'Not open', e.id === 'comfyui' ? 'Press Start, or open it yourself' : `Open ${e.name}; RoundHouse does not start it`] : e.unverified ? ['', 'Not tried yet', unrunText(e)]
    : svc && !svc.up ? ['', 'Starts when needed', 'Installed, not running'] : ['ready', 'Ready', e.version ? `Version ${e.version}` : svc ? 'Running' : 'Installed'];
  let next = () => stateEl(dot, word, title); for (const f of HOOKS.engineState) { const before = next; next = () => { try { return f(e, before) || before(); } catch (err) { console.error('A feature failed in engineState:', err); return before(); } }; }
  return next();
}
// the states said again where they are shown: a feature calls it when what it says has changed (no row is drawn anew)
function paintStates() { for (const c of document.querySelectorAll('.engine-card .c-state')) { const e = engineById(c.closest('.engine-card').dataset.engine); if (!e) continue; const el = engineState(e); if (!c.firstChild || c.firstChild.textContent !== el.textContent) put(c, el); } }
const stateEl = (dot, word, title) => h('span', { class: 'state', title: title || '' }, h('span', { class: `dot ${dot}`, 'aria-hidden': 'true' }), h('span', { class: 'w' }, word));
// what to press on its line. A feature may have something better (start its default model, update it), and each of those is
// shown: an engine with a default model has an update as well.
function engineMains(e) {
  if (e.incomplete && e.repair) return [h('button', { class: 'btn', title: 'Says first what it will download', onclick: ev => repairEngine(e, ev.currentTarget) }, 'Repair…')];
  // a way to start comes first and is always there when something can be started; what a feature adds (an update) stands beside it
  const own = hook('engineMain', e).flat().filter(Boolean), starts = own.some(b => b.matches('.starts'));
  const start = starts || e.broken || !e.found ? null : canStartService(e) ? startServiceBtn(e) : modelsOf(e) ? startOnBtn(e) : null;
  const all = [start, ...own].filter(Boolean); if (start || starts || !e.browse) return all;
  return [browseBtn(e), ...all];
}
// A service that is installed but not running. Most tell which models they hold only while they run, so there has to be a way
// to start one before any of its models can be chosen.
const canStartService = e => !!(e.found && !e.broken && !e.attach && e.service && e.service.starts && !e.service.up);
const startServiceBtn = e => h('button', { class: 'btn svc-start', title: `Its models appear here once it runs. It keeps running, also without RoundHouse, until it is ended or the computer restarts.`, onclick: attempt(async ev => {
  const b = ev.currentTarget; b.disabled = true; b.textContent = 'Starting…';
  try { await api(`engines/${e.id}/start`, 'POST'); S.lib = await api('library'); await reloadEngines(); const now = engineById(e.id), n = now ? modelsOf(now) : 0; toast(n ? `${e.name} is running, with ${n} model${n === 1 ? '' : 's'}` : `${e.name} is running. It has no models yet: get one in ${e.name} itself${now && now.service && now.service.url ? `, at ${now.service.url}` : ''}.`); }
  finally { b.disabled = false; b.textContent = 'Start'; }
}) }, 'Start');
const browseBtn = e => h('button', { class: 'btn browse', title: 'Find models this engine runs, and download them', onclick: () => browseModels(e) }, 'Browse models');
// Start, on an engine's line: one model of the library it runs, chosen in a list; with only one there is nothing to choose
const startOnBtn = e => h('button', { class: 'btn starts', title: `Choose a model and start it on ${e.name}`, 'aria-haspopup': 'dialog', onclick: () => startOn(e) }, 'Start');
function startOn(e) {
  const list = modelListOf(e), at = m => { const x = window.SBPerf && window.SBPerf.sum(m.id); return (x && x.lastAt) || 0; };
  if (list.length === 1) return openRun(list[0], e.id);
  const rank = { fits: 0, cpu: 1, part: 2, no: 3 }, order = list.map(m => ({ m, fit: fitOf(m) })).sort((a, b) => at(b.m) - at(a.m) || (rank[a.fit && a.fit.state] ?? 3) - (rank[b.fit && b.fit.state] ?? 3) || a.m.name.localeCompare(b.m.name));
  const listEl = h('div', { class: 'card start-on', role: 'list', 'aria-label': `Models ${e.name} runs` });
  const paint = q => { const rows = order.filter(({ m }) => !q || `${m.name} ${m.quant || ''} ${m.repo || ''}`.toLowerCase().includes(q));
    put(listEl, rows.length ? rows.map(({ m, fit }) => { const on = live().some(i => i.model === m.id && i.engine === e.id);
      return h('div', { class: 'start-on-row', role: 'listitem' }, h('span', { class: 'grow' }, h('b', {}, m.name), h('small', {}, [m.quant, m.size ? gb(m.size) : null, fit && fit.label ? fit.label : null].filter(Boolean).join(', '))),
        h('button', { class: 'btn go', disabled: on, 'aria-label': `Start ${m.name}`, onclick: () => openRun(m, e.id) }, on ? 'Running' : 'Start')); }) : h('div', { class: 'empty' }, 'Nothing matches.')); };
  paint('');
  sheet({ title: `Start a model on ${e.name}`, sub: 'The settings are shown before it starts.', body: [list.length > 8 ? h('label', { class: 'search start-on-q' }, icon(I.search), h('input', { class: 'field', type: 'search', placeholder: `Search ${list.length} models`, 'aria-label': 'Search models', oninput: ev => paint(ev.target.value.trim().toLowerCase()) })) : null, listEl],
    foot: e.browse ? [h('div', { class: 'grow' }), h('button', { class: 'btn', onclick: () => { closeSheet(); browseModels(e); } }, 'Browse models')] : null });
}
const modelsOf = e => modelListOf(e).length;
const modelListOf = e => { const pictures = (e.tasks || []).includes('text-to-image'); return S.lib.models.filter(m => (m.runs ? m.runs.includes(e.id) : e.formats.includes(m.format)) && (pictures || m.category !== 'media') && m.category !== 'projector'); };
// An installed engine: one line, and when it is open its facts, its default model, every other action and its last runs.
function engineCard(e) {
  const count = modelsOf(e), mains = engineMains(e), main = mains[0], go = mains.find(b => !b.disabled) || main;
  if (go) go.classList.add('go');
  const card = engineLineEl(e, { cls: 'engine-card', again: () => engineCard(engineById(e.id) || e),
    cells: [forCell(e), inCell(placeOf(e)), h('div', { class: 'c-state', role: 'cell' }, engineState(e)),
      h('div', { class: 'c-num', role: 'cell', title: `${count} model${count === 1 ? '' : 's'} in your library can run on it` }, String(count)),
      h('div', { class: 'c-acts', role: 'cell' }, startupBtn(e, `Every start setting of ${e.name}, for all the models you start with it`), mains)],
    note: e.incomplete || e.broken ? [e.broken ? h('p', { class: 'bad' }, e.broken) : completeLine(e)] : null,
    more: () => engineMore(e, main) });
  hook('engineCardEl', e, card);                       // a feature may add to the opened line (its last runs)
  return card;
}
// the person's own ComfyUI was found here, so nothing has to be said about installing one (lib/comfy/installed.js)
const comfyHere = () => { const f = S.status.features && S.status.features.comfyui; return !!(f && f.own && f.own.can); };
function engineMore(e, main) {
  const svc = e.kind === 'service' ? e.service || {} : null, count = modelsOf(e);
  const extra = hook('engineCard', e).flat(Infinity).filter(Boolean); const isAct = x => /^(button|a)$/i.test(x.tagName);
  return [
    e.incomplete ? null : completeLine(e),
    e.fit && e.fit.warn ? h('p', { class: 'eng-say' }, e.fit.warn, ' It is still offered: try it.') : null,
    e.unverified ? h('p', { class: 'eng-say' }, unrunText(e)) : null,
    extra.filter(x => !isAct(x)),
    factList([['What it is', e.tagline, { wide: true }], canDo(e),
      ...(e.broken ? [] : [['Program', e.id === 'comfyui' ? null : e.attach ? `None needed: RoundHouse uses ${e.name} where it already runs` : e.exe || 'Not found on this computer', { mono: !!e.exe && !e.attach, title: e.exe || '', wide: true }],
        ['Address', svc ? (svc.up ? svc.url : e.attach ? `Not answering at ${(svc.tried || []).join(' or ') || 'its address'}. ${e.id === 'comfyui' ? 'Press Start, or open it yourself.' : `Open ${e.name}; RoundHouse does not start it.`}` : 'Not running. RoundHouse starts it when needed.') : null, { mono: !!(svc && svc.up), wide: true }],
        ['Version', e.version],
        ['Runs', [svc ? null : e.formats.map((f, k) => [k ? ', ' : '', explained(h('span', {}, f.toUpperCase()))]), svc ? `${count} model${count === 1 ? '' : 's'} in your library` : ` (${count} in your library)`]],
        ['Settings', settingsLine(e), { wide: !!(e.settings && ['failed', 'none'].includes(e.settings.state)) }]]),
      ['Project', repoLine(e.id), { wide: true }]]),
    (!e.found && !e.incomplete) || (e.attach && svc && !svc.up && !comfyHere()) ? oneClickWhy(e) : null,     // its program is not here (or the service it uses is not running)
    h('div', { class: 'actions' },
      e.browse && !(main && main.matches('.browse')) ? browseBtn(e) : null,
      canStartService(e) && !(main && main.matches('.svc-start')) ? startServiceBtn(e) : null,
      extra.filter(isAct),
      e.attach ? null : h('button', { class: 'btn', onclick: locate(e) }, 'Change location'),
      h('button', { class: 'btn', title: 'Check the program and read its settings again, for example after an update', onclick: attempt(async () => { await readSettings(e); await reloadEngines(); }) }, 'Read settings again'),
      !e.broken && h('button', { class: 'btn', onclick: attempt(async () => openEngine((await api(`engines/${e.id}/manifest`)).manifest)) }, 'Edit plug-in'),
      pinBtn(e),
      h('button', { class: 'btn danger', onclick: attempt(async () => { if (await ask({ title: `Remove ${e.name}?`, text: 'This removes the engine from RoundHouse only. The program and every model stay where they are.', action: 'Remove', danger: true })) { await api(`engines/${e.id}`, 'DELETE'); await reloadEngines(); } }) }, 'Remove'))];
}
function openEngine(existing) {
  const isNew = !existing; let m = existing ? JSON.parse(JSON.stringify(existing)) : null;
  const formEl = h('div', {}); const saveBtn = h('button', { class: 'btn primary big', disabled: isNew, onclick: attempt(save) }, isNew ? 'Add engine' : 'Save');
  const canBrowse = !(S.status.system && S.status.system.canPick === false);
  const pathIn = h('input', { class: 'field mono', placeholder: onLinux() ? '~/path/to/engine' : 'C:\\path\\to\\engine.exe', spellcheck: false, onkeydown: e => { if (e.key === 'Enter') read(); } });
  const readBtn = h('button', { class: 'btn primary', onclick: attempt(read) }, 'Read options');
  async function read() {
    if (!pathIn.value.trim()) return toast('Choose the engine program first.', true);
    readBtn.disabled = true; readBtn.textContent = 'Reading…';
    try { const r = await api('engines/probe', 'POST', { exe: pathIn.value.trim() }); m = r.manifest; form(r); saveBtn.disabled = false; }
    finally { readBtn.disabled = false; readBtn.textContent = 'Read options'; }
  }
  const row = (label, ctl, help) => h('div', { class: 'form-row' }, h('label', {}, label), h('div', {}, ctl, help && h('small', {}, help)));
  function form(probe) {
    // A field this system replaces in the file's "linux" or "windows" block is read and written there, so the file keeps both.
    const sys = onMac() ? 'mac' : onLinux() ? 'linux' : 'windows';
    const own = () => (m[sys] && typeof m[sys] === 'object' && !Array.isArray(m[sys]) ? m[sys] : null);
    const at = key => (key !== 'id' && own() && key in own() ? own() : m);
    const f = (key, attrs = {}) => h('input', { class: 'field', value: at(key)[key] || '', oninput: e => { at(key)[key] = e.target.value; }, ...attrs });
    const notes = [];
    const replaced = ['name', 'tagline', 'formats', 'command', 'ready', 'help'].filter(k => own() && k in own());
    if (replaced.length) notes.push(`This file has separate ${onMac() ? 'macOS' : onLinux() ? 'Linux' : 'Windows'} settings for some fields. Those are the ones shown and changed here.`);
    if (probe) { notes.push(probe.found ? `Read ${probe.found} options from the program.` : 'The program printed no options for --help. You can still add it and pass options as extra arguments.');
      if (!probe.guessed.model) notes.push('No model option was found, so the model path is passed on its own.');
      if (!probe.guessed.port) notes.push('No port option was found. Add the engine\'s port option and {port} to the start command.'); }
    put(formEl, 
      notes.length ? h('div', { class: `notice${probe && (!probe.guessed.port || !probe.found) ? ' warn' : ''}`, style: { marginTop: '14px' } }, h('div', {}, notes.map(n => h('div', {}, n)))) : null,
      row('Name', f('name')), row('Short id', f('id', { disabled: !isNew, class: 'field mono' }), 'Used for the plug-in file name.'), row('Description', f('tagline', { placeholder: 'One line about what it is good at' })),
      row('Model formats', h('input', { class: 'field mono', value: (at('formats').formats || []).join(', '), placeholder: 'gguf', oninput: e => { at('formats').formats = e.target.value.split(/[,\s]+/).filter(Boolean); } }), 'File extensions this engine runs, such as gguf. Use safetensors for Hugging Face model folders. The library finds new formats by itself.'),
      row('Start command', h('textarea', { class: 'field mono', rows: Math.min(12, (at('command').command || []).length + 1), spellcheck: false, oninput: e => { at('command').command = e.target.value.split('\n').map(s => s.trim()).filter(Boolean); } }, (at('command').command || []).join('\n')), 'One part per line. RoundHouse fills in {exe}, {model}, {port}, {host} and {alias}. Every other option comes from the settings you choose when starting a model.'),
      row('Ready when', h('input', { class: 'field mono', value: (at('ready').ready && at('ready').ready.path) || '', placeholder: '/v1/models', oninput: e => { at('ready').ready = { ...(at('ready').ready || {}), path: e.target.value.trim() }; } }), 'The address that answers once the model has loaded.'),
      row('Help commands', h('textarea', { class: 'field mono', rows: 2, spellcheck: false, oninput: e => { at('help').help = e.target.value.split('\n').map(s => s.trim().split(/\s+/).filter(Boolean)).filter(a => a.length); } }, (at('help').help || [['--help']]).map(a => a.join(' ')).join('\n')), 'What to run to list the options. One per line.'));
  }
  async function save() {
    const r = await api('engines', 'POST', { manifest: m, isNew });
    S.engines = (await api('engines')).engines; S.lib = await api('library'); closeSheet(); go('engines'); toast(isNew ? `${r.engine.name} added` : 'Saved');
  }
  const intro = isNew ? [h('p', { style: { color: 'var(--text-2)', margin: '0 0 12px' } }, canBrowse ? 'Choose the program that runs the engine. RoundHouse asks it for its options and drafts the rest, which you can adjust.' : 'Type the path of the program that runs the engine. RoundHouse asks it for its options and drafts the rest, which you can adjust.'),
    h('div', { class: 'pathline' }, pathIn, canBrowse ? h('button', { class: 'btn', onclick: attempt(async () => { const r = await api('pick', 'POST', { kind: 'file' }); if (r.path) { pathIn.value = r.path; read(); } else if (r.manual) { toast('RoundHouse cannot open a file chooser here. Type the path in the box.'); pathIn.focus(); } }) }, 'Browse') : null, readBtn)] : [];
  sheet({ title: isNew ? 'Add an engine' : `Edit the plug-in of ${existing.name}`, sub: isNew ? 'Any program that serves an OpenAI-style API' : `engines/${existing.id}.json`, body: [isNew ? null : h('div', { class: 'notice' }, h('div', { class: 'grow' }, 'This is the file that tells RoundHouse how to run the engine. To change what it starts with, use Start settings.'), h('button', { class: 'btn', onclick: () => { const e = engineById(existing.id); closeSheet(); if (e) openStartup(e); } }, 'Start settings')), ...intro, formEl], foot: [h('div', { class: 'grow' }), h('button', { class: 'btn', onclick: closeSheet }, 'Cancel'), saveBtn] });
  if (m) form();
}

// Permanently delete a model: show exactly what goes, then do it.
async function deleteModel(model) {
  const plan = await api('library/delete', 'POST', { id: model.id });
  if (plan.blocked) { await ask({ title: 'This model cannot be deleted here', text: plan.blocked, action: 'OK' }); return; }
  const many = plan.targets.length + (plan.ollama ? 1 : 0);
  const detail = [
    h('div', { class: 'del-list' }, plan.ollama ? h('div', {}, h('span', { class: 'mono' }, `Ollama model ${plan.ollama}`)) : null,
      plan.targets.map(t => h('div', {}, h('span', { class: 'mono', title: t.path }, t.path), h('small', {}, t.bytes > 1e6 ? gb(t.bytes) : 'link')))),
    plan.notes.map(n => h('p', { class: 'del-note' }, n)),
    model.category === 'projector' ? h('p', { class: 'del-note' }, 'This is a vision add-on. Models that use it will lose the ability to read images.') : null,
  ];
  const ok = await ask({ title: `Delete ${model.name} for good?`, wide: true, safe: true, danger: true, action: 'Delete permanently',
    text: `This frees ${plan.ollama && !plan.targets.some(t => t.bytes > 1e6) ? 'about ' : ''}${gb(plan.bytes)}. It does not go to the Recycle Bin and cannot be undone. To have it again you would need to download it again. ${many > 1 ? 'These are' : 'This is'} removed:`, detail });
  if (!ok) return;
  const r = await api('library/delete', 'POST', { id: model.id, confirm: model.name });
  S.lib = { ...S.lib, ...r }; closeSheet(); renderMain(); toast(`${model.name} deleted. ${gb(r.freed)} freed.`);
}

// ---------- Settings ----------
VIEWS.settings = () => {
  const apply = r => { S.lib = { ...S.lib, ...r }; renderMain(); };
  const count = root => S.lib.models.filter(m => m.root === root).length;
  // the groups features add; how the window looks comes first of all
  const added = hook('settings'); const looks = part => [part].flat(Infinity).some(x => { const t = x && x.nodeType === 1 && (x.classList.contains('section-title') ? x : x.querySelector('.section-title')); return !!t && t.textContent === 'Appearance'; });
  return docPage(head('Settings', 'For this computer. A change is kept as soon as you make it.'), 'settings-page',
    added.filter(looks),
    h('div', { class: 'section-title' }, 'Model folders'),
    h('div', { class: 'card rows' }, S.lib.roots.map(r => h('div', {}, h('div', { class: 'grow' }, h('div', { class: 'mono', title: r }, r), h('small', {}, S.lib.missing.includes(r) ? 'Not available right now' : `${count(r)} item${count(r) === 1 ? '' : 's'}`)),
      h('button', { class: 'btn danger', onclick: attempt(async () => { if (await ask({ title: 'Stop using this folder?', text: 'Its models leave the library. No file is deleted or moved.', action: 'Remove from library', danger: true })) apply(await api('roots', 'DELETE', { path: r })); }) }, 'Remove'))),
      h('div', {}, h('div', { class: 'grow' }, h('small', {}, 'Every engine uses these same files, so a model is only ever on disk once. Scanning reads names and sizes. It never moves, changes or deletes anything.')),
        h('button', { class: 'btn', onclick: attempt(async () => { apply(await api('library/rescan', 'POST')); toast('Library is up to date'); }) }, 'Scan again'),
        h('button', { class: 'btn', onclick: attempt(async () => { const path = await choosePath('folder'); if (path) { apply(await api('roots', 'POST', { path })); toast('Folder added'); } }) }, 'Add folder'))),
    S.lib.problems.length ? [h('div', { class: 'section-title' }, 'Files that need attention'), h('div', { class: 'card rows' }, S.lib.problems.slice(0, 30).map(p => h('div', {}, h('div', { class: 'grow' }, h('div', { class: 'mono', title: p.path }, p.path), h('small', {}, p.issue)))))] : null,
    h('div', { class: 'section-title' }, 'Answers for every model'),
    h('p', { class: 'doc-note' }, 'A model\'s own answer settings win over these. Set those on the model\'s page, with Settings, or in the start sheet.'),
    answersSection({ only: ['system', 'max_tokens'], label: false }),
    added.filter(x => !looks(x)),
    h('div', { class: 'section-title' }, 'RoundHouse'),
    h('div', { class: 'card rows' }, h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Quit'), h('small', {}, 'Stops every model started here and closes RoundHouse. Closing this window alone leaves your models running.')),
      h('button', { class: 'btn danger', onclick: attempt(async () => { if (await ask({ title: 'Quit RoundHouse?', text: live().length ? `${live().length} running model${live().length > 1 ? 's' : ''} will be stopped.` : 'You can open it again from its shortcut.', action: 'Quit', danger: true })) { await api('quit', 'POST'); stopped(); } }) }, 'Quit RoundHouse'))));
};
// ---------- Finding and downloading models ----------
S.downloads = [];
const activeDownloads = () => S.downloads.filter(d => d.status === 'queued' || d.status === 'downloading');
const ago = iso => { if (!iso) return ''; const d = (Date.now() - new Date(iso).getTime()) / 864e5; return d < 1 ? 'today' : d < 30 ? `${Math.round(d)} d ago` : d < 365 ? `${Math.round(d / 30)} mo ago` : `${Math.round(d / 365)} y ago`; };
const count = n => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n));
function downloadRow(d) {
  const pct = d.bytesTotal ? Math.min(100, d.bytesDone / d.bytesTotal * 100) : 0;
  const left = d.speed > 0 && d.bytesTotal ? clock((d.bytesTotal - d.bytesDone) / d.speed * 1000) : '';
  const act = (path, method = 'POST') => attempt(async () => { S.downloads = (await api(`hub/downloads/${d.id}${path}`, method)).downloads; paintDownloads(); });
  const state = d.status === 'downloading' ? `${gb(d.bytesDone)} of ${gb(d.bytesTotal)}${d.speed ? `, ${gb(d.speed)} a second` : ''}${left ? `, ${left} left` : ''}${d.files > 1 ? ` (file ${d.fileIndex + 1} of ${d.files})` : ''}`
    : d.status === 'queued' ? 'Waiting for the download before it' : d.status === 'done' ? `Done. ${gb(d.bytesTotal)}, in your library` : d.status === 'cancelled' ? 'Cancelled. What was downloaded is kept, so it can carry on later.' : d.error || 'Failed';
  return h('div', { class: `dl ${d.status}` }, h('div', { class: 'grow' }, h('div', { class: 'dl-name' }, h('b', {}, d.repo), d.label && d.label !== d.repo ? h('span', {}, d.label) : null),
    d.status === 'downloading' || d.status === 'queued' ? h('div', { class: 'bar' }, h('i', { style: { width: `${pct}%` } })) : null, h('small', { title: d.dest }, state)),
    d.status === 'downloading' || d.status === 'queued' ? h('button', { class: 'btn', onclick: act('/cancel') }, 'Cancel')
      : [d.status !== 'done' ? h('button', { class: 'btn', onclick: act('/retry') }, d.status === 'cancelled' ? 'Carry on' : 'Try again') : null, h('button', { class: 'btn quiet', onclick: act('', 'DELETE') }, 'Clear')]);
}
function paintDownloads() {
  for (const el of document.querySelectorAll('.hub-live')) if (el.refresh) el.refresh();
  for (const el of document.querySelectorAll('.dl-strip')) put(el, S.downloads.length ? [h('div', { class: 'section-title' }, 'Downloads'), h('div', { class: 'card dl-list' }, S.downloads.map(downloadRow))] : null);
}
let dlSig = '';
async function pollDownloads() {
  try { S.downloads = (await api('hub/downloads')).downloads; } catch { return; }
  const sig = JSON.stringify(S.downloads.map(d => [d.id, d.status]));
  if (sig !== dlSig) {
    const was = dlSig ? JSON.parse(dlSig) : []; dlSig = sig;
    for (const d of S.downloads) { const before = (was.find(w => w[0] === d.id) || [])[1]; if (before && before !== 'done' && d.status === 'done') { toast(`${d.repo} is downloaded`); api('library').then(l => { S.lib = l; if (S.view === 'models' && !sheetClose) renderMain(); }).catch(() => {}); } if (before && before !== 'failed' && d.status === 'failed') toast(d.error || `${d.repo} did not download`, true); }
  }
  paintDownloads();
}
// Whether a download fits: the graphics card alone, the card and memory together, or neither.
function hubFit(size) { const g = S.status.gpus[0]; const ram = S.status.ram ? S.status.ram.totalMb * 1048576 : 0; if (!size) return null;
  if (!g) return size < ram * 0.7 ? ['part', 'Runs in memory'] : ['big', 'Too large for this computer'];
  const vram = g.totalMb * 1048576;
  if (g.unified) return size < vram * 0.9 ? ['fit', 'Fits your graphics'] : size < ram * 0.75 ? ['part', 'Runs partly on the processor'] : ['big', 'Too large for this computer'];
  return size < vram * 0.9 ? ['fit', 'Fits your graphics card'] : size < (vram + ram) * 0.85 ? ['part', 'Needs the graphics card and memory together'] : ['big', 'Too large for this computer']; }
// The sizes of one model on a site, each with Download, for engine e (also used by the Models page's Discover tab).
// What it says about each follows its download, also one started elsewhere (paintDownloads calls refresh).
function hubChoiceList(e, r, c) {
  const all = [...c.choices, ...c.extras], jobOf = ch => S.downloads.find(d => d.source === r.source && d.repo === r.repo && d.label === ch.label);
  const stateOf = ch => { const d = jobOf(ch); if (d && (d.status === 'queued' || d.status === 'downloading')) { ch.started = true; return 'going'; }
    if (d && d.status === 'done' && ch.started) ch.have = ch.saved = true; return ch.have ? 'have' : 'none'; };
  // where the files are, or would go: "saved" is only said of files that are there
  const where = () => { if (!c.dest) return ''; const states = all.map(stateOf);
    if (states.includes('going')) return `Downloading to ${c.dest}. `; if (all.some(ch => ch.saved)) return `Saved in ${c.dest}. `;
    return !states.includes('none') ? '' : states.includes('have') ? `New downloads will be saved in ${c.dest}. ` : `Not downloaded yet. It will be saved in ${c.dest}. `; };
  const live = (el, fn) => { let was = null; el.refresh = () => { const now = fn(); if (now.key !== was) { was = now.key; put(el, now.show()); } }; el.refresh(); return el; };
  const one = (ch, extra) => { const f = extra ? null : hubFit(ch.size);
    const get = () => h('button', { class: 'btn go', onclick: attempt(async ev => {
      const b = ev.currentTarget; b.disabled = true;
      try { const out = await api('hub/download', 'POST', { engine: e.id, source: r.source, repo: r.repo, label: ch.label, files: ch.files }); S.downloads = out.downloads; paintDownloads(); toast(`Downloading ${ch.label}`); }
      catch (err) { b.disabled = false; throw err; } }) }, 'Download');
    const btn = live(h('span', { class: 'hub-live hub-get' }), () => { const s = stateOf(ch); return { key: s, show: () => (s === 'none' ? get() : h('span', { class: 'have' }, s === 'going' ? 'Downloading' : 'In your library')) }; });
    return h('div', { class: 'hub-choice' }, h('div', { class: 'grow' }, h('div', {}, h('b', {}, nameEl(ch.label, { repo: false, of: r })), window.SBGlossary ? window.SBGlossary.brief(ch.label) : null, extra ? h('small', {}, ch.kind) : null), h('small', {}, ch.detail || '')),
      f ? h('span', { class: `fit-tag ${{ fit: 'fits', part: 'part', big: 'no' }[f[0]]}` }, h('span', { class: 'fit-dot', 'aria-hidden': 'true' }), f[1]) : null, h('span', { class: 'size' }, gb(ch.size)), btn); };
  if (!c.choices.length && !c.extras.length) return h('small', {}, `Nothing in this model is in a form ${e.name} can load.`);
  return [c.choices.map(ch => one(ch)), c.extras.length ? [h('small', { class: 'hub-sub' }, 'Add-ons'), c.extras.map(ch => one(ch, true))] : null,
    h('small', { class: 'hub-foot' }, live(h('span', { class: 'hub-live hub-where' }), () => { const t = where(); return { key: t, show: () => t }; }), h('a', { href: r.page, target: '_blank', rel: 'noopener noreferrer' }, 'Open its page'))];
}

// a found model's figures, lined up under their headings (also used by the Models page's Discover tab)
const hubFigures = r => [h('span', { class: 'hub-n' }, count(r.downloads), h('span', { class: 'sr' }, ' downloads,')), h('span', { class: 'hub-n likes' }, r.likes ? count(r.likes) : '–', h('span', { class: 'sr' }, ' likes,')), h('span', { class: 'hub-n when' }, h('span', { class: 'sr' }, 'updated '), r.updated ? ago(r.updated) : '–')];
const hubCols = second => h('div', { class: 'hub-head hub-cols', 'aria-hidden': 'true' }, h('span', {}), h('span', {}, 'Model'), h('span', { class: 'hub-runs' }, second), h('span', { class: 'hub-n' }, 'Downloads'), h('span', { class: 'hub-n likes' }, 'Likes'), h('span', { class: 'hub-n when' }, 'Updated'));

function browseModels(e) {
  const st = { plan: null, tab: 0, q: '', sort: 'downloads', results: [], next: null, loading: false, error: null, seq: 0 };
  const listEl = h('div', { class: 'hub-list' }), tabsEl = h('div', {}), noteEl = h('div', {});
  const tabs = () => [...st.plan.official.map((o, i) => ({ label: o.label || 'Official', scope: 'official', which: i, source: 'huggingface' })),
    ...(st.plan.community ? [{ label: st.plan.official.length ? 'Everything on Hugging Face' : 'Hugging Face', scope: 'all', source: 'huggingface' }, { label: 'ModelScope', scope: 'all', source: 'modelscope' }] : [])];
  const query = cursor => { const t = tabs()[st.tab]; const u = new URLSearchParams({ engine: e.id, scope: t.scope, which: t.which || 0, source: t.source, q: st.q, sort: st.sort }); if (cursor) u.set('cursor', cursor); return `hub/search?${u}`; };
  async function load(more) {
    if (!tabs().length) { put(listEl, null); return; }
    const mine = ++st.seq; st.loading = true; st.error = null; if (!more) { st.results = []; st.next = null; } paint();
    try { const r = await api(query(more ? st.next : null)); if (mine !== st.seq) return; st.results = more ? st.results.concat(r.results) : r.results; st.next = r.next; if (window.SBGlossary) window.SBGlossary.prepare(st.results); }
    catch (err) { if (mine !== st.seq) return; st.error = err.message; }
    st.loading = false; paint();
  }
  function row(r) {
    const body = h('div', { class: 'hub-choices' }); let open = false;
    const el = h('div', { class: 'hub-row' },
      h('button', { class: 'hub-head', type: 'button', 'aria-expanded': 'false', onclick: async () => {
        open = !open; el.classList.toggle('open', open); el.firstChild.setAttribute('aria-expanded', String(open));
        if (!open || body.dataset.loaded) return;
        put(body, h('small', {}, 'Reading the file list…'));
        try { const c = await api(`hub/choices?${new URLSearchParams({ engine: e.id, source: r.source, repo: r.repo })}`); body.dataset.loaded = '1'; put(body, hubChoiceList(e, r, c)); }
        catch (err) { put(body, h('small', { class: 'bad' }, err.message)); }
      } }, icon(I.chev), h('div', { class: 'grow' }, h('div', { class: 'hub-name' }, h('span', { class: 'owner' }, explained(h('span', {}, r.repo.split('/')[0]), { owner: true, source: r.source }), '/'), nameEl(r.repo.split('/')[1], { repo: false, of: r }), r.gated ? h('small', { class: 'warn-text', title: 'You accept its terms on its page, then sign in on the Accounts page' }, 'Terms to accept') : null)),
        h('span', { class: 'hub-runs' }, r.tags.slice(0, 3).join(', ')), hubFigures(r)),
      body);
    return el;
  }
  function paint() {
    put(listEl, st.error ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'The search did not work'), st.error)) : null,
      st.results.length ? h('div', { class: 'card hub-table' }, hubCols('Tags'), st.results.map(row)) : null,
      st.loading ? h('div', { class: 'hub-empty' }, 'Searching…') : (!st.results.length && !st.error ? h('div', { class: 'hub-empty' }, tabs().length ? 'Nothing matches. Try other words.' : '') : null),
      st.next && !st.loading ? h('button', { class: 'btn hub-more', onclick: () => load(true) }, 'Show more') : null);
  }
  let timer = null;
  const search = h('label', { class: 'search grow' }, icon(I.search), h('input', { class: 'field', type: 'search', placeholder: 'Search by model name', 'aria-label': 'Search models', oninput: ev => { st.q = ev.target.value.trim(); clearTimeout(timer); timer = setTimeout(() => load(false), 350); } }));
  const sort = h('select', { class: 'field', 'aria-label': 'Order', onchange: ev => { st.sort = ev.target.value; load(false); } }, [['downloads', 'Most downloaded'], ['likes', 'Most liked'], ['lastModified', 'Recently updated'], ['trendingScore', 'Trending']].map(([v, t]) => h('option', { value: v }, t)));
  const strip = h('div', { class: 'dl-strip' });
  sheet({ title: `Models for ${e.name}`, sub: 'Find models this engine runs and download them into your shared library', wide: true,
    body: [strip, noteEl, tabsEl, h('div', { class: 'hub-bar' }, search, sort), listEl] });
  paintDownloads();
  api(`hub/plan?engine=${encodeURIComponent(e.id)}`).then(p => {
    st.plan = p; const t = tabs();
    put(noteEl, p.note ? h('div', { class: 'quiet-line' }, h('p', {}, p.note), p.link ? h('a', { class: 'btn', href: p.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open') : null) : null);
    put(tabsEl, t.length > 1 ? h('div', { class: 'seg hub-tabs', role: 'tablist', 'aria-label': 'Where to look' }, t.map((x, i) => h('button', { class: i === st.tab ? 'on' : '', role: 'tab', 'aria-selected': String(i === st.tab), onclick: ev => { st.tab = i; [...ev.currentTarget.parentNode.children].forEach(b => { b.classList.toggle('on', b === ev.currentTarget); b.setAttribute('aria-selected', String(b === ev.currentTarget)); }); load(false); } }, x.label))) : null);
    if (!t.length) { search.style.display = 'none'; sort.style.display = 'none'; }
    load(false);
  }).catch(err => { st.error = err.message; st.plan = { official: [], community: null }; paint(); });
}

// ---------- Accounts ----------
VIEWS.accounts = () => {
  const LEDE = 'Sign-ins that engines need, for example to fetch a model that asks you to accept its terms. Each is kept on this computer and handed only to the engines you allow, when they start.';
  const A = S.accounts;
  if (!A) { api('accounts').then(a => { S.accounts = a; if (S.view === 'accounts') renderMain(); }).catch(e => toast(e.message, true)); return h('div', { class: 'page' }, head('Accounts', LEDE)); }
  const apply = a => { S.accounts = { accounts: a.accounts, file: a.file, choices: a.choices || (S.accounts && S.accounts.choices) || [] }; renderMain(); };
  const day = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const path = a => `accounts/${encodeURIComponent(a.id)}`;
  const busy = (btn, text, fn) => async e => { if (e) e.preventDefault(); const was = btn.textContent; btn.disabled = true; btn.textContent = text; try { await fn(); } catch (err) { toast(err.message, true); } if (btn.isConnected) { btn.disabled = false; btn.textContent = was; } };
  const tokenForm = (a, label) => {
    const input = h('input', { class: 'field mono', type: 'password', autocomplete: 'off', spellcheck: false, placeholder: a.tokenHint ? `Paste your token. ${a.tokenHint}` : 'Paste the key', 'aria-label': `${a.name} token` });
    const btn = h('button', { class: 'btn', type: 'submit' }, label);
    return h('form', { class: 'acct-form', onsubmit: busy(btn, a.canCheck ? 'Checking…' : 'Saving…', async () => { const r = await api(path(a), 'POST', { token: input.value }); const now = r.accounts.find(x => x.id === a.id);
      toast(now && now.user ? `Signed in as ${now.user}` : 'Saved'); apply(r); }) }, input, btn,
      );
  };
  // straight to the service's own token page: making one before signing in, replacing or deleting it after
  const tokenLink = a => {
    const signedIn = a.state !== 'none';
    const url = signedIn ? a.manageUrl || a.tokenUrl : a.tokenUrl;
    if (!url) return null;
    return h('a', { class: 'btn quiet acct-link', href: url, target: '_blank', rel: 'noopener noreferrer',
      title: `Opens ${new URL(url).host} in your browser` }, `${signedIn ? 'Manage tokens' : 'Create a token'} on ${a.name}`);
  };
  const signOut = a => attempt(async () => { if (await ask({ title: a.custom ? `Remove ${a.name}?` : `Sign out of ${a.name}?`, text: 'RoundHouse forgets the token. The token itself stays valid until you delete it on the service\'s website. Models that are running now keep it until they stop.', action: a.custom ? 'Remove' : 'Sign out', danger: true })) apply(await api(path(a), 'DELETE')); });
  const checkBtn = a => { const b = h('button', { class: 'btn' }, 'Check'); b.addEventListener('click', busy(b, 'Checking…', async () => { const r = await api(`${path(a)}/check`, 'POST'); const v = r.result;
    toast(v.ok === true ? `Working. Signed in as ${v.user}` : v.reason || 'This account cannot be checked from here.', v.ok !== true); apply(r); })); return b; };
  const status = a => {
    if (a.state === 'saved') return [h('span', { class: `dot ${a.checked ? 'ready' : ''}` }), a.user ? `Signed in as ${a.user}` : 'Saved'];
    if (a.state === 'found') return [h('span', { class: 'dot ready' }), 'Already signed in on this computer'];
    return [h('span', { class: 'dot' }), 'Not signed in'];
  };
  const detail = a => {
    if (a.state === 'saved') return [`Token ending ${a.ending}`, a.access && `${a.access} access`, a.checked ? `checked ${day(a.checked)}` : (a.canCheck ? 'not checked yet' : `saved ${day(a.savedAt)}`)].filter(Boolean).join(', ').concat('.');
    if (a.state === 'found') return `Token ending ${a.ending}, from ${a.source}. The engines you allow below get it. Sign in below only to use a different one.`;
    return null;
  };
  // Which engines may use this sign-in. The ones whose plug-in says it uses this account come first as suggestions;
  // every other engine is one click away in its own group. Each group can be ticked all at once, and a filter narrows
  // both. The filter works in place (no redraw), so typing keeps its focus; what it holds survives a save.
  const UI = S.acctUi || (S.acctUi = {});
  const split = n => { const m = /^(.*?)\s*\(([^)]+)\)$/.exec(n); return m ? [m[1], m[2]] : [n, null]; };
  const byName = (x, y) => x.name.localeCompare(y.name, undefined, { sensitivity: 'base' });
  const grantBox = a => {
    const ui = UI[a.id] || (UI[a.id] = { q: '', open: null, show: false });
    const choices = A.choices || [];
    const on = new Set((a.engines || []).filter(id => choices.some(c => c.id === id)));
    const save = list => attempt(async () => { apply(await api(`${path(a)}/engines`, 'POST', { engines: [...new Set(list)] })); })();
    const items = new Map();
    const row = c => {
      const [name, tag] = split(c.name);
      const el = h('label', { class: 'grant', title: c.name },
        h('input', { type: 'checkbox', checked: on.has(c.id), onchange: e => save(e.target.checked ? [...on, c.id] : [...on].filter(x => x !== c.id)) }),
        h('span', { class: 'grant-name' }, name, tag ? h('small', {}, ` ${tag}`) : null));
      el.dataset.q = c.name.toLowerCase(); items.set(c.id, el); return el;
    };
    const syncs = [];
    const group = (title, hint, list, folds) => {
      if (!list.length) return null;
      const all = h('input', { type: 'checkbox', 'aria-label': `Select all ${title.toLowerCase()}` });
      const count = h('span', { class: 'grant-count' });
      const grid = h('div', { class: 'grant-grid' }, list.map(row));
      const toggle = folds ? h('button', { class: 'btn quiet', type: 'button', 'aria-expanded': 'false' }) : null;
      const box = h('section', { class: 'grant-group' },
        h('div', { class: 'grant-head' }, h('label', { class: 'grant-all' }, all, h('span', {}, title)), count, toggle),
        hint ? h('p', { class: 'grant-hint' }, hint) : null, grid);
      const shown = () => list.filter(c => !items.get(c.id).hidden);
      const sync = () => {
        const s = shown(), n = s.filter(c => on.has(c.id)).length, total = list.filter(c => on.has(c.id)).length;
        all.checked = s.length > 0 && n === s.length; all.indeterminate = n > 0 && n < s.length; all.disabled = !s.length;
        count.textContent = `${total} of ${list.length} allowed`;
        box.hidden = !s.length;
        if (folds) {
          const open = ui.q ? true : (ui.open != null ? ui.open : total > 0);
          grid.hidden = !open; toggle.hidden = !!ui.q;
          toggle.textContent = open ? 'Hide' : `Show ${list.length}`; toggle.setAttribute('aria-expanded', String(open));
        }
      };
      all.addEventListener('change', () => { const ids = shown().map(c => c.id); save(all.checked ? [...on, ...ids] : [...on].filter(x => !ids.includes(x))); });
      if (toggle) toggle.addEventListener('click', () => { ui.open = grid.hidden; sync(); });
      syncs.push(sync); return box;
    };
    const suggested = choices.filter(c => c.wants.includes(a.id)).sort(byName);
    const rest = choices.filter(c => !c.wants.includes(a.id)).sort(byName);
    const none = h('p', { class: 'grant-none', hidden: true }, 'No engine matches. Clear the filter to see them all.');
    const filter = () => {
      const q = ui.q.trim().toLowerCase();
      for (const el of items.values()) el.hidden = !!q && !el.dataset.q.includes(q);
      syncs.forEach(f => f()); none.hidden = [...items.values()].some(el => !el.hidden);
    };
    const search = choices.length > 12 ? h('input', { class: 'field grant-filter', type: 'search', placeholder: 'Filter engines', value: ui.q, 'aria-label': `Filter the engines for ${a.name}`,
      oninput: e => { ui.q = e.target.value; filter(); } }) : null;
    const body = h('div', { class: 'grants-body', id: `grants-${a.id}`, hidden: !ui.show }, search,
      suggested.length ? group('Suggested', 'Their plug-ins say they use this sign-in.', suggested, false) : null,
      group(suggested.length ? 'Other engines' : 'All engines', null, rest, suggested.length > 0),
      none);
    const flip = h('button', { class: 'btn', type: 'button', 'aria-expanded': String(ui.show), 'aria-controls': `grants-${a.id}`, 'aria-label': `Choose the engines that may use ${a.name}`,
      onclick: () => { ui.show = body.hidden; body.hidden = !ui.show; flip.textContent = ui.show ? 'Done' : 'Choose engines'; flip.setAttribute('aria-expanded', String(ui.show)); } }, ui.show ? 'Done' : 'Choose engines');
    const names = choices.filter(c => on.has(c.id)).map(c => c.name).sort();
    const panel = h('div', { class: 'grants' },
      h('div', { class: 'grants-top' },
        h('div', { class: 'grow' }, h('h3', {}, 'Engines that may use it'),
          h('small', { title: names.join(', ') }, on.size ? `${listNames(names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names)}. Others never see it.` : 'None yet. Allow the ones that need it.')),
        flip), body);
    filter(); return panel;
  };
  const card = a => h('section', { class: 'acct' },
    h('div', { class: 'acct-top' }, h('div', { class: 'section-title' }, a.name), h('div', { class: 'acct-state' }, status(a)),
      tokenLink(a), a.state !== 'none' && a.canCheck ? checkBtn(a) : null, a.state === 'saved' ? h('button', { class: 'btn danger', onclick: signOut(a) }, 'Sign out') : null),
    h('p', {}, a.about),
    detail(a) ? h('p', { class: 'acct-detail' }, detail(a)) : null,
    a.note ? h('p', { class: 'acct-note' }, a.note) : null,
    a.state === 'saved' ? null : tokenForm(a, 'Sign in'),
    a.state !== 'none' ? grantBox(a) : null,
    h('small', { class: 'acct-vars' }, 'An allowed engine gets it as ', a.vars.map((v, i) => [i ? ' and ' : '', h('code', {}, v)]), ' when it starts.'));
  const mine = A.accounts.filter(a => a.custom), known = A.accounts.filter(a => !a.custom);
  const name = h('input', { class: 'field mono', placeholder: 'NAME_OF_KEY', spellcheck: false, autocomplete: 'off', 'aria-label': 'Name of the key' });
  const value = h('input', { class: 'field mono', type: 'password', placeholder: 'Value', spellcheck: false, autocomplete: 'off', 'aria-label': 'Value of the key' });
  const add = h('button', { class: 'btn', type: 'submit' }, 'Add');
  return docPage(head('Accounts', LEDE), 'accounts-page',
    known.map(card),
    h('div', { class: 'section-title' }, 'Other keys'),
    h('div', { class: 'card rows' },
      mine.map(a => h('div', { class: 'acct-row' }, h('div', { class: 'grow' }, h('div', { class: 'mono' }, a.name), h('small', {}, `Value ending ${a.ending}, saved ${day(a.savedAt)}`), grantBox(a)), h('button', { class: 'btn danger', onclick: signOut(a) }, 'Remove'))),
      h('div', {}, h('form', { class: 'acct-form grow', onsubmit: busy(add, 'Saving…', async () => { apply(await api('accounts', 'POST', { name: name.value, token: value.value })); toast('Saved'); }) }, name, value, add)),
      h('div', {}, h('div', { class: 'grow' }, h('small', {}, 'For any other key an engine reads from its environment. Give it the exact name the engine expects, then choose which engines get it.')))),
    h('div', { class: 'section-title' }, 'How these are kept'),
    h('div', { class: 'card rows' }, h('div', {}, h('div', { class: 'grow' }, h('div', { class: 'mono', title: A.file }, A.file),
      h('small', {}, 'Tokens are stored in this one file as plain text, the same way Hugging Face\'s own tools keep theirs. Anyone who can read your files can read it. A token is never shown again in this window, never put in a log, and only sent to its own service to check it.')),
      h('button', { class: 'btn', onclick: () => copy(A.file) }, 'Copy'))));
};
// ---------- Help ----------
VIEWS.help = () => {
  const A = S.about;
  if (!A) { api('about').then(a => { S.about = a; if (S.view === 'help') renderMain(); }).catch(() => {}); }
  const linux = A ? A.os === 'linux' : false, mac = A ? A.os === 'mac' : false;
  const code = t => h('code', {}, t);
  const p = (...kids) => h('p', {}, kids);
  const steps = (...items) => h('ol', {}, items.map(i => h('li', {}, i)));
  const list = (...items) => h('ul', {}, items.map(i => h('li', {}, i)));
  const link = (view, text) => h('a', { href: `#${view}`, onclick: e => { e.preventDefault(); go(view); } }, text);
  const section = (id, title, ...body) => h('section', { class: 'help-sec', id: `help-${id}` }, h('h2', {}, title), body);
  const installed = S.engines.filter(e => e.found), others = S.engines.filter(e => !e.found);
  const where = (label, value, note, key) => h('div', {}, h('div', { class: 'grow' }, h('div', {}, label), h('div', { class: 'mono', title: value }, value), note && h('small', {}, note)),
    h('button', { class: 'btn quiet', 'aria-label': `Copy ${label}`, onclick: () => copy(value) }, 'Copy'),
    key && h('button', { class: 'btn', onclick: attempt(async () => { await api('reveal', 'POST', { key }); }) }, 'Open'));

  return docPage(head('Help', 'How RoundHouse works, and where everything is on this computer.'), 'help',
    section('start', 'Start here',
      p('RoundHouse starts any model you have on any engine that can run it, and gives every running model one address your other apps can use.'),
      steps(
        ['Open ', link('models', 'Models'), ' and choose a model.'],
        'Pick an engine. Only engines that are installed and can run that kind of file are offered.',
        'Change any settings you want, or leave them as they are, and press Start.',
        ['Watch it load on ', link('running', 'Running'), '. When it says Ready, press Chat, or copy the address at the top of that page into another app.'],
        'Press Stop when you are done. That frees the memory.'),
      p('Closing the window does not stop your models. To stop everything and close RoundHouse, use Quit on the ', link('settings', 'Settings'), ' page.')),

    section('screens', 'The screens',
      list(
        [h('b', {}, 'Models. '), 'Every model file in your folders, whichever tool downloaded it, with the engine RoundHouse would use, whether it fits your graphics card, and how fast it last ran. Press a model to open its last runs and everything else about it.'],
        [h('b', {}, 'Running. '), 'The address for your apps, and what is loaded now: each model with its engine, how long it has been up, its speed, Chat, Change settings and Stop. The arrow at the end of its line opens its details: the name apps use for it, its own address, and the engine\'s log. A model that failed stays at the top with the reason until you dismiss it.'],
        [h('b', {}, 'Storage. '), 'What takes the space on your drives: each model folder, models stored more than once, models not used lately, and RoundHouse\'s own logs. Delete and Convert are here too.'],
        [h('b', {}, 'Requests. '), 'Every request that came through the shared address: which app, which model, how many tokens and how fast.'],
        [h('b', {}, 'Chat. '), 'Saved conversations on the left. Attach a picture for a model that can see. Compare puts two models side by side, each answering the same message. Options sets the temperature, the longest reply and instructions.'],
        [h('b', {}, 'Try. '), 'Models that do more than chat: compare texts with an embedding model, turn speech into text, make pictures, and have text read aloud.'],
        [h('b', {}, 'Compare. '), 'Runs the same prompt on one model with different engines, one at a time, and shows which is fastest and how much memory each used.'],
        [h('b', {}, 'Engines. '), 'The programs that run models. Each installed one is a line that says how it stands and whether an update is out. Press it to open its default model, its last runs and everything else you can do with it. The rest are under Available to add, some with a one-click Install.'],
        [h('b', {}, 'Settings. '), 'Your model folders, load on demand, presets, other devices, starting when you sign in, engine updates, and Quit.']),
      h('h3', {}, 'Load on demand and default models'),
      p('An app that asks the shared address for a model that is not running gets it started first, then its answer. RoundHouse uses a preset made for that model, else the engine whose default model it is, else the settings it was last started with. Models started this way stop after 15 minutes without requests (change it in Settings), and the oldest of them is stopped when the graphics card needs room. Models you start yourself are never stopped for you.'),
      p('Open an engine on the Engines page and choose its Default model, and a preset if you like. Start default on its line then starts it in one click. An app can also ask for a preset by its name.'),
      h('h3', {}, 'Other devices'),
      p('Off until you turn it on in Settings. Then phones and other computers on your network reach your models at the address shown there, with a key you make for each device. Only the models\' address is shared, never this window. With load on demand on, a device with a key can also start a model.'),
      p('The meters at the bottom left show how full the graphics memory (VRAM) and system memory are. Press ', code('/'), ' on the Models page to search.')),

    section('settings', 'How do I change startup settings?',
      p('There are three places, and each one shows every setting the engine has, with a search:'),
      list(
        [h('b', {}, 'For every model on an engine. '), 'Open ', link('engines', 'Engines'), ' and press Start settings beside the engine. Change what you want and press Save.'],
        [h('b', {}, 'For one model. '), 'Open ', link('models', 'Models'), ', press the model, then Settings. Choose the engine at the top. Save keeps it without starting the model.'],
        [h('b', {}, 'For this start. '), 'Press Start settings beside Start or Run. The start sheet opens first, with everything in it.'],
        [h('b', {}, 'While it runs. '), 'Press Change settings beside it on ', link('running', 'Running'), '. Settings the engine only reads at a start restart the model, and you can go back if it does not come up.']),
      p('When a setting is given in more than one place, the closest one wins: what you choose for this start, then what you set for this model on this engine, then the model\'s load settings that follow it to every engine, then the engine\'s startup settings, then the engine\'s own default. Under each setting it says where its value comes from, with a button to clear it.'),
      p('Edit plug-in, shown when you open the engine\'s line, is something else: the file that tells RoundHouse how to run the engine.')),

    section('starting', 'Starting a model',
      list(
        [h('b', {}, 'Settings. '), 'The settings people change most are at the top, with plain names. A line at its left edge marks one you changed. One you did not change shows, in grey, what the engine uses by itself; that is never sent to it. To go back to it, empty the box or press Clear.'],
        [h('b', {}, 'All options. '), 'Every option the engine has, read from the engine itself, so it always matches the version you installed. Search looks through all of them by name or description, and Changed only leaves the ones you set.'],
        [h('b', {}, 'Extra arguments. '), 'Anything typed here is passed to the engine exactly as written. Use it for an option RoundHouse did not find.'],
        [h('b', {}, 'Show command. '), 'The exact command that will run. Useful for checking, or for running it yourself.'],
        [h('b', {}, 'Remembered settings. '), 'RoundHouse remembers what you used for each model on each engine. Use for every model saves the settings in the sheet as the engine\'s startup settings. Reset goes back to those.'],
        [h('b', {}, 'Memory warning. '), 'If the model file is larger than the free VRAM, you are asked before it starts. Stopping another model first usually fixes it.']),
      p('You can start the same model on two engines to compare them. Each gets its own line on the Running page, and its own address.')),

    section('engines', 'Engines',
      p(installed.length ? `Installed on this computer: ${installed.map(e => e.name).join(', ')}.` : 'No engine is installed yet.', others.length ? ` ${others.length} more can be added from the ` : ' ', others.length ? link('engines', 'Engines page') : null, others.length ? '.' : ''),
      p('Engines come in a few kinds, and they behave a little differently:'),
      list(
        [h('b', {}, 'One program per model'), ' (llama.cpp, Basalt, KoboldCpp and most others). RoundHouse starts the program for the model you chose and stops it when you press Stop.'],
        [h('b', {}, 'Apps that manage their own models'), ' (Ollama, LM Studio). RoundHouse asks the app to load and unload. The app must be running. Ollama\'s own settings, such as context length, are changed in Ollama, not here.'],
        linux || mac ? null : [h('b', {}, 'Engines inside WSL'), ' (vLLM, SGLang, Sonar). They run in the Linux system inside Windows. The first start of a model is slow, because the files are read across from the Windows drive.'],
        [h('b', {}, 'Engines in Docker.'), ' Docker must be running. The first start downloads the engine, which can be many gigabytes.']),
      p('Things worth knowing about particular engines:'),
      list(
        [h('b', {}, 'vLLM'), ' reserves a share of the VRAM when it starts (GPU memory share), most of the card unless you lower it, and the whole model must fit in VRAM. It needs a C compiler on the system it runs in.'],
        [h('b', {}, 'Basalt'), ' starts with a small context length unless you set one. Its models are .basalt files made for it.'],
        [h('b', {}, 'llama.cpp and KoboldCpp'), ' can split a model between the GPU and system memory with GPU layers, so they can run models larger than your VRAM, more slowly.']),
      p('On an engine\'s card: Change location points RoundHouse at a different copy of the program. Read settings again reads its settings again, for example after you update the engine or start Docker. Edit opens its plug-in file. Remove takes it out of RoundHouse only; the program and your models stay.')),

    section('adding', 'Adding an engine',
      steps(
        ['On the ', link('engines', 'Engines'), ' page, find it under Available to add and follow How to get it. Once it is installed, press Locate program if RoundHouse has not found it by itself.'],
        'For an engine that is not listed, press Add an engine and choose its program. RoundHouse runs its help, reads the options and drafts the plug-in.',
        'Check the draft: the model formats it runs, and the start command. RoundHouse fills in the model, the port and the name when it starts.',
        'Save. The engine now appears for every model of those formats.'),
      p('An engine has to offer an OpenAI-style address on the port it is given. Each engine is one small file in the engines folder, described in docs/GUIDE.md beside the app.')),

    section('accounts', 'Accounts',
      p('Some models on Hugging Face ask you to accept their terms before they can be fetched, and private models need you to be signed in. The ', link('accounts', 'Accounts'), ' page holds those sign-ins.'),
      steps(['On the model\'s Hugging Face page, accept its terms if it asks.'], ['On the Accounts page press Create a token, make one with Read access, and copy it.'], ['Paste it and press Sign in. RoundHouse asks Hugging Face who it belongs to and shows the name.']),
      p('Then press Choose engines, under Engines that may use it, and tick the ones that may. Suggested lists the ones that say they need it, and the box beside a group\'s name ticks all of it. Only the engines you tick get the token, when they start, including engines inside WSL and Docker. If you already signed in with Hugging Face\'s own command-line tool, RoundHouse finds that sign-in and uses it.'),
      p('A GitHub sign-in raises GitHub\'s limit from 60 lookups an hour to 5,000. RoundHouse uses it for its own lookups when it installs and updates engines, and sends it only to GitHub. Other keys covers anything else an engine reads from its environment.')),
    section('models', 'Models and folders',
      list(
        ['Add the folders where your models already are on the ', link('settings', 'Settings'), ' page. Nothing is copied or moved, and removing a folder from the list never deletes a file.'],
        'Every engine is pointed at the same file, so a model is only on disk once. A file that is reachable by several paths, such as a link, is shown once.',
        'RoundHouse reads plain folders, the Hugging Face cache, Ollama\'s store and LM Studio\'s folders.',
        [h('b', {}, 'Kinds of model file. '), 'GGUF is one file and runs on llama.cpp, KoboldCpp and similar. A Hugging Face model folder (safetensors) runs on vLLM and similar. Some engines have their own format, such as .basalt.'],
        [h('b', {}, 'Chat models, Embeddings, Everything. '), 'Everything also shows image and video models, and helper files such as vision projectors, which chat engines cannot start on their own.'],
        [h('b', {}, 'Getting more models. '), 'On the ', link('models', 'Models'), ' page, choose Discover to search Hugging Face and ModelScope in one place. Each result shows the engines here that can run it, and the list on the left narrows it to one engine; engines this computer cannot run are left out. Type in Find an engine above that list to reach any engine by name: one with results narrows the list to them, and one without opens the models it runs. Sign in to Hugging Face there for models that ask you to accept terms. Or, on the ', link('engines', 'Engines'), ' page, press Browse models on an engine. It shows the models that engine can run: first the ones its own project publishes, then everything on Hugging Face, then ModelScope. Open a model to see its sizes, each marked with whether it fits your graphics card, and press Download. Downloads go into your first model folder under roundhouse, carry on where they stopped if interrupted, are checked against the site\'s checksum, and appear in the library by themselves. A model that asks you to accept terms needs that done on its page and a sign-in on the Accounts page.'],
        'After downloading a model some other way, press Scan again on the Settings page.',
        [h('b', {}, 'Deleting a model. '), 'Open the model and press Delete model at the bottom. RoundHouse lists exactly which files will go and how much space that frees, and deletes only after you confirm. It is permanent: nothing goes to the Recycle Bin. Files another model still uses are kept, a running model has to be stopped first, and Ollama\'s models are removed through Ollama, which has to be open.'],
        [h('b', {}, 'Values to choose from. '), 'Every setting that takes a number has an arrow at the right of its box. It lists values from the lowest to the highest that make sense for the engine, the model and this computer, and marks the engine\'s default. You can still type any value. If you go past a known limit, RoundHouse says so and lets you.'],
        'A model that says No engine has no installed engine for its format. The Engines page shows which ones could run it.')),

    section('apps', 'Using models from other apps',
      p('Any app that can talk to an OpenAI-compatible server can use your running models. Give it this address, with any text as the key:'),
      h('div', { class: 'cmd' }, S.status.endpoint), h('button', { class: 'btn', onclick: () => copy(S.status.endpoint) }, 'Copy address'),
      list(
        'The model name in the request chooses which running model answers. Open the model\'s line on the Running page to see it, under Name for apps.',
        'If only one model is running, it answers whatever name is sent.',
        'Each model also has its own address there, which goes straight to that engine.',
        'These addresses work on this computer only.'),
      p('To check it from a terminal:'),
      h('div', { class: 'cmd' }, `curl ${S.status.endpoint}/models`)),

    section('trouble', 'When something goes wrong',
      p('A model that fails stays on the Running page with a reason in plain words. The arrow at the end of its line opens its log, with what the engine printed. The last lines usually say why.'),
      list(
        [h('b', {}, 'Out of memory. '), 'Stop another model, lower the context length, or put fewer layers on the GPU. Other apps using the GPU count too: the meter at the bottom left shows the total.'],
        [h('b', {}, 'It stays on Loading. '), 'Large models can take minutes, and a first start through WSL or Docker takes longer. The words under its line are the engine\'s latest message.'],
        [h('b', {}, 'The engine needs a C compiler. '), 'vLLM and similar engines need one where they run. On Linux or in WSL: ', code('sudo apt install build-essential python3-dev'), '. On a Mac: ', code('xcode-select --install'), '.'],
        [h('b', {}, 'The model is stored as links. '), 'Some engines refuse model folders whose files are links to another place. A copy stored as plain files works.'],
        [h('b', {}, 'An engine shows as not installed. '), 'Press Locate program on the Engines page and choose it. For WSL and Docker engines, the engine has to be installed inside WSL, or Docker has to be running.'],
        [h('b', {}, 'Hugging Face refuses a file. '), 'Accept the model\'s terms on its Hugging Face page, then sign in on the ', link('accounts', 'Accounts'), ' page and start it again.'],
        [h('b', {}, 'An option is not accepted. '), 'After updating an engine, open its line on the Engines page and press Read settings again, then start again.'],
        [h('b', {}, 'Ollama has no settings here. '), 'Ollama decides the context length and other settings itself, and applies its own defaults to every request that comes through the shared address. Change them in Ollama\'s own settings. To choose settings per start, run the same model file with llama.cpp instead: an Ollama model is a GGUF file and shows llama.cpp as an engine.'],
        [h('b', {}, 'Ollama does not list a model. '), 'Ollama is looking in a different models folder. Set Model location in Ollama\'s own settings to the folder that holds its models.'],
        [h('b', {}, 'RoundHouse is not answering. '), 'Open it again from its shortcut. Models that were running are picked up again.'])),

    section('linux', 'On Linux',
      p('The same RoundHouse folder runs on Linux, with the same model files. Engines that only work on Linux are offered there, and the WSL ones are hidden. Settings are kept separately for each system, so paths from one never appear on the other.'),
      steps(
        'Install Node.js on Linux.',
        ['In a terminal, go to the RoundHouse folder on the mounted drive and run ', code('bash install-linux.sh'), ' to add it to the applications menu.'],
        ['Start it from the menu, or with ', code('bash roundhouse.sh'), '.'],
        'The first time, it offers your Windows model folders at the place where Linux mounted the drive. Check them on the Settings page.'),
      p('If the folder chooser cannot open, RoundHouse asks you to type the path. If the drive is mounted read-only, your models still work.')),

    section('mac', 'On a Mac',
      p('RoundHouse is made and tested for macOS automatically, and has not yet been tried by hand on a Mac. If something is wrong, please say so on its GitHub page.'),
      steps(
        'Install Node.js from nodejs.org.',
        ['In the RoundHouse folder, double-click ', code('RoundHouse.command'), '. It opens in your browser, and goes on running when you close the Terminal window.'],
        'If macOS says it could not check the file, close that message, open System Settings, Privacy & Security, scroll down to Security and press Open Anyway. That is needed once, and only when a browser downloaded the folder.'),
      list(
        [h('b', {}, 'Memory. '), 'On Apple silicon the processor and the graphics share one memory. macOS lets the graphics use about two thirds to three quarters of it, so that share is what RoundHouse compares a model with.'],
        [h('b', {}, 'Installing engines. '), 'RoundHouse never asks for your password on a Mac. When an engine has to be compiled, macOS opens its own window to install Apple\'s Command Line Tools. Homebrew is used only when you have it already and the engine\'s own instructions name it.'],
        [h('b', {}, 'Intel Macs. '), 'Most engines publish their Mac program for Apple silicon only. The engine\'s card says so when that is the case.'])),

    section('where', 'Where things are',
      A ? h('div', { class: 'rows where' },
        where('The app', A.app, 'The program, this help, and the launcher.', 'app'),
        where('Engine plug-ins', A.engines, 'One file per engine. A removed engine is kept as name.json.removed.', 'engines'),
        where('Settings', A.config, 'Model folders, engine locations and the settings remembered for each model.', 'data'),
        where('Logs', A.logs, 'One log for every model start. RoundHouse\'s own log is roundhouse.log in the settings folder.', 'logs'),
        where('Engine options', A.options, 'The options read from each engine, and the help text they came from.', 'options'),
        where('Shared address', A.endpoint, 'For other apps on this computer.'),
        A.launcher ? where('Launcher', A.launcher, linux || mac ? 'Starts RoundHouse and opens its window.' : 'What the desktop shortcut runs. make-shortcut.ps1 recreates the shortcut.') : null,
        where('Full reference', A.readme, 'The guide covers using RoundHouse and the plug-in file format in detail.', 'app')) : h('div', { class: 'empty' }, 'Looking up the folders…'),
      S.lib.roots.length ? [h('h3', {}, 'Your model folders'), h('div', { class: 'rows where' }, S.lib.roots.map(r => h('div', {}, h('div', { class: 'grow' }, h('div', { class: 'mono', title: r }, r)), h('button', { class: 'btn quiet', 'aria-label': 'Copy path', onclick: () => copy(r) }, 'Copy'))))] : null,
      installed.length ? [h('h3', {}, 'Installed engines'), h('div', { class: 'rows where' }, installed.map(e => h('div', {}, h('div', { class: 'grow' }, h('div', {}, e.name), h('div', { class: 'mono', title: e.exe || '' }, e.exe || (e.service && e.service.url) || '')),
        h('button', { class: 'btn quiet', 'aria-label': 'Copy path', onclick: () => copy(e.exe || '') }, 'Copy'))))] : null,
      A ? p(`RoundHouse is running on ${A.os === 'mac' ? 'macOS' : A.os === 'linux' ? 'Linux' : 'Windows'} with Node ${A.node}.`) : null));
};

function stopped() { clearInterval(pollTimer); put(document.body, h('div', { class: 'empty', style: { paddingTop: '30vh' } }, h('h3', {}, 'RoundHouse has quit'), h('p', {}, 'Open it again from its shortcut. You can close this window.'))); }

// ---------- keep in step with the server ----------
let pollTimer, misses = 0;
async function poll() {
  let st; try { st = await api('status'); misses = 0; } catch { if (++misses === 4) toast('RoundHouse is not answering. It may have been closed.', true); return; }
  const before = JSON.stringify(S.status.instances.map(i => [i.id, i.status])); const scanned = S.status.scannedAt;
  S.status = st;
  await Promise.all(st.instances.filter(i => i.status === 'starting').map(async i => { try { const r = await api(`instances/${i.id}/logs?from=${S.tails[`n${i.id}`] || ''}`); S.tails[`n${i.id}`] = r.next; const line = r.text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop(); if (line) S.tails[i.id] = line.slice(0, 160); } catch { /* gone */ } }));
  renderMeters();
  const after = JSON.stringify(st.instances.map(i => [i.id, i.status]));
  if (scanned && st.scannedAt !== scanned) { S.lib = await api('library'); if (S.view === 'models' || S.view === 'settings') renderMain(); }
  if (before !== after) {
    renderNav();
    for (const i of st.instances) { const was = (JSON.parse(before).find(b => b[0] === i.id) || [])[1]; if (was === 'starting' && i.status === 'ready') toast(`${i.modelName} is ready`); if (was && was !== 'failed' && i.status === 'failed') toast(`${i.modelName} stopped unexpectedly`, true); }
    if (S.view === 'models' && !sheetClose) renderMain();
    if (S.view === 'chat' && !S.chat.busy && !S.chat.messages.length) renderMain();
  }
  if (S.view === 'running') paintRunning();
  hook('poll', st);
}
window.addEventListener('hashchange', () => { const v = location.hash.slice(1); if (!v || v === S.view || !VIEWS[v]) return; if (S.booted) go(v); else S.view = v; });
// @@FEATURES@@
(async function boot() {
  put(document.getElementById('main'), h('div', { class: 'empty', role: 'status' }, h('p', {}, 'Loading your models and engines…')));
  try { [S.engines, S.lib, S.status] = await Promise.all([api('engines').then(r => r.engines), api('library'), api('status')]); }
  catch (e) { put(document.getElementById('main'), h('div', { class: 'empty' }, h('h3', {}, 'RoundHouse could not start'), h('p', {}, e.message))); return; }
  S.booted = true;
  hook('boot');
  renderNav(); renderMeters(); renderMain();
  // only while the window can be seen: a hidden or minimised window asks nothing, and catches up when shown again
  const seen = fn => () => { if (!document.hidden) fn(); };
  // the next question only after the answer to the last: on a busy computer they would pile up and make it busier
  const single = fn => { let on = false; return async () => { if (on) return; on = true; try { await fn(); } finally { on = false; } }; };
  pollTimer = setInterval(seen(single(poll)), 1500);
  pollDownloads(); setInterval(seen(single(pollDownloads)), 1500);
  setInterval(seen(() => { if (S.view === 'running') paintRunning(); }), 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(); pollDownloads(); } });
  // versions, service addresses and slow "detect" checks arrive a moment later
  let tries = 0; const again = async () => { try { S.engines = (await api('engines')).engines; } catch { return; } if ((S.view === 'engines' || S.view === 'models') && !sheetClose) renderMain(); if (S.engines.some(e => e.checking || e.reading) && ++tries < 200) setTimeout(again, tries < 20 ? 3000 : 15000); };
  setTimeout(again, 2500);
})();
