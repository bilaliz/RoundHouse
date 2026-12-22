'use strict';
// How RoundHouse looks: every ready-made theme can be read in light and in dark, so can every own theme after "Fix it",
// what an imported theme may hold, and that pages take their colours from the variables (docs/DESIGN.md).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const T = require('../../public/features/theme-core');
const PUBLIC = path.join(__dirname, '../../public');
const SIDES = ['light', 'dark'];
const css = f => fs.readFileSync(path.join(PUBLIC, f), 'utf8').replace(/\r\n/g, '\n');
const inBrackets = (text, at) => { let n = 0; for (let i = text.indexOf('{', at); ; i++) { if (text[i] === '{') n++; if (text[i] === '}' && !--n) return i + 1; } };

test('every ready-made theme can be read in light and in dark, each text on every ground it is used on', () => {
  assert.strictEqual(T.READY[0].id, T.START); assert.strictEqual(new Set(T.READY.map(t => t.id)).size, T.READY.length);
  for (const t of T.READY) for (const s of SIDES) {
    const V = T.colours(t, s); assert.ok(T.cleanSix(t[s]), `${t.id} ${s} has its six colours`); assert.strictEqual(V.dark, s === 'dark', `${t.id} ${s} is ${s}`);
    const all = T.pairs(V); for (const k of ['text', 'text-2', 'text-3', 'on-accent', 'yard-text', 'yard-text-2', 'green', 'amber', 'red']) assert.ok(all.some(p => p.text === k), `${k} is measured`);
    const low = all.filter(p => p.ratio < (t.need || 4.5)).map(p => `${p.text} on ${p.ground}: ${p.ratio.toFixed(2)}`);
    assert.deepStrictEqual(low, [], `${t.id} ${s}`); assert.deepStrictEqual(T.problems(t, s), []);
  }
  assert.ok(T.ready('contrast').need >= 7); assert.strictEqual(T.colours(T.ready('night'), 'dark').bg, '#000000');
});

test('falling code never makes the words of the sidebar hard to read, and its theme is dark unless the person chose light', () => {
  const t = T.ready('rain'); for (const s of SIDES) { const V = T.colours(t, s); for (const k of ['yard-text', 'yard-text-2', 'yard-lit', 'yard-hot']) assert.ok(T.contrast(V[k], t.rain.dim) >= 4.5, `${k} (${s}) on a sign`); }
  const own = { id: 'own-abc123', name: 'A', from: 'rain', light: t.light, dark: t.dark };
  for (const theme of ['rain', own.id]) { assert.strictEqual(T.sideOf(T.clean({ theme, own: [own] })), 'dark'); assert.strictEqual(T.sideOf(T.clean({ theme, own: [own], mode: 'light' })), 'light'); assert.ok(T.baseOf(T.find({ theme, own: [own] })).rain); }
  assert.strictEqual(T.sideOf(T.clean({ theme: 'signals' })), 'light', 'any other theme follows the computer');
});

test('green stays green, amber amber and red red in every theme, and chart colours stay as they are', () => {
  const hue = x => (T.toLch(x)[2] * 180 / Math.PI + 360) % 360; const between = (x, a, b, what) => assert.ok(hue(x) >= a && hue(x) <= b && T.toLch(x)[1] > 0.04, `${what}: ${x}, hue ${hue(x).toFixed(0)}`);
  for (const t of T.READY) for (const s of SIDES) { const V = T.colours(t, s); between(V.green, 140, 195, `${t.id} ${s} green`); between(V.amber, 45, 95, `${t.id} ${s} amber`); between(V.red, 20, 45, `${t.id} ${s} red`);
    const start = T.colours(T.READY[0], s); for (const c of ['c1', 'c2', 'c3', 'c4', 'c5']) if (t.id !== 'blueprint') assert.strictEqual(V[c], start[c], `${t.id} ${s} ${c}`); else assert.ok(T.contrast(V[c], V.surface) >= (s === 'dark' ? 3 : 1.8)); }
});

