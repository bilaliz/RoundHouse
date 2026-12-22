'use strict';
// The plug-in field "presets" (spec section 40): what an engine adds to the four ready-made presets, and the check of it.
// RoundHouse fills the settings that have a role (section 28) by itself for every engine, so a plug-in lists only its
// other settings, or a role's where the ordinary rule would give a value the engine refuses.
const IDS = ['recommended', 'maximum', 'minimum', 'best'];
const LABELS = { recommended: "Creator's recommendation", maximum: 'Maximum', minimum: 'Minimum', best: 'Best for this computer' };
const OF = ['model.context', 'model.layers', 'cpu.cores', 'cpu.threads', 'gpu.count', 'context'];
const OFFLOAD = ['auto', 'layers', 'experts', 'none'];
const RESERVE = ['share', 'none'];

const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const text = v => typeof v === 'string' && !!v.trim() && v.length <= 600 && !/[\u0000-\u001f]/.test(v);
const norm = f => String(f).replace(/^-+/, '').replace(/=$/, '').toLowerCase().replace(/[_.]+/g, '-');

// The kinds of setting no preset ever sets, by name and by what the engine itself says about it. One place: the check of
// a plug-in, the presets worked out for an engine nobody wrote anything for, and the test of the shipped plug-ins.
const NEVER = [
  [/(^|-)host(name)?$|^host(name)?-(ip|name|addr|address|port|url)(-|$)|(^|-)(port|ports|listen|bind|address|addr|url|uri|uds|socket|origins?|cors|endpoint|root-path|api-prefix|proxy)(-|$)/, 'an address or a port'],
  [/(^|-)(api-?keys?|keys?-file|password|passwd|secret|auth|credentials?|ssl|tls|certs?|certfile|keyfile)(-|$)|(hf|access|auth|api|admin|hub)-token$/, 'a key or a password'],
  [/^(alias|name|served-model-name|model-name|served-name|model-alias)$/, 'a name'],
  [/(^|-)(logs?|logging|loglevel|verbose|verbosity|debug|debugmode|trace|tracing|otlp|metrics?|telemetry|analytics|usage-stats|crash-dump|profiler?|profiling)(-|$)/, 'logging or telemetry'],
  [/(^|-)(file|files|path|paths|dir|dirs|directory|folder|folders)$/, 'a file or a folder'],
  [/remote-code|(^|-)(unsafe|insecure|dangerous|dangerously|untrusted|no-sandbox|disable-safe|allow-credentials|trust)(-|$)/, 'something that lowers security or runs code that comes with a model'],
  [/(^|-)(license|licence|eula|agree|tos)(-|$)|accept-(terms|license|licence)/, 'an agreement to a licence'],
];
const SAID = /\b(experimental|unsafe|deprecated|insecure|dangerous|untrusted|not recommended)\b/i;
// Why a preset may not set this, or null. o: the engine's own entry for the setting, where it is known. value: what it would
// be set to. given: somebody wrote that value down (a plug-in), RoundHouse did not choose it. A setting with a list of values
// may say "experimental" about one of them: where the help names it, only that one is out; where it does not, RoundHouse
// chooses none of them by itself.
function forbidden(flag, o, { value, given = false } = {}) {
  // a setting whose values are known words is not a path ("which model"), and one that is only on or off not an address
  const words = (o && (o.choices || o.suggest)) || []; const listed = !!(o && o.choices && o.choices.length); const isSwitch = words.length > 0 && words.every(w => /^(on|off|auto|true|false)$/i.test(String(w)));
  for (const f of [flag, ...((o && o.aliases) || [])]) { const hit = /^-\w$/.test(f) ? null : NEVER.find(([re, what]) => re.test(norm(f)) && !(/file/.test(what) && listed) && !(/address/.test(what) && isSwitch)); if (hit) return hit[1]; }
  if (o && o.type === 'path') return 'a file or a folder';
  const said = o && SAID.exec(`${o.desc || ''} ${o.section || ''}`); if (!said) return null;
  const no = `something its makers call ${said[1].toLowerCase()}`;
  if (!(o.choices && o.choices.length > 1) || SAID.test(o.section || '')) return no;
  const named = String(o.desc).split(/\n|\s-\s(?=["'`]?[\w.]+["'`]?\s*[(:])/).filter(p => SAID.test(p)).map(p => o.choices.map(String).find(c => new RegExp(`^["'\`\\s]*${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'\`]?\\s*[(:]`).test(p)));
  if (named.length && named.every(Boolean)) return value !== undefined && named.includes(String(value)) ? no : null;
  return given ? null : no;
}

