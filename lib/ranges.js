'use strict';
// Sensible values for every setting that takes a number (spec section 41): its lowest and highest, the steps between
// them, and what a special value means ("-1, no limit").

// ---- the plug-in's own "ranges": only numbers the engine's makers document ----
const OF = ['model.context', 'model.layers', 'cpu.cores', 'cpu.threads', 'gpu.count', 'context'];
const UNITS = ['tokens', 'GB', 'MB', 'seconds', 'share', 'layers', 'threads'];
const FIELDS = ['min', 'max', 'step', 'values', 'unit', 'special'];
const num = n => typeof n === 'number' && Number.isFinite(n);
const plainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
// What is wrong with a plug-in's "ranges", as the end of the sentence 'Its "ranges" …', or null.
function checkPlugin(r) {
  if (!plainObject(r)) return 'must be an object with one entry per setting, such as { "--threads": { "min": 1, "max": 64 } }.';
  for (const [flag, e] of Object.entries(r)) {
    const bad = why => `has "${flag}", which ${why}`;
    if (!/^(?:-{1,2})?[A-Za-z0-9][\w.-]*=?$/.test(flag)) return bad('is not a setting\'s name. Use the engine\'s own name for it, such as "--threads".');
    if (!plainObject(e)) return bad('must be an object, such as { "min": 1, "max": 64 }.');
    const odd = Object.keys(e).find(k => !FIELDS.includes(k));
    if (odd) return bad(`has "${odd}", which RoundHouse does not know. It knows ${FIELDS.join(', ')}.`);
    if (!Object.keys(e).length) return bad('says nothing. Give its lowest ("min"), its highest ("max"), or leave the setting out.');
    if (e.min != null && !num(e.min)) return bad('has a "min" that is not a number. Write it without quotes, such as 1.');
    if (e.max != null && !num(e.max)) {
      const m = e.max;
      if (!plainObject(m) || !OF.includes(m.of)) return bad(`has a "max" that must be a number, or { "of": one of ${OF.join(', ')} }.`);
      const k = Object.keys(m).find(x => !['of', 'times', 'min', 'max'].includes(x));
      if (k) return bad(`has a "max" with "${k}". Beside "of" it can have "times", "min" and "max".`);
      for (const x of ['times', 'min', 'max']) if (m[x] != null && !num(m[x])) return bad(`has a "max" whose "${x}" is not a number.`);
      if (m.times != null && m.times <= 0) return bad('has a "max" whose "times" must be above 0.');
      if (num(m.min) && num(m.max) && m.min > m.max) return bad('has a "max" whose own "min" is above its "max".');
    }
    if (num(e.min) && num(e.max) && e.min >= e.max) return bad(`has a "min" (${e.min}) that is not below its "max" (${e.max}).`);
    if (e.step != null && !(num(e.step) && e.step > 0)) return bad('has a "step" that must be a number above 0.');
    if (e.values != null) {
      if (!Array.isArray(e.values) || !e.values.length || e.values.length > 40 || !e.values.every(v => num(v) || (typeof v === 'string' && /^[^\s\u0000-\u001f]{1,60}$/.test(v)))) return bad('must list its "values" as 1 to 40 numbers or words, such as [1, 2, 4].');
      const out = e.values.find(v => num(v) && ((num(e.min) && v < e.min) || (num(e.max) && v > e.max)));
      if (out !== undefined) return bad(`lists the value ${out}, which is outside its own "min" and "max". A value with a meaning of its own, such as -1, belongs in "special".`);
    }
    if (e.unit != null && !UNITS.includes(e.unit)) return bad(`has a "unit" RoundHouse does not know. Use ${UNITS.join(', ')}, or leave it out.`);
    if (e.special != null && (!plainObject(e.special) || !Object.keys(e.special).length || !Object.entries(e.special).every(([k, v]) => /^\S{1,40}$/.test(k) && typeof v === 'string' && v.trim() && v.length <= 80 && !/[\u0000-\u001f]/.test(v)))) return bad('must give each "special" value a few plain words (up to 80 letters), such as { "-1": "no limit" }.');
  }
  return null;
}

