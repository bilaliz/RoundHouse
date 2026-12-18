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
  const body = line.replace(/^\s+/, '').replace(/,\s+(?=-)/g, ', ');
  const m = body.match(/^(.*?\S)\s{2,}(\S.*)$/);
  return m ? { spec: m[1], desc: m[2] } : { spec: body.trim(), desc: '' };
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
  if (parts.some(p => /^[A-Z][A-Z_]*$/.test(p) && p.length > 1)) return null; // MODE|GPU are names, not choices
  return parts;
}

function inferType(opt) {
  const v = (opt.value || '').trim();
  if (!v) return 'bool';
  if (opt.choices) return 'enum';
  const bare = v.replace(/^[\[<{(]|[\]>})]$/g, '');
  if (PATH_WORDS.test(bare)) return 'path';
  if (/\.\.\./.test(v)) return 'number';
  if (NUMBER_WORDS.has(bare.toUpperCase())) return 'number';
  if (opt.default != null && /^-?\d+(\.\d+)?$/.test(String(opt.default))) return 'number';
  return 'text';
}

function findDefault(desc) {
  const m = desc.match(/\(default:?\s*['"]?([^'",;)]+?)['"]?\s*(?:[,;)]|$)/i) || desc.match(/\bdefault:?\s+(-?\d[\d.]*)\b/i);
  if (!m) return null;
  const d = m[1].trim();
  if (d.split(/\s+/).length > 2) return null;
  if (!d || /^(unused|none$|empty|same as|loaded from|the |auto-|read from)/i.test(d)) return null;
  return d.length > 40 ? null : d;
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

function parseSpec(spec, section) {
  const groups = spec.split(/,\s+(?=-)/);
  // one comma group holding several flags with values between them means several separate options
  if (groups.length === 1) {
    const tokens = groups[0].split(/\s+/);
    const starts = tokens.map((t, i) => (/^-{1,2}[A-Za-z][\w.-]*$/.test(t) ? i : -1)).filter(i => i >= 0);
    if (starts.length > 1 && starts[0] === 0) {
      const adjacent = starts.every((s, i) => i === 0 || s === starts[i - 1] + 1);
      if (!adjacent) {
        return starts.map((s, i) => buildOption([tokens[s]], tokens.slice(s + 1, starts[i + 1] ?? tokens.length).join(' '), section));
      }
    }
  }
  const flags = []; let value = ''; let spill = '';
  for (const g of groups) {
    const tokens = g.trim().split(/\s+/);
    let i = 0;
    while (i < tokens.length && /^-{1,2}[A-Za-z0-9]/.test(tokens[i])) flags.push(tokens[i++]);
    // the value name ends where ordinary prose starts (a help line that used one space before its text)
    let j = i;
    while (j < tokens.length && !/^[A-Za-z][a-z]+[:;.,]?$/.test(tokens[j]) && !tokens[j].startsWith('-')) j++;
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
    o.type = inferType(o);
    if (!o.choices) delete o.choices;
    if (o.default == null) delete o.default;
  }
  return options;
}

module.exports = { parseHelp };
