'use strict';
// What the words in a model's name mean when the dictionary (lib/glossary) does not know them: read from the page of the
// model, and of the model it was made from. New models come out every day, so no list of words can hold them all; their
// makers do write down what they are. "Muse-Glimmer-1.5-30B-Unbound-Basalt" is made from "…-Unbound", which is made from
// Meta's "Muse-Glimmer-1.5-30B": "Muse-Glimmer" is explained by Meta's page, "Unbound" by the page of the one who added it.
//
//   names({ dir, card }) gives { explain({ source, repo, word, updated }), learned(word), read(...) }
//   card(repo, ms, source): the text of a page, null when there is none (lib/hub.js)
//
// The page is somebody else's text: it is only ever shown as plain text, short, without links, and with its source said.
// What was read is kept in the data folder for a week (longer while the site cannot be reached), so a word is explained
// without waiting the next time, and a model file that does not say where it came from can still be explained by it.
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const DAY = 86400000, KEEP = 7 * DAY, SOON = DAY / 2, MOST = 800, HOPS = 4, LONG = 280;
const REPO = /^[\w.-]+\/[\w.-]+$/;
const okRepo = r => typeof r === 'string' && REPO.test(r) && !/(^|\/)\.+(\/|$)/.test(r);
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const nameOf = repo => repo.split('/')[1], makerOf = repo => repo.split('/')[0];

