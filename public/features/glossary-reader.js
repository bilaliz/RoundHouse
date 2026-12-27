'use strict';
// The name reader for RoundHouse's knowledge dictionary (lib/glossary): it splits a model name or file name into its
// parts and gives each part the dictionary entry that explains it, or nothing. Pure: no page, no files, no network.
// The same file runs in the window (it is a feature file, loaded before public/features/glossary.js) and on the
// server (lib/glossary/index.js requires it), so both read names the same way.
//
// makeGlossary(dict, { engines }) gives { read(name, opts), lookup(token, ctx), entry(id), summary(label), forFlag(flag),
// engineEntry(manifest), categories }. dict is what /api/glossary serves: { categories, entries, templates }.
// engines: a function that gives the plug-ins ({ id, name, tagline, formats }), for engine names and engines' own formats.
(function () {
  const SEP = /[-_./\s:]/;
  const SEP_CHAR = '[-_./\\s:]';
  const END = `(?=${SEP_CHAR}|$)`;
  // Parts that hold separators of their own and stay one part. Tried in this order at the start of each part, and only
  // taken when a separator or the end follows. A word in the dictionary that holds a separator is tried before these.
  const COMPOUND = [
    /\d{1,5}-of-\d{1,5}/,                                   // a split file: 00001-of-00002
    /UD-(?:IQ|TQ|Q)\d+(?:_[A-Z0-9]+)*/i,                    // unsloth Dynamic: UD-Q4_K_XL
    /(?:IQ|TQ|Q)\d+(?:_(?:XXS|XS|XL|NL|[0-9KSML]))+/i,       // GGUF compression with its pieces: Q4_K_M, IQ1_S, Q8_0
    /\d+(?:\.\d+)?B-A\d+(?:\.\d+)?B/i,                      // total and active parameters: 35B-A3B
    /\d+(?:\.\d+)?-?bpw/i,                                  // bits per weight: 4.0bpw, 6.5-bpw
    /\d+-bits?/i,                                           // 4-bit
    /\d+x\d+(?:\.\d+)?B/i,                                  // experts x size: 8x7B
    /\d+(?:\.\d+)?[BMT]/i,                                  // parameters: 0.6B, 135M
    /20\d\d-[01]\d-[0-3]\d/,                                // a date: 2025-07-31
    /v\d+(?:\.\d+)+/i,                                      // a version: v0.3
    /\d+(?:\.\d+)+/,                                        // a bare version: 1.5
    /[A-Za-z]+\d+(?:\.\d+)+/,                               // a family with its version: Qwen2.5
  ].map(re => new RegExp(`(?:${re.source})${END}`, `y${re.flags.replace('y', '')}`));
  const WORD = /[A-Za-z0-9]+/y;

  const fill = (s, v) => String(s || '').replace(/\{(\w+)\}/g, (m, k) => (v[k] != null ? String(v[k]) : m));
  const num = s => +String(s);
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const gbText = n => (n >= 10 ? String(Math.round(n)) : n >= 1 ? String(+n.toFixed(1)) : String(+n.toFixed(2)));

  // common picture sizes in pixels, which look like a month and a day but are not dates
  const PIXELS = new Set(['1024', '1080', '1152', '1216', '1280']);
  function makeGlossary(dict, opts = {}) {
    const thisYear = (opts.year || new Date().getFullYear()) % 100;
    const engines = typeof opts.engines === 'function' ? opts.engines : () => [];
    const T = (dict && dict.templates) || {};
    const entries = (dict && dict.entries) || [];
    const byId = new Map(), byWord = new Map(), byOwner = new Map(), pats = [], flags = [];
    const joined = [];                                          // dictionary words that hold a separator
    for (const e of entries) {
      byId.set(e.id, e);
      for (const w of e.words || []) { const k = w.toLowerCase(); if (!byWord.has(k)) byWord.set(k, e); if (SEP.test(k)) joined.push(k); }
      for (const w of e.owners || []) { const k = w.toLowerCase(); if (!byOwner.has(k)) byOwner.set(k, e); }
      for (const p of e.patterns || []) pats.push([new RegExp(`^(?:${p})$`, 'i'), e]);
      for (const f of e.flags || []) flags.push([new RegExp(`^(?:${f})$`, 'i'), e]);
    }
    joined.sort((a, b) => b.length - a.length);
    const piece = id => byId.get(id) || null;

    // ---- splitting ----
    function split(name) {
      const s = String(name || ''); const out = []; let i = 0;
      const low = s.toLowerCase();
      while (i < s.length) {
        if (SEP.test(s[i])) { let j = i; while (j < s.length && SEP.test(s[j])) j++; out.push({ text: s.slice(i, j), sep: true }); i = j; continue; }
        let took = null;
        for (const w of joined) if (low.startsWith(w, i) && (i + w.length === s.length || SEP.test(s[i + w.length]))) { took = s.slice(i, i + w.length); break; }
        if (!took) for (const re of COMPOUND) { re.lastIndex = i; const m = re.exec(s); if (m) { took = m[0]; break; } }
        if (!took) { WORD.lastIndex = i; const m = WORD.exec(s); took = m ? m[0] : s[i]; }
        out.push({ text: took }); i += took.length;
      }
      return out;
    }

    // ---- families of labels read from their pieces (wording from the dictionary's templates) ----
    function level(bits) { return (T.bitLevels || []).find(l => bits <= l.upTo) || null; }
    function made(id, category, title, text, forYou, brief, parts, lines) {
      return { id, category, title, text: text.filter(Boolean).join(' '), forYou: forYou || null, brief: brief || null, composed: true, parts: parts || [], lines: lines || [] };
    }
    function quant(tok) {
      const m = /^(UD-)?(IQ|TQ|Q)(\d+)((?:_[A-Z0-9]+)*)$/i.exec(tok); if (!m || !T.quant) return null;
      const bits = num(m[3]); if (bits < 1 || bits > 8) return null;
      const bitsAll = m[4].split('_').filter(Boolean).map(x => x.toUpperCase());
      const kind = m[2].toUpperCase(); const lv = level(bits);
      const text = [fill(T.quant.text, { bits, real: (lv && lv.real) || bits })]; const parts = [], lines = [];
      // each piece: its sentence for the full text, and its short clause for a line of its own in the popover
      const add = id => { const p = piece(id); if (p) { text.push(p.text); parts.push(id); lines.push(p.short || p.text); } else throw new Error(`missing piece ${id}`); };
      try {
        if (m[1]) add('unsloth-dynamic');
        if (kind === 'IQ') add('quant-i'); if (kind === 'TQ') add('quant-t');
        let sized = false;
        for (const b of bitsAll) {
          if (b === 'K') add('quant-k');
          else if (b === '0' && kind === 'Q' && !bitsAll.includes('K')) add('quant-legacy-0');
          else if (b === '1' && kind === 'Q' && !bitsAll.includes('K')) add('quant-legacy-1');
          else if ((b === '0' || b === '1') && kind !== 'Q') { /* IQ4_0-style numbers are not used; TQ1_0 says the kind */ }
          else if (b === 'NL') add('quant-nl');
          else if (T.sizes && T.sizes[b.toLowerCase()] && !sized) {
            const p = piece('quant-size'); if (!p) return null;
            const v = { label: b, size: T.sizes[b.toLowerCase()] }; text.push(fill(p.text, v)); lines.push(fill(p.short || p.text, v)); parts.push('quant-size'); sized = true;
          } else return null;                                  // a piece nobody explained: say nothing rather than guess
        }
      } catch { return null; }
      const label = tok.toUpperCase();
      return made(`quant:${label}`, 'quant', fill(T.quant.title, { label, bits }), text, lv && lv.forYou, lv && `${bits}-bit, ${lv.brief}`, parts, lines);
    }
    function structured(tok, ctx) {
      let m;
      const q = quant(tok); if (q) return q;
      if (T.bits && (m = /^(\d+)-?bits?$/i.exec(tok)) && num(m[1]) >= 1 && num(m[1]) <= 16) {
        const n = num(m[1]); const lv = level(n);
        return made(`bits:${n}`, 'quant', fill(T.bits.title, { n }), [fill(T.bits.text, { n })], lv && lv.forYou, lv && `${n}-bit, ${lv.brief}`);
      }
      if (T.int && (m = /^int(\d+)$/i.exec(tok)) && [2, 3, 4, 8].includes(num(m[1]))) {
        const n = num(m[1]); const lv = level(n);
        return made(`int:${n}`, 'quant', fill(T.int.title, { n }), [fill(T.int.text, { n })], lv && lv.forYou, lv && `${n}-bit, ${lv.brief}`);
      }
      if (T.wa && (m = /^w(\d+)a(\d+)$/i.exec(tok))) {
        const w = num(m[1]), a = num(m[2]); const lv = level(w);
        return made(`wa:${w}:${a}`, 'quant', fill(T.wa.title, { w, a }), [fill(T.wa.text, { w, a })], lv && lv.forYou, lv && `${w}-bit, ${lv.brief}`);
      }
      if (T.group && (m = /^g(32|64|128|256)$/i.exec(tok))) return made(`group:${m[1]}`, 'quant', fill(T.group.title, { n: m[1] }), [fill(T.group.text, { n: m[1] })]);
      if (T.bpw && (m = /^(\d+(?:\.\d+)?)-?bpw$/i.exec(tok)) && num(m[1]) > 0 && num(m[1]) <= 16) {
        const n = num(m[1]); const lv = level(n);
        return made(`bpw:${m[1]}`, 'quant', fill(T.bpw.title, { n: m[1] }), [fill(T.bpw.text, { n: m[1] })], lv && lv.forYou, lv && `${m[1]} bits, ${lv.brief}`);
      }
      if (T.totalActive && (m = /^(\d+(?:\.\d+)?)B-A(\d+(?:\.\d+)?)B$/i.exec(tok))) return made(`params:${tok.toUpperCase()}`, 'size', fill(T.totalActive.title, { t: m[1], a: m[2] }), [fill(T.totalActive.text, { t: m[1], a: m[2] })], fill(T.totalActive.forYou, { t: m[1], a: m[2], gb16: gbText(num(m[1]) * 2) }));
      if (T.experts && (m = /^(\d+)x(\d+(?:\.\d+)?)B$/i.exec(tok))) return made(`params:${tok.toUpperCase()}`, 'size', fill(T.experts.title, { x: m[1], n: m[2] }), [fill(T.experts.text, { x: m[1], n: m[2] })]);
      if (T.active && (m = /^A(\d+(?:\.\d+)?)B$/i.exec(tok))) return made(`params:A${m[1]}B`, 'size', fill(T.active.title, { n: m[1] }), [fill(T.active.text, { n: m[1] })]);
      if (T.effective && (m = /^E(\d+(?:\.\d+)?)B$/i.exec(tok))) return made(`params:E${m[1]}B`, 'size', fill(T.effective.title, { n: m[1] }), [fill(T.effective.text, { n: m[1] })]);
      if (T.params && (m = /^(\d+(?:\.\d+)?)([BMT])$/i.exec(tok))) {
        const n = num(m[1]); const u = m[2].toUpperCase();
        // "1M" beside a parameter count elsewhere in the name is a context length (Qwen2.5-7B-Instruct-1M)
        if (u === 'M' && n <= 10 && ctx && ctx.hasParams && T.ctx) return made(`ctx:${n}M`, 'size', fill(T.ctx.title, { label: `${m[1]}M` }), [fill(T.ctx.text, { amount: `${m[1]} million` })]);
        if (n <= 0) return null;
        const unit = { B: 'billion', M: 'million', T: 'trillion' }[u]; const gb16 = n * 2 * (u === 'B' ? 1 : u === 'M' ? 1e-3 : 1e3);
        return made(`params:${m[1]}${u}`, 'size', fill(T.params.title, { n: `${m[1]}${u}` }), [fill(T.params.text, { amount: `${m[1]} ${unit}` })], fill(T.params.forYou, { gb16: gbText(gb16) }));
      }
      if (T.ctx && (m = /^(\d+)k$/i.exec(tok)) && [2, 4, 8, 16, 32, 64, 128, 200, 256, 512].includes(num(m[1]))) return made(`ctx:${m[1]}K`, 'size', fill(T.ctx.title, { label: `${m[1]}K` }), [fill(T.ctx.text, { amount: `${m[1]} thousand` })]);
      if (T.split && (m = /^(\d{1,5})-of-(\d{1,5})$/i.exec(tok)) && num(m[1]) >= 1 && num(m[1]) <= num(m[2])) return made('split', 'special', fill(T.split.title, { i: num(m[1]), n: num(m[2]) }), [fill(T.split.text, { i: num(m[1]), n: num(m[2]) })]);
      if (T.version && (m = /^v(\d+(?:\.\d+)*)$/i.exec(tok))) return made(`version:${m[1]}`, 'version', fill(T.version.title, { v: m[1] }), [fill(T.version.text, { v: m[1] })]);
      if (T.bareVersion && (m = /^(\d+\.\d+(?:\.\d+)?)$/.exec(tok))) return made(`version:${m[1]}`, 'version', fill(T.bareVersion.title, { v: m[1] }), [fill(T.bareVersion.text, { v: m[1] })]);
      if (T.date) {
        if ((m = /^(20\d\d)-?(0[1-9]|1[0-2])-?(0[1-9]|[12]\d|3[01])$/.exec(tok))) return made(`date:${tok}`, 'version', tok, [fill(T.date.full, { day: num(m[3]), month: MONTHS[num(m[2]) - 1], year: m[1] })]);
        // year and month (2507): only a year from 2023 up to next year, and a month 01 to 12
        if ((m = /^(\d\d)(0[1-9]|1[0-2])$/.exec(tok)) && num(m[1]) >= 23 && num(m[1]) <= thisYear + 1) return made(`date:${tok}`, 'version', tok, [fill(T.date.yearMonth, { month: MONTHS[num(m[2]) - 1], year: `20${m[1]}` })]);
        // month and day (0414, 1106): starting with 0, or 10 to 12, never a common picture size (1024, 1216…)
        if ((m = /^(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.exec(tok)) && !PIXELS.has(tok)) return made(`date:${tok}`, 'version', tok, [fill(T.date.monthDay, { day: num(m[2]), month: MONTHS[num(m[1]) - 1] })]);
      }
      return null;
    }

    // ---- engines, from their plug-ins ----
    function engineEntry(m) {
      if (!m || !m.id) return null;
      const formats = (m.formats || []).map(f => f.toUpperCase());
      const runs = formats.length && T.engine ? fill(T.engine.formats, { formats: formats.join(', ') }) : null;
      return { id: `engine:${m.id}`, category: 'engine', title: m.name || m.id, text: m.tagline || (T.engine && T.engine.noTagline) || '', forYou: runs, source: 'plug-in' };
    }
    // a format no dictionary entry names, that an engine's plug-in reads: explained by that engine
    function formatOfEngine(tok) {
      if (!T.engine) return null;
      const low = tok.toLowerCase(); const list = (engines() || []).filter(e => (e.formats || []).includes(low)); if (!list.length) return null;
      const names = list.slice(0, 3).map(e => e.name);
      return { id: `format:${low}`, category: 'format', title: tok.toUpperCase(), text: fill(T.engine.ownFormat, { engines: names.join(', ') }), forYou: list.length === 1 && list[0].tagline ? list[0].tagline : null, source: 'plug-in' };
    }

    // ---- looking a part up ----
    const memo = new Map();
    function lookup(tok, ctx = {}) {
      const key = `${ctx.owner ? 'o' : ''}${ctx.hasParams ? 'p' : ''}:${tok}`;
      if (memo.has(key)) return memo.get(key);
      let e = null; const low = String(tok).toLowerCase();
      if (ctx.owner) e = byOwner.get(low) || byWord.get(low) && byWord.get(low).category === 'packager' && byWord.get(low) || piece('publisher');
      else {
        e = byWord.get(low) || null;
        if (!e) for (const [re, x] of pats) if (re.test(tok)) { e = x; break; }
        if (!e) e = structured(tok, ctx);
        if (!e && ctx.format !== false) e = formatOfEngine(tok);
      }
      if (memo.size > 5000) memo.clear();
      memo.set(key, e);
      return e;
    }
    const PARAMS = /^(?:\d+(?:\.\d+)?B|\d+(?:\.\d+)?B-A\d+(?:\.\d+)?B|\d+x\d+(?:\.\d+)?B)$/i;
    // A name as parts: [{ text, sep, entry }]. opts.repo: the first part before a "/" is a Hugging Face account.
    function read(name, o = {}) {
      const s = String(name || '');
      const slash = s.indexOf('/');
      const isRepo = o.repo !== false && slash > 0 && slash === s.lastIndexOf('/') && !/\s/.test(s);
      const parts = isRepo ? [{ text: s.slice(0, slash), owner: true }, { text: '/', sep: true }, ...split(s.slice(slash + 1))] : split(s);
      const ctx = { hasParams: parts.some(p => !p.sep && PARAMS.test(p.text)) };
      for (const p of parts) if (!p.sep) p.entry = lookup(p.text, { ...ctx, owner: !!p.owner }) || null;
      return parts;
    }
    // The same for showing, where no part is left without an explanation: parts the dictionary does not know that stand
    // together are one word ("Muse-Glimmer", "Neutrino-2"), marked "unknown", for the page of the model to explain
    // (lib/names.js). base: the name of the model this one was made from: a word stops where the words of that name stop,
    // so what a maker added ("Unbound") stays apart from the original's name.
    const plainWords = s => new Set(String(s || '').toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean));
    function parts(name, o = {}) {
      const list = read(name, o), out = [], has = plainWords(o.base); const inBase = t => has.has(t.toLowerCase());
      for (let i = 0; i < list.length; i++) {
        const p = list[i], last = out[out.length - 1];
        if (p.sep || p.entry) { out.push(p); continue; }
        const before = last && last.sep ? out[out.length - 2] : null, joins = before && !before.sep && /^[-_ ]$/.test(last.text);
        if (/^\d{1,2}$/.test(p.text) && joins) {
          // a number of its own right after a family's name: which generation it is (Mistral-5, Gemma-4)
          if (before.entry && before.entry.category === 'family' && T.generation) { out.push({ ...p, entry: made(`generation:${before.entry.id}:${p.text}`, 'version', fill(T.generation.title, { n: p.text }), [fill(T.generation.text, { n: p.text, name: before.entry.title })]) }); continue; }
          if (before.unknown) { out.pop(); before.text += last.text + p.text; before.numbered = true; continue; }
        }
        if (joins && before.unknown && !before.numbered && /\p{L}/u.test(p.text) && (!has.size || inBase(before.last) === inBase(p.text))) { out.pop(); before.text += last.text + p.text; before.last = p.text; continue; }
        out.push({ ...p, unknown: true, last: p.text });
      }
      return out;
    }
    // One line for a label offered for download: "4-bit, a common balance of size and quality", or null.
    function summary(label) {
      for (const p of read(label, { repo: false })) if (p.entry && p.entry.brief) return p.entry.brief;
      return null;
    }
    function entry(id) { if (byId.has(id)) return byId.get(id); if (String(id).startsWith('engine:')) return engineEntry((engines() || []).find(e => `engine:${e.id}` === id)); return null; }
    function forFlag(flag) { const f = String(flag || '').replace(/^-+/, '').toLowerCase().replace(/_/g, '-'); for (const [re, e] of flags) if (re.test(f)) return e; return null; }
    const categories = new Map(((dict && dict.categories) || []).map(c => [c.id, c]));
    return { read, parts, split, lookup, summary, entry, forFlag, engineEntry, categories, clear: () => memo.clear(), entries };
  }

  const api = { makeGlossary };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.SBGlossaryReader = api;
})();
