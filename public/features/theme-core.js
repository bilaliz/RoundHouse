'use strict';
// How RoundHouse looks: the ready-made themes, every colour worked out from six, contrast, and what may be kept.
// No page and no server in here: the browser loads it first of all, in <head> (so the page is never drawn in the wrong
// colours), the server checks what it keeps with it (lib/features/theme.js), and the tests measure every theme with it.
// docs/DESIGN.md says what a page must do so that themes work.
(function (root, make) { const made = root.SBTheme || make(); if (typeof module === 'object' && module.exports) module.exports = made; else root.SBTheme = made; })(typeof window === 'object' ? window : globalThis, () => {
  // ---- colour sums ----
  const HEX = /^#[0-9a-f]{6}$/;
  const rgb = x => [1, 3, 5].map(i => parseInt(x.slice(i, i + 2), 16));
  const hex = c => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  const lin = v => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const lum = x => { const [r, g, b] = rgb(x).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * t)); };   // t = 0: a, 1: b
  const alpha = (x, a) => `rgba(${rgb(x).join(', ')}, ${a})`;
  // "rgba(r, g, b, a)" laid over a ground, as one colour
  const over = (soft, ground) => { const m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(soft); return m ? mix(ground, hex([+m[1], +m[2], +m[3]]), +m[4]) : soft; };
  // OKLCH: lightness, colourfulness and hue as the eye sees them, so a shade can change without its hue changing
  const toLch = x => { const [r, g, b] = rgb(x).map(lin);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(A, B), Math.atan2(B, A)]; };
  const fromLch = ([L, C, H]) => { for (let c = C; ; c = c < 0.004 ? 0 : c * 0.94) {                                  // less colourful until a screen can show it
    const A = c * Math.cos(H), B = c * Math.sin(H); const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    const out = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
    if (c === 0 || out.every(v => v > -0.0005 && v < 1.0005)) return hex(out.map(v => { v = Math.max(0, Math.min(1, v)); return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055); })); } };
  // the shade closest to a colour that passes: the same hue, lighter or darker. null when none does
  const nearest = (x, ok) => { if (ok(x)) return x; const [L, C, H] = toLch(x);
    for (let d = 0.005; d <= 1.005; d += 0.005) { const t = [L - d, L + d].map(l => fromLch([Math.max(0, Math.min(1, l)), C, H])).filter(ok); if (t.length) return t[0]; }
    return null; };

  // ---- the six colours a person chooses, for light and for dark; everything else is worked out from them ----
  const PARTS = ['sidebar', 'background', 'panels', 'text', 'buttons', 'running'];
  const NEED = 4.5;
  // state words, charts and code keep their hues in every theme; only their shade moves, and only when it must
  const STATE = { light: { green: '#17733f', amber: '#8f5400', red: '#c0301d' }, dark: { green: '#6cd69b', amber: '#f0b85a', red: '#ff8a75' } };
  const CHART = { light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac'], dark: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b'] };
  const CODE = { light: { k: '#a626a4', s: '#3d8b3c', c: '#74747a', n: '#a06a00', f: '#0b66c2', p: '#c4402f' }, dark: { k: '#d38cf0', s: '#9fd47e', c: '#93939c', n: '#f0b860', f: '#72aef7', p: '#f08a7e' } };
  // which chosen colours a worked-out one comes from: a theme's own hand-set value holds only while these are untouched
  const FROM = { 'surface-2': ['panels', 'text'], 'surface-3': ['panels', 'text'], 'text-2': ['text', 'panels', 'background'], 'text-3': ['text', 'panels', 'background'], line: ['text', 'panels'], 'line-strong': ['text', 'panels'],
    'accent-press': ['buttons'], 'accent-soft': ['buttons', 'panels', 'background'], 'on-accent': ['buttons'], green: ['panels', 'background', 'text'], amber: ['panels', 'background', 'text'], red: ['panels', 'background', 'text'], 'red-soft': ['panels', 'background', 'text'],
    'yard-2': ['sidebar'], 'yard-text': ['sidebar'], 'yard-text-2': ['sidebar'], 'yard-line': ['sidebar'], 'yard-hot': ['sidebar'], c1: ['panels'], c2: ['panels'], c3: ['panels'], c4: ['panels'], c5: ['panels'] };

  // Every colour variable of the page (without the "--"), from six colours. base: the theme they started from, and its six.
  function derive(six, { fixed = {}, was = null, need = NEED, quick = false } = {}) {   // quick: only what problems() measures
    const V = {}; const strong = need > NEED;
    const set = (k, make) => { V[k] = k in fixed && (!was || (FROM[k] || PARTS).every(p => was[p] === six[p])) ? fixed[k] : make(); return V[k]; };
    const { background, panels, text, sidebar } = six;
    const dark = lum(panels) < 0.18, far = lum(text) > lum(panels) ? '#000000' : '#ffffff';
    V.bg = background; V.surface = panels; V.text = text;
    // a step towards the text, as long as the text stays readable on it; else a step away from it
    const step = (...ts) => { for (const t of ts) { const g = mix(panels, text, t); if (contrast(g, text) >= need) return g; } return mix(panels, far, ts[0]); };
    set('surface-2', () => step(dark ? 0.045 : 0.045, 0.02)); set('surface-3', () => step(dark ? 0.12 : 0.12, 0.06, 0.03));
    const grounds = [V.bg, V.surface, V['surface-2'], V['surface-3']]; const worst = (x, gs = grounds) => Math.min(...gs.map(g => contrast(x, g)));
    // quieter text: as far from the main text as it can go and still be read everywhere
    const quieter = want => { for (let t = 0.6; t > 0; t -= 0.01) { const x = mix(text, panels, t); if (worst(x) >= want) return x; } return text; };
    if (!quick) { set('text-2', () => quieter(strong ? 9 : 5.8)); set('text-3', () => quieter(strong ? need + 0.2 : 4.6)); }
    set('line', () => alpha(text, strong ? 0.4 : 0.11)); set('line-strong', () => alpha(text, strong ? 0.75 : 0.26));
    V.accent = six.buttons;
    set('on-accent', () => (contrast('#ffffff', V.accent) >= need ? '#ffffff' : (x => (contrast(x, V.accent) >= need ? x : contrast('#ffffff', V.accent) > contrast('#000000', V.accent) ? '#ffffff' : '#000000'))(fromLch([0.2, Math.min(0.04, toLch(V.accent)[1]), toLch(V.accent)[2]]))));
    set('accent-press', () => mix(V.accent, lum(V['on-accent']) > lum(V.accent) ? '#000000' : '#ffffff', 0.24));
    const soft = [alpha(V.accent, dark ? 0.14 : 0.09), alpha(V.accent, 0.05), alpha(far, 0.12)];
    set('accent-soft', () => soft.find(s => [V.bg, V.surface].every(g => contrast(V.accent, over(s, g)) >= need)) || soft[2]);
    // the words for how something is: green, amber, red, readable on every ground and on their own tint
    if (!quick) for (const k of ['green', 'amber', 'red']) set(k, () => nearest(STATE[dark ? 'dark' : 'light'][k], x => worst(x, [V.bg, V.surface, V['surface-2'], mix(V.surface, x, 0.18)]) >= need) || nearest(STATE[dark ? 'dark' : 'light'][k], x => worst(x, [V.bg, V.surface, V['surface-2']]) >= need) || text);
    V.red = V.red || text; set('red-soft', () => (a => a.find(s => contrast(V.red, over(s, V.surface)) >= need) || alpha(far, 0.1))([alpha(V.red, dark ? 0.12 : 0.08), alpha(V.red, 0.04)]));
    V['on-red'] = contrast('#ffffff', V.red) >= need ? '#ffffff' : contrast('#000000', V.red) >= contrast('#ffffff', V.red) ? '#000000' : '#ffffff';
    // the yard: the sidebar and what is running
    V.yard = sidebar; const [yl, yc, yh] = toLch(sidebar);
    set('yard-text', () => { const light = fromLch([0.955, Math.min(yc, 0.018), yh]), ink = fromLch([0.2, Math.min(yc, 0.03), yh]); const best = [light, ink].sort((a, b) => contrast(b, sidebar) - contrast(a, sidebar))[0];
      return contrast(best, sidebar) >= Math.max(need, 5.5) ? best : contrast('#ffffff', sidebar) >= contrast('#000000', sidebar) ? '#ffffff' : '#000000'; });
    const yt = V['yard-text'], yFar = lum(yt) > lum(sidebar) ? '#000000' : '#ffffff';
    set('yard-2', () => { for (const t of [0.12, 0.08, 0.05]) { const g = mix(sidebar, yt, t); if (contrast(g, yt) >= Math.max(need, 5.5) && contrast(g, six.running) >= Math.min(need, contrast(sidebar, six.running))) return g; } return mix(sidebar, yFar, 0.16); });
    V['yard-lit'] = six.running;
    if (quick) return V;
    set('yard-text-2', () => { for (let t = 0.45; t > 0; t -= 0.01) { const x = mix(yt, sidebar, t); if (worst(x, [sidebar, V['yard-2']]) >= (strong ? need : 5)) return x; } return yt; });
    set('yard-line', () => alpha(yt, strong ? 0.5 : 0.17));
    set('yard-hot', () => nearest(lum(sidebar) < 0.18 ? '#ff8a75' : '#a3200f', x => contrast(x, sidebar) >= need) || yt);
    V['yard-edge'] = contrast(sidebar, V.bg) < 1.05 ? V['yard-line'] : 'rgba(0, 0, 0, 0)';                         // a line where the yard would melt into the ground
    V['yard-press'] = mix(yt, yFar === '#000000' ? '#ffffff' : '#000000', 0.7);
    // what floats, what dims the page behind it, and what is shown on a picture
    const sh = dark ? '#000000' : text;
    V['shadow-2'] = dark ? '0 8px 24px rgba(0, 0, 0, 0.3)' : `0 4px 16px ${alpha(sh, 0.07)}`; V['shadow-3'] = `${dark ? '0 24px 64px rgba(0, 0, 0, 0.5)' : `0 16px 48px ${alpha(sh, 0.07)}`}, 0 0 0 1px ${alpha(text, strong ? 0.75 : dark ? 0.12 : 0.08)}`;
    V.scrim = 'rgba(0, 0, 0, 0.45)'; V.shade = 'rgba(0, 0, 0, 0.62)'; V['on-shade'] = '#ffffff';
    V['log-bg'] = dark ? mix(V.bg, '#000000', 0.45) : fromLch([0.19, Math.min(yc, 0.02), yh]); V['log-text'] = mix('#ffffff', V['log-bg'], 0.14);
    // charts keep their colours; one that a panel would swallow moves just far enough to be seen
    CHART[dark ? 'dark' : 'light'].forEach((c, i) => set(`c${i + 1}`, () => (contrast(c, V.surface) >= (dark ? 3 : 1.8) ? c : nearest(c, x => contrast(x, V.surface) >= 3) || c)));
    for (const [k, c] of Object.entries(CODE[dark ? 'dark' : 'light'])) V[`code-${k}`] = nearest(c, x => worst(x, [V.surface, V.bg]) >= need) || text;
    V.dark = dark;
    return V;
  }

  // ---- the ready-made themes ----
  const six = (sidebar, background, panels, text, buttons, running) => ({ sidebar, background, panels, text, buttons, running });
  const MONO = '"Cascadia Mono", "SF Mono", Consolas, ui-monospace, monospace', YARD_RAIN = { 'yard-2': '#0a3016', 'yard-text': '#b4ffc6', 'yard-text-2': '#67e08a', 'yard-line': 'rgba(25, 245, 90, 0.22)' };
  const READY = [                                                                 // the first is the one everybody starts with
    { id: 'signals', name: 'Clear signals', say: 'Blue and orange, chosen for colour-blind eyes',
      light: six('#16263f', '#eceff4', '#ffffff', '#141c28', '#0a5cab', '#ffb454'), dark: six('#101b2e', '#151b25', '#1e2632', '#e9eef6', '#7fbcff', '#ffb454'),
      // teal-green, ochre and vermilion differ in blueness and in lightness as well as in hue
      fixed: { light: { green: '#0b4a43', amber: '#835e07', red: '#8a0000' }, dark: { green: '#5fe0cf', amber: '#ffd36b', red: '#ff8160' } } },
    { id: 'roundhouse', name: 'Roundhouse', say: 'Locomotive green with signal amber',
      light: six('#0f4238', '#edf0ef', '#ffffff', '#13201d', '#0f5247', '#f5c451'), dark: six('#0c2a24', '#16211f', '#1d2a27', '#eaf1ee', '#8fd6c1', '#f5c451'),
      fixed: { light: { 'surface-2': '#f4f6f5', 'surface-3': '#e1e7e4', 'text-2': '#4b5a56', 'text-3': '#5b6964', line: 'rgba(19, 32, 29, 0.11)', 'line-strong': 'rgba(19, 32, 29, 0.24)', 'accent-press': '#0a3d35', 'accent-soft': 'rgba(15, 82, 71, 0.09)', 'yard-2': '#17554a', 'yard-line': 'rgba(230, 242, 238, 0.16)', 'yard-text': '#e6f2ee', 'yard-text-2': '#a9c8bf', 'yard-hot': '#ff8a75' },
        dark: { 'surface-2': '#243330', 'surface-3': '#2f413d', 'text-2': '#aebdb8', 'text-3': '#9bada6', line: 'rgba(234, 241, 238, 0.1)', 'line-strong': 'rgba(234, 241, 238, 0.24)', 'accent-press': '#aee4d3', 'accent-soft': 'rgba(143, 214, 193, 0.13)', 'on-accent': '#0b2620', 'yard-2': '#174238', 'yard-line': 'rgba(230, 242, 238, 0.16)', 'yard-text': '#e6f2ee', 'yard-text-2': '#a9c8bf', 'yard-hot': '#ff8a75' } } },
    { id: 'ballast', name: 'Ballast', say: 'Quiet stone greys, no colour field',
      light: six('#e3e3e0', '#f3f3f1', '#fdfdfc', '#232322', '#3b3b39', '#7d4a00'), dark: six('#1b1b1a', '#222221', '#2a2a28', '#e6e6e2', '#d5d4cd', '#e8c27a') },
    { id: 'crimson', name: 'Crimson and cream', say: 'Carriage crimson, cream panels, brass lamps',
      light: six('#6a1523', '#eadfc9', '#fbf5e6', '#2d1713', '#4a2a1f', '#f3c65f'), dark: six('#4d0f1b', '#211214', '#2d1a1b', '#f6e9d3', '#e8cd94', '#f3c65f'),
      fixed: { light: { 'yard-text': '#fbf0d9' }, dark: { 'yard-text': '#fbf0d9' } } },
    { id: 'blueprint', name: 'Blueprint', say: 'White lines on drawing-office blue',
      light: six('#1c4587', '#dbe6f3', '#f5f9fe', '#10264a', '#1c4f9e', '#ffd873'), dark: six('#0a2450', '#0f2f66', '#153a7a', '#edf4ff', '#a9d4ff', '#ffd873'),
      fixed: { light: { line: 'rgba(28, 69, 135, 0.22)', 'line-strong': 'rgba(28, 69, 135, 0.45)' }, dark: { line: 'rgba(237, 244, 255, 0.2)', 'line-strong': 'rgba(237, 244, 255, 0.42)' } } },
    { id: 'shunter', name: 'Yard shunter', say: 'Warning yellow by day, black and yellow by night',
      light: six('#f4bd17', '#e9e9e6', '#ffffff', '#191917', '#1f1f1c', '#0d3c91'), dark: six('#2a2411', '#181817', '#232321', '#f1f0ea', '#f7cb45', '#ffc91f') },
    { id: 'night', name: 'Night run', say: 'True black for OLED screens, lamp-gold buttons',
      light: six('#000000', '#dedad1', '#faf8f2', '#17150f', '#5a3f00', '#ffc545'), dark: six('#000000', '#000000', '#000000', '#e9e7e1', '#ffcf66', '#ffc545'),
      fixed: { dark: { 'surface-2': '#121110', 'surface-3': '#211f1c', 'yard-2': '#211f1c', line: 'rgba(233, 231, 225, 0.17)', 'line-strong': 'rgba(233, 231, 225, 0.34)' } } },
    // a black screen of falling green code (theme-rain.js), its leading sign almost white. On its light side the same screen
    // stands beside green-striped printer paper; "Match this computer" shows the dark side, which is what it is chosen for
    { id: 'rain', name: 'Code rain', say: 'Matrix green on black, with falling code', prefers: 'dark', display: MONO, rain: { dim: '#0c4a20', bright: '#00a838', head: '#d6ffe0' },
      light: six('#000000', '#dce8da', '#f6fbf4', '#0b2011', '#00591f', '#dcffe4'), dark: six('#000000', '#030805', '#08120b', '#b4f7c4', '#19f55a', '#dcffe4'),
      fixed: { light: YARD_RAIN, dark: { ...YARD_RAIN, line: 'rgba(25, 245, 90, 0.17)', 'line-strong': 'rgba(25, 245, 90, 0.36)' } } },
    { id: 'contrast', name: 'High contrast', say: 'Every word at least 7 to 1, firm lines', need: 7,
      light: six('#000000', '#ffffff', '#ffffff', '#000000', '#00309c', '#ffe14d'), dark: six('#000000', '#000000', '#0a0a0a', '#ffffff', '#ffe14d', '#ffe14d') }];
  const START = READY[0].id;
  const ready = id => READY.find(t => t.id === id) || null;
  const baseOf = theme => (theme.from ? ready(theme.from) || READY[0] : theme);       // the ready-made theme an own one started from

  // All variables of a theme on one side ('light' or 'dark'). An own theme keeps what its start set by hand, wherever
  // the colours that comes from are still the same.
  function colours(theme, side, quick) {
    const base = baseOf(theme);
    return derive(theme[side], { fixed: (base.fixed || {})[side], was: base[side], need: base.need, quick });
  }

  // ---- is it readable ----
  // Every pair of text and ground the page uses. Used by the tests, and it is what "Fix it" makes true.
  function pairs(V) {
    const out = []; const on = (k, ...gs) => { for (const [name, g] of gs) out.push({ text: k, ground: name, ratio: contrast(V[k], g) }); }; const g = (...ks) => ks.map(k => [k, V[k]]);
    for (const k of ['text', 'text-2', 'text-3']) on(k, ...g('bg', 'surface', 'surface-2', 'surface-3'));
    on('accent', ...g('bg', 'surface'), ['accent-soft on surface', over(V['accent-soft'], V.surface)], ['accent-soft on bg', over(V['accent-soft'], V.bg)]);
    on('on-accent', ...g('accent', 'accent-press'));
    for (const k of ['green', 'amber', 'red']) on(k, ...g('bg', 'surface', 'surface-2'), ['its own tint', mix(V.surface, V[k], 0.18)]);
    on('red', ['red-soft', over(V['red-soft'], V.surface)]); on('on-red', ...g('red')); on('log-text', ...g('log-bg'));
    for (const k of ['yard-text', 'yard-text-2', 'yard-lit']) on(k, ...g('yard', 'yard-2'));
    on('yard-hot', ...g('yard'));
    on('yard', ...g('yard-text', 'yard-press'));
    for (const k of Object.keys(V).filter(x => x.startsWith('code-'))) on(k, ...g('surface', 'bg'));
    return out;
  }
  // the colours a person chose that cannot be read where they are used: [{ part, on: [parts], ratio }]
  function problems(theme, side) {
    const s = theme[side], V = colours(theme, side, true); const out = [];
    const check = (part, list) => { const low = list.map(([p, g]) => [p, contrast(s[part], g)]).filter(x => x[1] < NEED); if (low.length) out.push({ part, on: [...new Set(low.map(x => x[0]))], ratio: Math.min(...low.map(x => x[1])) }); };
    check('text', [['background', V.bg], ['panels', V.surface], ['panels', V['surface-2']], ['panels', V['surface-3']]]);
    check('buttons', [['background', V.bg], ['background', over(V['accent-soft'], V.bg)], ['panels', V.surface], ['panels', over(V['accent-soft'], V.surface)]]);
    check('running', [['sidebar', V.yard], ['sidebar', V['yard-2']]]);
    return out;
  }
  const withPart = (theme, side, part, value) => ({ ...theme, [side]: { ...theme[side], [part]: value } });
  // The nearest shade of one part that makes the problems it is in go away; the other colour of the pair moves when it cannot
  function fix(theme, side, part) {
    const mine = p => p.part === part || p.on.includes(part);
    const v = nearest(theme[side][part], x => !problems(withPart(theme, side, part, x), side).some(mine));
    if (v) return withPart(theme, side, part, v);
    if (part === 'text' || part === 'buttons') return fix(withPart(theme, side, 'background', mix(theme[side].panels, theme[side].background, 0.06)), side, part);   // no shade is readable on both grounds: they come together
    let t = theme; for (const p of problems(theme, side).filter(mine)) t = fix(t, side, p.part);
    return t;
  }
  const fixAll = (theme, side) => { let t = theme; for (let i = 0; i < 6; i++) { const p = problems(t, side); if (!p.length) break; t = fix(t, side, p[0].part); } return t; };
  // The other side made from this one: the same hues, turned round
  function counterpart(theme, side) {
    const to = side === 'light' ? 'dark' : 'light'; const s = theme[side]; const at = (x, L, max) => { const [, c, h] = toLch(x); return fromLch([L, Math.min(c, max), h]); };
    const hue = toLch(s.background)[1] > 0.012 ? s.background : s.sidebar; const yl = toLch(s.sidebar)[0];
    const made = to === 'dark'
      ? { sidebar: yl > 0.6 && toLch(s.sidebar)[1] > 0.1 ? s.sidebar : at(s.sidebar, Math.min(0.27, yl * 0.75), 0.12), background: at(hue, 0.225, 0.03), panels: at(hue, 0.27, 0.032), text: at(s.text, 0.95, 0.012), buttons: at(s.buttons, 0.82, 0.13), running: s.running }
      : { sidebar: yl > 0.6 ? s.sidebar : at(s.sidebar, 0.35, 0.12), background: at(hue, 0.95, 0.014), panels: at(hue, 0.992, 0.004), text: at(s.text, 0.23, 0.025), buttons: at(s.buttons, 0.41, 0.14), running: s.running };
    return fixAll({ ...theme, [to]: made }, to);
  }

  // ---- what is kept: known names and strict colours only ----
  const CHOICES = { mode: ['auto', 'light', 'dark'], size: ['normal', 'small', 'large', 'larger'], spacing: ['cosy', 'compact'], lettering: ['roundhouse', 'system', 'easy'], corners: ['soft', 'square', 'round'], rain: ['moving', 'still'] };   // the first is the start value
  const MOST_OWN = 40, MOST_NAME = 40, MOST_TEXT = 4096;
  const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const cleanSix = v => { if (!plain(v)) return null; const out = {}; for (const p of PARTS) { const x = Object.hasOwn(v, p) && typeof v[p] === 'string' ? v[p].toLowerCase() : ''; if (!HEX.test(x)) return null; out[p] = x; } return out; };
  const cleanName = v => (typeof v === 'string' ? v.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MOST_NAME).trim() : '');
  const cleanOwn = v => { if (!plain(v) || typeof v.id !== 'string' || !/^own-[a-z0-9]{6,20}$/.test(v.id)) return null; const light = cleanSix(v.light), dark = cleanSix(v.dark); if (!light || !dark) return null;
    return { id: v.id, name: cleanName(v.name) || 'My colours', from: ready(v.from) ? v.from : START, light, dark }; };
  function clean(v) {
    v = plain(v) ? v : {}; const out = {}; for (const [k, list] of Object.entries(CHOICES)) out[k] = list.includes(v[k]) ? v[k] : list[0];
    const seen = new Set(); out.own = (Array.isArray(v.own) ? v.own : []).map(cleanOwn).filter(t => t && !seen.has(t.id) && seen.add(t.id)).slice(0, MOST_OWN);
    out.theme = ready(v.theme) || out.own.some(t => t.id === v.theme) ? v.theme : START;
    return out;
  }
  const find = (look, id = look.theme) => ready(id) || look.own.find(t => t.id === id) || READY[0];

  // A theme as text to give to someone, and back. Anything that is not exactly this is refused, in words.
  const share = t => JSON.stringify({ 'roundhouse-theme': 1, name: t.name, from: t.from || t.id, light: t.light, dark: t.dark }, null, 1);
  function readShared(text) {
    const no = why => { throw new Error(why); };
    if (typeof text !== 'string' || !text.trim()) no('Paste the text of a theme first.');
    if (text.length > MOST_TEXT) no('This is too long to be a RoundHouse theme.');
    let v; try { v = JSON.parse(text.trim().replace(/^\uFEFF/, '')); } catch { no('This is not a RoundHouse theme. Copy the whole text, from the first { to the last }.'); }
    if (!plain(v) || v['roundhouse-theme'] !== 1) no('This is not a RoundHouse theme.');
    const odd = Object.keys(v).find(k => !['roundhouse-theme', 'name', 'from', 'light', 'dark'].includes(k)) || ['light', 'dark'].flatMap(s => Object.keys(plain(v[s]) ? v[s] : {})).find(k => !PARTS.includes(k));
    if (odd !== undefined) no('This theme holds something RoundHouse does not know, so it was not added.');
    for (const s of ['light', 'dark']) if (!cleanSix(v[s])) no(`One of its ${s} colours is missing or is not written like #0f5247, so it was not added.`);
    return { name: cleanName(v.name) || 'Shared theme', from: typeof v.from === 'string' && ready(v.from) ? v.from : START, light: cleanSix(v.light), dark: cleanSix(v.dark) };
  }

  // ---- size and shape ----
  const SIZE = { small: 0.9, normal: 1, large: 1.15, larger: 1.3 };
  const CORNERS = { square: ['0px', '0px', '0px'], soft: ['6px', '8px', '8px'], round: ['12px', '16px', '18px'] };
  const SYSTEM = 'system-ui, -apple-system, "Segoe UI", "Noto Sans", sans-serif';
  // fonts made for, or recommended to, people with dyslexia; only one that is already on the computer is used
  const EASY = ['Atkinson Hyperlegible Next', 'Atkinson Hyperlegible', 'OpenDyslexic', 'Lexend', 'Verdana', 'Trebuchet MS'];
  const easy = EASY.map(f => `"${f}"`).join(', ') + ', sans-serif';
  const LETTERS = { roundhouse: null, system: [SYSTEM, SYSTEM], easy: [easy, easy] };

  // ---- on the page ----
  const KEEP = 'roundhouse-look';
  const canvas = () => typeof document === 'object' && document.documentElement && document.documentElement.style && typeof document.documentElement.style.setProperty === 'function';
  const darkHere = () => { try { return matchMedia('(prefers-color-scheme: dark)').matches; } catch { return false; } };
  // the side to show: the person's choice; without one, what the theme is made for, else the computer's setting
  const sideOf = (look, theme = find(look)) => (look.mode === 'auto' ? baseOf(theme).prefers || (darkHere() ? 'dark' : 'light') : look.mode);
  // sets a theme's colours on one element, for the page or for a small picture of it
  const paint = (el, V) => { for (const [k, v] of Object.entries(V)) if (k !== 'dark') el.style.setProperty(`--${k}`, v); el.style.colorScheme = V.dark ? 'dark' : 'light'; };
  const zoomOf = look => Math.max(0.9, Math.min(SIZE[look.size], Math.max(1, (typeof innerWidth === 'number' ? innerWidth : 1200) / 320)));   // never fewer than 320 to lay a page out in
  // side: shown for a moment while the other side's colours are being changed (Settings)
  function show(look, side) {
    if (!canvas()) return; const el = document.documentElement, s = side || sideOf(look), V = colours(find(look), s), base = baseOf(find(look));
    paint(el, V); el.setAttribute('data-mode', V.dark ? 'dark' : 'light'); el.setAttribute('data-spacing', look.spacing);
    CORNERS[look.corners].forEach((r, i) => el.style.setProperty(['--r-s', '--r-m', '--r-l'][i], r));
    const f = LETTERS[look.lettering] || (base.display ? [null, base.display] : null); for (const [i, k] of ['--font', '--display'].entries()) { if (f && f[i]) el.style.setProperty(k, f[i]); else el.style.removeProperty(k); }
    el.style.setProperty('--zoom', String(zoomOf(look)));
  }
  const kept = () => { try { return clean(JSON.parse(localStorage.getItem(KEEP))); } catch { return clean(null); } };
  const keep = look => { try { localStorage.setItem(KEEP, JSON.stringify(look)); } catch { /* private window: RoundHouse still has it */ } };
  const T = { PARTS, NEED, READY, START, CHOICES, MOST_OWN, MOST_TEXT, EASY, KEEP, HEX, contrast, mix, over, nearest, toLch, derive, colours, pairs, problems, fix, fixAll, counterpart, clean, cleanSix, cleanName, cleanOwn, find, ready, baseOf, share, readShared, sideOf, paint, show, zoomOf, kept, keep };
  if (canvas()) try { show(kept()); } catch { /* the style sheet's own colours stay */ }
  return T;
});