// ---- what the help says ----
// Only wording that states a limit counts: a number that merely stands in the text ("fits a 12-16 GB card", "e.g. 6-8")
// must not become one. When a reading does not hold together (two different ranges, or a default outside it) there is
// none, and the next rule decides.
const NUM = '-?(?:\\d{1,3}(?:,\\d{3})+(?!\\d)|\\d+)(?:\\.\\d+)?%?';
const TO = '\\s*(?:\\.{2,3}=?|–|-|to|and)\\s*';
const END = '(?=\\s*(?:[(\\[;:)\\]]|[.,](?!\\d)|$))';
const val = s => Number(String(s).replace(/[,%]/g, ''));
const clean = d => String(d || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').replace(/2\s?(?:\*\*|\^)\s?(\d+)(?:\s*-\s*1\b)?/g, (all, p) => (+p <= 53 ? String(2 ** +p - (/-\s*1$/.test(all) ? 1 : 0)) : all)).trim();
const pair = (a, b, more = {}) => { const min = val(a), max = val(b); return min < max ? { min, max, ...more } : null; };

const VALUE_RANGE = new RegExp(`^[\\[<{(]?(${NUM})(?:\\.{2,3}=?| ?to ?|-)(${NUM})[\\]>})]?$`);
const ITEM_RANGE = new RegExp(`^(${NUM})\\s*(?:\\.{2,3}=?|–|-)\\s*(${NUM})$`);
const ITEM_WORDS = new RegExp(`^(${NUM}) to (${NUM})$`);
const ITEM_NAMED = new RegExp(`^(?:the )?(?:valid |allowed |accepted )?(?:range|values?)(?: is| are)?:? ?(?:of |from |between )?(${NUM})${TO}(${NUM})$`, 'i');
const ITEM_BETWEEN = new RegExp(`^(${NUM}) (<=?) \\w+ (<=?) (${NUM})$`);
const BETWEEN_SIGNS = new RegExp(`(?<![\\w.<>=-])(${NUM} <=? \\w+ <=? ${NUM})${END}`);
const ITEM_ONE = new RegExp(`^(>=|≥|>|<=|≤|<|at least|min(?:imum)?:?|at most|max(?:imum)?:?) ?(${NUM})$`, 'i');
const one = (op, n) => (/^(>=|≥|at least|min)/i.test(op) ? { min: val(n) } : op === '>' ? { min: val(n), minOpen: true } : /^(<=|≤|at most|max)/i.test(op) ? { max: val(n) } : { max: val(n), maxOpen: true });
function fromItem(s, alone) {
  let m = s.match(ITEM_RANGE) || s.match(ITEM_NAMED) || (alone && s.match(ITEM_WORDS)); if (m) return pair(m[1], m[2]);
  m = s.match(ITEM_BETWEEN); if (m) return pair(m[1], m[4], { ...(m[2] === '<' ? { minOpen: true } : {}), ...(m[3] === '<' ? { maxOpen: true } : {}) });
  m = s.match(ITEM_ONE); return m ? one(m[1], m[2]) : null;
}
const INTERVAL = new RegExp(`([\\[(])\\s*(${NUM})\\s*[,;]\\s*(${NUM})\\s*([\\])])`, 'g');
const NAMED = new RegExp(`\\b(?:range|values?)(?: (?:is|are|from|of|between|in))*:? (${NUM})${TO}(${NUM})(?: ?(?:px|pixels|tokens|seconds|ms|MiB|MB|GiB|GB))?${END}`, 'i');
const BETWEEN = new RegExp(`(?:^|[,:(] ?|\\b(?:be|is|are|value|values|number|anything) )(?:between (${NUM}) and (${NUM})|from (${NUM}) to (${NUM}))${END}`, 'i');
const BARE = new RegExp(`, (${NUM}) to (${NUM})${END}`);
const DOTS = new RegExp(`(?<![\\w.:-])(${NUM})\\.\\.=?(${NUM})${END}`, 'g');
const COMPARE = new RegExp(`(?<![-=<>])(>=|≥|>|<=|≤|<) ?(${NUM})${END}`, 'g');
const MUST = new RegExp(`\\bmust (?:be|stay) (?:(at least|at most|>=|<=|>|<) ?|(greater than|above|more than) |(no more than|less than or equal to) |(no less than|greater than or equal to) )(${NUM})${END}`, 'i');
function readLimits(o, d) {
  const v = String(o.value || '').trim().match(VALUE_RANGE); if (v) { const r = pair(v[1], v[2]); if (r) return r; }
  for (const m of d.matchAll(INTERVAL)) {
    const mixed = (m[1] === '[') !== (m[4] === ']'); const before = d.slice(0, m.index);
    if (mixed || /\b(in|range|interval)(?: the)?(?: (?:range|interval))?(?: of)?:? ?$/i.test(before)) { const r = pair(m[2], m[3], { ...(m[1] === '(' ? { minOpen: true } : {}), ...(m[4] === ')' ? { maxOpen: true } : {}) }); if (r) return r; }
  }
  const within = d.match(BETWEEN_SIGNS); if (within) { const r = fromItem(within[1]); if (r) return r; }
  let half = null;
  for (const g of d.matchAll(/\(([^()]*)\)|\[([^[\]]*)\]/g)) {
    const items = (g[1] ?? g[2]).split(/[;,]\s+/).map(s => s.trim()); const own = items.filter(s => !/^default/i.test(s));
    for (const s of own) { const r = fromItem(s, own.length === 1); if (r && (r.min == null || r.max == null) && own.length > 1) continue; if (r && r.min != null && r.max != null) return r; if (r) half = { ...(half || {}), ...r }; }
  }
  if (half) return half;
  let m = d.match(NAMED); if (m) return pair(m[1], m[2]);
  const at = re => { const x = d.match(re); return x && !/\bdefault:? ?$/i.test(d.slice(0, x.index)) ? x : null; };
  if ((m = at(BETWEEN))) return pair(m[1] ?? m[3], m[2] ?? m[4]);
  if ((m = at(BARE))) return pair(m[1], m[2]);
  const dots = [...d.matchAll(DOTS)].map(x => pair(x[1], x[2])).filter(Boolean);
  if (dots.length) return new Set(dots.map(x => `${x.min} ${x.max}`)).size === 1 ? dots[0] : null;
  if ((m = d.match(MUST))) return one(m[1] || (m[2] ? '>' : m[3] ? '<=' : '>='), m[5]);
  if (/\bmust be (?:a |an )?(?:positive|nonzero)\b|^(?:a )?positive (?:whole )?(?:number|integer)\b/i.test(d)) return { min: 0, minOpen: true };
  if (/\bmust (?:be |not be )?(?:a )?(?:non-?negative|negative)\b/i.test(d) && !/must be (?:a )?negative/i.test(d)) return { min: 0 };
  // "strength >= 0 (0 = off)": about this setting only when its own part of the sentence names no other one
  for (const c of d.matchAll(COMPARE)) {
    const clause = d.slice(0, c.index).split(/[.;:(]\s?/).pop();
    if (/(^|\s)--?[a-z]|\b(when|if|where|unless|needs?|requires?|once|only|for|with|while|value|set)\b|[A-Z]\w* ?$|[<>=] ?$|\b\w+_\w+\b/.test(clause)) continue;
    return one(c[1], c[2]);
  }
  return null;
}

// "0 = off", "-1 for unrestricted", "0 disables": what one value means, in the engine's own few words.
const VERBS = 'disables?|uses?|keeps?|means|turns?|lets|takes|leaves|retains|reads|cancels|puts|never|is';
const STATES = 'disabled|disable|off|none|never|unlimited|infinite|infinity|immediate|auto|no limit';
const FORMS = [
  new RegExp(`(?<![\\w.*/+<>=-]|[<>=] )(${NUM})(?: or (${NUM}))? ?(?:=|—) ?([^,;()\\[\\]—]+)`, 'g'),
  new RegExp(`(?<![\\w.*/+<>=-]|[<>=] )(-1|0(?:\\.0+)?)()(?: \\(default\\))?(?:: | - )([^,;()\\[\\]—]+)`, 'g'),
  new RegExp(`(?<![\\w.*/+<>=-]|[<>=] )(${NUM})()(?:,)? ((?:${VERBS}|${STATES})\\b[^,;()\\[\\]—]*)`, 'g'),
  /(?<![\w.*/+<>=-]|[<>=] |default:? )(-1|0)() (?:for |to )([^,;()[\]—]+)/g,
];
function specialsOf(d) {
  const r = d.match(/\buse (?:a )?(random seed) for (-1)\b/i); const out = r ? { '-1': r[1] } : {};
  for (const [k, re] of FORMS.entries()) for (const m of d.matchAll(re)) {
    let t = m[3].replace(/\.(\s.*)?$/, '').replace(/ - .*$/, '').replace(/[`"]/g, '').replace(/:.*$/, '').trim();
    if (k === 2) t = t.replace(/^(means|is) /i, '');
    if (!/^[A-Za-z]/.test(t) || t.length > 45 || t.split(' ').length > 8 || /^default(s|ed)?$/i.test(t)) continue;
    for (const n of [m[1], m[2]]) if (n) { const key = String(val(n)); if (!(key in out)) out[key] = t; }
  }
  return out;
}
// "Values: - 0: generic output - 1: error …", "0-normal, 1-medium, 2-high", "low(-1), normal(0), medium(1)": every value
// has a name. At least three in a row, the default among them.
function namedValues(d, def) {
  const tidy = s => s.trim().replace(/ -$/, '').trim();
  for (const list of [[...d.matchAll(/(?<![\w.>])(-?\d+) ?[-:=] ?([A-Za-z][^,;()]*?)(?= - -?\d|[,;()]|\.(?:\s|$)|$)/g)].map(m => [+m[1], tidy(m[2])]), [...d.matchAll(/\b([a-z]+)\((-?\d+)\)/g)].map(m => [+m[2], m[1]])]) {
    const run = list.filter(([n], i) => list.findIndex(([x]) => x === n) === i);
    if (run.length >= 3 && run.every(([n], i) => !i || n === run[i - 1][0] + 1) && run.every(([, t]) => t.length <= 40) && (def == null || run.some(([n]) => n === def))) return run;
  }
  return null;
}
const isNum = s => s != null && s !== '' && /^-?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?$/i.test(String(s).trim());
// The default as a number, or null. whisper.cpp writes it first and in square brackets: "[4      ] number of threads".
function defaultOf(o) {
  if (isNum(o.default)) return Number(o.default);
  const m = o.default == null && String(o.desc || '').match(/^(?:N )?\[(-?\d+(?:\.\d+)?) *\] /); return m ? Number(m[1]) : null;
}
// What an option's own help says: { min, max, minOpen, maxOpen, step, special, named }, each only when it is said.
function fromHelp(o) {
  const d = clean(o.desc); const def = defaultOf(o); const special = specialsOf(d); const named = namedValues(d, def);
  let r = named ? null : readLimits(o, d);
  // a default that does not fit shows the range is about something else, unless the default is itself a special value
  if (r && def != null && (def < r.min || def > r.max) && !(String(def) in special) && !(def < 0 && /\bnegative\b|\bunset\b/i.test(d))) r = null;
  const mul = d.match(/\bmultiple of (\d+)\b/i); const step = mul && +mul[1] > 1 ? +mul[1] : null;
  if (step && !(r && r.min != null) && /\bnon-?zero multiple\b/i.test(d)) r = { ...(r || {}), min: step };
  return { ...(r || {}), ...(step ? { step } : {}), special, named };
}

// ---- units, and values in words ----
const G = 1073741824;
function unitOf(o, n) {
  const v = String(o.value || '').replace(/[[\]<>{}()]/g, '').split('|')[0].trim().toLowerCase(); const d = String(o.desc || '').replace(/\s+/g, ' ');
  if (/(^|-)ms$/.test(n) || v === 'ms' || /\bin milliseconds\b|\bmilliseconds between\b/i.test(d)) return 'ms';
  if (/(^|-)(mib|mb)$/.test(n) || /^(mib|mb)$|\bin mb$/.test(v)) return 'MB';
  if (/(^|-)(gib|gb)$/.test(n) || /^(gib|gb)$/.test(v)) return 'GB';
  if (/(^|-)bytes$/.test(n) || v === 'bytes') return 'bytes';
  if (/(^|-)(seconds|secs?|s)$/.test(n) && n !== 's' || /^(seconds|secs?)$/.test(v) || /^s$/.test(v) && /\bseconds\b|\btimeout|\bwait\b/i.test(d)) return 'seconds';
  if (/(^|-)(percent|pct)$/.test(n) || v === 'percent') return 'percent';
  if (/(^|-)tokens?$/.test(n) || v === 'tokens') return 'tokens';
  if (v === 'usd' || /\bin US dollars\b/.test(d)) return 'usd';
  if (/\b(?:N|number of) (?:\w+ )?layers\b/i.test(d.slice(0, 160)) || v === 'layers') return 'layers';
  if (/\bin (?:MiB|MB)\b|\bMiB of\b/.test(d)) return 'MB';
  if (/\bin (?:GiB|GB)\b|\(in GiB\)/.test(d)) return 'GB';
  if (/\bin bytes\b|\(bytes\)/i.test(d)) return 'bytes';
  if (/\bin seconds\b|\(in seconds\)|^(?:max(?:imum)? |min(?:imum)? )?seconds\b|\b(?:after|every|for|than|least|most|last) (?:N|S|SECONDS) seconds\b|\btimeout in seconds|\bnumber of seconds\b/i.test(d)) return 'seconds';
  if (/\bin tokens\b|\bnumber of (?:\w+ )?tokens\b|^(?:maximum|minimum|the most) (?:\w+ )?tokens\b|\bat most N (?:\w+ )?tokens\b|\b(?:last|first|every|least) N (?:\w+ )?tokens\b/i.test(d)) return 'tokens';
  if (/(^|-)(share|fraction|ratio|probability|utilization)$/.test(n) || /\b(share|fraction) of\b|\bprobability\b/i.test(d.slice(0, 80))) return 'share';
  return null;
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const clock = s => (s <= 0 ? '' : s % 86400 === 0 ? plural(s / 86400, 'day') : s % 3600 === 0 ? plural(s / 3600, 'hour') : s % 60 === 0 ? plural(s / 60, 'minute') : s < 60 ? plural(s, 'second') : '');
const K = n => (n >= 1048576 ? (n % 1048576 ? `${+(n / 1048576).toFixed(2)}M` : `${n / 1048576}M`) : `${n / 1024}K`);
function inWords(n, unit) {
  if (n <= 0) return '';
  if (unit === 'tokens') return n >= 1024 && n % 1024 === 0 ? `${K(n)} tokens` : '';
  if (unit === 'seconds') return clock(n);
  if (unit === 'ms') return n >= 1000 && n % 1000 === 0 ? clock(n / 1000) : '';
  if (unit === 'MB') return n >= 1024 && n % 1024 === 0 ? `${n / 1024} GB` : '';
  if (unit === 'bytes') return n % G === 0 ? `${n / G} GB` : n % 1048576 === 0 ? `${n / 1048576} MB` : n % 1024 === 0 ? `${n / 1024} KB` : '';
  return '';
}

// ---- the steps between two ends ----
const T = require('./typical');
const ports = require('./port');
const MOST = 12;                                              // the steps kept before the default and the plug-in's own values join
const tidyNum = n => +Number(n).toPrecision(12);
const text = n => { const x = tidyNum(n); const s = String(x); return /e/.test(s) ? x.toFixed(12).replace(/\.?0+$/, '') : s; };
const uniq = a => [...new Set(a.map(tidyNum))].sort((x, y) => x - y);
// At most `most` values, the ends and the ones in keep always among them, the others evenly spread.
function thin(list, most, keep = []) {
  const all = uniq(list); if (all.length <= most) return all;
  const must = new Set([all[0], all[all.length - 1], ...keep.filter(k => all.includes(k))]); const rest = all.filter(n => !must.has(n)); const room = Math.max(0, most - must.size);
  const picked = room ? Array.from({ length: Math.min(room, rest.length) }, (_, i) => rest[Math.floor((i + 0.5) * rest.length / Math.min(room, rest.length))]) : [];
  return uniq([...must, ...picked]);
}
const NICE = [1, 2, 2.5, 5];
function even(min, max, whole) {
  const span = max - min; const p = 10 ** Math.floor(Math.log10(span / 10)); const steps = [...NICE.map(n => n * p), 10 * p].filter(s => !whole || Number.isInteger(tidyNum(s)));
  const s = steps.find(x => span / x <= 10.001) || steps[steps.length - 1] || 1; const out = [min];
  for (let n = Math.ceil(tidyNum(min / s)) * s; n < max; n += s) if (n > min) out.push(n);
  return uniq([...out, max]);
}
// Doubling from the lowest to the highest: 0 or 1, 2, 4 … or, for multiples of a step, step, 2 steps, 4 steps …
function doubling(min, max, step = 1) {
  const out = [min]; let n = step;
  while (n <= min) n *= 2;
  for (; n < max; n *= 2) out.push(n);
  out.push(max); return uniq(out);
}
const TIMES = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 28800, 86400, 259200, 604800];
const WHOLE = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128];
function between(min, max, { unit, whole, step }) {
  if (step) { const a = Math.ceil(min / step) * step, b = Math.floor(max / step) * step; const n = (b - a) / step + 1; return uniq([min, max, ...(n <= 13 ? Array.from({ length: Math.max(0, n) }, (_, i) => a + i * step) : whole && b / step >= 32 ? doubling(Math.max(a, 0), b, step) : even(a, b, whole))].filter(x => x >= min && x <= max)); }
  if (whole && max === 100 && min <= 1) return uniq([min, ...even(0, max, true).filter(n => n > min)]);
  if (whole && max - min <= 12) return Array.from({ length: Math.floor(max - min) + 1 }, (_, i) => min + i);
  if (unit === 'seconds' || unit === 'ms') { const f = unit === 'ms' ? 1000 : 1; return uniq([min, ...(f === 1 ? [] : [50, 100, 250, 500]), ...TIMES.map(t => t * f), max].filter(t => t >= min && t <= max)); }
  if (unit === 'threads') return uniq([min, ...WHOLE.filter(n => n > min && n < max), ...(max >= 6 ? [Math.round(max / 2)] : []), max]);
  if (whole && min > 0 && min % 64 === 0 && max % 64 === 0 && max / min <= 8) { let s = 64; while ((max - min) / s > 11) s *= 2; return uniq([...Array.from({ length: Math.floor((max - min) / s) + 1 }, (_, i) => min + i * s), max]); }
  if (['MB', 'bytes', 'tokens'].includes(unit) && min > 0 && max / min >= 4) return doubling(min, max);
  if (whole && max >= 32 && !['percent', 'share', 'layers'].includes(unit) && min >= 0 && (min === 0 || max / min >= 16)) return max <= 128 ? uniq([min, ...WHOLE.filter(n => n > min && n < max), max]) : doubling(min, max);
  return even(min, max, whole);
}
// Carried on in the same way, doubling, from a to b (without a).
const onward = (a, b) => { const out = []; for (let n = a * 2; n < b; n *= 2) out.push(n); return [...out, b]; };
// Rule 6: nothing is known but the kind of number and the default. Common values around it, never called limits.
function around(def, unit, whole) {
  const base = { seconds: T.SECONDS, ms: [50, 100, 250, 500, 1000, 2000, 5000, 10000, 30000], MB: T.MB.slice(0, 7), GB: T.GB, bytes: [0.0625, 0.25, 1, 4, 16, 64, 256, 1024].map(m => m * 1048576),
    tokens: T.doubles(64, 16384), usd: [0, 0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 15], percent: [5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100], share: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1], layers: [0, 8, 16, 24, 32, 48, 64], threads: WHOLE.slice(0, 9) }[unit] || null;
  if (unit === 'percent') return uniq([...base, ...(def > 0 && def <= 100 ? [def] : [])]);
  if (unit === 'share' && (def == null || (def >= 0 && def <= 1))) return base;
  if (def == null || def <= 0) return base || (whole ? [...(def === 0 ? [0] : []), 1, 2, 4, 8, 16, 32, 64] : [0, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2]);
  if (!whole && (unit === 'seconds' || unit === 'ms') && def >= 1) whole = true;
  if (!whole && def > 0.2 && def <= 1) return uniq([def, 0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]);
  if (!whole) return def < 1 ? uniq([def / 10, def / 5, def / 2, def, def * 2, def * 5, def * 10]) : uniq([0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].map(x => def * x));
  if (unit === 'seconds' || unit === 'ms') { const all = unit === 'ms' ? between(10, 3600000, { unit, whole }) : TIMES; return uniq([def, ...all.filter(t => t >= def / 20 && t <= def * 20)]); }
  if (unit === 'tokens' && def >= 1024) { const p = 2 ** Math.round(Math.log2(def)); return uniq([def, ...[0.0625, 0.125, 0.25, 0.5, 1, 2, 4, 8].map(x => p * x)]); }
  if (def <= 4) return uniq([1, 2, 3, 4, 6, 8, 12, 16]);
  if (Number.isInteger(Math.log2(def)) && def > 16 || def % 128 === 0) return uniq([0.0625, 0.125, 0.25, 0.5, 1, 2, 4, 8, 16].map(x => def * x).filter(n => Number.isInteger(n) && n >= 1));
  if (HALVES.includes(def)) return HALVES.filter(n => n >= def / 12 && n <= def * 8);
  return uniq([def, ...DECADES.filter(n => n >= def / 20 && n <= def * 20)]);
}
const HALVES = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768], DECADES = Array.from({ length: 12 }, (_, e) => [1, 2, 5].map(n => n * 10 ** e)).flat();

// ---- the model and this computer ----
const os = require('os');
// what: what this computer has, as far as RoundHouse knows ({ threads, cores, gpus, vramMb, ramMb }). Without a count
// of the real cores, half the threads. fast: its fast cores, where it mixes fast and slow ones.
function machineOf(hw) {
  const threads = (hw && hw.cpu && hw.cpu.cores) || os.cpus().length || 8; const cards = (hw && hw.gpuKnown !== false && hw.gpus) || [];
  return { threads, cores: (hw && hw.cpu && hw.cpu.physical) || Math.max(1, Math.round(threads / 2)), coresKnown: !!(hw && hw.cpu && hw.cpu.physical), fast: (hw && hw.cpu && hw.cpu.fast) || null, gpus: cards.length || null, vramMb: cards.reduce((a, g) => Math.max(a, g.vramMb || 0), 0) || null, ramMb: (hw && hw.ramMb) || Math.round(os.totalmem() / 1048576) };
}
const posInt = n => (Number.isFinite(n) && n > 0 ? Math.floor(n) : null);
const ENDS = {
  context: c => [posInt(c.model.context), 'model'], layers: c => [posInt(c.model.layers), 'model'], threads: c => [posInt(c.machine.threads), 'computer'],
  gpus: c => [posInt(c.machine.gpus), 'computer'], gpuIndex: c => [c.machine.gpus ? c.machine.gpus - 1 : null, 'computer'],
  vram: (c, unit) => [memory(c.machine.vramMb, unit), 'computer'], ram: (c, unit) => [memory(c.machine.ramMb, unit), 'computer'],
};
const memory = (mb, unit) => (!mb ? null : unit === 'GB' ? Math.floor(mb / 1024) || null : unit === 'bytes' ? mb * 1048576 : Math.floor(mb));
// A size in memory is at most the memory there is: the card's when the setting is about the card, else the computer's.
function memoryEnd(o, n, unit) {
  if (!['MB', 'GB', 'bytes'].includes(unit) || /upload|body|payload|disk|request|file|object|event|block|size-bytes/.test(n)) return null;
  const about = `${n} ${String(o.desc || '').slice(0, 160)}`;
  if (/(^|-)(ram|host|cpu|swap)(-|$)/.test(n)) return 'ram';
  if (/vram|(^|-)gpu|graphics|device memory|\bGPU\b/i.test(about)) return 'vram';
  return /\bRAM\b|host memory|system memory|main memory|cache|pool/i.test(about) ? 'ram' : null;
}
const OFS = { 'model.context': c => posInt(c.model.context), 'model.layers': c => posInt(c.model.layers), 'cpu.cores': c => posInt(c.machine.cores), 'cpu.threads': c => posInt(c.machine.threads), 'gpu.count': c => posInt(c.machine.gpus), context: c => posInt(c.context) || posInt(c.model.context) };
const OF_WHY = { 'model.context': ['model', 'context'], context: ['model', 'context'], 'model.layers': ['model', 'layers'], 'cpu.cores': ['computer', 'cores'], 'cpu.threads': ['computer', 'threads'], 'gpu.count': ['computer', 'gpus'] };
// The plug-in's own highest: { n, from, why } (from 'plugin' for a plain number), or null while what it depends on is unknown.
function pluginMax(m, c) {
  if (m == null) return null; if (num(m)) return { n: m, from: 'plugin' };
  const base = OFS[m.of](c); if (base == null) return num(m.max) ? { n: m.max, from: 'plugin' } : null;
  let n = Math.floor(base * (m.times || 1)), own = false; if (num(m.min) && n < m.min) { n = m.min; own = true; } if (num(m.max) && n > m.max) { n = m.max; own = true; }
  return own ? { n, from: 'plugin' } : { n, from: OF_WHY[m.of][0], why: (m.times || 1) === 1 && m.of !== 'context' ? OF_WHY[m.of][1] : 'share' };
}

// ---- does it take a number? ----
const SIZED = /^(\d+(?:\.\d+)?)([KMGT](?:i?B)?)$/i; const MULT = { K: 1024, M: 1048576, G, T: 1024 * G };
const LISTED = /\bsuch as \d+,\d+|comma[- ]separated|\blist of\b|\bJSON\b|\bregex\b|\bpath to\b|\bfile\b|address|\bname of\b|\bUUIDs?\b/i;
const COUNTS = /^(?:the |a )?(?:hard |global )?(?:most|max(?:imum)?|min(?:imum)?|number|how many|size of|fraction|share|percent(?:age)?|timeout|seconds|total (?:number|shared|budget)|merged)\b/i;
const NOT_AMOUNT = /(^|-)(token-id|pad-id|role-token|turn-token|image-at)$|^(name|alias|id)$|-name$/;   // which token, or where: not an amount, so there are no steps
function takesNumber(o, n) {
  if (!o || o.choices || ['bool', 'path', 'enum', 'unknown'].includes(o.type) || NOT_AMOUNT.test(n)) return false;
  if (/^<?list>?$/i.test(String(o.value || '').trim()) || (/^<?id>?$/i.test(String(o.value || '').trim()) && !T.byName(o.flag, o)) || (o.default == null && /^kv$|(^|-)(dtype|format)$/.test(n) && /\b(fp|bf|int|q|k)\d/i.test(o.desc || '')) || (!isNum(o.default) && /: [a-z]+\d\w*(?:,| \()/.test(o.desc || ''))) return false;
  if (o.type === 'number') return true;
  const v = String(o.value || ''); const names = [o.flag, ...(o.aliases || [])];
  if (names.some(f => { const s = T.byName(f, o, true); return s && !s.words; })) return true;
  if (o.default != null && !isNum(o.default) && !(SIZED.test(o.default) && /bytes/i.test(`${v} ${n}`)) && !/^(unset|auto|none|all)$/i.test(o.default)) return false;
  if (/[,:=]|\.\.\.|\] ?\[|^\[?\[.*\]\s*\.\.\./.test(v) || LISTED.test(o.desc || '')) return false;
  if (/^<?(bytes|slots|rows|lanes|percent)>?$/i.test(v)) return true;
  const r = fromHelp({ ...o, default: undefined }); if (r.min != null && r.max != null) return true;
  return COUNTS.test(clean(o.desc)) && !!unitOf(o, n) || /^(?:max(?:imum)?|min(?:imum)?)?\s*(?:number of|how many)\b/i.test(clean(o.desc));
}

// ---- one setting ----
// ctx: { ranges (the plug-in's field), featured, model: { context, layers }, machine (machineOf), context (the context
// length chosen, for { "of": "context" }) }. Gives null when it takes no number, else
// { from, min, max, minFrom, maxFrom, minOpen, maxOpen, why, unit, default, special, steps: [[value, note, kind?]] }.
// from: the first rule that had something to say: plugin, choices, help, model, computer, name or common.
const RULES = ['plugin', 'choices', 'help', 'model', 'computer', 'name', 'common'];
const LIMIT = new Set(['plugin', 'help', 'model', 'computer']);
const context0 = c => ({ ranges: null, featured: [], ...(c || {}), model: (c && c.model) || {}, machine: (c && c.machine) || {} });
const taken = x => x === ports.USUAL || x === ports.now();   // RoundHouse's own port is never offered
function rangeOf(o, ctx) {
  const c = context0(ctx); const names = [o.flag, ...(o.aliases || [])]; const n = T.norm(o.flag);
  const own = c.ranges && names.map(f => c.ranges[f]).find(Boolean); const feat = (c.featured || []).find(f => f && names.includes(f.flag)) || {};
  if (o.choices) return { from: own && own.values ? 'plugin' : 'choices', choices: true, special: {}, steps: o.choices.map(x => [String(x), '']) };
  if (!own && !takesNumber(o, n)) return null;
  if (own && ['bool', 'path', 'unknown'].includes(o.type)) return null;
  const suggested = [...(Array.isArray(feat.suggest) ? feat.suggest : []), ...(Array.isArray(o.suggest) ? o.suggest : [])];
  const helped = fromHelp(o); const name = names.map(f => T.byName(f, { ...o, suggest: suggested })).find(Boolean); const S = name && !name.words ? name : /^(?:the )?(?:max(?:imum)? )?context (?:length|size|limit|window)\b/i.test(clean(o.desc)) ? T.byName('--context') : null; const P = own || {};
  // an engine that writes this one as a size ("32K", "4G"): its values are offered the same way
  const sizedBy = [o.default, ...suggested].map(x => String(x ?? '').match(SIZED)).find(Boolean); const style = sizedBy && !(isNum(o.default) || suggested.some(x => isNum(x) && +x > 0)) ? sizedBy[2] : null;
  const mult = style ? MULT[style[0].toUpperCase()] : 1;
  const unit = P.unit || (S && S.unit) || unitOf(o, n);
  const read = x => { if (isNum(x)) return Number(x); const m = String(x).match(SIZED); return m && style ? +m[1] * MULT[m[2][0].toUpperCase()] : null; };
  const def = defaultOf(o) ?? (o.default != null ? read(o.default) : null);
  const special = { ...((S && S.special) || {}), ...helped.special, ...Object.fromEntries(Object.entries(P.special || {}).filter(([k, v]) => v || !((S && S.special) || {})[k])) };
  // a negative number the plug-in suggests ("-1") stands for something too, whatever it is
  for (const x of suggested) if (isNum(x) && +x < 0 && !(+x in special) && !(P.min < 0 || helped.min < 0) && !(S && S.values && S.values[0] < 0)) special[+x] = '';
  const isSpecial = x => String(x) in special && !(S && S.values && S.values.includes(x) && x > 0);

  // the ends: the plug-in's, else the help's; the model or the computer when it is lower still
  let min = num(P.min) ? P.min : helped.min ?? null, minFrom = num(P.min) ? 'plugin' : min != null ? 'help' : null; let minOpen = minFrom === 'help' && !!helped.minOpen;
  const pm = pluginMax(P.max, c); let max = pm ? pm.n : helped.max ?? null, maxFrom = pm ? pm.from : max != null ? 'help' : null, why = pm && pm.why; let maxOpen = maxFrom === 'help' && !!helped.maxOpen;
  // a second model (a draft one) and a length shared by several requests have other limits than the chosen model's
  const other = /draft|total|embedding/.test(n);
  const end = (S && S.end && !(other && ['context', 'layers'].includes(S.end)) && S.end) || (unit === 'layers' && !P.unit && !other ? 'layers' : memoryEnd(o, n, unit));
  if (end) { const [e, from] = ENDS[end](c, unit); if (e != null && (max == null || e < max) && (min == null || e > min || end === 'gpus' || end === 'gpuIndex')) { max = Math.max(e, min ?? e); maxFrom = from; why = end; maxOpen = false; } }
  if (min != null && max != null && min > max) { min = null; minFrom = null; minOpen = false; }

  // the steps
  const hints = suggested.map(read).filter(x => x != null); const nums = [def, min, max, ...hints, ...((S && S.values) || [])].filter(x => x != null);
  // whole numbers unless something about it says otherwise: its own default ("0.80"), its limits, its unit
  const whole = !/^-?\d*\.\d/.test(String(o.default ?? '')) && nums.every(Number.isInteger) && !/^<?(float|f|number)>?$/i.test(String(o.value || '')) && !['share', 'usd'].includes(unit) && !(def == null && /factor|exponent|curve|scale|decay|multiplier|ratio|threshold|thold|similarity|probability/.test(n));
  const inside = x => (min == null || (minOpen ? x > min : x >= min)) && (max == null || (maxOpen ? x < max : x <= max));
  const named = !P.values && helped.named; const amount = def != null && (def >= 0 || (min != null && min < 0) || (S && S.values && S.values[0] < 0));   // "-1" as a default stands for something, it is no amount
  const defIn = amount && !isSpecial(def) && inside(def); const step = P.step || helped.step || null;
  let list, how;
  if (P.values) { list = P.values.filter(num); how = 'plugin'; }
  else if (named) { list = named.map(([x]) => x); how = 'help'; for (const [x, t] of named) special[x] = special[x] && special[x].length <= t.length ? special[x] : t; }
  else if (min != null && max != null && (!S || !S.values || step) && !(unit === 'bytes' && min < 65536 && max >= G)) { list = between(min, max, { unit, whole, step }); how = maxFrom; }
  else {
    const base = S && S.values ? S.values : S && S.end === 'threads' ? between(1, max || Math.max(16, c.machine.threads || 0), { whole: true, unit: 'threads' }) : def == null && unit === 'bytes' && end ? T.doubles(256 * 1048576, 32 * G) : around(def != null && !isSpecial(def) && (def > 0 || !hints.some(x => x > 0)) ? def : hints.filter(x => x > 0).sort((a, b) => a - b)[Math.floor(hints.filter(x => x > 0).length / 2)] ?? null, unit, whole);
    how = S ? 'name' : 'common'; list = S && S.port ? [...base, ...(def ? [def, def + 1, def + 2] : [])] : base;
    // an end far beyond what the name or the default would offer: carried on in the same way, up to it
    const lo = Math.min(...list), hi = Math.max(...list);
    const carry = !(S && (S.port || S.apart || S.end === 'context'));
    if (carry && max != null && max >= hi * 2 && hi > 0) list = [...list, ...onward(hi, max)];
    if (carry && min != null && min > 0 && min <= lo / 2 && !['bytes', 'MB'].includes(unit)) list = [...list, ...onward(min, lo)];
    if (min != null && min >= hi && max == null) list = [min, ...onward(min, min * 32)];
    if (max != null && max < lo) list = between(min ?? (whole ? Math.max(1, Math.floor(max / 32)) : 0), max, { unit, whole, step });
    if (step) { const a = list.filter(x => x % step === 0); list = a.length > 3 ? a : between(min ?? step, max ?? Math.max(hi, step * 64), { unit, whole, step }); }
  }
  // the real cores, and the fast ones among them, are the values worth trying first
  const own2 = why === 'threads' && c.machine.coresKnown ? [c.machine.cores, c.machine.fast].filter(x => x > 0 && x < max && inside(x)) : []; list = [...list, ...own2];
  if (S && S.port) list = list.filter(x => x === def || !taken(x));
  // the ends themselves; an open one ("> 0") is not a value it takes
  const ends = [minOpen ? null : min, maxOpen ? null : max].filter(x => x != null);
  list = uniq([...list, ...(P.values || named ? [] : ends)]).filter(x => named || inside(x));
  { const low = Math.min(...list.filter(x => !isSpecial(x))); list = list.filter(x => named || !isSpecial(x) || x > low); for (const k of Object.keys(special)) if (isNum(k) && +k > low && +k < Math.max(...list) && inside(+k) && +k >= 0) list.push(+k); list = uniq(list); }
  if (!P.values && !named && list.length < 6 && max != null && !['layers', 'MB', 'bytes'].includes(unit)) { const from = min ?? (end === 'context' ? Math.min(512, max) : whole ? Math.min(1, max) : 0); if (max - from > 0) list = uniq([...list, ...between(from, max, { unit, whole, step })]).filter(x => inside(x) && !isSpecial(x)); }
  if (P.values && defIn && !list.includes(def)) list.push(def);
  if (!list.length && defIn) list = [def];
  const keep = [...(defIn ? [def] : []), ...own2, ...hints.filter(x => inside(x) && !isSpecial(x))]; const most = S === null || S.end !== 'context' ? MOST : 24;
  if (!P.values && !named) list = thin([...list, ...keep], Math.max(most, Math.min(14, keep.length + 2)), keep);
  const notes = (S && S.notes) || {}; const show = x => (style && x % (mult / 1024) === 0 && x > 0 ? `${text(x / mult)}${style}` : text(x));
  // what the highest one is, when the model or the computer sets it
  const topNote = { context: 'all this model was trained for', layers: 'all of its layers', threads: c.machine.coresKnown && c.machine.cores === max ? 'every processor core' : 'every processor thread', cores: c.machine.coresKnown ? 'one for each real core' : 'half of the threads, usually the real cores', vram: 'all of the graphics card', ram: 'all of the memory' }[LIMIT.has(maxFrom) && why];
  const half = why === 'threads' && max >= 6 && !c.machine.coresKnown ? Math.round(max / 2) : null;
  const noteOf = x => { const t = special[text(x)] || (x === max && topNote) || (x === half && 'half of them, usually the real cores') || (own2.includes(x) && (x === c.machine.fast ? 'one for each fast core' : 'one for each real core')) || notes[text(x)] || inWords(x, unit); return def === x ? (t ? `${t} (default)` : 'default') : t; };
  const off = (x, t) => [x, def != null && text(def) === x ? (t ? `${t} (default)` : 'default') : t, 'special'];
  const outside = Object.keys(special).filter(k => !list.some(x => text(x) === k) && (isNum(k) || k in (P.special || {}))).filter(k => k !== '999' || !((o.words || []).includes('all') || /'all'/.test(o.desc || '')));
  const nums2 = outside.filter(isNum).sort((a, b) => a - b); const top = Math.max(...list);
  // the words it takes beside a number ("auto|N"), and those the plug-in suggests
  const words = [...new Set([...(P.values || []).filter(x => !num(x)), ...(o.words || []), ...suggested.filter(x => read(x) == null)].map(String))].map(x => [x, special[x] || (String(o.default) === x ? 'default' : ''), 'special']);
  // the engine's default when it is neither on the scale nor explained ("-1")
  if (def != null && !list.includes(def) && !nums2.includes(text(def)) && !(LIMIT.has(maxFrom) && def > max)) nums2.unshift(text(def));
  nums2.sort((a, b) => a - b);
  const apart = k => off(k, special[k]);
  const steps = [...words.filter(([w]) => !(w in special)), ...outside.filter(k => !isNum(k)).map(apart), ...nums2.filter(k => +k <= top).map(apart), ...list.map(x => [show(x), noteOf(x)]), ...nums2.filter(k => +k > top).map(apart)];
  // a port is no amount: the engine's own comes first, the others after it
  if (S && S.port && defIn) steps.sort((a, b) => (b[0] === show(def)) - (a[0] === show(def)));
  const from = [minFrom, maxFrom, how].filter(Boolean).sort((a, b) => RULES.indexOf(a) - RULES.indexOf(b))[0];
  return { from: own ? 'plugin' : from, ...(LIMIT.has(minFrom) ? { min, minFrom } : {}), ...(LIMIT.has(maxFrom) ? { max, maxFrom } : {}), ...(minOpen ? { minOpen } : {}), ...(maxOpen ? { maxOpen } : {}), ...(why ? { why } : {}),
    ...(unit && UNITS.concat('ms', 'bytes', 'percent').includes(unit) ? { unit } : {}), ...(def != null ? { default: show(def) } : {}), special: Object.fromEntries(Object.entries(special)), common: how === 'common' && !LIMIT.has(maxFrom), steps };
}

// Adds to each option that takes a number its drop-down, "typical": [[value, note, kind?], …], and "range": where the
// lowest and highest come from. A setting of words that go by its name (the cache formats) gets those.
function annotate(options, ctx) {
  const c = context0(ctx);
  return (options || []).map(o => {
    if (!o || typeof o.flag !== 'string') return o;
    let r = null; try { r = rangeOf(o, c); } catch (e) { console.error(`No values for ${o.flag}: ${e.message}`); }
    if (r && r.choices) return { ...o, range: { from: r.from } };
    if (r) { const { steps, ...range } = r; return { ...o, typical: steps, range }; }
    if (o.type === 'bool' || o.type === 'path' || o.choices) return o;
    const w = [o.flag, ...(o.aliases || [])].map(f => T.byName(f, o, true)).find(Boolean); return w && w.words ? { ...o, typical: w.words } : o;
  });
}
// The values for a name alone (the answer settings, and the type of a setting only the plug-in lists).
function forName(flag, o = {}) {
  const s = T.byName(flag, o, true); if (!s) return null; if (s.words) return s.words;
  return rangeOf({ ...o, flag, aliases: [], type: 'number' }, { machine: machineOf() }).steps;
}

module.exports = { checkPlugin, OF, UNITS, RULES, fromHelp, rangeOf, annotate, forName, machineOf, takesNumber };
