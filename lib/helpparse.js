// Turns the text an engine prints for --help into a list of options the UI can draw.
// Handles the three shapes seen in the wild: llama.cpp ("-c,    --ctx-size N   text"),
// Python argparse ("  --port PORT   text", or the flag alone with the text on the next line),
// and hand-written tables ("  --top-k N --top-p F --temperature F").
'use strict';

const NUMBER_WORDS = new Set(['N', 'F', 'U', 'S', 'INT', 'NUM', 'NUMBER', 'FLOAT', 'SECONDS', 'SEC', 'MS', 'MIB', 'MB', 'GB',
  'TOKENS', 'COUNT', 'SIZE', 'PORT', 'ID', 'USD', 'P', 'K', 'T', 'PCT', 'STEPS', 'LAYERS', 'THREADS']);
const PATH_WORDS = /^(FILE|FNAME|PATH|DIR|DIRECTORY|FOLDER|FILENAME|JSON_FILE|SCRIPT|PY)$/i;

function splitSpec(line) {
  // "spec" is the flags and their value name; the description starts after two or more spaces.
  // "--n-cpu-moe <N> | -ncmoe <N>" is one option with two names
  const body = line.replace(/^\s+/, '').replace(/,\s+(?=-)/g, ', ').replace(/(^--?[A-Za-z][\w-]*(?: <[^<>]*>)?) [|/] (?=-{1,2}[A-Za-z][\w-]*(?: <[^<>]*>)?(?:\s{2}|$))/, '$1, ');
  const m = body.match(/^(.*?\S)\s{2,}(\S.*)$/);
  return m ? { spec: m[1], desc: m[2] } : { spec: body.trim(), desc: '' };
}

