'use strict';
// The knowledge dictionary: what each part of a model name, each file type, engine and setting means, in plain words.
// The entries are data, one JSON file per kind under lib/glossary/terms (adding a term is adding an entry there); the
// name reader that uses them is public/features/glossary-reader.js, shared with the window. docs/FEATURES.md says how a
// feature adds explanations, and how a second source (a plug-in's own terms, later) joins this one.
const fs = require('fs'), path = require('path');
const { makeGlossary } = require('../../public/features/glossary-reader.js');

const DIR = path.join(__dirname, 'terms');
// The longest each part of an entry may be, in characters: an explanation is one or two plain sentences.
// short: one clause, for a piece of a label read from its pieces (UD, K, XL), shown as its own line
const LIMITS = { id: 60, title: 48, text: 280, forYou: 200, brief: 48, short: 80 };
const KEYS = new Set(['id', 'category', 'words', 'owners', 'patterns', 'flags', 'title', 'text', 'forYou', 'brief', 'short', 'source']);
const LINK = /https?:|www\.|\]\(|<a[\s>]|\b[a-z0-9-]+\.(com|org|net|io|co|dev)\b/i;

// What is wrong with one entry, as a list of plain sentences (empty: nothing).
function check(e, categories) {
  const out = []; const at = `"${e && e.id}"`;
  if (!e || typeof e !== 'object' || Array.isArray(e)) return ['An entry must be an object.'];
  for (const k of Object.keys(e)) if (!KEYS.has(k)) out.push(`${at}: "${k}" is not a field of an entry.`);
  if (typeof e.id !== 'string' || !/^[a-z0-9][a-z0-9_:.-]*$/.test(e.id)) out.push(`${at}: "id" must be lower-case letters, digits and - _ : .`);
  if (!categories.has(e.category)) out.push(`${at}: "category" must be one of ${[...categories].join(', ')}.`);
  for (const k of ['title', 'text']) if (typeof e[k] !== 'string' || !e[k].trim()) out.push(`${at}: "${k}" is empty.`);
  for (const [k, max] of Object.entries(LIMITS)) {
    if (e[k] == null) continue;
    if (typeof e[k] !== 'string') { out.push(`${at}: "${k}" must be text.`); continue; }
    if (e[k].length > max) out.push(`${at}: "${k}" is ${e[k].length} characters; at most ${max}.`);
    if (k !== 'id' && LINK.test(e[k])) out.push(`${at}: "${k}" holds a link. Explanations never send anyone elsewhere.`);
  }
  for (const k of ['words', 'owners', 'patterns', 'flags']) {
    if (e[k] == null) continue;
    if (!Array.isArray(e[k]) || !e[k].every(w => typeof w === 'string' && w.trim())) { out.push(`${at}: "${k}" must be a list of text.`); continue; }
    if (k === 'patterns' || k === 'flags') for (const p of e[k]) { try { new RegExp(`^(?:${p})$`, 'i'); } catch { out.push(`${at}: the pattern ${p} is not a valid regular expression.`); } }
    if (k === 'words' || k === 'owners') for (const w of e[k]) if (w !== w.toLowerCase()) out.push(`${at}: "${w}" in "${k}" must be lower case (matching ignores case).`);
  }
  return out;
}

// Reads every file of one source. A file is { "source", "entries": [...] }; categories.json also holds "categories" and
// "templates" (the wording for names read from their pieces, such as Q5_K_L or 35B-A3B).
function readDir(dir) {
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
  const out = { categories: [], templates: {}, sources: [] };
  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\uFEFF/, ''));
    if (Array.isArray(j.categories)) out.categories.push(...j.categories);
    if (j.templates && typeof j.templates === 'object') Object.assign(out.templates, j.templates);
    if (Array.isArray(j.entries)) out.sources.push({ source: j.source || 'roundhouse', file: f, entries: j.entries });
  }
  return out;
}

// The whole dictionary: RoundHouse's own terms, then any other source (extra: [{ source, entries }]), which may add
// entries but never replace one: an id or a word another entry already has is left out, and said so in "problems".
function load({ dir = DIR, extra = [] } = {}) {
  const base = readDir(dir);
  const categories = new Set(base.categories.map(c => c.id));
  const problems = [], entries = [], ids = new Set(), words = new Map();
  for (const src of [...base.sources, ...extra]) {
    for (const raw of src.entries || []) {
      const bad = check(raw, categories);
      if (bad.length) { problems.push(...bad.map(b => `${src.file || src.source}: ${b}`)); continue; }
      if (ids.has(raw.id)) { problems.push(`${src.file || src.source}: "${raw.id}" is already an entry.`); continue; }
      const clash = [...(raw.words || []).map(w => `w:${w}`), ...(raw.owners || []).map(w => `o:${w}`)].find(k => words.has(k));
      if (clash) { problems.push(`${src.file || src.source}: "${raw.id}" claims "${clash.slice(2)}", which "${words.get(clash)}" already has.`); continue; }
      ids.add(raw.id); for (const w of raw.words || []) words.set(`w:${w}`, raw.id); for (const w of raw.owners || []) words.set(`o:${w}`, raw.id);
      entries.push({ ...raw, source: src.source });
    }
  }
  return { version: 1, categories: base.categories, templates: base.templates, entries, problems };
}

// What /api/glossary serves, built once: the dictionary as compact JSON (the window never needs "problems").
let built = null;
function served() {
  if (built) return built;
  const d = load();
  if (d.problems.length) console.error(`Glossary: ${d.problems.length} entries left out:\n  ${d.problems.join('\n  ')}`);
  const json = JSON.stringify({ version: d.version, categories: d.categories, templates: d.templates, entries: d.entries.map(({ source, ...e }) => (source === 'roundhouse' ? e : { ...e, source })) });
  const etag = `"g${require('crypto').createHash('sha1').update(json).digest('hex').slice(0, 16)}"`;
  built = { json, etag, dict: d };
  return built;
}

// The name reader on the server, with the engines' plug-ins for engine names and engines' own file types.
const reader = ({ engines = () => [] } = {}) => makeGlossary(served().dict, { engines });

// Each entry's text by id, for words a page needs before (or without) the whole dictionary: the hints under "How it
// answers" come with the answer settings themselves.
const texts = ids => { const by = new Map(served().dict.entries.map(e => [e.id, e.text])); return Object.fromEntries(ids.filter(id => by.has(id)).map(id => [id, by.get(id)])); };

module.exports = { load, check, served, reader, texts, LIMITS, DIR };
