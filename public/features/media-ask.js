// What a picture or video setting is when nobody sets it (spec sections 31 and 34, "usual"), shared by the Videos and
// Pictures tabs, the server (lib/mediausual.js), the plug-in check and the tests.
//
// A plug-in's list, most exact entry first; each setting takes the first entry that fits the model and names it:
//   "usual": [{ "match": "wan2.?1.*1.?3b", "size": "832x480", "steps": 50, "guidance": 3, "source": "https://…" },
//             { "seconds": 4, "fps": 24, "text": { "size": "The model's own size" }, "source": "https://…" }]
// "sizes" lists the sizes the makers name for a model: the page offers them, and any other may still be asked for.
// The answer, as limits carry it: usual { setting: value }, words { setting: what decides }, ours [settings RoundHouse
// itself fills in], offers { sizes }.
(() => {
  const VALUES = ['size', 'seconds', 'fps', 'steps', 'guidance'];
  const SIZE = /^\d{2,5}x\d{2,5}$/;
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const amount = (k, v) => typeof v === 'number' && Number.isFinite(v) && (k === 'guidance' ? v >= 0 : v > 0 && Number.isInteger(v));

  // The reason a plug-in's "usual" is wrong, or null. settings: those this kind of request has.
  function check(list, settings = VALUES) {
    if (!Array.isArray(list) || !list.length || list.length > 60) return '"usual" must be a list such as [{ "match": "wan", "steps": 40, "source": "https://…" }].';
    const badPattern = typeof module === 'object' && module.exports ? require('../../lib/startpresets/field').badPattern : () => null;
    for (const [i, e] of list.entries()) {
      const at = `"usual" entry ${i + 1}`; if (!isObj(e)) return `${at} must be an object.`;
      const odd = Object.keys(e).find(k => !['match', 'text', 'sizes', 'source', ...settings].includes(k)); if (odd) return `${at} has "${odd}", which RoundHouse does not know. It knows match, ${settings.join(', ')}, text, sizes and source.`;
      if (e.match != null) { const why = badPattern(e.match); if (why) return `${at}: "match" ${why}.`; }
      for (const k of settings) if (e[k] != null && !(k === 'size' ? typeof e[k] === 'string' && SIZE.test(e[k]) : amount(k, e[k]))) return `${at}: "${k}" must be ${k === 'size' ? 'a size such as "832x480"' : k === 'guidance' ? 'a number' : 'a whole number'}.`;
      if (e.sizes != null && !(Array.isArray(e.sizes) && e.sizes.length && e.sizes.length <= 30 && e.sizes.every(s => typeof s === 'string' && SIZE.test(s)))) return `${at}: "sizes" must be a list such as ["832x480"].`;
      if (e.text != null && !(isObj(e.text) && Object.keys(e.text).length && Object.entries(e.text).every(([k, v]) => settings.includes(k) && typeof v === 'string' && v.trim() && v.length <= 60))) return `${at}: "text" must say in at most 60 characters what decides a setting, such as { "size": "The start picture's shape" }.`;
      if (typeof e.source !== 'string' || !/^https:\/\/\S+$/.test(e.source)) return `${at} needs "source": the https page of the engine's makers that says so.`;
      if (!e.text && !e.sizes && !settings.some(k => e[k] != null)) return `${at} says nothing about any setting.`;
    }
    return null;
  }
  // What a list says for a model known by these names: { usual, words, offers }.
  function pick(list, names) {
    const low = (names || []).filter(Boolean).map(n => String(n).toLowerCase().slice(0, 300)); const usual = {}, words = {}, offers = {};
    for (const e of list || []) {
      if (e.match != null && !low.some(n => new RegExp(e.match).test(n))) continue;
      for (const k of VALUES) if (usual[k] == null && words[k] == null) { if (e[k] != null) usual[k] = e[k]; else if (e.text && e.text[k]) words[k] = e.text[k]; }
      if (e.sizes && !offers.sizes) offers.sizes = e.sizes.slice();
    }
    return { usual, words, offers };
  }

  // ---- the box on the page ----
  const NOBODY = { size: "The model's own size", seconds: "The model's own length", fps: "The model's own speed", steps: "The model's own number", guidance: "The model's own strength" };
  const LADDER = { seconds: [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 60], fps: [8, 12, 16, 24, 25, 30, 48, 60], steps: [1, 2, 4, 8, 10, 15, 20, 25, 30, 40, 50, 75, 100], guidance: [0, 1, 2, 3, 3.5, 4, 5, 6, 7, 8, 10, 15] };
  const show = (k, v) => (k === 'size' ? String(v).replace('x', ' × ') : String(v));
  // The values offered for a setting: useful ones within the limits, the engine's own, and the ends a plug-in states.
  function choices(k, { range = null, usual = null, sizes = null, own = '', stated = true } = {}) {
    if (k === 'size') { const l = (sizes || []).slice(); if (usual && !l.includes(usual)) l.unshift(usual); return l.map(s => { const [w, x] = s.split('x').map(Number); return [s, [w === x ? 'Square' : w > x ? 'Wide' : 'Tall', s === usual && own].filter(Boolean).join(', ')]; }); }
    const [lo, hi] = range || [0, Infinity]; const set = new Set((LADDER[k] || []).filter(n => n >= lo && n <= hi));
    if (typeof usual === 'number' && usual >= lo && usual <= hi) set.add(usual);
    const ends = range && stated; if (ends && hi <= { seconds: 60, fps: 120, steps: 200, guidance: 30 }[k]) set.add(hi);
    if (ends && lo > 0) set.add(lo);
    return [...set].sort((a, b) => a - b).map(n => [String(n), n === usual ? own : ends && n === hi ? 'The most it takes' : '']);
  }
  // A labelled box that shows the engine's own value until the person changes it. get and set hold only what the person
  // chose: '' while the box shows the engine's own. who: the engine's name; from: 'engine' or 'ours'.
  function box(k, { label, title = '', get, set, usual = null, words = null, ours = false, who = 'the engine', range = null, stated = true, sizes = null, term = null }) {
    const has = usual != null && usual !== ''; const own = has ? String(usual) : ''; const mark = ours ? 'RoundHouse asks for this' : `${who}'s own`;
    const id = `try-usual-${k}`; const note = h('small', { class: 'try-usual', id });
    // words too long for the box stand under it instead of being cut off
    const long = !has && words && words.length > 30;
    const paint = () => put(note, get() === '' ? (has ? mark : long ? words : null) : has ? `${mark}: ${show(k, own)}` : null);
    const take = v => { const t = String(v).trim(); set(has && t === own ? '' : t); paint(); };
    const input = h('input', { class: 'field', value: get() !== '' ? get() : own, placeholder: has ? mark : (!long && words) || NOBODY[k] || `${who} decides`, inputMode: k === 'size' ? 'text' : k === 'guidance' ? 'decimal' : 'numeric', 'aria-label': label, 'aria-describedby': id,
      title: [title, range && `From ${range[0].toLocaleString('en-US')} to ${range[1].toLocaleString('en-US')}.`, !has && words ? `Now: ${words}.` : ''].filter(Boolean).join(' '),
      oninput: e => take(e.target.value), onfocus: e => { if (get() === '' && e.target.select) e.target.select(); }, onblur: e => { if (get() === '') e.target.value = own; } });
    const items = choices(k, { range, usual, sizes, own: mark, stated }); paint();
    const field = items.length > 1 && typeof combo === 'function' ? combo(input, items, v => { input.value = v; take(v); }, { label }) : input;
    const el = h('label', { class: 'try-field' }, label, field, note); return term ? explained(el, term) : el;
  }

  const out = { VALUES, check, pick, choices, NOBODY, box };
  if (typeof module === 'object' && module.exports) module.exports = out; else window.SBAsk = out;
})();
