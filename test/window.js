'use strict';
// RoundHouse's window without a browser, for tests: the real app.js with every feature, as the hub serves it, run over a
// small stand-in for the page (elements, classes, attributes, simple selectors, events). It draws nothing and has no
// layout; it answers "which rows, buttons and words does this screen have, and what does pressing one do".
const vm = require('vm');

const matchOne = (el, s) => {
  if (!(el instanceof El)) return false;
  const re = /([.#]?[\w-]+)|\[([\w-]+)(?:([~^*$]?)=["']?([^"'\]]*)["']?)?\]|:not\(([^)]*)\)|:([\w-]+)|\*/g; let m;
  while ((m = re.exec(s))) {
    if (m[1]) { const c = m[1][0]; if (c === '.' ? !el.classList.contains(m[1].slice(1)) : c === '#' ? el.id !== m[1].slice(1) : el.tagName.toLowerCase() !== m[1].toLowerCase()) return false; }
    else if (m[2]) { const v = el.getAttribute(m[2]); if (v == null || (m[4] !== undefined && (m[3] === '^' ? !v.startsWith(m[4]) : m[3] === '*' ? !v.includes(m[4]) : v !== m[4]))) return false; }
    else if (m[5]) { if (matchOne(el, m[5])) return false; }
    else if (m[6]) { const sib = el.parentNode ? el.parentNode.children : [el]; if (m[6] === 'first-child' ? sib[0] !== el : m[6] === 'last-child' ? sib[sib.length - 1] !== el : m[6] === 'focus' ? doc.activeElement !== el : true) return false; }
  }
  return true;
};
const matches = (el, sel) => sel.split(',').some(one => { const parts = one.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/); let at = el;
  if (!matchOne(at, parts.pop())) return false;
  while (parts.length) { let p = parts.pop(); if (p === '>') { p = parts.pop(); at = at.parentNode; if (!matchOne(at, p)) return false; continue; } do at = at.parentNode; while (at && !matchOne(at, p)); if (!at) return false; }
  return true; });
let doc;
class Node0 { constructor() { this.parentNode = null; } get nodeType() { return 1; } get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === doc.documentElement; } remove() { const p = this.parentNode; if (p) { p.childNodes.splice(p.childNodes.indexOf(this), 1); this.parentNode = null; } } }
class Txt extends Node0 { constructor(t) { super(); this.data = String(t); } get nodeType() { return 3; } get textContent() { return this.data; } }
class El extends Node0 {
  constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.childNodes = []; this.attrs = {}; this.on = {}; this.hidden = false; this.disabled = false; const at = k => 'data-' + String(k).replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    this.dataset = new Proxy({}, { get: (_, k) => (typeof k === 'string' && at(k) in this.attrs ? this.attrs[at(k)] : undefined), set: (_, k, v) => { this.attrs[at(k)] = String(v); return true; }, has: (_, k) => at(k) in this.attrs, deleteProperty: (_, k) => delete this.attrs[at(k)] }); this.value = ''; this.checked = false; this.scrollTop = 0; this.id = '';
    this.style = { setProperty() {}, removeProperty() {} };
    const cls = () => (this.attrs.class || '').split(/\s+/).filter(Boolean); const put = a => { this.attrs.class = a.join(' '); };
    this.classList = { contains: c => cls().includes(c), add: (...c) => put([...new Set([...cls(), ...c])]), remove: (...c) => put(cls().filter(x => !c.includes(x))), toggle: (c, on) => { const has = cls().includes(c); const want = on === undefined ? !has : !!on; if (want !== has) put(want ? [...cls(), c] : cls().filter(x => x !== c)); return want; } }; }
  get className() { return this.attrs.class || ''; } set className(v) { this.attrs.class = v; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : k === 'id' && this.id ? this.id : k === 'aria-label' && this.ariaLabel ? this.ariaLabel : null; }
  hasAttribute(k) { return this.getAttribute(k) != null; } removeAttribute(k) { delete this.attrs[k]; }
  get children() { return this.childNodes.filter(n => n instanceof El); } get firstChild() { return this.childNodes[0] || null; } get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; } get firstElementChild() { return this.children[0] || null; }
  get nextSibling() { const p = this.parentNode; return p ? p.childNodes[p.childNodes.indexOf(this) + 1] || null : null; }
  get nextElementSibling() { const k = this.parentNode ? this.parentNode.children : []; return k[k.indexOf(this) + 1] || null; } get previousElementSibling() { const k = this.parentNode ? this.parentNode.children : []; return k[k.indexOf(this) - 1] || null; } get lastElementChild() { return this.children[this.children.length - 1] || null; }
  add(list, at) { for (const x of list) { if (x == null) continue; const n = x instanceof Node0 ? x : new Txt(x); if (n instanceof El && n.tagName === '#FRAGMENT') { this.add([...n.childNodes], at); continue; } n.remove(); n.parentNode = this; if (at == null) this.childNodes.push(n); else this.childNodes.splice(at++, 0, n);
    if (this.tagName === 'SELECT' && n instanceof El && (n.selected || this.childNodes.length === 1)) this.value = n.value; if (this.tagName === 'TEXTAREA' && !this.value) this.value = n.textContent; } }
  append(...k) { this.add(k); } appendChild(k) { this.add([k]); return k; } prepend(...k) { this.add(k, 0); } insertBefore(k, b) { this.add([k], b ? this.childNodes.indexOf(b) : null); return k; }
  after(...k) { const p = this.parentNode; if (p) p.add(k, p.childNodes.indexOf(this) + 1); } before(...k) { const p = this.parentNode; if (p) p.add(k, p.childNodes.indexOf(this)); } replaceWith(...k) { this.before(...k); this.remove(); }
  replaceChildren(...k) { for (const c of [...this.childNodes]) c.remove(); this.add(k); }
  get textContent() { return this.childNodes.map(n => n.textContent).join(''); } set textContent(v) { this.replaceChildren(...(v === '' || v == null ? [] : [String(v)])); }
  set innerHTML(v) { throw new Error('innerHTML is never used in this window'); }
  all(out = []) { for (const c of this.children) { out.push(c); c.all(out); } return out; }
  querySelectorAll(s) { return this.all().filter(e => matches(e, s)); } querySelector(s) { for (const c of this.childNodes) { if (!(c instanceof El)) continue; if (matches(c, s)) return c; const d = c.querySelector(s); if (d) return d; } return null; } matches(s) { return matches(this, s); }
  closest(s) { let n = this; while (n && !matches(n, s)) n = n.parentNode; return n; } contains(n) { while (n) { if (n === this) return true; n = n.parentNode; } return false; }
  addEventListener(t, f) { (this.on[t] = this.on[t] || []).push(f); } removeEventListener(t, f) { this.on[t] = (this.on[t] || []).filter(x => x !== f); }
  fire(type, more = {}) { const e = { type, target: this, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...more }; for (let n = this; n && !e.stopped; n = n.parentNode) { e.currentTarget = n; for (const f of [...(n.on[type] || [])]) f(e); } return e; }
  click() { if (!this.disabled) this.fire('click'); } focus() { doc.activeElement = this; } blur() { doc.activeElement = doc.body; } select() {} setSelectionRange() {} scrollIntoView() {} scrollTo() {} animate() { return { finished: Promise.resolve(), cancel() {} }; }
  getBoundingClientRect() { return { top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20 }; }
  // typing: the value, then the event the page listens for
  enter(v) { this.value = v; this.fire('input'); this.fire('change'); }
}

