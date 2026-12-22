'use strict';
// What a setting is when nobody sets it (spec section 42): the value the engine then uses, or in a few words what it
// depends on. Every settings sheet shows it in the box, so no box is empty and none says only "Default".

const FIELDS = ['value', 'text', 'models', 'source'];
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isValue = v => (typeof v === 'string' && v.trim() !== '' && v.length <= 200) || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean';

// The reason a plug-in's "usual" is wrong, or null.
function checkPlugin(u) {
  if (!plain(u)) return 'must be an object with one entry per setting, such as { "--steps": { "value": 20, "source": "https://…" } }.';
  for (const [flag, e] of Object.entries(u)) {
    const bad = why => `has "${flag}", which ${why}`;
    if (!/^(?:-{1,2})?[A-Za-z0-9][\w.-]*=?$/.test(flag)) return bad('is not a setting\'s name. Use the engine\'s own name for it, such as "--steps".');
    if (!plain(e)) return bad('must be an object, such as { "value": 20, "source": "https://…" }.');
    const odd = Object.keys(e).find(k => !FIELDS.includes(k));
    if (odd) return bad(`has "${odd}", which RoundHouse does not know. It knows ${FIELDS.join(', ')}.`);
    if (e.value == null && e.text == null) return bad('needs "value", what the engine uses when nobody sets it, or "text", what that depends on.');
    if (e.value != null && !isValue(e.value)) return bad('has a "value" that must be a text, a number, true or false.');
    if (e.text != null && (typeof e.text !== 'string' || !e.text.trim() || e.text.length > 60)) return bad('has a "text" that must be at most 60 characters.');
    if (typeof e.source !== 'string' || !/^https:\/\/\S+$/.test(e.source)) return bad('needs "source": the https page of the engine\'s makers that says so.');
    if (e.models != null) {
      if (!Array.isArray(e.models) || !e.models.length) return bad('has "models", which must be a list such as [{ "match": "wan", "value": 40 }].');
      for (const x of e.models) {
        if (!plain(x) || Object.keys(x).some(k => !['match', 'value'].includes(k)) || !isValue(x.value)) return bad('has an entry in "models" that must be { "match", "value" }.');
        const why = require('./startpresets/field').badPattern(x.match); if (why) return bad(`has a "match" that is refused: it ${why}`);
      }
    }
  }
  return null;
}

// ---- reading the words of a help text ----
const { norm } = require('./startpresets/field');
const LONG = 60;
const flat = s => String(s || '').replace(/\s+/g, ' ').trim();
// What is not about the value itself: how the setting can also be given, an example, where to read more.
// "¶": the same setting listed a second time, with its own text.
const tidy = s => flat(String(s || '').replace(/\n+/g, ' ¶ ')).replace(/\s*\bExample: -.*?(?= ¶|$)/g, '').replace(/\s*\((?:[^()]*\b(?:env var|environment variable)\b[^()]*|[A-Z][A-Z0-9]*_[A-Z0-9_]+)\)/g, '').replace(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+ or (?=\d)/g, '').replace(/\s*\bAPI docs: https?:.*?(?= Should | \(default|$)/, '')
  .replace(/,? if (?:it is )?(?:not set|unset|omitted|not specified|unspecified|absent)(?=[.;)]| ¶|$)/g, '');