function checkValue(v) {
  if (v === null || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? null : 'must be an ordinary number';
  if (typeof v === 'string') return v.trim() && v.length <= 400 && !/[\u0000-\u001f]/.test(v) ? null : 'must be a short text on one line';
  if (!plain(v)) return 'must be a text, a number, true, false, null (leave it alone) or { "of": … }';
  if (!OF.includes(v.of)) return `has "of": ${JSON.stringify(v.of)}, which must be one of ${OF.join(', ')}`;
  const bad = Object.keys(v).find(k => !['of', 'times', 'min', 'max'].includes(k)); if (bad) return `has "${bad}", which RoundHouse does not know. Beside "of" it takes "times", "min" and "max"`;
  for (const k of ['times', 'min', 'max']) if (v[k] != null && !(typeof v[k] === 'number' && Number.isFinite(v[k]) && (k !== 'times' || v[k] > 0))) return `has a "${k}" that must be ${k === 'times' ? 'a number above 0' : 'a number'}`;
  if (v.min != null && v.max != null && v.min > v.max) return 'has a "min" above its "max"';
  return null;
}

// "match" of an entry for one model: a regular expression from a plug-in, which anybody may have written, so only a subset
// that cannot take long: no repeat of something that repeats or has a choice in it, no look-around, no back-reference.
function badPattern(s) {
  if (typeof s !== 'string' || !s.trim() || s.length > 120) return 'must be a pattern of at most 120 characters, such as "qwen3.*35b"';
  if (/[A-Z]/.test(s.replace(/\\[SDWB]/g, ''))) return 'must be in lower case: names are compared in lower case';
  if (/\\[1-9]|\\k</.test(s)) return 'must not refer back to a group';
  if (/\(\?(?!:)/.test(s)) return 'must not look ahead or behind, or name a group';
  try { new RegExp(s); } catch { return 'is not a pattern RoundHouse can read'; }
  const open = []; let wide = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; }
    else if (c === '[') { i++; if (s[i] === '^') i++; if (s[i] === ']') i++; while (i < s.length && s[i] !== ']') { if (s[i] === '\\') i++; i++; } }
    else if (c === '(') { open.push(false); if (s[i + 1] === '?') i += 2; continue; }
    else if (c === '|') { if (open.length) open[open.length - 1] = true; continue; }
    else if (c === ')') { const heavy = open.pop(); const r = /^(?:[*+]|\{\d+(?:,\d*)?\})/.exec(s.slice(i + 1)); if (heavy && r) return 'must not repeat a group that has a repeat or a choice in it'; if (heavy && open.length) open[open.length - 1] = true; }
    const r = /^(?:[*+]|\{(\d+)(?:,(\d*))?\})/.exec(s.slice(i + 1));
    if (r) { if (+(r[1] || 0) > 50 || +(r[2] || 0) > 50) return 'must not repeat something more than 50 times by number'; if (++wide > 5) return 'must not have more than 5 repeats'; if (open.length) open[open.length - 1] = true; i += r[0].length; if (s[i + 1] === '?') i++; }
  }
  return null;
}
// The entry for one model, or null: the first whose pattern is in the model's name, file name or repository name, and whose
// card (gigabytes of graphics memory of this computer) fits.
function entryFor(p, model, cardGb = null) {
  const list = plain(p) && plain(p.recommended) && Array.isArray(p.recommended.models) ? p.recommended.models : [];
  const names = [model && model.name, model && model.file && String(model.file).split(/[\\/]/).pop(), model && model.repo].filter(Boolean).map(x => String(x).toLowerCase().slice(0, 300));
  return list.find(e => plain(e) && !badPattern(e.match) && names.some(n => new RegExp(e.match).test(n))
    && (!plain(e.card) || (cardGb != null && (e.card.min == null || cardGb >= e.card.min) && (e.card.max == null || cardGb <= e.card.max)))) || null;
}

