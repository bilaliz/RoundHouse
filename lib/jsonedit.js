// Adds or takes away one entry in another program's settings file (JSON, with or without comments and trailing commas)
// and leaves every other byte as it was. Whatever cannot be read with certainty is refused with a reason, never guessed.
//   get(text, ['mcpServers', 'roundhouse'])             its value, or undefined
//   set(text, ['mcpServers', 'roundhouse'], value)      the new text (missing objects on the way are made)
//   remove(text, path)                                  the new text (what set() added is gone again, byte for byte)
//   editFile(file, change)                              the same on a file: a backup beside it, written in one step
'use strict';
const fs = require('fs');
const path = require('path');
const { isDeepStrictEqual } = require('util');

const LIMIT = 4 << 20;
class Refused extends Error {}
const no = why => { throw new Refused(why); };

// ---- reading: every value with where it starts and ends ----
// An object: { type: 'object', start, end, members: [{ key, start, value, comma }] } (start: of the key; comma: where the comma after it is, or -1)
function parse(text) {
  let i = text.charCodeAt(0) === 0xFEFF ? 1 : 0, depth = 0;
  const line = at => text.slice(0, at).split('\n').length;
  const bad = (what, at = i) => no(`${what} on line ${line(at)}`);
  const skip = () => {
    for (;;) {
      while (i < text.length && ' \t\r\n'.includes(text[i])) i++;
      if (text.startsWith('//', i)) { while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++; continue; }
      if (text.startsWith('/*', i)) { const e = text.indexOf('*/', i + 2); if (e < 0) bad('a comment that does not end'); i = e + 2; continue; }
      return;
    }
  };
  const string = () => {
    const from = i++; while (i < text.length && text[i] !== '"') { if (text[i] === '\n') bad('a text that does not end', from); i += text[i] === '\\' ? 2 : 1; }
    if (i >= text.length) bad('a text that does not end', from); i++;
    try { return JSON.parse(text.slice(from, i)); } catch { return bad('a text that cannot be read', from); }
  };
  const value = () => {
    if (++depth > 200) bad('too many levels');
    skip(); const start = i, c = text[i]; let out;
    if (c === '{' || c === '[') {
      const object = c === '{', close = object ? '}' : ']'; out = { type: object ? 'object' : 'array', start, members: [] }; i++;
      const seen = new Set();
      for (skip(); text[i] !== close; skip()) {
        const m = { start: i, comma: -1 };
        if (object) { if (text[i] !== '"') bad(i < text.length ? 'something that is not a name in quotes' : 'an unfinished end'); m.key = string(); if (seen.has(m.key)) bad(`"${m.key.slice(0, 60)}" a second time`, m.start); seen.add(m.key); skip(); if (text[i] !== ':') bad('a missing colon'); i++; }
        m.value = value(); out.members.push(m); skip();
        if (text[i] === ',') { m.comma = i++; } else if (text[i] !== close) bad(i < text.length ? 'a missing comma' : 'an unfinished end');
      }
      i++;
    } else if (c === '"') out = { type: 'string', start, value: string() };
    else {
      const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?![\w.+-])/.exec(text.slice(i, i + 400)); if (!m) bad(i < text.length ? 'something that is not JSON' : 'an unfinished end');
      i += m[0].length; out = { type: 'plain', start, value: JSON.parse(m[0]) };
    }
    out.end = i; depth--; return out;
  };
  const root = value(); skip(); if (i < text.length) bad('more text after the end'); return root;
}
const data = n => (n.type === 'object' ? Object.fromEntries(n.members.map(m => [m.key, data(m.value)])) : n.type === 'array' ? n.members.map(m => data(m.value)) : n.value);
const member = (n, key) => n.members.find(m => m.key === key);

function find(root, keys) {
  let n = root;
  for (const k of keys) { if (n.type !== 'object') return undefined; const m = member(n, k); if (!m) return undefined; n = m.value; }
  return n;
}
const get = (text, keys) => { const n = find(parse(text), keys); return n && data(n); };