const NUM = /^[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?$/i;
const isNum = v => NUM.test(String(v).trim());
// What makes a default depend on something.
const DEPENDS = /\b(if|when|whenever|where|wherever|unless|except|else|elsewhere|otherwise|for|with|without|while|depends|depending|or|on|by|beside|per|from|until)\b/i;
const UNITS = '(?:seconds?|secs?|s|ms|milliseconds|minutes?|min|hours?|tokens?|MiB|MB|GiB|GB|KB|bytes|px|layers?|%)';
const wordRe = v => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The part of s up to what ends a phrase, brackets kept whole: a full stop, a semicolon, or a closing bracket not opened in it.
function phrase(s, stop = /^(?:;|\.(?:\s|$)| Example: | ¶)/) {
  let depth = 0, i = 0;
  for (; i < s.length; i++) {
    const c = s[i]; if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) { if (!depth) break; depth--; } else if (!depth && !(c === '.' && s[i - 1] === '.') && !(c === '.' && s[i + 1] === '.') && stop.test(s.slice(i))) break;
  }
  return s.slice(0, i).trim();
}
const unquote = s => { const m = s.match(/^(["'`])([^"'`]*)\1$/); return m ? m[2] : s; };

// Every place a text says what the default is: { x: the words, item?: they were said of this value, end?: it closes the
// text, as argparse and clap write it }.
const HEAD = '(?:the default\\b|default\\b)';
const WHEN = '(?:where|when|if|on|for|with|unless|otherwise|except|beside|there)';
function clauses(o, d) {
  const out = []; const add = (x, more) => { x = flat(x); if (x) out.push({ x, ...more }); };
  const last = Math.max(d.lastIndexOf('(default:'), d.lastIndexOf('[default:'));
  // "env: IGNIS_X (default: X) what it does": the same, written first
  const first = d.match(/^env: \w+ \(default: /); if (first) return [{ x: phrase(d.slice(first[0].length), /^; (?:one of|nonzero|multiple|[<>=\d])/) || 'None', end: true, whole: true }];
  let closed = false;
  if (last >= 0) { const x = phrase(d.slice(last + 9), /^$/); if (/^[)\]]\.?$/.test(d.slice(last + 9).trimStart().slice(x.length)) || !x && /^\s*[)\]]\.?$/.test(d.slice(last + 9))) { closed = true; out.push({ x: x || 'None', end: true }); } }
  for (const m of d.matchAll(/\[default: /gi)) add(phrase(d.slice(m.index + m[0].length), /^$/));
  // "lru (default, the oldest) or …", "0 (default): all of it", "int8 (the default where it runs: …", "layer (…, default)"
  for (const m of d.matchAll(new RegExp(`(^|[\\s(|/=])(["'\`]?)(-\\d+|\\w(?:[\\w.+-]*[\\w+])?)\\2 \\((?:[^()]*[,;] )?(?:${HEAD}(?=[,;)]| ${WHEN}\\b)|the default(?=:))((?:[^()]|\\([^()]*\\))*)\\)(:? ?)`, 'g'))) {
    const rest = m[4].trim(); let v = m[3];
    // "filter: off (default, exact), auto (…)": a word that opens a list, though nothing says the setting takes only those
    if (!takes(o, v) && !o.choices && o.type === 'text' && !isNum(v) && /[:;,] $/.test(d.slice(0, m.index + m[1].length)) && /^,? (?:or )?[\w-]+ \(/.test(d.slice(m.index + m[0].length).replace(/^(?! |,)/, ' '))) { add(v, { item: true, words: true, on: new RegExp(`^${WHEN}\\b`).test(rest) ? phrase(rest, /^(?:[;:,]|\.(?:\s|$))/) : '' }); continue; }
    if (!takes(o, v)) {                                          // "model uses the model's wrap-up (default)", "each layer's own direction (default)"
      if (m[4] || m[2] || !/^[^(]*\((?:the )?default/.test(m[0])) continue; const part = d.slice(0, m.index + m[1].length + v.length).split(/[:;,¶] | or |\. /).pop().trim(); const head = part.split(' ')[0];
      const to = /^-? ?[Ss]et(?:ting)?\b.*?\bto (-?\d+)\b/.exec(part);
      if (NOTHING.test(part.replace(/^- /, ''))) { const more = phrase(d.slice(m.index + m[0].length)); if (more.length > 3) add(more, { item: true, words: true }); continue; }
      if (o.choices && takes(o, head)) v = head; else if (to && takes(o, to[1])) v = to[1]; else { if (!o.choices && o.type !== 'bool' && part.split(' ').length > 1 && part.length <= LONG) add(part, { item: true, words: true }); continue; }
    }
    add(v, { item: true, on: new RegExp(`^${WHEN}\\b`).test(rest) ? phrase(rest, /^(?:[;:,]|\.(?:\s|$))/) : '' });
  }
  // "0 = no limit, the default"
  for (const m of d.matchAll(/(?:^|[\s(])(-?[\w.]+) = [^,;()]*, (?:the )?default(?=[;)])/g)) if (takes(o, m[1])) add(m[1], { item: true });
  // "high is the default", "q4 (11.5 GB) is the default"
  for (const m of d.matchAll(/(?:^|[\s(,:;])(["'`]?)(\w[\w.+-]*)\1(?: \([^()]*\))? is the default\b([^.;,)]*)/g)) if (o.choices && takes(o, m[2])) add(m[2], { item: true, on: DEPENDS.test(m[3]) ? m[3].trim() : '' });
  // "(default: 8192; 0 = off)", "Default: 20000, uncapped", "(default=0, disabled)", "Model default: 33, or 49 for …"
  for (const m of d.matchAll(/(?<!the |by |\w)[Dd]efault(?:: ?| =|=|: )/g)) if (!closed || m.index !== last + 1) add(phrase(d.slice(m.index + m[0].length)));
  // "(default 64, 0 = off)", "; default fp16", "Default auto with an expert profile", "Default is False"
  for (const m of d.matchAll(/(?:[(;,] ?|¶ )default (?!to\b|is\b|and\b|value|here\b|in\b|strength)(?=[\w'"`-])/g)) add(phrase(d.slice(m.index + m[0].length)));
  for (const m of d.matchAll(/(?:^|[.;¶] )(?:The default is|Default is|Default|[Dd]efault) (?=["'`]?(?:[-+]?\d|auto\b|off\b|on\b|True\b|False\b|None\b))/g)) add(phrase(d.slice(m.index + m[0].length)));
  for (const m of d.matchAll(/\b(?:[Tt]he default is|own default(?: —| -|:)) (?=\S)/g)) add(phrase(d.slice(m.index + m[0].length), /^(?:, (?!or\b)|;|\.(?:\s|$)| - | ¶)/), { loose: true });
  for (const m of d.matchAll(/\b[Dd]efaults? to (?=\S)/g)) add(phrase(d.slice(m.index + m[0].length)), { to: true });
  for (const m of d.matchAll(/(?:(?:^|[.;(¶] )B|, or b|: b)y default,? (?=(?:the|it|every|all|each|no|a) )/g)) add(phrase(d.slice(m.index + m[0].length)), { loose: true });
  return out;
}
// Whether the setting takes a word as a value.
function takes(o, v) {
  const s = String(v); if (o.choices) return o.choices.map(String).includes(s);
  if (o.type === 'number') return isNum(s) || (o.words || []).map(String).includes(s);
  if (o.type === 'text') return isNum(s) || (o.words || []).map(String).includes(s) || (/^[a-z][\w.+-]*$/.test(s) && /MODE|NAME|TYPE|FORMAT|KIND|LEVEL/i.test(String(o.value || '')));
  return false;
}

// Words as a person reads them: capital first, numbers with commas, at most 60 characters.
function said(s, o = {}) {
  let t = flat(s).replace(/`([^`]*)`/g, '$1').replace(/\s*[,;:—-]+$/, '').replace(/^["']([^"']*)["']$/, '$1').replace(/ — /g, ': ').replace(/ -- /g, ': ');
  t = t.replace(/,? because .*$/, '').replace(/^the (?:GGUF|pack|checkpoint)'s own\b/i, 'the model\'s own').replace(/^model's own\b/i, 'the model\'s own').replace(/^\$([A-Z_]+)$/, '$1, if set').replace(/^(?:the )?(?:GGUF|model|pack|checkpoint)'s(?: general\.sampling\.[\w.]+)?(?=$|,)/i, 'the model\'s own').replace(/^the (?:GGUF|pack|checkpoint)'s(?= \w)/i, 'the model\'s');
  if (/^\[(?:'[^']*'(?:, )?)+\]$/.test(t)) t = t.slice(1, -1).replace(/'/g, '');
  t = t.replace(/(?<![\w.,/:-])(\d{4,})(?![\w./:-]|\.\d)/g, n => Number(n).toLocaleString('en-US'));
  if (t.length > LONG) {
    const cut = [...t.matchAll(/[,;:.](?= )| \(| - /g)].map(m => m.index).filter(i => i >= 18 && i <= LONG).pop(); const head = cut && (t.slice(0, cut).match(/\(/g) || []).length === (t.slice(0, cut).match(/\)/g) || []).length ? t.slice(0, cut) : null;
    if (head) t = head; else { t = t.slice(0, LONG - 1).replace(/\s+\S*$/, '').replace(/,?(?: (?:and|or|of|the|a|an|to|on|in|for|with|from|otherwise|else|its|as|than))+$/, '').replace(/[\s,;:(]+$/, ''); t += '…'; }
  }
  const first = t.split(/[\s,]/)[0]; const list = (o.choices || []).concat(o.words || []).map(String);
  return /^(?:[a-z][a-z'’]*:?|(?:same|in|auto|per)-[a-z]+)$/.test(first) && !list.includes(first.replace(/:$/, '')) ? t[0].toUpperCase() + t.slice(1) : t;
}
const ON = /^(?:true|on|yes|enabled?|1)$/i, OFF = /^(?:false|off|no|disabled?|0)$/i;
const COMMAS = /^(\d{1,3}(?:,\d{3})+)(?![\d.])/;   // "32,768"
const NOTHING = /^(?:none|unused|empty|null|unset|not set|undefined|nothing|\{\}|\[\]|set\(\)|""|''|)$/i;
// "the model's own", "loaded from model": the file of the model decides.
const MODEL = /\b(?:the )?(?:model|gguf|pack|checkpoint)(?:'s|’s)(?! (?:page|folder|directory|file folder))|\b(?:loaded|read|taken|template taken) from (?:the )?model\b|\bmodel file'?s?\b|\bmodel(?:'s)? (?:default|config)\b|\bgeneration_config\b|\bas the model says\b/i;

// The value in words such as "8192", "0 = off", "127.0.0.1: this PC only", "180 seconds", when nothing about it depends.
function plainIn(o, x) {
  x = x.replace(/^only (?=\d)/, '');
  if (o.type === 'number') x = x.replace(COMMAS, m => m.replace(/,/g, ''));
  const q = x.match(/^(["'`])([^"'`]*)\1(.*)$/); let v, rest;
  if (q) { v = q[2]; rest = q[3]; } else { const m = x.match(/^([^\s,;()]+?)(?=$|[\s,;(]|: |:$)(.*)$/); if (!m) return null; v = m[1]; rest = m[2]; }
  if (!v || /^[A-Z]\w*\($/.test(v)) return null;
  rest = rest.trim().replace(new RegExp(`^${UNITS}(?=$|[\\s,;.(])`), '').trim();
  // what one of its values means ("0 = off", ", 0 = no limit") is no condition
  const left = rest.replace(new RegExp(`^, [^,;]*\\bfor ${wordRe(v)}$`), '').replace(/^, too \w+ for [^,;]*$/, '').replace(/(?:^|[,;(]\s*)-?[\w.]+ ?= ?[^,;()]*/g, '').replace(/^[=(].*$/, m => (/\b(if|when|unless|else|otherwise|depends)\b/i.test(m) ? m : '')).replace(/^[:,-]\s.*$/, m => (DEPENDS.test(m) ? m : '')).trim();
  if (left && !/^[,.:;]$/.test(left)) return null;
  return { value: v, note: rest };
}
const accepted = (o, v) => {
  if (o.choices) return o.choices.map(String).includes(v); if (o.type === 'number') return isNum(v) || (/^[a-z]+$/.test(v) && new RegExp(`["'\`]${v}["'\`]`).test(o.desc || '')) || (o.words || []).map(String).includes(v) || (/^\d+(?:\.\d+)?[KMG]i?B?$/i.test(v) && (o.typical || []).some(t => t[0] === v)) || /^(auto|max|all)$/.test(v) && new RegExp(`(?:^|[|<[\\s])${v}(?:$|[|>\\]\\s])`).test(o.value || '');
  // a text: a word such as "off" or "auto" only where the setting is known to take it, and no list as Python prints one
  return v.length <= 200 && !/^[[{($]/.test(v) && v !== o.value && !/^(?:on|off|auto|yes|no|true|false|unlimited|enabled|disabled)$/i.test(v) || takes(o, v) || new RegExp(`["'\`]${wordRe(v)}["'\`]`).test(o.desc || '');
};
const fine = (o, v) => ({ value: v, text: isNum(v) ? said(v, o) : v.length > LONG ? said(v, { choices: [v.split(/[\s,]/)[0]] }) : v });
const COND = /^(?:enabled?|on|true)\b/i, COFF = /^(?:disabled?|off|false)\b/i;

// One clause, read for this setting: { value, text }, { text }, { none: true } ("None" and no more), or null.
function read(o, c) {
  let x = c.x.replace(/^(?:is|to|=|:)\s+/, '').replace(/[\s,]+$/, '');
  if (/^set\(\)/.test(x)) x = 'None';
  if (o.type === 'bool') {
    if (c.item) return null;
    const bare = f => norm(f || ''); if (norm(x) && norm(x) === bare(o.negate)) return { value: false, text: 'Off' }; if (o.negate && norm(x) === bare(o.flag)) return { value: true, text: 'On' };   // "[default: no-compile]"
    const x1 = unquote(x.split(/[,(]/)[0].trim()); const left = x.slice(x.split(/[,(]/)[0].length);
    const word = /^(?:\w+ ){0,2}(enabled|disabled|on|off)$/i.exec(x1); const w = ON.test(x1) || OFF.test(x1) ? x1 : word ? word[1] : null;
    if (w && !/\b(if|when|unless|except|only)\b/i.test(left)) return { value: ON.test(w), text: ON.test(w) ? 'On' : 'Off' };
    if (COND.test(x) || COFF.test(x)) return { text: said(x.replace(COND, 'on').replace(COFF, 'off')) };
    if (NOTHING.test(x1) && !left) return { none: true, said: true };
    return MODEL.test(x) || /^the model decides/.test(x) || /^(?:depends|same as|auto)\b/i.test(x) || (!c.loose && !c.to && x.split(' ').length > 2) ? { text: said(x) } : null;
  }
  if (c.item) {
    if (c.on) return { text: said(`${c.x} ${c.on}`, o) };
    return !c.words && accepted(o, c.x) ? fine(o, c.x) : { text: said(c.x, o) };
  }
  if (c.to && /^`?[a-z]+(?:_[a-z0-9]+)+`?$/.test(x)) return { text: said(`same as ${x}`, o) };
  if (!x || /^(?:value|values|here|is|config|here is)\b/i.test(x)) return null;
  if (c.whole && o.type === 'text' && x.length <= 200 && !/^[[{(]/.test(x) && !NOTHING.test(x)) return fine(o, x);
  if (/^\["/.test(x)) return { text: 'The engine\'s own list' };
  if (/^[A-Z]\w+(?: \w+)?\(/.test(x) || /^\{.*:/.test(x)) return { text: 'The engine\'s own set of values' };
  const p = plainIn(o, x);
  const lead = unquote(x.split(/[,(:;]| - | — |\s(?=meaning)/)[0].trim());
  if (NOTHING.test(lead) && !(p && o.choices && o.choices.map(String).includes(p.value))) {
    const more = (x.match(/\bmeaning (.*)$/i) || [])[1]; if (more) return { text: said(more, o) };
    return { none: true, said: true };
  }
  if (c.loose) return { text: said(x, o), loose: true };
  if (p && (accepted(o, p.value) || (c.end && o.type === 'text' && p.value === 'auto')) && !(o.type === 'path' && !/[./\\-]/.test(p.value)) && !/^(?:the|a|an|as|same|no|its|from|chosen|calibrated|unlimited|depends|value|last|physical|path|half|host|model|engine)$/i.test(p.value)) return fine(o, p.value);
  if (p && !o.choices && o.type === 'text' && /^(?:unlimited)$/i.test(p.value)) return { text: said(p.value) };
  if (x.length < 2 && !isNum(x)) return null;
  return { text: said(x, o) };
}

// ---- what no clause says ----
const UNSET = [
  /\b[Oo]therwise, (?:it )?(?=uses |has |is )([^.;)]*)/, /\b(?:[Ii]f|[Ww]hen) (?:unset|not set|unspecified|not specified|not provided|absent|None|`None`),? (?!=)((?:[^.;)]|\.(?=\w))*)/, /\b(?:[Oo]mitted|[Uu]nset): ([^.;)]*)/, /(?<!default: )\b[Uu]nset, ([^.;)]*)/, /`?None`? \(default\) means ([^.;)]*)/, /\bOmit it and ([^.;)]*)/,
  /\([Uu]nset = ([^.;)]*)/, /\b[Ll]eft alone, (?:it is |it )?([^.;)]*)/, /\b[Ll]eave (?:it )?empty (?:to use|and it) ([^.;)]*)/, /\b[Ee]mpty(?: uses|:) ([^.;)]*)/, /[a-z] by default (?=the )([^.;)]*)/,
  /\bor None (?:to|for) ([^.;)]*)/, /\b[Tt]he default of None means ([^.;)]*)/, /\bNone defaults to ([^.;)]*)/, /\bdefaults to ([^.;,)]*) unless specified/,
];
function unsaid(o, d) {
  // "Auto when not set: every physical core …", "auto when not set: what fits"
  let m = d.match(/\b([Aa]uto) when (?:not set|unset)(?::? ([^.;)]*))?/); if (m) return o.choices && o.choices.includes('auto') && !m[2] ? fine(o, 'auto') : { text: said(o.type === 'bool' ? `Auto${m[2] ? `: ${m[2].replace(/^\(/, '')}` : ', the engine decides'}` : m[2] ? m[2].replace(/^\(/, '') : 'Auto', o) };
  m = d.match(/\b([Aa])uto-?(?:detect\w*|size\w*|matic\w*)? (?:when|if) (?:omitted|absent|not given)\b/); if (m) return { text: 'Automatic' };
  if (o.type === 'bool') {
    m = d.match(/\b(on|enabled|off|disabled|denied) by default\b([^.;,)(]*)|\b[Oo]ff unless you ask\b/i); if (m && !/^(?:on|enabled)$/i.test(m[1] || '')) return { value: false, text: 'Off' };
    if (m) m = [m[0], m[2]]; if (m) return /\b(if|when|unless|except|for|with|where)\b/i.test(m[1]) ? { text: said(`on ${m[1].trim()}`) } : { value: true, text: 'On' };
    m = d.match(/(?:^|[\s(])(?:\(the default\)|the default(?=[;,)])|the default (with|for|on|when|where|if)\b([^);.]*))/); if (m && !/\b(?:out|OUT) of the default\b/.test(d)) return m[1] ? { text: said(`on ${m[1] === 'on' ? '' : `${m[1]} `}${m[2].trim()}`) } : { value: true, text: 'On' };
    m = d.match(/\bAuto when not set\b/); return m ? { text: 'Auto' } : null;
  }
  // "over the model file's", "unless specified by the model", "use model default if unspecified"
  if (/\bover the model file's\b|\buses? (?:the )?model(?:'s)? default\b|\(0 = the model's\)|\b0 = the model's\)|\bat the model's default\b/i.test(d)) return { text: 'The model\'s own', model: true };
  if (/\boff by default\b|\boff unless you ask\b/i.test(d)) return o.choices && takes(o, 'off') ? fine(o, 'off') : { text: 'Off' };
  if (o.choices && takes(o, 'on') && /\bon by default(?=[;,.)]|$)/i.test(d)) return fine(o, 'on');
  // "Use 0 for the default timeout.", "Empty lets SGLang choose."
  if ((m = d.match(/\b[Uu]se (-?\d+) for the default\b/))) return { text: `The same as ${m[1]}` };
  if ((m = d.match(/\b[Ee]mpty lets (\w+) choose\b/))) return { text: `${m[1]} chooses` };
  for (const re of UNSET) if ((m = d.match(re)) && (m[1] = phrase(d.slice(m.index + m[0].length - m[1].length))).length > 2 && !/^(?:to |and |it is |an? error|is required|required|--|this |both )/.test(m[1])) return { text: said(m[1].replace(/^(?:it |to |then )/, '').replace(/^(?:will be |will |has |is )/, '').replace(/^uses? /, ''), o) };
  return null;
}
const NOT_USED = /(?:^|-)(?:url|uri|file|path|dir|dirs|folder|key|keys|token|password|secret|hosts?|origins?|cors|lora\w*|loras|adapters?|grammar|schema|json|kwargs|alias(?:es)?|stop|prompt|prompts|headers?|command|proxy|cert|certfile|ca-certs|keyfile|rpc|middleware|plugins?|log|name|names|tags|bias|vector\w*|repo|override\w*|template|env|draft-model|draftmodel|spec-model|model-draft|mmproj|vae\d?|clip\w*|connector|config|modules?|tools?|mcp\w*|trace\w*)(?:-|$)|(?:key|password|lora)$/;
const OPT_IN = /\b(?:[Ii]f (?:set|specified|provided|given|enabled|present)\b|[Oo]ptional(?:ly)?\b|opt[- ]in\b|[Oo]nly (?:used )?(?:if|when)\b[^.]*\b(?:set|given)\b|repeatable\b|[Rr]epeat (?:the flag|to)\b|\bfault injection\b|^TEST:|^MEASURE:|measurements:|diagnostics;|\b(?:argument|option|flag) has been removed\b)/;
// What follows from the kind of setting alone.
function byKind(o, d) {
  if (o.type === 'bool') return o.negate ? null : { value: false, text: 'Off' };
  if (o.type === 'unknown') return null;
  if (o.type === 'path') return { text: 'Not used' };
  if (o.type !== 'number' && !o.choices && NOT_USED.test(norm(o.flag))) return { text: 'Not used' };
  return OPT_IN.test(d) ? { text: 'Not used' } : null;
}

// ---- one setting ----
// The answer settings, by the names engines use, against what a model's makers ship with it (shape.sampling).
const SAMPLE = [[/^(?:default-)?(?:temp|temperature)$/, 'temperature'], [/^top-?k$/, 'top_k'], [/^top-?p$/, 'top_p'], [/^min-?p$/, 'min_p'], [/^(?:repeat|repetition)-penalty$|^rep-?pen$/, 'repetition_penalty']];
const sampled = (o, sampling) => { const hit = sampling && SAMPLE.find(([re]) => [o.flag, ...(o.aliases || [])].some(f => re.test(norm(f)))); return hit && typeof sampling[hit[1]] === 'number' && Number.isFinite(sampling[hit[1]]) ? sampling[hit[1]] : null; };
// A switch named for what it turns off, with no other form: its own text speaks of the thing it turns off.
const turnsOff = o => o.type === 'bool' && !o.negate && /^-*(?:.*[-_])?(?:no|disable)[-_]/i.test(o.flag);
// What the engine's own words say: { value?, text, plain?, model? } or null. plain: a default said outright.
function fromHelp(o) {
  const r = fromWords(o); return r && /^default$/i.test(r.text) ? { text: 'The engine\'s own choice' } : r;   // its value is the word "default"
}
function fromWords(o) {
  if (norm(o.flag) === 'env') return null;                        // its text speaks of the variables it can carry
  const d = tidy(o.desc); const own = o.default != null && o.default !== '';
  if (turnsOff(o) && !/\bdefaults? to (?:True|False)\b[^.]*\b(?:when|if)\b/i.test(d)) return /\bdefault\b|\bby default\b/i.test(d) ? { value: false, text: 'Off', plain: true } : null;
  const read1 = clauses(o, d).map(c => ({ c, r: read(o, c) })).filter(x => x.r);
  const shut = read1.find(x => x.c.end && x.r.value !== undefined && !/^None$/.test(x.r.value)); if (shut) return { ...shut.r, plain: true };
  const real = read1.filter(x => !x.r.none && !x.c.loose); const none = read1.some(x => x.r.none);
  const kinds = new Set(real.filter(x => x.r.value !== undefined).map(x => String(x.r.value)));
  const words = real.find(x => x.r.value === undefined);
  const w = unsaid(o, d);
  let out = null;
  if (o.type === 'bool' && kinds.size === 1 && w && w.value !== undefined && String(w.value) !== [...kinds][0]) return { text: 'On or off: its help says both' };
  if (kinds.size === 1 && !words && !(w && w.value === undefined && o.type === 'bool')) out = { ...real.find(x => x.r.value !== undefined).r, plain: true };
  else if (words) out = words.r;
  else if (kinds.size === 1) out = real.find(x => x.r.value !== undefined).r;
  else if (kinds.size > 1) out = { text: said([...kinds].join(' or ').slice(0, LONG)) };
  else if (w) out = w;
  else if (read1.some(x => x.c.loose)) out = read1.find(x => x.c.loose).r;
  // whisper.cpp writes it first: "[4      ] number of threads"
  if (!out) { const m = d.match(/^(?:N )?\[([^\]\s]+) *\] /); const v = m && (o.type === 'bool' ? ON.test(m[1]) || !OFF.test(m[1]) && null : m[1]); if (m && o.type === 'bool' && v !== null) out = { value: v, text: v ? 'On' : 'Off', plain: true }; else if (m && o.type !== 'bool' && accepted(o, m[1]) && takes(o, m[1])) out = { ...fine(o, m[1]), plain: true }; }
  // a default in the list of settings itself, which its text does not repeat
  if (!out && own && !none && !/\bdefault/i.test(d)) { const v = String(o.default); out = o.type === 'bool' ? (ON.test(v) || OFF.test(v) ? { value: ON.test(v), text: ON.test(v) ? 'On' : 'Off', plain: true } : null) : accepted(o, v) ? { ...fine(o, v), plain: true } : null; }
  if (out && out.plain && o.type !== 'bool' && /[;(] ?default and\b/.test(d)) out = { text: said(`${out.value} in some cases`, o) };
  if (!out && read1.some(x => x.r.said) && o.type === 'bool') return o.negate ? { text: 'Not set, the engine decides' } : null;
  if (!out && read1.some(x => x.r.said)) out = { text: o.type === 'path' || (o.type === 'text' && NOT_USED.test(norm(o.flag))) ? 'Not used' : 'Not set' };
  if (out && MODEL.test(real.map(x => x.c.x).join(' '))) out.model = true;
  return out;
}

// Whether a plug-in's value goes in the box. Its makers' page says it, so a text or a path takes any value that could be
// saved there, a word such as "auto" too; a number or a list only what it is known to take.
const filled = (o, s) => (o.type === 'text' || o.type === 'path' ? s.length <= 200 && !require('./startsettings').problem(o, s) : accepted(o, s));
// The kind of a setting nothing else tells the kind of, from the plug-in's sourced value: 'number', 'bool' or null.
function kindFrom(usual, flag) {
  const e = plain(usual) ? usual[flag] : null; if (!plain(e) || e.value == null) return null;
  const kinds = new Set([e, ...(Array.isArray(e.models) ? e.models : [])].map(x => (typeof x.value === 'boolean' ? 'bool' : isNum(x.value) ? 'number' : null)));
  return kinds.size === 1 ? [...kinds][0] : null;
}

// The plug-in's own entry for a setting: { value?, text, url, from } or null. A model's entry comes first.
function fromPlugin(o, usual, model) {
  const { badPattern } = require('./startpresets/field');
  const e = plain(usual) && [o.flag, ...(o.aliases || [])].map(f => usual[f]).find(plain); if (!e) return null;
  const names = [model && model.name, model && model.file && String(model.file).split(/[\\/]/).pop(), model && model.repo].filter(Boolean).map(x => String(x).toLowerCase().slice(0, 300));
  const mine = names.length && Array.isArray(e.models) ? e.models.find(x => plain(x) && !badPattern(x.match) && names.some(n => new RegExp(x.match).test(n))) : null;
  const make = (x, from) => {
    if (!x || (x.value == null && x.text == null)) return null; const url = x.source || e.source; const v = x.value;
    const base = { from, ...(url ? { url } : {}) };
    if (v == null) return { text: String(x.text).slice(0, LONG), ...base };
    if (o.type === 'bool') { const on = v === true || (v !== false && ON.test(String(v))); return on || v === false || OFF.test(String(v)) ? { value: on, text: x.text || (on ? 'On' : 'Off'), ...base } : null; }
    if (o.type === 'unknown') return { text: x.text || (typeof v === 'boolean' ? (v ? 'On' : 'Off') : said(String(v), o)), ...base };   // the sheet cannot set it, so it has no value
    const s = String(v); if (/^default$/i.test(s)) return { text: x.text || 'The engine\'s own choice', ...base };   // its value is the word "default"
    return filled(o, s) ? { value: s, text: x.text || said(s, o), ...base } : { text: x.text || said(s, o), ...base };
  };
  return make(mine, 'model') || make(e, 'plugin');
}

// What a setting is when nobody sets it: { value?, text, from, url? } (spec section 42).
// ctx: { usual (the plug-in's field), model (the chosen one), sampling (shape.sampling of it), name (the engine's) }.
function usualOf(o, ctx) {
  const c = ctx || {}; const d = tidy(o.desc); const help = fromHelp(o); const own = fromPlugin(o, c.usual, c.model);
  const give = (r, from) => ({ ...(r.value !== undefined ? { value: r.value } : {}), text: r.text, from: r.from || from, ...(r.url ? { url: r.url } : {}) });
  const words = o.unconfirmed ? 'plugin' : 'help';
  if (help && help.plain && help.value !== undefined) return give(help, words);
  if (help && help.model && o.type !== 'bool' && !(own && own.from === 'model')) { const n = sampled(o, c.sampling); if (n != null) return { value: String(n), text: String(n), from: 'model' }; }
  if (own) return give(own);
  if (help && help.text) return give(help, words);
  const kind = byKind(o, d); if (kind) return give(kind, 'kind');
  return { text: `${c.name || 'The engine'} does not say`.slice(0, LONG), from: 'none' };
}
// One text for several settings, with a default for each in their order: "YaRN's knobs; defaults: -1 (auto: 1 for yarn), 1, 32, 1".
// Gives flag -> its own part, only when there are as many parts as settings.
function sharedOut(options) {
  const groups = new Map(); const out = new Map();
  for (const o of options) if (o && typeof o.desc === 'string' && /\bdefaults: /.test(o.desc)) groups.set(o.desc, [...(groups.get(o.desc) || []), o]);
  for (const [desc, list] of groups) {
    if (list.length < 2) continue; const s = flat(desc); let rest = phrase(s.slice(s.indexOf('defaults: ') + 10)); const parts = [];
    while (rest) { const p = phrase(rest, /^,/); if (!p) break; parts.push(p); rest = rest.slice(rest.indexOf(p) + p.length).replace(/^\s*,\s*/, ''); }
    if (!rest && parts.length === list.length) list.forEach((o, i) => out.set(o, parts[i]));
  }
  return out;
}
function annotate(options, ctx) {
  const parts = sharedOut(options || []);
  return (options || []).map(o => {
    if (!o || typeof o.flag !== 'string') return o;
    try {
      const u = usualOf(parts.has(o) ? { ...o, desc: `(default: ${parts.get(o)})` } : o, ctx); const out = { ...o, usual: u };
      // a number that is the default only in some cases is not marked as it in the list of values
      if (u.value === undefined && Array.isArray(o.typical)) out.typical = o.typical.map(x => (x[1] === 'default' ? [x[0], '', ...x.slice(2)] : x));
      return out;
    } catch (e) { console.error(`Nothing known of what ${o.flag} is by itself: ${e.message}`); return { ...o, usual: { text: 'The engine does not say', from: 'none' } }; }
  });
}

module.exports = { checkPlugin, FIELDS, kindFrom, usualOf, annotate, fromHelp };