const FIELDS = { recommended: ['values', 'source', 'checked', 'say', 'why', 'models', 'unless'], maximum: ['values', 'say', 'unless'], minimum: ['values', 'say', 'unless'], best: ['values', 'offload', 'disk', 'reserve', 'say', 'unless'] };
// "unless": { "--flag": ["--other"] }: this preset's value for --flag, from the plug-in or from RoundHouse's own rules,
// cannot stand beside --other. Gives why it is wrong, or null. isFlag, same: whether a name is a setting, and two are one.
function checkUnless(u, values, isFlag, same) {
  if (!plain(u) || !Object.keys(u).length || Object.keys(u).length > 20) return '"unless" must say which settings a value cannot stand beside, such as { "--flag": ["--other"] }.';
  for (const [flag, list] of Object.entries(u)) {
    if (!isFlag(flag)) return `"unless" names "${flag}", which must be one of the engine's own settings as its help writes it, such as "--ctx-size".`;
    if (!Array.isArray(list) || !list.length || list.length > 10) return `"unless": "${flag}" needs a list of 1 to 10 settings it cannot stand beside, such as ["--other"].`;
    for (const x of list) {
      if (typeof x !== 'string' || !isFlag(x)) return `"unless": "${flag}" lists ${JSON.stringify(x)}, which must be one of the engine's own settings as its help writes it.`;
      if (same(x, flag)) return `"unless": "${flag}" cannot rule itself out.`;
      if (Object.keys(values || {}).some(k => values[k] !== null && same(k, x))) return `"unless": "${flag}" cannot stand beside "${x}", but this preset sets "${x}" itself. Leave one of the two out.`;
    }
  }
  return null;
}
// The same for one preset against the settings this copy of the engine has: [{ flag, names }] with every name of each.
function unlessOf(p, id, options) {
  const u = plain(p) && plain(p[id]) && plain(p[id].unless) ? p[id].unless : {}; const find = f => (options || []).find(o => o.flag === f || (o.aliases || []).includes(f));
  return Object.entries(u).filter(([, list]) => Array.isArray(list)).map(([flag, list]) => ({ flag: (find(flag) || { flag }).flag,
    names: [...new Set(list.flatMap(x => { const o = find(x); return o ? [o.flag, x, ...(o.aliases || [])].filter(n => n !== o.negate) : [x]; }))] }));
}
// Gives the reason the field is wrong, in plain words that follow `Its "presets" `, or null. m: the plug-in.
function check(p, m = {}) {
  if (!plain(p)) return `must be an object with ${IDS.map(x => `"${x}"`).join(', ')}.`;
  if (p.cardNames != null && !(Array.isArray(p.cardNames) && p.cardNames.length && p.cardNames.length <= 12 && p.cardNames.every(x => typeof x === 'string' && /^[\w@][\w./@:+ -]{1,79}$/.test(x)))) return '"cardNames" must list how a model\'s page writes this engine\'s start command, such as ["vllm serve"].';
  const other = Object.keys(p).find(k => !IDS.includes(k) && k !== 'cardNames'); if (other) return `has "${other}", which is not a preset. The presets are ${IDS.join(', ')}.`;
  const listed = [...(Array.isArray(m.options) ? m.options : []), ...(Array.isArray(m.featured) ? m.featured : [])].filter(o => o && typeof o.flag === 'string');
  const managed = new Set(Array.isArray(m.managed) ? m.managed : []);
  for (const id of IDS) {
    const e = p[id]; if (e === undefined) continue;
    if (!plain(e)) return `"${id}" must be an object, such as { "values": { "--flag": 4 } }.`;
    const strange = Object.keys(e).find(k => !FIELDS[id].includes(k)); if (strange) return `"${id}" has "${strange}", which RoundHouse does not know. It takes ${FIELDS[id].join(', ')}.`;
    if (e.say != null && !text(e.say)) return `"${id}": "say" must be one plain sentence.`;
    if (id === 'recommended') {
      if (e.checked == null || !/^\d{4}-\d{2}-\d{2}$/.test(String(e.checked)) || Number.isNaN(Date.parse(e.checked))) return '"recommended" needs "checked": the day somebody read it at its source, such as "2026-12-21".';
      if ((e.why != null) === (e.values != null)) return '"recommended" needs either "values" with the page they are from ("source"), or "why": one plain sentence saying its makers publish none.';
      if (e.why != null && !text(e.why)) return '"recommended": "why" must be one plain sentence.';
      if (e.why != null && e.source != null) return '"recommended" has "source", which goes with "values".';
      if (e.values != null && !(typeof e.source === 'string' && e.source.length <= 500 && /^https:\/\/[^\s"<>]+$/.test(e.source))) return '"recommended" needs "source": the https address of the page where its makers recommend these values.';
    }
    if (id === 'best') {
      if (e.offload != null && !OFFLOAD.includes(e.offload)) return `"best": "offload" must be one of ${OFFLOAD.join(', ')}: what the engine does with a model larger than the graphics card.`;
      if (e.disk != null && !(e.disk === true && e.offload === 'auto')) return '"best": "disk" may only be true, beside "offload": "auto": the engine reads from the disk what fits in no memory, and still answers.';
      if (e.reserve != null && !RESERVE.includes(e.reserve)) return `"best": "reserve" must be "share" (it sets aside a share of the graphics card at start) or "none".`;
    }
    if (e.unless !== undefined) {
      const isFlag = f => listed.some(x => x.flag === f || (x.aliases || []).includes(f)) || /^-{1,2}[A-Za-z0-9][\w.-]*=?$/.test(f) || (m.kind === 'service' && /^[A-Za-z0-9][\w.-]*$/.test(f));
      const same = (a, b) => a === b || listed.some(x => [x.flag, ...(x.aliases || [])].includes(a) && [x.flag, ...(x.aliases || [])].includes(b));
      const why = checkUnless(e.unless, plain(e.values) ? e.values : {}, isFlag, same); if (why) return `"${id}": ${why}`;
    }
    const groups = [];
    if (id === 'recommended' && e.models != null) {
      if (!Array.isArray(e.models) || !e.models.length || e.models.length > 60) return '"recommended": "models" must be a list of 1 to 60 entries, each { "match", "values", "source", "say" }.';
      for (const [i, x] of e.models.entries()) {
        const at = `"recommended", entry ${i + 1} of "models"`;
        if (!plain(x)) return `${at} must be { "match", "values", "source", "say" }.`;
        const odd = Object.keys(x).find(k => !['match', 'card', 'values', 'source', 'say', 'checked'].includes(k)); if (odd) return `${at} has "${odd}", which RoundHouse does not know. It takes match, card, values, source, say, checked.`;
        const bad = badPattern(x.match); if (bad) return `${at}: "match" ${bad}.`;
        const size = n => n == null || (typeof n === 'number' && n >= 0 && n < 100000);
        if (x.card != null && !(plain(x.card) && Object.keys(x.card).length && Object.keys(x.card).every(k => k === 'min' || k === 'max') && size(x.card.min) && size(x.card.max) && !(x.card.min > x.card.max))) return `${at}: "card" must be { "min", "max" } in gigabytes of graphics memory.`;
        if (!plain(x.values) || !Object.keys(x.values).length) return `${at} needs "values", such as { "--flag": 4 }.`;
        if (!(typeof x.source === 'string' && x.source.length <= 500 && /^https:\/\/[^\s"<>]+$/.test(x.source))) return `${at} needs "source": the https address of the page that says so.`;
        if (x.say != null && !text(x.say)) return `${at}: "say" must be one plain sentence.`;
        if (x.checked != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(x.checked))) return `${at}: "checked" must be a day, such as "2026-12-21".`;
        groups.push([at, x.values]);
      }
    }
    if (e.values != null) groups.push([`"${id}"`, e.values]);
    for (const [at, values] of groups) {
    if (!plain(values)) return `${at}: "values" must be an object, such as { "--flag": 4 }.`;
    if (Object.keys(values).length > 60) return `${at} has more than 60 values.`;
    for (const [flag, v] of Object.entries(values)) {
      const same = listed.filter(x => x.flag === flag || (x.aliases || []).includes(flag)); const o = same.length ? Object.assign({}, ...same) : null;
      if (!(o || /^-{1,2}[A-Za-z0-9][\w.-]*=?$/.test(flag) || (m.kind === 'service' && /^[A-Za-z0-9][\w.-]*$/.test(flag)))) return `${at} sets "${flag}", which must be one of the engine's own settings as its help writes it, such as "--ctx-size".`;
      const why = checkValue(v); if (why) return `${at}: the value of "${flag}" ${why}.`;
      if (v === null) continue;
      if (managed.has(flag)) return `${at} sets "${flag}", which RoundHouse fills in itself.`;
      const no = forbidden(flag, o, { value: v, given: true }); if (no) return `${at} sets "${flag}". A preset never sets ${no}.`;
    }
    }
  }
  return null;
}

// What a plug-in's presets get wrong against the engine's own list of settings: every flag must be in it, and every plain
// value must be one the engine takes. Gives sentences (empty: all right).
function against(p, options) {
  const out = []; const { problem } = require('../startsettings');
  const groups = IDS.flatMap(id => [[id, (p && p[id] && p[id].values) || {}], ...(id === 'recommended' && p && p[id] && Array.isArray(p[id].models) ? p[id].models.map((x, i) => [`recommended, models ${i + 1}`, (x && x.values) || {}]) : [])]);
  for (const [id, values] of groups) for (const [flag, v] of Object.entries(values)) {
    if (v === null) continue;                                   // "leave it alone" is right whether the engine has it or not
    const o = (options || []).find(x => x.flag === flag || (x.aliases || []).includes(flag));
    if (!o) { out.push(`"${id}" sets "${flag}", which the engine's own list of settings does not have.`); continue; }
    const no = forbidden(o.flag, o, { value: v, given: true }); if (no) { out.push(`"${id}" sets "${flag}". A preset never sets ${no}.`); continue; }
    if (plain(v)) { if (o.type === 'bool' || o.choices) out.push(`"${id}" gives "${flag}" a number, which it does not take.`); continue; }
    const why = problem(o, v); if (why) out.push(`"${id}": ${why}`);
  }
  return out;
}

// What an engine does with a model larger than the graphics card, for the sum (public/features/estimate-sum.js).
const howOf = p => { const b = plain(p) && plain(p.best) ? p.best : {}; return { offload: b.offload || null, disk: b.disk === true }; };

module.exports = { howOf, unlessOf, IDS, LABELS, OF, OFFLOAD, RESERVE, check, against, entryFor, badPattern, forbidden, norm };