// how a colour looks to an eye without red or green cones (Machado, Oliveira and Fernandes 2009), as OKLab distance times 100
test('the theme for colour-blind eyes keeps works, needs care and failed apart', () => {
  const EYES = [[[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]], [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]]];
  const lin = v => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), back = v => { v = Math.max(0, Math.min(1, v)); return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)).toString(16).padStart(2, '0'); };
  const seen = (x, eye) => { const c = [1, 3, 5].map(i => lin(parseInt(x.slice(i, i + 2), 16))); return '#' + eye.map(m => back(m[0] * c[0] + m[1] * c[1] + m[2] * c[2])).join(''); };
  const far = (a, b) => { const [L, C, H] = T.toLch(a), [l, c, h] = T.toLch(b); return 100 * Math.hypot(L - l, C * Math.cos(H) - c * Math.cos(h), C * Math.sin(H) - c * Math.sin(h)); };
  for (const s of SIDES) { const V = T.colours(T.ready('signals'), s); for (const eye of EYES) for (const [a, b] of [['green', 'amber'], ['green', 'red'], ['amber', 'red']]) { const d = far(seen(V[a], eye), seen(V[b], eye)); assert.ok(d >= 8, `${s}: ${a} and ${b} are ${d.toFixed(1)} apart`); } }
});

test('any six colours can be read after "Fix it", and what was worked out from them too', () => {
  let n = 7; const rnd = () => (n = (n * 48271) % 2147483647) / 2147483647; const any = () => '#' + [0, 0, 0].map(() => Math.floor(rnd() * 256).toString(16).padStart(2, '0')).join('');
  for (let i = 0; i < 120; i++) {
    const six = Object.fromEntries(T.PARTS.map(p => [p, any()])); const t = T.fixAll({ id: 'own-aaaaaa', name: 'x', from: i % 2 ? 'contrast' : 'roundhouse', light: six, dark: six }, 'light');
    assert.deepStrictEqual(T.problems(t, 'light'), [], JSON.stringify(six));
    // on a middling panel no shade of a state word can also be read on its own tint; on the page's grounds it always can
    const low = T.pairs(T.colours(t, 'light')).filter(p => p.ratio < 4.5 && p.ground !== 'its own tint'); assert.deepStrictEqual(low, [], JSON.stringify(t.light));
  }
});

test('"Fix it" moves a colour no further than it must and keeps its hue; the other side can be made from one', () => {
  const own = { id: 'own-aaaaaa', name: 'x', from: 'roundhouse', light: { ...T.ready('roundhouse').light, text: '#a9b8b3', running: '#2f8f6f' }, dark: T.ready('roundhouse').dark };
  assert.deepStrictEqual(T.problems(own, 'light').map(p => [p.part, p.on]), [['text', ['background', 'panels']], ['running', ['sidebar']]]);
  const fixed = T.fix(own, 'light', 'text'); assert.ok(!T.problems(fixed, 'light').some(p => p.part === 'text')); assert.strictEqual(fixed.light.running, '#2f8f6f', 'only the one asked for');
  assert.ok(T.contrast(fixed.light.text, T.colours(fixed, 'light')['surface-3']) < 5, 'no darker than needed');
  for (const t of T.READY) for (const s of SIDES) { const other = s === 'light' ? 'dark' : 'light'; const m = T.counterpart({ ...t, from: t.id }, s); assert.deepStrictEqual(T.problems(m, other), [], `${t.id} from ${s}`); assert.strictEqual(T.colours(m, other).dark, other === 'dark'); assert.deepStrictEqual(m[s], t[s]); }
});

test('an unchanged copy looks exactly like its theme, and a changed colour moves only what comes from it', () => {
  for (const t of T.READY) for (const s of SIDES) assert.deepStrictEqual(T.colours({ from: t.id, light: t.light, dark: t.dark }, s), T.colours(t, s));
  const was = T.colours(T.ready('roundhouse'), 'light'), now = T.colours({ from: 'roundhouse', light: { ...T.ready('roundhouse').light, sidebar: '#403080' }, dark: T.ready('roundhouse').dark }, 'light');
  for (const k of ['surface-2', 'text-2', 'text-3', 'accent-press', 'line']) assert.strictEqual(now[k], was[k], k); assert.notStrictEqual(now['yard-2'], was['yard-2']);
});