// A name that stands for a number in a list of words ("on|full|N"): the words are suggestions, and a number may be typed.
const STANDS_FOR_NUMBER = /^(N|NUM|INT|MIB|MB|GB|SECONDS|MS)$/;
function parseWords(value) {
  const parts = String(value || '').trim().replace(/^[\[<{(]|[\]>})]$/g, '').split('|').map(s => s.trim());
  if (parts.length < 2 || !parts.some(p => STANDS_FOR_NUMBER.test(p))) return null;
  const words = parts.filter(p => /^[a-z0-9][\w.+-]*$/.test(p));
  return words.length ? words : null;
}
// The choices a description spells out, each in one of the ways seen in the saved help texts: "one of [a, b]",
// "(default: x; one of a, b)", "[possible values: a, b]", "Possible values: - a: text - b: text", "allowed values: a, b"
// and a description that opens with "a | b | c". open: other words are accepted too, so these are only suggestions.
function describedChoices(desc) {
  const d = String(desc || '').replace(/\s+/g, ' ');
  let m = d.match(/\bone of \[([^\]]+)\]/i) || d.match(/\(default: [^;()]*; one of ([^)]+)\)/i) || d.match(/\[possible values: ([^\]]+)\]/i) || d.match(/\ballowed values: ([\w.+-]+(?:, [\w.+-]+)+)/i);
  let list = m ? m[1].split(',') : null;
  if (!list && (m = d.match(/\bPossible values: - (.+?)(?= \[default|$)/))) { list = m[1].split(/ - (?=[\w.+-]+(?::| |$))/).map(x => x.split(/[: ]/)[0]); if (list.length < 2) list = null; }
  if (!list && (m = d.match(/^([\w.+-]+(?: \| [\w.+-]+)+)(?=[ :,(]|$)/) || d.match(/^(on\|off)(?= |$)/))) list = m[1].split('|');
  if (!list) return null;
  list = list.map(x => x.trim()).filter(Boolean);
  if (list.length < 2 || list.some(x => !/^[\w.+-]+$/.test(x) || STANDS_FOR_NUMBER.test(x))) return null;
  return { list, open: /\b(also accepted|alias(es)?)\b/i.test(d) };
}

function parseChoices(value) {
  if (!value) return null;
  let v = value.trim();
  if (/\.\.\./.test(v)) return null;                           // a range such as <0...100>
  const wrapped = /^[\[<{(].*[\]>})]$/.test(v);
  if (wrapped) v = v.slice(1, -1);
  if (/[\[\]<>{}()]/.test(v)) return null;                     // nested syntax such as <user>/<model>[:quant]
  let parts = null;
  if (v.includes('|')) parts = v.split('|');
  else if (wrapped && v.includes(',') && value.trim().startsWith('{')) parts = v.split(',');
  if (!parts) return null;
  parts = parts.map(s => s.trim()).filter(Boolean);
  if (parts.length < 2 || parts.some(p => !/^[\w.+-]+$/.test(p))) return null;
  if (parts.some(p => STANDS_FOR_NUMBER.test(p))) return null;  // "auto|N": a word or any number (parseWords)
  if (parts.some(p => /^[A-Z][A-Z_]*$/.test(p) && p.length > 1)) return null; // MODE|GPU are names, not choices
  return parts;
}

// One letter for a value (P, T, F…) usually stands for a number, unless the setting's own name says it is something else.
const NAMES_A_FILE = /(^|-)(file|path|dir|mmproj|template|trace|profile)(-|$)/;
const NAMES_A_WORD = /(^|-)(scaling|type|mode|name|prefer|device)(-|$)/;
function inferType(opt) {
  const v = (opt.value || '').trim();
  if (opt.choices) return 'enum';
  if (!v) return 'bool';
  const bare = v.replace(/^[\[<{(]|[\]>})]$/g, '');
  if (PATH_WORDS.test(bare)) return 'path';
  if (opt.words && !opt.open) return 'number';
  if (/\.\.\./.test(v)) return /^[\[<(]?-?[\d.]+\s*\.\.\.\s*-?[\d.]+[\]>)]?$/.test(v) ? 'number' : 'text';   // a range, else a list
  if (/^\[[^\[\]]*\b(num of|size in|in MB|max px|\d+ to \d+)\b[^\[\]]*\]$/i.test(v)) return 'number';
  if (/[\s,=:;{]/.test(v)) return 'text';                       // several values, or a small syntax of its own
  if (/^[A-MO-Z]$/.test(bare) && !/^-?\d/.test(opt.default ?? '')) {
    const n = opt.flag.replace(/^-+/, '').toLowerCase().replace(/_/g, '-');
    if (NAMES_A_FILE.test(n)) return 'path';
    if (NAMES_A_WORD.test(n)) return 'text';
  }
  if (NUMBER_WORDS.has(bare.toUpperCase())) return 'number';
  if (opt.default != null && /^-?\d+(\.\d+)?$/.test(String(opt.default))) return 'number';
  return 'text';
}

function findDefault(desc) {
  const m = desc.match(/\(default:?\s+(-?\d[\d.]*)\s+=\s/i) || desc.match(/\[default: ([^\]]+)\]/i)
    || desc.match(/\(default:?\s*['"]?([^'",;)]+?)['"]?\s*(?:[,;)]|$)/i) || desc.match(/\bdefault:?\s+(-?\d[\d.]*)\b(?!\s*\.\.)/i);
  if (!m) return null;
  let d = m[1].trim(); if (/^\[default/i.test(m[0]) && /^-?\d[\d.]*\s/.test(d)) d = d.split(/\s/)[0];
  if (/^[\[{$=]/.test(d) || /\s\.\.\s/.test(d) || (d.includes('(') && !d.includes(')'))) return null;
  if (d.split(/\s+/).length > 2) return null;
  if (!d || /^(unused|none$|empty|same as|loaded from|the |auto-|read from)/i.test(d)) return null;
  return d.length > 40 ? null : d;
}

// Some programs name the value of most options ("<int>", "<string>") and leave it out for a few that take one all the
// same (stable-diffusion.cpp: "--log-level   minimum log level, one of [debug, …] (default: info)"). For such a help,
// what the text says decides: a default that is not on/off, a list, or a value that can be repeated.
const TYPED_VALUE = /^<(int|float|string)>$/;
function unnamedValue(o) {
  const d = o.desc;
  if (/^(no|enable|disable)-/.test(o.flag.replace(/^-+/, ''))) return false;
  if (/\b(repeatable|repeat to|can be used (multiple times|once)|comma-separated)\b|\(examples?:|^path to\b|, format \[|\((float|int), default: |^\w+\|\w+/i.test(d) || /'\w+' \(\w+\)[,.]? (or )?'\w+'/.test(d) || /\b\w+ \(default\), \w+/.test(d)) return true;
  return /[(;] ?default: /i.test(d) && o.default != null && !/^(true|false|on|off|enabled|disabled)$/i.test(o.default);
}

function buildOption(flags, value, section) {
  const longs = flags.filter(f => f.startsWith('--'));
  const positive = longs.filter(f => !f.startsWith('--no-'));
  const negative = longs.filter(f => f.startsWith('--no-'));
  const flag = positive[0] || longs[0] || flags[0];
  const opt = { flag, aliases: flags.filter(f => f !== flag), value: value || null, section, desc: '' };
  if (!value && positive.length && negative.length) opt.negate = negative[0];
  return opt;
}

// "<prefill dense activations>" and "[N, N ...]" are one word of the flag line: joined up to the closing bracket.
function whole(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    let t = tokens[i]; const close = { '<': '>', '[': ']', '{': '}' }[t[0]];
    if (close && !t.includes(close)) { const end = tokens.findIndex((x, k) => k > i && x.includes(close)); if (end > 0) { t = tokens.slice(i, end + 1).join(' '); i = end; } }
    out.push(t);
  }
  return out;
}

function parseSpec(spec, section) {
  const groups = spec.split(/,\s+(?=-)/);
  // one comma group holding several flags with values between them means several separate options
  if (groups.length === 1) {
    const tokens = groups[0].split(/\s+/);
    const starts = tokens.map((t, i) => (/^-{1,2}[A-Za-z][\w.-]*$/.test(t) ? i : -1)).filter(i => i >= 0);
    if (starts.length > 1 && starts[0] === 0) {
      const adjacent = starts.every((s, i) => i === 0 || s === starts[i - 1] + 1);
      if (!adjacent) {
        return starts.map((s, i) => buildOption([tokens[s]], tokens.slice(s + 1, starts[i + 1] ?? tokens.length).join(' ').replace(/ [/|]$/, ''), section));
      }
    }
  }
  const flags = []; let value = ''; let spill = '';
  for (const g of groups) {
    const tokens = whole(g.trim().split(/\s+/));
    let i = 0;
    while (i < tokens.length && /^-{1,2}[A-Za-z0-9]/.test(tokens[i])) flags.push(tokens[i++]);
    // the value name ends where ordinary prose starts (a help line that used one space before its text)
    let j = i;
    while (j < tokens.length && !/^[A-Za-z][a-z]+[:;.,]?$/.test(tokens[j]) && !tokens[j].startsWith('-') && !(j > i && tokens[j] === 'a')) j++;
    if (j > i) value = tokens.slice(i, j).join(' ');
    if (j < tokens.length) spill = tokens.slice(j).join(' ');
  }
  const made = flags.length ? [buildOption(flags, value, section)] : [];
  if (spill) made.forEach(o => { o.spill = spill; });
  return made;
}

function parseHelp(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const options = []; const byFlag = new Map();
  let section = 'General'; let current = [];
  const optionLine = /^\s{0,8}-{1,2}[A-Za-z0-9][\w.-]*(?=[\s,=]|$)/;

  for (const raw of lines) {
    if (/^\s*--json-arg[.\s]/.test(raw)) continue;           // vLLM's made-up example of how to write JSON values, not a setting
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    const bar = line.match(/^-{3,}\s*(.+?)\s*-{3,}$/);
    const heading = !bar && /^[A-Za-z][\w ()/-]{1,48}:$/.test(line) && !/^usage:/i.test(line);
    if (bar || heading) {
      section = (bar ? bar[1] : line.slice(0, -1)).replace(/\bparams\b/i, '').replace(/^(options|optional arguments)$/i, 'General').trim();
      section = section.charAt(0).toUpperCase() + section.slice(1) || 'General';
      current = [];
      continue;
    }
    if (optionLine.test(line)) {
      const { spec, desc } = splitSpec(line);
      current = parseSpec(spec, section);
      for (const o of current) { o.desc = [o.spill, desc].filter(Boolean).join(' '); delete o.spill; }
      for (const o of current) {
        const seen = byFlag.get(o.flag);
        if (seen) { seen._more = (seen._more || []).concat(o); current[current.indexOf(o)] = seen; if (o.value && o.value !== seen.value) seen._values = (seen._values || [seen.value]).concat(o.value); seen.desc += (o.desc ? '\n' + o.desc : ''); }
        else { byFlag.set(o.flag, o); options.push(o); }
      }
      continue;
    }
    if (current.length && /^\s{2,}\S/.test(line)) {
      for (const o of new Set(current)) o.desc += (o.desc ? ' ' : '') + line.trim();
    } else current = [];
  }

  const typed = options.filter(o => TYPED_VALUE.test(o.value || '')).length > 20;
  for (const o of options) {
    const envMatch = o.desc.match(/\(env:\s*([A-Z0-9_]+)\)/);
    if (envMatch) o.env = envMatch[1];
    o.desc = o.desc.replace(/\s*\(env:\s*[A-Z0-9_]+\)/g, '').replace(/\s+\n/g, '\n').trim();
    o.default = findDefault(o.desc);
    o.choices = parseChoices(o.value);
    if (o._values) {                                            // the same flag listed once per value ("--kv fp16|int8", "--kv nvfp4")
      const all = new Set(o.choices || []);
      for (const v of o._values) (parseChoices(v) || (/^[a-z0-9_.-]+$/.test(v || '') ? [v] : [])).forEach(c => all.add(c));
      if (all.size > 1) o.choices = [...all];
    }
    delete o._values; delete o._more;
    const said = o.choices ? null : describedChoices(o.desc);
    if (said && (o.value || typed)) { if (said.open) { o.words = said.list; o.open = true; } else o.choices = said.list; }
    if (!o.choices && !o.words) { const w = parseWords(o.value); if (w) o.words = w; }
    if (!o.value && typed && (o.words || unnamedValue(o))) o.value = 'VALUE';
    // listed as a switch with an off form and, elsewhere, as on|off: a switch
    if (o.choices && !o.value && o.negate) delete o.choices;
    o.type = inferType(o);
    if (o.type === 'bool' && o.negate && o.default) { const s = o.default.replace(/\s/g, ''); if (/^no-/.test(s)) o.default = 'off'; else if (`--${s}` === o.flag) o.default = 'on'; }
    if (o.value === 'VALUE' && o.type === 'text' && (NAMES_A_FILE.test(o.flag.replace(/^-+/, '')) || /\b(file|image|track)\b/i.test(o.desc.slice(0, 40)))) o.type = 'path';
    // a number the text gives for another option ("--vram-segment-mib, default 512") is not a switch's own default
    if (o.type === 'bool' && o.default != null && !/^(true|false|on|off|yes|no|enabled|disabled)$/i.test(o.default)) o.default = null;
    delete o.open;
    if (!o.choices) delete o.choices;
    if (o.default == null) delete o.default;
  }
  return options;
}

module.exports = { parseHelp };