// A kept-alive connection the hub closed (after 5 idle seconds) just as a busy test reused it is asked once more, as a
// browser does. Only for reads; a hub that has gone away still fails.
const again = ask => ask().catch(e => { if (e.cause && e.cause.code === 'ECONNRESET') return ask(); throw e; });

async function openWindow(hub, { view = 'models' } = {}) {
  doc = Object.assign(new El('#document'), { hidden: false, cookie: '' });
  doc.documentElement = new El('html'); doc.body = new El('body'); doc.head = new El('head'); doc.documentElement.append(doc.head, doc.body); doc.activeElement = doc.body;
  Object.assign(doc, { createElement: t => new El(t), createElementNS: (_, t) => new El(t), createTextNode: t => new Txt(t), createDocumentFragment: () => new El('#fragment'), getElementById: id => { const find = n => { for (const c of n.childNodes) { if (!(c instanceof El)) continue; if (c.id === id) return c; const d = find(c); if (d) return d; } return null; }; return find(doc.documentElement); },
    querySelectorAll: s => doc.documentElement.querySelectorAll(s), querySelector: s => doc.documentElement.querySelector(s) });
  for (const id of ['nav', 'address', 'meters', 'main', 'sheet-root', 'toasts']) { const e = new El('div'); e.id = id; doc.body.append(e); }
  const store = new Map(); const timers = new Set(); const errors = [];
  const storage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), key: i => [...store.keys()][i] ?? null, get length() { return store.size; } };
  const later = fn => (f, ms, ...a) => { const t = fn(() => { if (fn === setTimeout) timers.delete(t); try { const r = f(...a); if (r && r.catch) r.catch(e => errors.push(e)); } catch (e) { errors.push(e); } }, ms); timers.add(t); return t; };
  const w = { document: doc, location: { hash: `#${view}`, href: hub.base, origin: hub.base, search: '', pathname: '/', reload() {} }, history: { replaceState() {}, pushState() {} }, localStorage: storage, sessionStorage: storage,
    navigator: { language: 'en-US', userAgent: 'test', clipboard: { writeText: async () => {} } }, innerWidth: 1200, innerHeight: 800, devicePixelRatio: 1, performance, URL, URLSearchParams, Blob, AbortController, TextDecoder, TextEncoder, crypto: globalThis.crypto, FormData, Headers, Response,
    fetch: (u, o = {}) => { const ask = () => fetch(new URL(u, hub.base), { ...o, headers: { ...(o.headers || {}), 'X-RoundHouse-Key': hub.key } }); return !o.method || o.method === 'GET' ? again(ask) : ask(); },
    setTimeout: later(setTimeout), setInterval: later(setInterval), clearTimeout, clearInterval, requestAnimationFrame: f => w.setTimeout(f, 0), cancelAnimationFrame: clearTimeout, queueMicrotask,
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }), getComputedStyle: () => ({ getPropertyValue: () => '' }), CSS: { escape: s => String(s) }, btoa, atob, addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} }, IntersectionObserver: class { observe() {} disconnect() {} unobserve() {} }, MutationObserver: class { observe() {} disconnect() {} }, Node: Node0, HTMLElement: El, Element: El, Event: class { constructor(t) { this.type = t; } }, CustomEvent: class { constructor(t) { this.type = t; } },
    console: { ...console, error: (...a) => errors.push(a[a.length - 1] instanceof Error ? a[a.length - 1] : new Error(a.join(' '))) } };
  w.window = w; w.self = w; w.globalThis = w;
  vm.createContext(w);
  const js = await (await fetch(`${hub.base}/app.js`, { headers: { 'X-RoundHouse-Key': hub.key } })).text();
  vm.runInContext(js, w, { filename: 'app.js' });
  const get = code => vm.runInContext(code, w);
  const until = async (fn, what = 'the window', ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}. ${errors.map(e => e.stack || e).slice(0, 2).join('\n')}\n${doc.body.textContent.slice(-600)}`); await new Promise(r => setTimeout(r, 15)); } };
  await until(() => get('S.booted'), 'the window to load');
  const sheet = () => doc.querySelector('.sheet');
  return { w, doc, get, until, errors, sheet, text: () => (sheet() || doc.getElementById('main')).textContent,
    button: (label, root = sheet() || doc.getElementById('main')) => root.querySelectorAll('button').find(b => (typeof label === 'string' ? b.textContent === label || b.getAttribute('aria-label') === label : label.test(b.textContent) || label.test(b.getAttribute('aria-label') || ''))),
    row: flag => (sheet() || doc.body).querySelector(`[data-flag="${flag}"]`),
    close: () => { for (const t of timers) { clearTimeout(t); clearInterval(t); } timers.clear(); } };
}
module.exports = { openWindow, again };