test('only known names and strict colours are kept or taken from a shared theme', () => {
  const t = { name: 'Mine', from: 'crimson', light: T.ready('crimson').light, dark: T.ready('crimson').dark };
  assert.deepStrictEqual(T.readShared(T.share(t)), t); assert.deepStrictEqual(T.readShared(T.share(T.ready('night'))).from, 'night');
  const bad = change => { const v = JSON.parse(T.share(t)); change(v); return () => T.readShared(JSON.stringify(v)); };
  for (const c of ['red', '#fff', '#12345', '#1234567', 'url(x)', '#0f5247;}', 'var(--bg)', '#0f5247\n', 5, null, ['#0f5247']]) assert.throws(bad(v => { v.light.text = c; }), /light colours/, String(c));
  assert.throws(bad(v => { v.css = 'x'; }), /does not know/); assert.throws(bad(v => { v.dark.border = '#000000'; }), /does not know/); assert.throws(bad(v => { delete v.dark; }), /dark colours/);
  assert.throws(() => T.readShared(T.share(t).replace('"light"', '"__proto__": {}, "light"')), /does not know/);
  assert.throws(() => T.readShared('x'.repeat(5000)), /too long/); assert.throws(() => T.readShared('hello'), /not a RoundHouse theme/); assert.throws(() => T.readShared(''), /Paste/); assert.throws(() => T.readShared('[]'), /not a RoundHouse theme/);
  assert.strictEqual(T.readShared(T.share({ ...t, name: ` a\u202e\u0000<b>\n${'x'.repeat(90)}` })).name.length, 40, 'a name is short, one line, and only ever shown as text');
  assert.strictEqual(T.readShared(T.share({ ...t, from: 'constructor' })).from, 'signals');

  const own = { id: 'own-abc123', name: 'A', from: 'night', light: t.light, dark: t.dark };
  assert.deepStrictEqual(T.clean({ theme: 'own-abc123', mode: 'dark', size: 'huge', extra: 1, own: [own, own, { ...own, id: '../x' }, { ...own, id: 'own-abc124', dark: { ...t.dark, text: 'red' } }] }),
    { mode: 'dark', size: 'normal', spacing: 'cosy', lettering: 'roundhouse', corners: 'soft', rain: 'moving', own: [own], theme: 'own-abc123' });
  assert.strictEqual(T.clean({ theme: 'own-gone99' }).theme, 'signals'); for (const v of [null, 5, 'x', []]) assert.strictEqual(T.clean(v).mode, 'auto');
});

test('app.css holds the colours RoundHouse starts with, the same as the theme, and the look is set before anything is drawn', () => {
  const text = css('app.css'); const dark = text.indexOf('@media (prefers-color-scheme: dark)'); const read = part => Object.fromEntries([...part.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
  const light = read(text.slice(text.indexOf(':root'), dark)); const night = { ...light, ...read(text.slice(dark, inBrackets(text, dark))) };
  for (const [s, have] of [['light', light], ['dark', night]]) for (const [k, v] of Object.entries(T.colours(T.READY[0], s))) if (k !== 'dark') assert.strictEqual(have[k], v, `--${k} (${s})`);
  const page = css('index.html'); assert.ok(page.indexOf('features/theme-core.js') > 0 && page.indexOf('features/theme-core.js') < page.indexOf('app.css'), 'theme-core.js comes before the style sheet');
});

// A colour written into a page's own styles is one no theme can change.
test('no style file has a fixed colour of its own', () => {
  const files = ['app.css', ...fs.readdirSync(path.join(PUBLIC, 'features')).filter(f => f.endsWith('.css')).map(f => `features/${f}`)]; const found = [];
  for (const f of files) {
    let text = css(f); if (f === 'app.css') text = text.slice(inBrackets(text, text.indexOf('@media (prefers-color-scheme: dark)')));      // after the variables
    text = text.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of text.matchAll(/#[0-9a-f]{3,8}\b(?=[^{}]*\})|\b(?:rgb|hsl|hwb|lab|lch|oklab|oklch)a?\([^)]*\)|(?<=[:\s,(])(?:white|black)(?=[\s,;)}])/gi)) found.push(`${f}: ${m[0]}`);
  }
  for (const f of files.slice(1)) if (/prefers-color-scheme/.test(css(f))) found.push(`${f}: prefers-color-scheme (use [data-mode="dark"], which follows the choice in Settings)`);
  assert.deepStrictEqual(found, [], 'use a variable from the top of public/app.css (docs/DESIGN.md)');
});