// ---- writing ----
const newline = text => { const m = text.match(/\r?\n/); return m ? m[0] : '\n'; };
const unitOf = text => { const m = text.match(/\n([ \t]+)["/]/); return m ? (m[1][0] === '\t' ? '\t' : m[1].length > 8 ? '  ' : m[1]) : '  '; };
const indentAt = (text, at) => { const from = text.lastIndexOf('\n', at - 1) + 1; return text.slice(from, at).match(/^[ \t]*/)[0]; };
// the end of the last comment between two places that hold only space, commas and comments
function afterComments(text, from, to) {
  let end = from;
  for (let i = from; i < to;) {
    if (text.startsWith('//', i)) { while (i < to && !'\r\n'.includes(text[i])) i++; end = i; } else if (text.startsWith('/*', i)) { i = text.indexOf('*/', i) + 2; end = i; } else i++;
  }
  return end;
}
function insert(text, obj, key, value) {
  const flat = !/\n/.test(text) && obj.members.length > 0; const nl = newline(text), unit = unitOf(text);
  const last = obj.members[obj.members.length - 1], base = indentAt(text, obj.start);
  const own = last && /^[ \t]*$/.test(text.slice(text.lastIndexOf('\n', last.start - 1) + 1, last.start)) ? indentAt(text, last.start) : base + unit;
  const body = `${JSON.stringify(key)}: ${flat ? JSON.stringify(value) : JSON.stringify(value, null, unit).split('\n').join(nl + own)}`;
  if (!last) {
    const inside = text.slice(obj.start + 1, obj.end - 1), at = afterComments(text, obj.start + 1, obj.end - 1);
    return text.slice(0, at) + nl + own + body + (/\n/.test(inside.slice(at - obj.start - 1)) ? '' : nl + base) + text.slice(at);
  }
  const trailing = last.comma >= 0, from = trailing ? last.comma + 1 : last.value.end, at = afterComments(text, from, obj.end - 1);
  return text.slice(0, last.value.end) + (trailing ? '' : ',') + text.slice(last.value.end, at) + (flat ? ' ' : nl + own) + body + (trailing ? ',' : '') + text.slice(at);
}
function cut(text, obj, key) {
  const k = obj.members.findIndex(m => m.key === key), m = obj.members[k], prev = obj.members[k - 1], last = k === obj.members.length - 1;
  let from = m.start; while (' \t\r\n'.includes(text[from - 1])) from--;
  let to = m.comma >= 0 ? m.comma + 1 : m.value.end;
  if (obj.members.length === 1 && /^\s*$/.test(text.slice(obj.start + 1, from)) && /^[ \t\r\n]*$/.test(text.slice(to, obj.end - 1)) && text.slice(to, obj.end - 1) === newline(text) + indentAt(text, obj.start)) to = obj.end - 1;
  const head = last && m.comma < 0 && prev ? text.slice(0, prev.comma) + text.slice(prev.comma + 1, from) : text.slice(0, from);
  return head + text.slice(to);
}
// What was asked for is what changed, and nothing else: read again after every change.
function sure(before, after, keys, value) {
  const want = structuredClone(before); let o = want; const own = (x, k) => Object.prototype.hasOwnProperty.call(x, k);
  for (const k of keys.slice(0, -1)) { if (!own(o, k)) o[k] = {}; o = o[k]; }
  const k = keys[keys.length - 1]; if (value === undefined) delete o[k]; else o[k] = value;
  let now; try { now = data(parse(after)); } catch { now = undefined; }
  if (!isDeepStrictEqual(now, want)) no('something RoundHouse could not change safely');
  return after;
}
function set(text, keys, value) {
  if (!text.replace(/^\uFEFF/, '').trim()) text = `${text}{}\n`;
  const before = data(parse(text)); let out = text;
  if (find(parse(out), keys)) out = remove(out, keys);
  for (let d = 0; d < keys.length; d++) {
    const n = find(parse(out), keys.slice(0, d)); if (n.type !== 'object') no(d ? `"${keys[d - 1]}" that is not a group of settings` : 'no group of settings at its start');
    if (d === keys.length - 1) out = insert(out, n, keys[d], value); else if (!member(n, keys[d])) out = insert(out, n, keys[d], {});
  }
  return sure(before, out, keys, value);
}
function remove(text, keys) {
  const root = parse(text); if (!find(root, keys)) return text;
  return sure(data(root), cut(text, find(root, keys.slice(0, -1)), keys[keys.length - 1]), keys, undefined);
}

// ---- files ----
const backupOf = file => `${file}.before-roundhouse`;
function readFile(file) {
  let buf; try { const st = fs.statSync(file); if (!st.isFile()) no('no file but something else'); if (st.size > LIMIT) no('more than RoundHouse reads (4 MB)'); buf = fs.readFileSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const text = buf.toString('utf8'); if (!Buffer.from(text, 'utf8').equals(buf)) no('letters that are not UTF-8'); return text;
}
// change(text): the new text. A link is followed, so a settings file kept elsewhere stays a link. Gives { file, backup, made, changed }.
function editFile(file, change) {
  let real = file; try { real = fs.realpathSync(file); } catch { /* not there yet */ }
  const before = readFile(real), after = change(before || ''); if (after === (before || '')) return { file, backup: null, made: false, changed: false };
  fs.mkdirSync(path.dirname(real), { recursive: true });
  const mode = before == null ? 0o600 : fs.statSync(real).mode & 0o777; let backup = null;
  if (before != null) { backup = backupOf(real); fs.writeFileSync(backup, before, { mode: 0o600 }); }
  const part = `${real}.${process.pid}.roundhouse-new`;
  try {
    fs.writeFileSync(part, after, { mode, flag: 'wx' });
    if (readFile(real) !== before) throw new Refused('a change made by another program just now. Try again');
    fs.renameSync(part, real);
  } finally { try { fs.unlinkSync(part); } catch { /* in place */ } }
  return { file, backup, made: before == null, changed: true };
}

module.exports = { parse, get, set, remove, readFile, editFile, backupOf, Refused };