// ---- a page, taken apart ----
const unquote = s => s.trim().replace(/^(["'])(.*)\1$/, '$2').trim();
// "base_model" in the block of settings a page starts with: one name, or a list of them
function baseOf(head) {
  const at = head.search(/^base_model:/m); if (at < 0) return [];
  const lines = head.slice(at).split('\n'); const first = unquote(lines[0].slice('base_model:'.length));
  const list = first ? (first.startsWith('[') ? first.slice(1).replace(/\].*$/, '').split(',').map(unquote) : [first]) : [];
  if (!first) for (const l of lines.slice(1)) { const m = /^\s*-\s+(.+)$/.exec(l); if (!m) break; list.push(unquote(m[1])); }
  return list.filter(okRepo);
}
const relationOf = head => { const m = /^base_model_relation:\s*["']?(\w+)/m.exec(head); return m ? m[1] : null; };
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
// One line of a page as plain words: no pictures, no links, no marks, nothing invisible.
// (Every repeat has a limit, and a block is cut before it is read: a page made to be slow must not hold RoundHouse up.)
const plain = s => s.slice(0, 3000).replace(/!\[[^[\]]{0,300}\]\([^()]{0,600}\)/g, ' ').replace(/\[((?:[^[\]]|\[[^[\]]{0,80}\]){0,300})\]\([^()]{0,600}\)/g, '$1').replace(/<[^<>]{0,600}>/g, ' ').replace(/&(#?\w+);/g, (m, k) => ENTITY[k.toLowerCase()] ?? ' ')
  .replace(/https?:\/\/\S+|www\.\S+/g, ' ').replace(/(\*\*|__|~~|`+)/g, '').replace(/(^|\W)[*_](\S[^*_]*\S|\S)[*_](?=\W|$)/g, '$1$2').replace(/\$[^$]{0,200}\$/g, ' ')
  .replace(/[\p{Extended_Pictographic}\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe0f\ufeff]/gu, '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\(\s*\)|\[\s*\]/g, ' ').replace(/\s+/g, ' ').replace(/\s+([,.;:!?)])/g, '$1').trim();
// Takes out everything from one mark to another, reading the page once.
function without(t, open, close, gap = '\n\n') { const low = t.toLowerCase(); let out = '', i = 0; for (;;) { const a = low.indexOf(open, i); if (a < 0) return out + t.slice(i); const b = low.indexOf(close, a + open.length); out += t.slice(i, a) + gap; if (b < 0) return out + t.slice(a + open.length); i = b + close.length; } }
// Blocks of prose: { text, list }. Code, tables, headings and notes to other programs are left out.
function blocks(body) {
  const out = []; let now = [], list = false;
  const end = () => { const text = plain(now.join(' ')).replace(/^#+\s+/, ''); if (text && !/^\[!\w+\]/.test(text) && !/ [|·•] .* [|·•] /.test(text)) out.push({ text, list }); now = []; list = false; };   // (a notice, or a row of links)
  let t = without(body, '<!--', '-->', ' '); for (const x of ['style', 'script', 'details', 'table', 'pre']) t = without(t, `<${x}`, `</${x}>`);
  t = t.replace(/<\/?(p|div|h\d|br|center|li|ul|ol|a|img)\b[^<>]{0,600}>/gi, m => (/^<\/?(a|img)\b/i.test(m) ? ' ' : '\n\n'));
  let code = false;
  for (const raw of t.split(/\r?\n/)) {
    const l = raw.trim();
    if (/^(```|~~~)/.test(l)) { end(); code = !code; continue; } if (code) continue;
    if (!l || /^#{1,6}\s/.test(l) || /^\|.*\|/.test(l) || /^[-=*_\s|:]+$/.test(l)) { end(); continue; }
    const item = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(l); if (item) { end(); list = true; now.push(item[1]); continue; }
    now.push(l.replace(/^(>\s*)+/, ''));
  }
  end(); return out;
}
// a stop ends a sentence when a space and a capital, a quote or a bracket follow, and it does not end a short form
const sentences = text => { const out = []; let from = 0; for (const m of text.matchAll(/[.!?。！？]["')\]]*\s+(?=["'(\[]?[\p{Lu}\p{Lo}\d])/gu)) { const s = text.slice(from, m.index + m[0].length).trim(); if (/(?:\b(?:e\.g|i\.e|vs|etc|Dr|Mr|No|Fig|al|approx)|\b[A-Z])\.$/.test(s)) continue; out.push(s); from = m.index + m[0].length; } const rest = text.slice(from).trim(); if (rest) out.push(rest); return out; };
const cut = (s, max = LONG) => { if (s.length <= max) return s; const c = s.slice(0, max - 1); return `${c.slice(0, Math.max(c.lastIndexOf(' '), max * 0.7)).replace(/[\s,;:(–-]+$/, '')}…`; };
const AD = /\b(affiliated|endorsed|from source|reference for the|getting started|temporary|welcome|thank|please|excited|cookies?|terms of|licen[sc]ed? under|cryptocurrency|warning|not maintained|discord|follow us|follow @?\w+ on|join (us|our)|subscribe|sponsor|donat\w+|patreon|ko-?fi|star us|github stars|click here|sign up|try it (now|out)|read our|see our|check out|demo is|available on|technical report|api key|table of contents)\b/i;
const IS = /\b(is|are|was|were|introduc\w+|present\w*|releas\w+|provid\w+|contain\w*|stands? for|refers? to|means?|built|based|fine-?tuned?|quanti[sz]\w+|version|model|merge|trained)\b/i;
const ENGLISH = /\b(the|a|an|is|are|of|and|to|for|with|in|on|by|from|this|that|it)\b/gi;
const prose = s => s.length >= 40 && (s.match(ENGLISH) || []).length >= 2 && s.split(' ').length >= 7 && IS.test(s) && !AD.test(s) && (s.match(/\p{L}/gu) || []).length > s.length * 0.55;

function parse(text, repo) {
  const t = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'); const m = /^\s*---\n([\s\S]*?)\n---\s*(?:\n|$)/.exec(t);
  const head = m ? m[1] : '', all = blocks((m ? t.slice(m[0].length) : t).slice(0, 100000));
  const said = []; for (const b of all) for (const s of sentences(b.text)) if (s.length >= 12 && !AD.test(s)) said.push(cut(s));
  // what the model is: the sentence near the top that says "<its name> is a …", else the first real one, and the next with it
  const top = []; for (const b of all) if (!b.list || top.length > 12) { const ss = sentences(b.text); ss.forEach((x, k) => { if (prose(x) && top.length < 40) top.push({ s: x, next: ss[k + 1], at: top.length }); }); }
  const first = String(repo || '').split('/').pop().split(/[^\p{L}\p{N}]+/u).find(x => /\p{L}{2}/u.test(x)); const subject = first ? new RegExp(`^.{0,40}(?<![\\p{L}\\p{N}])${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.{0,110}?\\s(?:is|are)\\s(?:an?|the|our|one)\\s`, 'iu') : null;
  const worth = x => (subject && subject.test(x.s) ? 6 : 0) + (/\b(is|are) (an?|the|our|one)\b/i.test(x.s) ? 2 : 0) + (/\b(model|family|version|dataset|merge|quanti[sz]\w*|fine-?tun\w*)\b/i.test(x.s) ? 2 : 0) - (/:$/.test(x.s) ? 3 : 0) - (/\b(I|we|you|your)\b/.test(x.s) ? 1.5 : 0) - (/\bnot\b/.test(x.s) ? 1 : 0) - x.at * 0.3;
  top.sort((a, b) => worth(b) - worth(a)); const pick = top[0] && worth(top[0]) > 0 ? top[0] : null;
  let intro = pick ? cut(pick.s) : null; if (pick && pick.next && prose(pick.next) && !/:$/.test(pick.next) && intro.length + pick.next.length < 230) intro += ` ${pick.next}`;
  return { base: baseOf(head), relation: relationOf(head), intro, said: [...new Set(said)].slice(0, 150) };
}
// The sentence that says most about a word: one that defines it before one that only names it.
function sentenceFor(word, page, whole) {
  const bits = String(word).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(b => b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')); if (!bits.length) return null;
  const w = bits.join('[\\s._-]*'); const has = new RegExp(`(?<![\\p{L}\\p{N}])${w}(?![\\p{L}\\p{N}])`, 'iu');
  const defines = new RegExp(`(?<![\\p{L}\\p{N}])${w}["')\\]]*\\s*(?:\\([^)]{0,60}\\)\\s*)?(?:=|:|–|—|is\\b|are\\b|means\\b|stands for|refers to|\\()|(?:called|named|stands for|short for)\\s+["'(]*${w}(?![\\p{L}\\p{N}])|\\(${w}\\)`, 'iu');
  // "Neutrino-2 is a …", "Ornith 1.5 Mini, our small one, is the …": the word is what the sentence is about
  const about = new RegExp(`^(?:[^\\p{L}\\p{N}]*(?:the|our|meet|introducing|about|what is)\\s+)?[^\\p{L}\\p{N}]*${w}(?![\\p{L}\\p{N}])(?:[^.:;]{0,70}?\\s)?(?:is|are|was|means|stands for|refers to|=)\\s`, 'iu');
  let best = null, most = 0; const short = norm(word).length < 3;
  for (const s of [page.intro, ...page.said]) {
    if (!s || s.length < 25 || !has.test(s)) continue;
    // a sentence that has the word only inside the model's whole name does not say what the word is
    const alone = !whole || has.test(s.split(whole).join(' ')); const d = defines.test(alone && whole ? s.split(whole).join(' ') : s);
    const a = about.test(s), good = prose(s); if ((short && !d) || (!good && !(d && (s.match(ENGLISH) || []).length))) continue;
    const score = (a ? 5 : 0) + (d ? 3 : 0) + (alone ? 1 : 0) + (good ? 1 : 0) + (s === page.intro ? 1.5 : 0) - (/[…:]$/.test(s) ? 1 : 0) - (/\bnot\b/.test(s) ? 2 : 0) - (/\b(we|you|your|use|run|see)\b/i.test(s) ? 1 : 0);
    if (score > most) { most = score; best = s; }
  }
  return most >= 4 ? best : null;
}

module.exports = function names({ dir, card, clock = Date.now }) {
  const memory = new Map(), busy = new Map(); let running = 0; const queue = [];
  const slot = async fn => { if (running >= 6) await new Promise(r => queue.push(r)); running++; try { return await fn(); } finally { running--; const next = queue.shift(); if (next) next(); } };
  const fileOf = key => path.join(dir, `${crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`);
  const write = (f, o) => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${f}.new`, JSON.stringify(o)); fs.renameSync(`${f}.new`, f); } catch { /* it is read again another time */ } };
  let kept = 0;
  const trim = () => { if (++kept % 50 !== 1) return; try { const all = fs.readdirSync(dir).filter(f => /^[0-9a-f]{32}\.json$/.test(f)).map(f => path.join(dir, f)).map(f => ({ f, at: fs.statSync(f).mtimeMs })).sort((a, b) => b.at - a.at); for (const x of all.slice(MOST)) fs.unlinkSync(x.f); } catch { /* next time */ } };

  // One page, taken apart: { repo, base, relation, intro, said, at, none }. "updated": when the site says the model last
  // changed, so a page that was rewritten is read again, though not more than twice a day.
  async function read(source, repo, updated) {
    const key = `${source}:${repo.toLowerCase()}`; let have = memory.get(key);
    if (!have) { try { have = JSON.parse(fs.readFileSync(fileOf(key), 'utf8')); if (!have || have.v !== 1 || !Array.isArray(have.said)) have = null; } catch { have = null; } if (have) memory.set(key, have); }
    const age = have ? clock() - have.at : Infinity; const changed = have && updated && Date.parse(updated) > have.at && age > SOON;
    if (have && age < (have.none ? SOON : KEEP) && !changed) return have;
    if (!busy.has(key)) busy.set(key, slot(() => card(repo, 8000, source)).then(text => {
      const page = { v: 1, repo, at: clock(), ...(text == null ? { none: true, base: [], relation: null, intro: null, said: [] } : parse(text, repo)) };
      if (memory.size > 400) memory.delete(memory.keys().next().value); memory.set(key, page); write(fileOf(key), page); trim(); return page;
    }).finally(() => busy.delete(key)));
    try { return await busy.get(key); } catch (e) { if (have) return have; throw e; }   // the site cannot be reached: what was read before
  }
  // The model, the one it was made from, and so on back to the first.
  async function chain(source, repo, updated, base) {
    const out = [], seen = new Set(); let at = repo;
    while (at && out.length < HOPS && !seen.has(at.toLowerCase())) {
      seen.add(at.toLowerCase()); let page; try { page = await read(source, at, out.length ? null : updated); } catch (e) { if (!out.length && !base) throw e; page = { repo: at, base: [], said: [], intro: null, none: true, lost: true }; }
      out.push(page); at = page.base[0] || (out.length === 1 ? base : null);
    }
    return out;
  }

  // ---- words learned from first models (the ones made from no other): family names ----
  const LEARNED = path.join(dir, 'words.json'); let words = null;
  const book = () => { if (!words) { try { words = new Map(Object.entries(JSON.parse(fs.readFileSync(LEARNED, 'utf8')))); } catch { words = new Map(); } } return words; };
  function learn(word, x) {
    const k = norm(word); if (k.length < 4 || !x.quote) return; const b = book(), was = b.get(k); if (was && was.quote === x.quote) return;
    b.delete(k); b.set(k, { word, quote: x.quote, repo: x.repo, source: x.source }); while (b.size > 2000) b.delete(b.keys().next().value); write(LEARNED, Object.fromEntries(b));
  }
  // for a name with no address: the whole word, else the longest learned word it starts with
  function learned(word) {
    const bits = String(word || '').split(/([-_.\s]+)/);
    for (let n = bits.length; n > 0; n -= 2) { const w = bits.slice(0, n).join(''), x = book().get(norm(w)); if (x) return { word: w, quote: x.quote, from: { repo: x.repo, source: x.source }, role: 'family' }; }
    return null;
  }

  // What one word of a model's name means: { word, role, quote, about, from: { repo, source }, made }.
  //   role: 'original' (it comes from the name of the model this one was made from), 'own' (this model's maker put it there)
  //   quote: the sentence about it; about: true when the page does not explain the word, so the quote is about the model
  async function explain({ source = 'huggingface', repo, word, updated, base }) {
    if (!okRepo(repo) || !['huggingface', 'modelscope'].includes(source)) throw new Error('That is not a model address.');
    const w = String(word || '').slice(0, 120); if (!norm(w)) throw new Error('No word was asked about.');
    const line = await chain(source, repo, updated, okRepo(base) ? base : null); const k = norm(w);
    let i = 0; for (let n = 1; n < line.length; n++) if (norm(nameOf(line[n].repo)).includes(k)) i = n;
    const from = line[i], made = line[1] ? line[1].repo : null; const whole = nameOf(from.repo);
    // the words together, else the first of them the page says something about
    const quote = [w, ...(/[-_.\s]/.test(w) ? w.split(/[-_.\s]+/).filter(x => x.length > 3) : [])].reduce((q, x) => q || sentenceFor(x, from, whole), null);
    const out = { word: w, role: i ? 'original' : 'own', quote: quote || from.intro || null, about: !quote, from: { repo: from.repo, source }, made: i ? null : made };
    if (from.lost) out.lost = true; if (from.none) out.none = true;   // (none: no page, or one that is shown only to who accepted its terms)
    // a first model's own name is its family's: known from now on for files that do not say where they came from
    if (!from.base.length && !from.none && norm(nameOf(from.repo)).startsWith(k)) learn(w, { quote: quote || from.intro, repo: from.repo, source });
    return out;
  }
  return { explain, learned, read, makerOf };
};
Object.assign(module.exports, { parse, sentenceFor, okRepo, norm });
