// ---------- Chat: saved conversations, pictures, two models side by side, voice and pictures (replaces the core's Chat page) ----------
// Conversations are kept by the server in data/chat/<id>.json (lib/features/chat.js). Answers are drawn from Markdown
// by building elements; model text never goes through innerHTML. Voice, reading aloud, making pictures and seeing
// pictures use the chat helpers (public/features/assist.js, lib/features/assist.js), which start what they need.
(() => {
  const IC = {
    clip: 'm20.5 11.5-8.4 8.4a5.3 5.3 0 0 1-7.5-7.5l8.4-8.4a3.5 3.5 0 0 1 5 5l-8.4 8.4a1.8 1.8 0 0 1-2.5-2.5l7.8-7.8',
    pencil: 'M4 20h4L18.5 9.5a2.8 2.8 0 0 0-4-4L4 16v4Z|m13.5 6.5 4 4',
    trash: 'M4 7h16|M10 11v6|M14 11v6|M6 7l1 13h10l1-13|M9 7V4h6v3',
    again: 'M20 11a8 8 0 0 0-14.5-4.5L4 8|M4 3v5h5|M4 13a8 8 0 0 0 14.5 4.5L20 16|M20 21v-5h-5',
    side: 'M4 5h16v14H4Z|M9.5 5v14',
    down: 'M12 4v11|m7 10 5 5 5-5|M5 20h14',
    cols: 'M4 5h16v14H4Z|M12 5v14',
    compose: 'M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6|M17.6 3.4a2 2 0 0 1 2.9 2.9L12 14.8l-3.8.9.9-3.8Z',
    more: 'M5 12h.01|M12 12h.01|M19 12h.01',
    call: 'M4 12v-1a8 8 0 0 1 16 0v1|M4 13a2 2 0 0 1 2-2h1v7H6a2 2 0 0 1-2-2v-3Z|M20 13a2 2 0 0 0-2-2h-1v7h1a2 2 0 0 0 2-2v-3Z',
    file: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z|M14 3v5h5|M9 13h6|M9 17h4',
    ghost: 'M3 3l18 18|M10.6 5.1A9 9 0 0 1 21 12a9.7 9.7 0 0 1-2.3 3.4|M6.6 6.6A9.6 9.6 0 0 0 3 12s3 7 9 7a8.7 8.7 0 0 0 4.4-1.2|M9.9 10a3 3 0 0 0 4.2 4.2',
    cont: 'M5 12h11|m12 6 6 6-6 6|M20 5v14',
    check: 'M5 12.5 10 17 19 7',
    keys: 'M3 7h18v10H3Z|M7 11h.01|M11 11h.01|M15 11h.01|M8 14h8',
    chevd: 'm6 9 6 6 6-6',
  };
  const CX = { list: null, q: '', cur: null, pending: [], docs: [], listOpen: innerWidth >= 1100, wasWide: innerWidth >= 1100, show: false, draft: '', editing: null, ui: {}, sig: '', lastInst: null,
    mode: 'chat', voice: null, rec: null, call: null, status: null, route: null, proj: {}, visionBusy: null, slash: null };
  const paints = new WeakMap();                        // message -> function that redraws its bubble
  const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  // running models that chat: not the speech, picture, voice and embedding models the helpers use (the shared rule in
  // public/features/media-kinds.js: the engine's plug-in "tasks", the model's own kind and how it was started)
  const chatty = i => window.SBMediaKinds.canChat(i, S.lib.models.find(x => x.id === i.model) || null, S.engines.find(e => e.id === i.engine) || null);
  const readyList = () => S.status.instances.filter(i => i.status === 'ready' && chatty(i));
  const fromInst = i => ({ alias: i.alias, modelId: i.model, modelName: i.modelName, engine: i.engine, engineName: i.engineName, inst: i.id });
  const instOf = s => { if (!s || (!s.modelId && !s.alias)) return null; const r = readyList();
    return r.find(i => i.id === s.inst) || r.find(i => i.model === s.modelId && i.engine === s.engine) || r.find(i => i.model === s.modelId) || r.find(i => i.alias === s.alias) || null; };
  const startingOf = s => live().find(i => i.status === 'starting' && i.model === s.modelId);
  const onDemand = () => Object.entries(S.status.features || {}).some(([k, v]) => /demand/i.test(k) && v && v.enabled !== false);   // load on demand starts a model named in a request
  // Whether a running model can probably see pictures. llama.cpp-style engines need a vision projector file; the others are asked.
  const canSee = i => { if (!i) return null; if (i.kind === 'service' || i.format !== 'gguf') return true; return (i.args || []).some(a => /mmproj|--clip|vision/i.test(a)); };
  // Whether a running model takes the voice itself (lib/features/hearing.js). Then nothing is written down on the way, and it hears how something is said.
  const canHear = i => !!(i && ((S.status.features || {}).hearing || {})[i.id]);
  // it speaks as well, in one going conversation (public/features/live-voice.js)
  const liveOf = i => (i && ((S.status.features || {}).hearing || {})[i.id]) || null, talksLive = i => liveOf(i) === 'live', holdsCall = i => talksLive(i) || liveOf(i) === 'turns';      // "turns": it answers when the person pauses
  const hearsNow = () => { const c = CX.cur; return !!c && !c.compare && CX.mode !== 'image' && canHear(instOf(c.sides[0])); };
  // tried on Gemma 4 with real recordings: without it a small model repeats the words, and told to mind the tone it writes stage directions
  const HEAR = 'This is a spoken conversation: the messages of the user are recordings of their voice. Reply to what they say, as a person would. Let how they say it (mood, emphasis, hesitation) guide your reply, but do not describe it, and do not repeat their words.';
  const ALOUD = 'Your answer is read aloud: keep it short and natural, as in a conversation, without lists, headings or symbols.';
  const VOICE_MOST = 600;                               // seconds of earlier speech sent along with a message
  const sidesOf = c => (c.compare ? c.sides.slice(0, 2) : c.sides.slice(0, 1));
  const running = c => !!(c && c._run && c._run.size);
  const hasModel = s => !!(s && (s.modelId || s.alias));
  const fmtS = ms => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);

  function sideFor(prefer, other) {
    const r = readyList();
    const i = r.find(x => x.id === prefer) || r.find(x => x.id === CX.lastInst && (!other || x.id !== other.inst)) || r.find(x => !other || x.model !== other.modelId) || r[0];
    return { ...(i ? fromInst(i) : { alias: '', modelId: '', modelName: '', engine: '', engineName: '' }), messages: [] };
  }
  function newConv(prefer, temp) {
    const was = CX.cur && CX.cur.settings;
    return { id: null, title: '', titleByUser: false, created: 0, compare: false, temp: !!temp,
      settings: { system: was ? was.system : '', temperature: was ? was.temperature : '', top_p: was ? was.top_p || '' : '', max_tokens: was ? was.max_tokens : '' },
      sides: [sideFor(prefer || (CX.cur && CX.cur.sides[0] && instOf(CX.cur.sides[0]) || {}).id)], images: {}, _uploaded: new Set() };
  }

  // ---------- saving ----------
  const plain = c => ({ title: c.title, titleByUser: c.titleByUser, created: c.created, compare: c.compare, settings: c.settings,
    sides: c.sides.map(s => ({ alias: s.alias, modelId: s.modelId, modelName: s.modelName, engine: s.engine, engineName: s.engineName,
      messages: s.messages.map(({ role, content, thinking, images, voice, docs, kind, turn, stats, error, errorDetail, model, at, prompt, seed, size, via }) => ({ role, content, thinking, images, voice, docs, kind, turn, stats, error, errorDetail, model, at, prompt, seed, size, via })) })) });
  function save(c) {
    if (!c.id || c.temp) return Promise.resolve();
    c._saving = (c._saving || Promise.resolve()).then(async () => {
      const used = new Set(c.sides.flatMap(s => s.messages.flatMap(m => [...(m.images || []), ...(m.voice ? [m.voice.id] : [])])));
      for (const k of used) if (!c._uploaded.has(k) && c.images[k]) { await api(`chat/${c.id}/images`, 'POST', { id: k, data: c.images[k] }); c._uploaded.add(k); }
      const r = await api(`chat/${c.id}`, 'PUT', plain(c));
      if (!c.titleByUser) c.title = r.meta.title;
      if (CX.cur === c && CX.ui.title) CX.ui.title.textContent = c.title;
      await loadList();
    }).catch(e => toast(`The conversation could not be saved: ${e.message}`, true));
    return c._saving;
  }
  let saveTimer;
  const saveSoon = c => { clearTimeout(saveTimer); if (c.id && !c.temp && !running(c)) saveTimer = setTimeout(() => save(c), 600); };
  async function loadList() {
    try { CX.list = (await api(`chat${CX.q ? `?q=${encodeURIComponent(CX.q)}` : ''}`)).conversations; } catch (e) { CX.list = CX.list || []; }
    paintList();
  }
  function leaving() { endCall(); cancelRec(); AX.stopSpeaking(); CX.route = null; CX.mode = 'chat'; CX.docs = []; setStatus(null); }
  async function openConv(id) {
    if (CX.cur && CX.cur.id === id) { if (innerWidth < 1100) setList(false); return; }
    const c = await api(`chat/${id}`);
    c.images = c.images || {}; c._uploaded = new Set(Object.keys(c.images));
    for (const s of c.sides) s.messages = s.messages || [];
    leaving();
    CX.cur = c; CX.pending = []; CX.voice = null; CX.editing = null; CX.draft = '';
    if (innerWidth < 1100) CX.listOpen = false;
    renderMain();
  }
  function startNew(prefer, temp) { leaving(); CX.cur = newConv(prefer, temp); CX.pending = []; CX.voice = null; CX.editing = null; CX.draft = ''; if (innerWidth < 1100) CX.listOpen = false; renderMain(); }

  // ---------- code, coloured without a library ----------
  const KW = {
    js: 'break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield async await get set null undefined true false NaN Infinity interface type enum implements private public protected readonly as declare namespace',
    c: 'auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false nullptr NULL class public private protected virtual override template typename namespace using new delete this throw try catch final abstract extends implements import package interface fn let mut pub impl trait match use mod crate self Self where loop move ref func var type map chan go defer select range string byte rune nil val when object fun def async await',
    py: 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield self print len range end begin do then unless module require puts nil',
    sh: 'if then else elif fi for while do done case esac in function return local export echo exit set unset source cd sudo true false param foreach begin process',
    sql: 'select from where and or not insert into values update set delete create table index view drop alter join left right inner outer full on group by order having limit offset as distinct union all null is like in between case when then else end primary key foreign references default exists count sum avg min max with returning',
    json: 'true false null',
  };
  const LANG = { javascript: 'js', jsx: 'js', ts: 'js', typescript: 'js', tsx: 'js', mjs: 'js', cjs: 'js', node: 'js', jsonc: 'js', java: 'c', cpp: 'c', 'c++': 'c', cc: 'c', cs: 'c', csharp: 'c', go: 'c', golang: 'c', rust: 'c', rs: 'c', swift: 'c', kotlin: 'c', kt: 'c', php: 'c', h: 'c', hpp: 'c', scala: 'c', dart: 'c', css: 'css', scss: 'css', less: 'css',
    python: 'py', py3: 'py', rb: 'py', ruby: 'py', r: 'py', bash: 'sh', shell: 'sh', zsh: 'sh', powershell: 'sh', ps1: 'sh', pwsh: 'sh', console: 'sh', bat: 'sh', cmd: 'sh', yaml: 'sh', yml: 'sh', toml: 'sh', ini: 'sh', dockerfile: 'sh', makefile: 'sh', xml: 'html', svg: 'html', vue: 'html', htm: 'html' };
  const STR = `"(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'`;
  const NUM = '\\b(?:0x[\\da-fA-F]+|\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b';
  const RX = {};
  function rxFor(L) {
    if (RX[L]) return RX[L];
    const kw = w => `\\b(?:${KW[w].split(' ').join('|')})\\b`;
    const def = {
      js: [['c', '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/'], ['s', `${STR}|\`(?:\\\\.|[^\`\\\\])*\``], ['n', NUM], ['k', kw('js')], ['f', '\\b[A-Za-z_$][\\w$]*(?=\\s*\\()']],
      c: [['c', '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/|^\\s*#\\s*\\w+'], ['s', `${STR}|\`(?:\\\\.|[^\`\\\\])*\``], ['n', NUM], ['k', kw('c')], ['f', '\\b[A-Za-z_][\\w]*(?=\\s*\\()']],
      py: [['c', '#[^\\n]*'], ['s', `"""[\\s\\S]*?"""|'''[\\s\\S]*?'''|[rbfu]?(?:${STR})`], ['n', NUM], ['k', kw('py')], ['f', '\\b[A-Za-z_][\\w]*(?=\\s*\\()']],
      sh: [['c', '(?:^|\\s)#[^\\n]*|^\\s*(?:REM|::)[^\\n]*'], ['s', STR], ['n', NUM], ['k', kw('sh')], ['f', '\\$\\{?[\\w]+\\}?|(?:^|\\s)--?[\\w-]+']],
      sql: [['c', '--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/'], ['s', STR], ['n', NUM], ['k', kw('sql')]],
      json: [['p', `"(?:\\\\.|[^"\\\\\\n])*"(?=\\s*:)`], ['s', STR], ['n', '-?' + NUM], ['k', kw('json')]],
      css: [['c', '\\/\\*[\\s\\S]*?\\*\\/'], ['s', STR], ['n', '-?\\d*\\.?\\d+(?:px|em|rem|%|vh|vw|s|ms|deg|fr)?\\b|#[\\da-fA-F]{3,8}\\b'], ['p', '[\\w-]+(?=\\s*:[^;{]*[;}])'], ['k', '@[\\w-]+|!important']],
      html: [['c', '<!--[\\s\\S]*?-->'], ['s', STR], ['k', '<\\/?[\\w:-]+|\\/?>'], ['p', '\\b[\\w:-]+(?==)']],
    }[L];
    RX[L] = { kinds: def.map(d => d[0]), rx: new RegExp(def.map(d => `(${d[1]})`).join('|'), L === 'sql' ? 'gim' : 'gm') };
    return RX[L];
  }
  function langOf(lang, code) {
    const l = String(lang || '').toLowerCase(); if (KW[l] || l === 'css' || l === 'html') return l; if (LANG[l]) return LANG[l];
    if (l) return null;
    if (/^\s*[[{]/.test(code) && /"\s*:/.test(code)) return 'json';
    if (/^\s*(def |import |from \S+ import|class \w+.*:\s*$|print\()/m.test(code)) return 'py';
    if (/^\s*<[!a-zA-Z]/.test(code)) return 'html';
    if (/\b(function|const|let|=>|console\.)/.test(code)) return 'js';
    if (/^\s*(\$ |sudo |npm |pip |git |cd |curl )/m.test(code)) return 'sh';
    return null;
  }
  function highlight(code, lang) {
    const L = code.length < 80000 ? langOf(lang, code) : null; if (!L) return [code];
    const { kinds, rx } = rxFor(L); const out = []; let last = 0;
    for (const m of code.matchAll(rx)) {
      if (!m[0]) continue;
      const k = kinds[m.slice(1).findIndex(x => x !== undefined)];
      if (m.index > last) out.push(code.slice(last, m.index));
      out.push(h('span', { class: `hl-${k}` }, m[0])); last = m.index + m[0].length;
    }
    if (last < code.length) out.push(code.slice(last));
    return out;
  }

  // ---------- Markdown, drawn as elements ----------
  const SAFE = /^(https?:\/\/|mailto:)/i;
  const INLINE = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__|\*(?=[^\s*])([^*\n]*?[^\s*])\*|(?<![\w\\])_(?=\S)([^_\n]*?\S)_(?!\w)|~~(?=\S)([^~\n]*?\S)~~|(!?)\[([^\]\n]*)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))+)>?(?:\s+"[^"]*")?\s*\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"*_])|\\([\\`*_{}[\]()#+\-.!|~>])/g;
  function inline(s) {
    const out = []; let last = 0;
    for (const m of s.matchAll(INLINE)) {
      if (m.index > last) out.push(s.slice(last, m.index));
      last = m.index + m[0].length;
      if (m[1]) out.push(h('code', {}, m[2].replace(/^ (.+) $/, '$1')));
      else if (m[3] != null || m[4] != null) out.push(h('strong', {}, inline(m[3] ?? m[4])));
      else if (m[5] != null || m[6] != null) out.push(h('em', {}, inline(m[5] ?? m[6])));
      else if (m[7] != null) out.push(h('del', {}, inline(m[7])));
      else if (m[10] != null) {
        const label = m[9] || m[10];
        out.push(SAFE.test(m[10]) ? h('a', { href: m[10], target: '_blank', rel: 'noopener noreferrer', title: m[10] }, m[8] ? `Picture: ${label}` : inline(label)) : label);
      } else if (m[11]) out.push(h('a', { href: m[11], target: '_blank', rel: 'noopener noreferrer' }, m[11]));
      else if (m[12]) out.push(m[12]);
    }
    if (last < s.length) out.push(s.slice(last));
    return out;
  }
  const withBreaks = lines => lines.flatMap((l, k) => (k ? [h('br'), ...inline(l)] : inline(l)));
  function codeBlock(code, lang) {
    const btn = h('button', { class: 'cx-code-copy', title: 'Copy the code', onclick: () => navigator.clipboard.writeText(code).then(() => { put(btn, icon(IC.check), 'Copied'); setTimeout(() => put(btn, icon(I.copy), 'Copy'), 1600); }, () => toast('Could not copy', true)) }, icon(I.copy), 'Copy');
    return h('div', { class: 'cx-code' }, h('div', { class: 'cx-code-bar' }, h('span', {}, lang || 'Code'), btn), h('pre', {}, h('code', {}, highlight(code, lang))));
  }
  const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
  const LIST = /^(\s*)([-*+•]|\d{1,9}[.)])\s+(.*)$/;
  const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
  const HEAD = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
  const ind = l => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
  const cells = l => l.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
  const isTable = (a, b) => a != null && b != null && a.includes('|') && SEP.test(b) && b.includes('-');
  const startsBlock = (l, next) => FENCE.test(l) || HEAD.test(l) || HR.test(l) || /^\s{0,3}>/.test(l) || LIST.test(l) || isTable(l, next);
  function md(src) {
    const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n'); const out = []; let i = 0;
    while (i < lines.length) {
      const l = lines[i]; let m;
      if (!l.trim()) { i++; continue; }
      if ((m = l.match(FENCE))) {
        const fence = m[1]; const body = []; i++;
        while (i < lines.length && !(lines[i].trim().startsWith(fence) && !lines[i].trim().slice(fence.length).trim())) body.push(lines[i++]);
        i++; out.push(codeBlock(body.join('\n'), m[2])); continue;
      }
      if ((m = l.match(HEAD))) { out.push(h(`h${Math.min(6, m[1].length + 2)}`, { class: 'cx-h' }, inline(m[2]))); i++; continue; }
      if (HR.test(l)) { out.push(h('hr')); i++; continue; }
      if (/^\s{0,3}>/.test(l)) {
        const body = []; while (i < lines.length && lines[i].trim() && /^\s{0,3}>/.test(lines[i])) body.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
        out.push(h('blockquote', {}, md(body.join('\n')))); continue;
      }
      if (isTable(l, lines[i + 1])) {
        const headCells = cells(l); const align = cells(lines[i + 1]).map(c => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : null)); i += 2;
        const rows = []; while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(cells(lines[i++]));
        out.push(h('div', { class: 'cx-table' }, h('table', {}, h('thead', {}, h('tr', {}, headCells.map((c, k) => h('th', { style: { textAlign: align[k] } }, inline(c))))),
          h('tbody', {}, rows.map(r => h('tr', {}, headCells.map((_, k) => h('td', { style: { textAlign: align[k] } }, inline(r[k] || '')))))))));
        continue;
      }
      if ((m = l.match(LIST))) {
        const base = ind(l); const ordered = /\d/.test(m[2]); const list = h(ordered ? 'ol' : 'ul', ordered && parseInt(m[2], 10) !== 1 ? { start: parseInt(m[2], 10) } : {});
        while (i < lines.length) {
          const mm = lines[i].match(LIST);
          if (!mm || ind(lines[i]) > base + 1 || /\d/.test(mm[2]) !== ordered) break;
          const body = [mm[3]]; const pad = mm[1].length + mm[2].length + 1; i++;
          while (i < lines.length) {
            const x = lines[i];
            if (!x.trim()) { const nx = lines.slice(i + 1).find(y => y.trim()); if (nx != null && ind(nx) > base + 1) { body.push(''); i++; continue; } break; }
            if (ind(x) > base + 1) { body.push(x.slice(Math.min(pad, ind(x)))); i++; continue; }
            if (startsBlock(x, lines[i + 1])) break;
            body.push(x); i++;                       // a line that carries on the item's text
          }
          const tight = !body.some(b => !b.trim()) && !body.slice(1).some(b => startsBlock(b));
          list.append(h('li', {}, tight ? withBreaks(body) : md(body.join('\n'))));
          while (i < lines.length && !lines[i].trim()) { const nx = lines.slice(i + 1).find(y => y.trim()); if (nx != null && LIST.test(nx) && ind(nx) <= base + 1) i++; else break; }
        }
        out.push(list); continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !(para.length && startsBlock(lines[i], lines[i + 1]))) para.push(lines[i++]);
      out.push(h('p', {}, withBreaks(para)));
    }
    return out;
  }
  // Some engines put the model's reasoning inside the answer as <think>…</think>
  const split = m => { let content = m.content || '', thinking = m.thinking || ''; const t = content.match(/^\s*<think>([\s\S]*?)(?:<\/think>|$)/);
    if (t) { thinking += t[1]; content = content.slice(t[0].length); } return { content: content.replace(/^\s+/, ''), thinking: thinking.trim() }; };

  // ---------- pictures and text files to attach ----------
  const readUrl = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('That picture could not be read.')); r.readAsDataURL(blob); });
  async function shrink(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error(`${file.name || 'That picture'} could not be read as a picture.`)); im.src = url; });
      const w = img.naturalWidth, ht = img.naturalHeight, k = Math.min(1, 1536 / Math.max(w, ht));
      if (k === 1 && /^image\/(png|jpeg)$/.test(file.type) && file.size < 1.5e6) return { data: await readUrl(file), w, h: ht };
      const cv = h('canvas', { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(ht * k)) });
      const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
      return { data: cv.toDataURL('image/jpeg', 0.88), w: cv.width, h: cv.height };
    } finally { URL.revokeObjectURL(url); }
  }
  const TEXT_EXT = /\.(txt|text|md|markdown|mdx|csv|tsv|json|jsonl|ndjson|xml|html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|kts|c|h|cpp|hpp|cc|cs|php|swift|sh|bash|zsh|ps1|psm1|bat|cmd|sql|ya?ml|toml|ini|cfg|conf|log|env|r|lua|pl|scala|dart|vue|svelte|tex|rst|srt|vtt|properties|gradle|dockerfile|makefile|gitignore|editorconfig)$/i;
  const DOC_MAX = 100000, DOC_TOTAL = 200000;
  const isText = f => /^text\//.test(f.type) || /^application\/(json|xml|x-sh|javascript|x-yaml|toml|sql)/.test(f.type) || TEXT_EXT.test(f.name || '') || /^(dockerfile|makefile|readme|license)$/i.test(f.name || '');
  async function addFiles(files) {
    const list = [...files || []];
    for (const f of list) {
      if (/^image\//.test(f.type)) { try { const r = await shrink(f); CX.pending.push({ id: uid(), ...r }); } catch (e) { toast(e.message, true); } continue; }
      if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') { toast(`${f.name}: PDF files cannot be read here yet. Copy its text into the message, or save it as a .txt file.`, true); continue; }
      if (/\.(docx?|xlsx?|pptx?|odt|rtf)$/i.test(f.name)) { toast(`${f.name}: Office files cannot be read here. Save it as .txt, .md or .csv first.`, true); continue; }
      if (!isText(f)) { toast(`${f.name || 'That file'} is not a picture or a text file, so it cannot be attached.`, true); continue; }
      let text; try { text = await f.text(); } catch { toast(`${f.name} could not be read.`, true); continue; }
      if (/\u0000/.test(text.slice(0, 8000))) { toast(`${f.name} does not look like a text file.`, true); continue; }
      text = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
      const used = CX.docs.reduce((a, d) => a + d.text.length, 0);
      const room = Math.min(DOC_MAX, DOC_TOTAL - used);
      if (room < 200) { toast(`${f.name} was not added: the files on this message are already as long as one message can take.`, true); continue; }
      const cut = text.length > room;
      CX.docs.push({ id: uid(), name: f.name || 'Pasted text', chars: text.length, text: cut ? text.slice(0, room) : text, cut });
      if (cut) toast(`${f.name} is long, so only its first ${Math.round(room / 1000)}K characters are sent.`);
    }
    paintPending(); paintNotices(); syncSend();
  }
  const viewPicture = (src, name) => sheet({ title: 'Picture', wide: true, body: h('div', { class: 'cx-full' }, h('img', { src, alt: 'Picture' })),
    foot: [h('div', { class: 'grow' }), h('a', { class: 'btn', href: src, download: name || `picture-${Date.now()}.png` }, icon(IC.down), 'Save')] });
  const viewDoc = d => sheet({ title: d.name, sub: `${d.chars.toLocaleString()} characters${d.cut || d.text.length < d.chars ? `, the first ${d.text.length.toLocaleString()} sent` : ''}`, wide: true, body: h('pre', { class: 'cx-doc-view' }, d.text) });
  const kb = n => (n < 1000 ? `${n} characters` : `${Math.round(n / 1000)}K characters`);
  const docChip = (d, onRemove) => h('span', { class: 'cx-doc' }, h('button', { class: 'cx-doc-main', title: `Show ${d.name}`, onclick: () => viewDoc(d) }, icon(IC.file), h('span', { class: 't' }, d.name), h('small', {}, kb(d.chars))),
    onRemove ? h('button', { class: 'cx-doc-x', 'aria-label': `Remove ${d.name}`, title: 'Remove', onclick: onRemove }, icon(I.x)) : null);

  // ---------- talking to the model ----------
  function friendly(msg, s, pictures) {
    const i = instOf(s);
    if (pictures && /image|mmproj|multimodal|vision|clip/i.test(msg)) {
      const how = i && i.format === 'gguf' && i.kind !== 'service' ? ` To use pictures with ${i.engineName}, start the model again with a vision projector (an mmproj file made for it), or choose a model that can see.` : ' Choose a model that can see pictures, or send the message without one.';
      return { text: `${s.modelName || 'This model'} cannot see pictures as it is running now.${how}`, detail: msg };
    }
    return { text: msg };
  }
  const withDocs = (m, text) => (m.docs && m.docs.length ? `${m.docs.map(d => `<file name="${d.name.replace(/"/g, "'")}">\n${d.text}\n</file>`).join('\n\n')}\n\n${text}` : text);
  // One request: the history for one side, streamed into the answer. opts.target is another running model for this turn
  // (a model that can see a picture); opts.cont carries on an answer that was cut short.
  async function stream(c, s, bot, opts = {}) {
    const i = opts.target || instOf(s); const name = i ? i.alias : (s.modelName || s.alias);
    const idx = s.messages.indexOf(bot);
    // a turn that failed (for example a picture the model cannot see) is left out, so the conversation can carry on
    const failed = new Set(s.messages.slice(0, idx).filter(m => m.role === 'assistant' && m.error).map(m => m.turn));
    const hist = s.messages.slice(0, idx).filter(m => (m.turn === bot.turn || !failed.has(m.turn)) && !m.error && !(m.role === 'assistant' && !m.kind && !split(m).content.trim()));
    const sees = canSee(i) !== false;
    const pictures = sees && hist.some(m => m.role === 'user' && m.images && m.images.length);
    // the voice of the latest messages, up to VOICE_MOST seconds; what is older is only mentioned
    const hears = canHear(i), heard = new Set(); let room = VOICE_MOST;
    if (hears) for (const m of [...hist].reverse()) if (m.voice && c.images[m.voice.id]) { room -= m.voice.secs || 0; if (room < 0 && heard.size) break; heard.add(m); }
    const spoken = m => (heard.has(m) ? [{ type: 'input_audio', input_audio: { data: c.images[m.voice.id].replace(/^data:[^,]*,/, ''), format: 'wav' } }] : []);
    const toApi = m => {
      if (m.role === 'assistant') return { role: 'assistant', content: m.kind === 'image' ? `[A picture was made for this request${m.prompt ? `, from the description: ${m.prompt}` : ''}.]` : split(m).content };
      let text = withDocs(m, m.kind === 'image' ? `Make a picture: ${m.content}` : m.content);
      const imgs = (m.images || []).filter(k => c.images[k]);
      if (m.voice && !heard.has(m) && !text) text = hears ? '(An earlier voice message.)' : '(A voice message was here. This model cannot hear it.)';
      if (heard.has(m)) return { role: 'user', content: [...(text ? [{ type: 'text', text }] : []), ...(sees ? imgs.map(k => ({ type: 'image_url', image_url: { url: c.images[k] } })) : []), ...spoken(m)] };
      if (!imgs.length) return { role: 'user', content: text };
      if (!sees) return { role: 'user', content: `${text}${text ? '\n\n' : ''}(${imgs.length > 1 ? 'Pictures were' : 'A picture was'} attached here. This model cannot see ${imgs.length > 1 ? 'them' : 'it'}.)` };
      return { role: 'user', content: [...(text ? [{ type: 'text', text }] : []), ...imgs.map(k => ({ type: 'image_url', image_url: { url: c.images[k] } }))] };
    };
    const st = c.settings || {};
    const system = [st.system && st.system.trim(), heard.size && HEAR, heard.size && CX.call && ALOUD].filter(Boolean).join('\n\n');
    const msgs = [...(system ? [{ role: 'system', content: system }] : []), ...hist.map(toApi)];
    if (opts.cont) msgs.push({ role: 'assistant', content: split(bot).content });
    const body = { model: name, stream: true, stream_options: { include_usage: true }, messages: msgs };
    if (talksLive(i)) body.modalities = ['text'];         // a typed message is answered in writing
    const numIn = v => v !== '' && v != null && !isNaN(+v);
    if (numIn(st.temperature)) body.temperature = +st.temperature;
    if (numIn(st.top_p)) body.top_p = +st.top_p;
    if (st.max_tokens !== '' && +st.max_tokens > 0) body.max_tokens = Math.round(+st.max_tokens);
    const ctl = new AbortController(); c._run = c._run || new Map(); c._run.set(s, ctl); if (CX.cur === c) syncSend();
    const before = opts.cont ? bot.content : '';
    if (!opts.cont) Object.assign(bot, { content: '', thinking: '' });
    Object.assign(bot, { error: '', errorDetail: '', stats: '', stopped: false, needsStart: false, model: i ? i.modelName : s.modelName, via: opts.target ? opts.target.alias : '', at: Date.now() });
    const repaint = () => { const f = paints.get(bot); if (f) f(); };
    repaint();
    const t0 = performance.now(); let tFirst = 0, usage = null, timings = null, frame = 0, finish = '';
    try {
      const r = await fetch('/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
      if (!r.ok) {
        const j = await r.json().catch(() => ({})); const e = j.error && (j.error.message || j.error);
        if (j.error && j.error.type === 'roundhouse_no_model') { bot.needsStart = true; throw new Error(startingOf(s) ? `${s.modelName} is still starting. Send again once it is ready.` : `${s.modelName || 'This model'} is not running. Start it, or choose a running model.`); }
        throw new Error(typeof e === 'string' && e ? e : `The engine answered with an error (${r.status}).`);
      }
      const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true }); const lines = buf.split('\n'); buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data:')) continue; const data = line.slice(5).trim(); if (!data || data === '[DONE]') continue;
          let j; try { j = JSON.parse(data); } catch { continue; }
          if (j.error) throw new Error(j.error.message || String(j.error));
          if (j.usage) usage = j.usage; if (j.timings) timings = j.timings;
          const ch = j.choices && j.choices[0]; if (ch && ch.finish_reason) finish = ch.finish_reason;
          const d = ch && ch.delta; if (!d) continue;
          if ((d.content || d.reasoning_content || d.reasoning) && !tFirst) tFirst = performance.now();
          bot.thinking += d.reasoning_content || d.reasoning || ''; bot.content += d.content || '';
        }
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; repaint(); });
      }
    } catch (e) {
      if (e.name === 'AbortError') bot.stopped = true;
      else { const f = friendly(e.message, s, pictures); bot.error = f.text; bot.errorDetail = f.detail || ''; if (opts.cont && before) { bot.content = before; } }
    }
    cancelAnimationFrame(frame);
    if (!i && !instOf(s)) { try { await poll(); } catch { /* shown on the next poll */ } }
    const end = opts.target || instOf(s) || i;           // started on demand: running by now
    const secs = (performance.now() - (tFirst || t0)) / 1000; const n = usage && usage.completion_tokens;
    const speed = timings && timings.predicted_per_second ? timings.predicted_per_second : (n && secs > 0.2 ? n / secs : 0);
    bot.cut = finish === 'length';
    bot.stats = bot.error ? '' : [bot.stopped && 'Stopped', bot.cut && 'Cut short at the length limit', opts.cont && 'Continued', n && `${n} tokens`, speed && `${speed.toFixed(1)} tokens/s`, tFirst && `${((tFirst - t0) / 1000).toFixed(1)} s to first word`, `${fmtS(performance.now() - t0)} in all`,
      end && `${end.modelName} on ${end.engineName}`, opts.target && 'chosen for the picture'].filter(Boolean).join(' · ');
    if (end) bot.model = end.modelName;
    c._run.delete(s); if (end && !opts.target) CX.lastInst = end.id;
    repaint(); if (CX.cur === c) { syncSend(); paintThreads(false); }
  }
  // The model a picture goes to for one message, when the chosen one cannot see (CX.route): running, or started now.
  async function routeTarget() {
    const r = CX.route; if (!r) return null;
    let i = readyList().find(x => x.id === r.id) || readyList().find(x => x.alias === r.alias);
    if (!i) { const got = await AX.ensure('vision', t => setStatus(t, 'busy')); setStatus(null); await poll(); i = readyList().find(x => x.id === got.id); }
    if (!i) throw new Error('The model for pictures did not start.');
    return i;
  }
  async function sendTurn(text, pics, only, docs = [], voice = null) {
    const c = CX.cur; if (running(c)) return;
    const sides = only || sidesOf(c);
    for (const s of sides) {
      if (!hasModel(s)) { toast(readyList().length ? 'Choose a model first.' : 'Start a model first.', true); return false; }
      if (!instOf(s) && !onDemand() && !(CX.route && pics.length)) { toast(startingOf(s) ? `${s.modelName} is still starting. Send once it is ready.` : `${s.modelName} is not running. Start it first, or choose a running model.`, true); return false; }
    }
    let target = null;
    if (CX.route && pics.length && !c.compare) { try { target = await routeTarget(); } catch (e) { setStatus(e.message, 'error'); return false; } }
    CX.route = null;
    if (!c.id) { c.id = uid(); c.created = Date.now(); }
    const turn = uid();
    for (const p of pics) c.images[p.id] = p.data;
    if (voice) c.images[voice.id] = voice.data;
    const bots = sides.map(s => { const bot = { role: 'assistant', content: '', thinking: '', turn, model: s.modelName };
      s.messages.push({ role: 'user', content: text, images: pics.map(p => p.id), ...(voice ? { voice: { id: voice.id, secs: voice.secs } } : {}), docs: docs.map(({ name, chars, text: t }) => ({ name, chars, text: t })), turn }, bot); return bot; });
    paintThreads(true); paintNotices();
    save(c);
    await Promise.all(sides.map((s, k) => stream(c, s, bots[k], { target })));
    await save(c);
    afterAnswer(bots[0]);
    return true;
  }
  // Reading the answer aloud when asked to (Settings, or a voice conversation, which reads it itself)
  function afterAnswer(bot) { if (!bot || CX.call || bot.error || bot.stopped) return; if (AX.get().readAloud) { const t = split(bot).content; if (t) AX.speak(t, { id: bot }); } }
  function stopAll(c = CX.cur) { if (c && c._run) for (const ctl of c._run.values()) ctl.abort(); }
  function targetFor(bot) { return bot.via ? readyList().find(x => x.alias === bot.via) || null : null; }
  async function regenerate(s, bot) {
    const c = CX.cur; if (running(c)) return;
    if (bot.kind === 'image') return makePicture(null, { again: bot });
    const target = targetFor(bot);
    if (!target && !instOf(s) && !onDemand()) return toast(`${s.modelName} is not running. Start it first, or choose a running model.`, true);
    AX.stopSpeaking(); paintThreads(false);
    await stream(c, s, bot, { target }); await save(c); afterAnswer(bot);
  }
  async function carryOn(s, bot) {
    const c = CX.cur; if (running(c)) return;
    const target = targetFor(bot);
    if (!target && !instOf(s) && !onDemand()) return toast(`${s.modelName} is not running. Start it first, or choose a running model.`, true);
    paintThreads(false);
    await stream(c, s, bot, { target, cont: true }); await save(c);
  }
  async function resend(turn, text) {
    const c = CX.cur; if (running(c)) return;
    let pics = [], docs = [], kind = '', voice = null;
    for (const s of sidesOf(c)) {
      const k = s.messages.findIndex(m => m.role === 'user' && m.turn === turn);
      if (k < 0) continue;
      if (!pics.length) pics = (s.messages[k].images || []).filter(id => c.images[id]).map(id => ({ id, data: c.images[id] }));
      if (!docs.length) docs = s.messages[k].docs || [];
      const v = s.messages[k].voice; if (!voice && v && c.images[v.id]) voice = { ...v, data: c.images[v.id] };
      kind = s.messages[k].kind || kind;
      s.messages.splice(k);
    }
    CX.editing = null;
    if (kind === 'image') return makePicture(text);
    await sendTurn(text, pics, null, docs, voice);
  }

  // ---------- pictures made from the chat ----------
  async function betterPrompt(c, wish, signal) {
    const i = instOf(c.sides[0]); if (!i) return null;
    const r = await fetch('/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RoundHouse-Defaults': 'off' }, signal,   // RoundHouse's own helper request: the model's answer settings are for chats
      body: JSON.stringify({ model: i.alias, stream: false, max_tokens: 700, temperature: 0.7, messages: [
        { role: 'system', content: 'You write prompts for an image generation model. Answer with the prompt only: one vivid description in English, at most 60 words, naming the subject, setting, style, lighting and composition. No quotes, no lists, no explanations.' },
        { role: 'user', content: `${wish} /no_think` }] }) });
    if (!r.ok) return null;
    const j = await r.json().catch(() => ({})); let t = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
    t = t.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim().split(/\n\s*\n/)[0].replace(/^(prompt|image prompt)\s*:\s*/i, '').replace(/^["'“]+|["'”]+$/g, '').trim();
    return t && t.length > 8 ? t.slice(0, 800) : null;
  }
  // A picture for a request typed in the chat (the picture button, or /image …). again = an answer to make again.
  async function makePicture(wish, { again } = {}) {
    const c = CX.cur; if (running(c)) return false;
    let bots, request;
    if (again) {
      request = (sidesOf(c)[0].messages.find(m => m.role === 'user' && m.turn === again.turn) || {}).content || again.prompt || '';
      bots = sidesOf(c).map(s => s.messages.find(m => m.role === 'assistant' && m.turn === again.turn)).filter(Boolean);
    } else {
      request = String(wish || '').trim(); if (!request) { toast('Describe the picture first.', true); return false; }
      if (!c.id) { c.id = uid(); c.created = Date.now(); }
      const turn = uid();
      bots = sidesOf(c).map(s => { const bot = { role: 'assistant', kind: 'image', content: '', turn, images: [] }; s.messages.push({ role: 'user', kind: 'image', content: request, turn }, bot); return bot; });
      paintThreads(true); save(c);
    }
    const ctl = new AbortController(); c._run = c._run || new Map(); for (const s of sidesOf(c)) c._run.set(s, ctl); if (CX.cur === c) syncSend();
    const t0 = Date.now();
    const repaint = () => bots.forEach(b => { const f = paints.get(b); if (f) f(); });
    const state = t => { bots.forEach(b => { b.state = t; b.since = b.since || t0; }); repaint(); };
    const old = bots[0].images || [];
    bots.forEach(b => Object.assign(b, { error: '', errorDetail: '', stats: '', stopped: false, state: 'Getting ready…', since: t0 }));
    repaint();
    const tick = setInterval(repaint, 1000);
    try {
      let used = request;
      if (AX.get().improvePrompt) {
        state('Writing a description for the picture model…');
        try { used = (await betterPrompt(c, request, ctl.signal)) || request; } catch (e) { if (e.name === 'AbortError') throw e; }
      }
      const r = await AX.createImage({ prompt: used, signal: ctl.signal, onState: t => state(t) });
      const id = uid(); c.images[id] = r.data;
      for (const b of bots) Object.assign(b, { images: [id], prompt: used !== request ? used : '', seed: r.seed, size: r.size, model: r.model, at: Date.now(), state: '',
        stats: [`${r.w} × ${r.h}`, `${fmtS(r.ms)} to make`, `seed ${r.seed}`, `${r.model} on ${r.engineName}`].join(' · ') });
      for (const k of old) if (!c.sides.some(s => s.messages.some(m => (m.images || []).includes(k)))) delete c.images[k];
    } catch (e) {
      for (const b of bots) { b.state = ''; if (e.name === 'AbortError') { b.stopped = true; b.stats = 'Stopped'; } else b.error = e.message; }
    }
    clearInterval(tick);
    for (const s of sidesOf(c)) c._run.delete(s);
    repaint(); if (CX.cur === c) { syncSend(); paintThreads(false); }
    await save(c);
    return true;
  }

  // ---------- drawing ----------
  const actBtn = (label, d, onclick, extra = {}) => h('button', { class: 'cx-act', title: label, 'aria-label': label, onclick, ...extra }, icon(d));
  // the figures under an answer, each a small word of its own (kept as one line in the saved conversation)
  const statsLine = m => (m.stats ? h('span', { class: 'stats', title: m.at ? new Date(m.at).toLocaleString() : '' }, m.stats.split(' · ').map(t => h('span', {}, t))) : null);
  const secsText = n => clock(Math.max(1, Math.round(n || 0)) * 1000);
  const player = (src, secs) => h('span', { class: 'cx-voice' }, h('audio', { src, controls: true, preload: 'metadata', 'aria-label': `Your voice, ${secsText(secs)}` }));
  function userBubble(c, s, m) {
    const said = m.voice && c.images[m.voice.id] ? player(c.images[m.voice.id], m.voice.secs) : null;
    const pics = (m.images || []).filter(k => c.images[k]).map(k => h('button', { class: 'cx-thumb', title: 'Show the picture', 'aria-label': 'Show the picture', onclick: () => viewPicture(c.images[k]) }, h('img', { src: c.images[k], alt: '' })));
    const docs = (m.docs || []).length ? h('div', { class: 'cx-docs' }, m.docs.map(d => docChip(d))) : null;
    if (CX.editing === m.turn) {
      const ta = h('textarea', { class: 'field', rows: 3, 'aria-label': 'Edit the message', value: m.content,
        onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go1(); } else if (e.key === 'Escape') { e.stopPropagation(); cancel(); } } });
      const go1 = () => { const t = ta.value.trim(); if (!t && !(m.images || []).length && !(m.docs || []).length && !m.voice) return; resend(m.turn, t); };
      const cancel = () => { CX.editing = null; paintThreads(false); };
      setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
      return h('div', { class: 'cx-msg user editing' }, pics.length ? h('div', { class: 'cx-pics' }, pics) : null, docs, ta,
        h('div', { class: 'cx-edit-acts' }, h('small', {}, c.compare ? 'Both answers after this message are replaced.' : 'The answers after this message are replaced.'),
          h('button', { class: 'btn', onclick: cancel }, 'Cancel'), h('button', { class: 'btn primary', onclick: go1 }, 'Send again')));
    }
    return h('div', { class: 'cx-msg user' }, pics.length ? h('div', { class: 'cx-pics' }, pics) : null, docs, said,
      m.content ? h('div', { class: `bubble${m.kind === 'image' ? ' ask-pic' : ''}` }, m.kind === 'image' ? h('small', {}, 'Picture of') : null, m.content) : null,
      h('div', { class: 'cx-acts' }, m.content ? actBtn('Copy', I.copy, () => copy(m.content)) : null,
        actBtn('Edit and send again', IC.pencil, () => { if (running(c)) return toast('Wait for the answer, or stop it first.', true); CX.editing = m.turn; paintThreads(false); })));
  }
  function pictureBody(c, s, m, last, live1) {
    const src = (m.images || []).map(k => c.images[k]).find(Boolean);
    const name = `picture-${(m.at || Date.now())}.png`;
    return [
      m.state ? h('div', { class: 'cx-making' }, h('div', { class: 'cx-making-box', style: { aspectRatio: (m.size || AX.get().imageSize || '512x512').replace('x', ' / ') } }),
        h('div', { class: 'cx-making-t' }, h('span', { class: 'dot starting' }), m.state, m.since ? h('span', { class: 'cx-secs' }, clock(Date.now() - m.since)) : null)) : null,
      !m.state && src ? h('figure', { class: 'cx-made' }, h('button', { class: 'cx-made-img', title: 'Show it larger', 'aria-label': 'Show the picture larger', onclick: () => viewPicture(src, name) }, h('img', { src, alt: m.prompt || 'A picture made for this request' })),
        m.prompt ? h('figcaption', {}, h('b', {}, 'Description used: '), m.prompt) : null) : null,
      m.error ? h('div', { class: 'cx-err' }, h('div', {}, m.error), /Settings|Chat helpers/.test(m.error) ? h('button', { class: 'btn', onclick: () => go('settings') }, 'Open Settings') : /Engines page/.test(m.error) ? h('button', { class: 'btn', onclick: () => go('engines') }, 'Open Engines') : null) : null,
      !live1 ? h('div', { class: 'cx-foot' }, statsLine(m), h('span', { class: 'cx-acts' },
        src ? h('a', { class: 'cx-act', href: src, download: name, title: 'Save the picture', 'aria-label': 'Save the picture' }, icon(IC.down)) : null,
        src && m.prompt ? actBtn('Copy the description', I.copy, () => copy(m.prompt)) : null,
        last ? actBtn('Make another', IC.again, () => regenerate(s, m), { disabled: running(c) }) : null)) : null];
  }
  function botBubble(c, s, m, last) {
    const el = h('div', { class: 'cx-msg bot' }); let userOpened = null;
    const fill = () => {
      const live1 = c._run && c._run.get(s) && last;
      if (m.kind === 'image') { put(el, pictureBody(c, s, m, last, live1)); return; }
      const { content, thinking } = split(m);
      const lib = S.lib.models.find(x => x.id === s.modelId);
      const speaking = AX.speaking(m);
      put(el,
        thinking ? h('details', { class: 'think', open: userOpened ?? (!!live1 && !content) },
          h('summary', {}, live1 && !content ? 'Thinking…' : 'Thinking'), h('div', {}, thinking)) : null,
        content ? h('div', { class: 'cx-md' }, md(content)) : (!m.error && !thinking && !m.stopped ? h('div', { class: 'cx-wait', 'aria-label': 'Waiting for the answer' }, h('i'), h('i'), h('i')) : null),
        m.error ? h('div', { class: 'cx-err' }, h('div', {}, m.error), m.errorDetail ? h('small', {}, `The engine said: ${m.errorDetail}`) : null,
          m.needsStart && lib && !instOf(s) ? h('button', { class: 'btn', onclick: () => openRun(lib, s.engine) }, `Start ${s.modelName}`) : null) : null,
        !live1 ? h('div', { class: 'cx-foot' }, statsLine(m), h('span', { class: 'cx-acts' },
          content ? actBtn('Copy', I.copy, () => copy(content)) : null,
          content ? actBtn(speaking ? 'Stop reading aloud' : 'Read aloud', speaking ? I.stop : I.speaker, () => (AX.speaking(m) ? AX.stopSpeaking() : AX.speak(content, { id: m })), { class: `cx-act${speaking ? ' on' : ''}` }) : null,
          last && content ? actBtn('Continue the answer', IC.cont, () => carryOn(s, m), { disabled: running(c) }) : null,
          last ? actBtn('Write the answer again', IC.again, () => regenerate(s, m), { disabled: running(c) }) : null)) : null);
    };
    // opening or closing the reasoning by hand is kept while the answer is still coming in
    el.addEventListener('click', e => { if (e.target.closest('summary')) setTimeout(() => { const d = el.querySelector('details'); if (d) userOpened = d.open; }); });
    paints.set(m, fill); fill(); return el;
  }
  // ---- the first screen of a new chat: what it can do ----
  const SUGGEST = [
    ['Explain something simply', 'In everyday words, with an example', () => fill('Explain how a heat pump works, in simple words with one everyday example.')],
    ['Write a short email', 'Friendly and to the point', () => fill('Write a short, friendly email to a colleague asking to move our meeting to Thursday afternoon.')],
    ['Create a picture', 'Describe it; the picture model starts by itself', () => { setMode('image'); fill('A lighthouse on a cliff at sunset, watercolour'); }],
    ['Talk instead of typing', 'A voice conversation: speak, listen, speak again', () => startCall()],
    ['Summarise a file', 'Attach a text, Markdown, CSV or code file', () => { fill('Summarise the attached file in five short points.'); if (CX.ui.fileIn) CX.ui.fileIn.click(); }],
    ['Write some code', 'With the code ready to copy', () => fill('Write a Python function that removes duplicate lines from a text file, keeping the first of each.')],
  ];
  function fill(text) { const u = CX.ui; if (!u.input) return; u.input.value = text; CX.draft = text; u.grow(); syncSend(); u.input.focus(); u.input.setSelectionRange(text.length, text.length); }
  function hello(c, k) {
    if (c.compare) return h('div', { class: 'empty cx-hello' }, h('h3', {}, k ? 'Second model' : 'First model'),
      h('p', {}, k ? 'Each message goes to both models at once. Each one keeps its own thread.' : 'Choose two models above, then send a message to compare their answers.'));
    return h('div', { class: 'cx-hello cx-start' }, h('h2', {}, c.temp ? 'A temporary chat' : 'What would you like to do?'),
      h('p', {}, c.temp ? 'This conversation is not saved. It is gone when you start another one or close this window.' : 'Type a message, talk, attach a picture or a file, or ask for a picture. Conversations are saved on this computer.'),
      h('div', { class: 'cx-suggest' }, SUGGEST.map(([t, sub, fn]) => h('button', { class: 'cx-sugg', onclick: fn }, h('b', {}, t), h('small', {}, sub)))),
      h('p', { class: 'cx-keys-hint' }, 'Type / for saved prompts. ', h('button', { class: 'linkish', onclick: () => shortcuts() }, 'Keyboard shortcuts')));
  }
  function threadOf(c, s, k) {
    const box = h('div', { class: 'cx-thread', 'data-side': k });
    const lastBot = [...s.messages].reverse().find(m => m.role === 'assistant');
    const items = s.messages.map(m => (m.role === 'user' ? userBubble(c, s, m) : botBubble(c, s, m, m === lastBot)));
    if (!items.length) items.push(hello(c, k));
    put(box, items);
    return box;
  }
  function paintThreads(toBottom) {
    const u = CX.ui; const c = CX.cur; if (!u.cols || !c) return;
    const keep = [...u.cols.querySelectorAll('.cx-thread')].map(t => ({ top: t.scrollTop, stick: t.scrollHeight - t.scrollTop - t.clientHeight < 80 }));
    const sides = sidesOf(c);
    u.cols.classList.toggle('two', sides.length > 1);
    put(u.cols, sides.map((s, k) => h('div', { class: 'cx-col' }, sides.length > 1 ? h('div', { class: 'cx-col-head' }, h('span', { class: 'cx-col-n' }, k + 1), picker(s, k)) : null, threadOf(c, s, k))));
    [...u.cols.querySelectorAll('.cx-thread')].forEach((t, k) => { const was = keep[k]; t.scrollTop = toBottom || !was || was.stick ? t.scrollHeight : was.top;
      new MutationObserver(() => { if (t.scrollHeight - t.scrollTop - t.clientHeight < 140) t.scrollTop = t.scrollHeight; }).observe(t, { childList: true, subtree: true, characterData: true });
      // a picture that loads after the thread is drawn keeps a thread that was at its end there
      t._stick = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
      t.addEventListener('scroll', () => { t._stick = t.scrollHeight - t.scrollTop - t.clientHeight < 80; }, { passive: true });
      t.addEventListener('load', () => { if (t._stick) t.scrollTop = t.scrollHeight; }, true); });
  }

  // ---- choosing a model: running ones, and with load on demand the ones that start when you send ----
  let menuOff = null;
  function picker(s, k) {
    const cur = instOf(s);
    const label = cur ? cur.modelName : hasModel(s) ? s.modelName : readyList().length || onDemand() ? 'Choose a model' : 'No model is running';
    const wait = !cur && hasModel(s) && startingOf(s);
    const sub = cur ? `Ready on ${cur.engineName}` : hasModel(s) ? (wait ? 'Starting' : onDemand() ? 'Starts when you send' : 'Not running') : '';
    return h('button', { class: 'field cx-pickbtn', type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-label': `${k ? 'Second model' : 'Model'}: ${label}${sub ? `. ${sub}` : ''}`, title: cur ? `${cur.modelName} on ${cur.engineName}` : s.modelName || '',
      onclick: e => openModelMenu(e.currentTarget, s) }, sub ? h('span', { class: `dot ${cur ? 'ready' : wait ? 'starting' : ''}` }) : null, h('span', { class: 't' }, label), sub ? h('small', {}, sub) : null, icon(IC.chevd));
  }
  function openModelMenu(anchor, s) {
    if (menuOff) { const mine = menuOff.anchor === anchor; menuOff(); if (mine) return; }
    const q = h('input', { class: 'field', type: 'search', placeholder: 'Search models', 'aria-label': 'Search models', spellcheck: false });
    const list = h('div', { class: 'cx-menu-list', role: 'listbox' });
    const menu = h('div', { class: 'cx-menu', role: 'dialog', 'aria-label': 'Choose a model' }, h('label', { class: 'search' }, icon(I.search), q), list);
    let items = [], at = 0;
    const paint = () => {
      const w = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hit = t => w.every(x => t.toLowerCase().includes(x));
      const run = readyList().filter(i => hit(`${i.modelName} ${i.engineName} ${i.alias}`));
      const busy = new Set(live().map(i => i.model));
      const lib = onDemand() ? S.lib.models.filter(m => m.category === 'chat' && !busy.has(m.id) && enginesFor(m).some(e => e.found) && hit(`${m.name} ${m.repo || ''} ${m.source || ''}`)).slice(0, 80) : [];
      items = [...run.map(i => ({ i })), ...lib.map(m => ({ m }))]; at = Math.min(at, Math.max(0, items.length - 1));
      const cur = instOf(s);
      const row = (it, k) => h('button', { class: `cx-mi${k === at ? ' at' : ''}${(it.i && cur && it.i.id === cur.id) || (it.m && !cur && s.modelId === it.m.id) ? ' on' : ''}`, role: 'option', type: 'button',
        onmouseenter: () => { at = k; [...list.querySelectorAll('.cx-mi')].forEach((b, n) => b.classList.toggle('at', n === k)); }, onclick: () => pick(it) },
        h('span', { class: 't' }, nameEl(it.i ? it.i.modelName : it.m.name)), h('small', {}, it.i ? [h('span', { class: 'dot ready' }), ` ${it.i.engineName}`] : gb(it.m.size || 0)));
      let n = 0;
      put(list, run.length ? [h('div', { class: 'cx-mg' }, 'Running'), run.map(i => row({ i }, n++))] : null,
        lib.length ? [h('div', { class: 'cx-mg' }, 'Starts when you send'), lib.map(m => row({ m }, n++))] : null,
        !items.length ? h('div', { class: 'cx-mnone' }, w.length ? 'No model matches.' : onDemand() ? 'No chat model is in your library yet.' : 'No model is running. Start one on the Models page, or turn on load on demand in Settings.') : null);
    };
    const pick = it => {
      close();
      if (it.i) { Object.assign(s, fromInst(it.i)); CX.lastInst = it.i.id; }
      else Object.assign(s, { alias: '', modelId: it.m.id, modelName: it.m.name, engine: '', engineName: '', inst: null });
      CX.route = null;
      if (CX.ui.paintHeadPicker) CX.ui.paintHeadPicker();
      for (const [k, el] of [...(CX.ui.cols ? CX.ui.cols.querySelectorAll('.cx-col-head') : [])].entries()) { const old = el.querySelector('.cx-pickbtn'); if (old) old.replaceWith(picker(sidesOf(CX.cur)[k], k)); }
      paintNotices(); saveSoon(CX.cur); if (CX.ui.input) CX.ui.input.focus();
    };
    q.addEventListener('input', () => { at = 0; paint(); });
    q.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!items.length) return; at = (at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length; paint(); const b = list.querySelector('.cx-mi.at'); if (b) b.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter') { e.preventDefault(); if (items[at]) pick(items[at]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); anchor.focus(); }
      else if (e.key === 'Tab') close();
    });
    document.body.append(menu); paint();
    const r = anchor.getBoundingClientRect(); const wdt = Math.max(300, r.width);
    menu.style.width = `${wdt}px`; menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - wdt - 8))}px`;
    const below = innerHeight - r.bottom > 260 || r.top < 260;
    menu.style.maxHeight = `${Math.max(200, (below ? innerHeight - r.bottom : r.top) - 24)}px`;
    if (below) menu.style.top = `${r.bottom + 4}px`; else menu.style.bottom = `${innerHeight - r.top + 4}px`;
    const away = e => { if (!menu.contains(e.target) && !anchor.contains(e.target)) close(); };
    function close() { menu.remove(); document.removeEventListener('mousedown', away, true); removeEventListener('resize', close); menuOff = null; anchor.setAttribute('aria-expanded', 'false'); }
    close.anchor = anchor; menuOff = close; anchor.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', away, true); addEventListener('resize', close);
    q.focus();
  }

  // ---- notes above the composer: a model not running, a picture the model cannot see ----
  function visionOffer(c) {
    if (!CX.pending.length || c.compare) return null;
    const s = c.sides[0]; const i = instOf(s);
    if (canSee(i) !== false) return null;
    if (CX.visionBusy) return h('div', { class: 'notice' }, h('span', { class: 'dot starting' }), h('div', { class: 'grow' }, h('b', {}, CX.visionBusy), 'The picture is sent once it is ready.'));
    if (CX.route) return h('div', { class: 'notice' }, h('div', { class: 'grow' }, h('b', {}, `This message goes to ${CX.route.modelName}`),
      `${i.modelName} cannot see pictures, so ${CX.route.modelName} answers this one message${CX.route.running ? '' : ' (it starts first)'}. The conversation stays with ${i.modelName}.`),
      h('button', { class: 'btn', onclick: () => { CX.route = null; paintNotices(); } }, 'Undo'));
    if (!(i.model in CX.proj)) { CX.proj[i.model] = null; api(`vision?model=${encodeURIComponent(i.model)}`).then(r => { CX.proj[i.model] = r.pick || false; paintNotices(); }).catch(() => { CX.proj[i.model] = false; }); }
    const proj = CX.proj[i.model];
    const alt = readyList().find(x => x.id !== i.id && canSee(x) === true && x.format === 'gguf') || null;
    const chosen = AX.chosen('vision');
    const via = alt ? { id: alt.id, alias: alt.alias, modelName: alt.modelName, running: true } : chosen && chosen.id !== i.model ? { modelName: chosen.name, running: false } : null;
    const btns = [];
    if (via) btns.push(h('button', { class: 'btn primary', onclick: () => { CX.route = via; paintNotices(); CX.ui.input && CX.ui.input.focus(); } }, `Use ${via.modelName} for this`));
    if (proj) btns.push(h('button', { class: `btn${via ? '' : ' primary'}`, onclick: () => restartWithProjector(s, i, proj) }, 'Restart it so it can see'));
    if (!via && !proj && proj !== null) btns.push(h('button', { class: 'btn', onclick: () => go('settings') }, 'Choose a model for pictures'));
    return h('div', { class: 'notice warn cx-vision' }, h('div', { class: 'grow' }, h('b', {}, `${i.modelName} cannot see pictures as it runs now`),
      proj ? `A vision projector made for it is in your library (${proj.name}). ` : '',
      via ? `${via.modelName} can answer this message instead.` : proj ? '' : proj === null ? 'Looking for a way…' : 'No model that can see is running or chosen in Settings. You can still send; the picture is left out for this model.'), btns);
  }
  async function restartWithProjector(s, i, proj) {
    if (!await ask({ title: `Restart ${i.modelName} so it can see?`, text: `${i.engineName} stops it and starts it again with the vision projector ${proj.name}, with the same settings. Any answer in progress is stopped. It takes a moment.`, action: 'Restart' })) return;
    CX.visionBusy = `Restarting ${i.modelName} with its vision projector…`; paintNotices();
    try { const r = await api('assist/vision-restart', 'POST', { instance: i.id }); await poll(); Object.assign(s, { inst: r.id, alias: r.alias }); toast(`${r.modelName} can now see pictures`); }
    catch (e) { setStatus(e.message, 'error'); }
    CX.visionBusy = null; paintNotices(); if (CX.ui.paintHeadPicker) CX.ui.paintHeadPicker();
  }
  function paintNotices() {
    const u = CX.ui; const c = CX.cur; if (!u.notes || !c) return;
    const out = [];
    for (const s of sidesOf(c)) {
      if (!hasModel(s) || instOf(s)) continue;
      const st = startingOf(s); const model = S.lib.models.find(m => m.id === s.modelId);
      if (!st && onDemand() && model && !s.messages.length) continue;                 // chosen to start when sent: the picker says so
      out.push(h('div', { class: 'cx-note' }, h('div', { class: 'grow' }, h('b', {}, st ? `${s.modelName} is starting` : `${s.modelName} is not running`), ' ',
        st ? 'You can send once it is ready.' : !model ? 'It is no longer in your library. Choose a running model to carry on.' : onDemand() ? 'It starts by itself when you send a message, or start it now with your own settings.' : 'Start it to carry on this conversation, or choose a running model.'),
        !st && model ? h('button', { class: 'btn', 'aria-label': `Start ${s.modelName}`, onclick: () => openRun(model, s.engine) }, 'Start it') : null));
    }
    const offer = visionOffer(c);
    if (offer) out.push(offer);
    else if (CX.pending.length && c.compare) {
      const blind = sidesOf(c).map(s => instOf(s)).filter(i => canSee(i) === false);
      if (blind.length) out.push(h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, `${listNames(blind.map(i => i.modelName))} probably cannot see pictures`),
        `${blind[0].engineName} reads pictures only when a model is started with a vision projector (an mmproj file made for it). The picture is left out for ${blind.length > 1 ? 'them' : 'it'}.`)));
    }
    put(u.notes, out);
  }
  function paintPending() {
    const u = CX.ui; if (!u.pending) return; const v = CX.voice;
    put(u.pending, v ? h('div', { class: 'cx-voice-pend' }, player(v.data, v.secs), h('button', { class: 'btn quiet', title: 'Write down what you said, and put it in the message box', onclick: () => { const pcm = v.pcm; CX.voice = null; paintPending(); syncSend(); writeDown(pcm); } }, 'Send as text instead'),
      h('button', { class: 'x', 'aria-label': 'Remove this recording', title: 'Remove', onclick: () => { CX.voice = null; paintPending(); syncSend(); } }, icon(I.x))) : null,
    CX.pending.map(p => h('div', { class: 'cx-pend' }, h('img', { src: p.data, alt: 'Picture to send', title: `${p.w} × ${p.h}` }),
      h('button', { class: 'x', 'aria-label': 'Remove this picture', title: 'Remove', onclick: () => { CX.pending = CX.pending.filter(x => x !== p); if (!CX.pending.length) CX.route = null; paintPending(); paintNotices(); syncSend(); } }, icon(I.x)))),
    CX.docs.map(d => docChip(d, () => { CX.docs = CX.docs.filter(x => x !== d); paintPending(); syncSend(); })));
    u.pending.hidden = !CX.pending.length && !CX.docs.length && !v;
  }
  function syncSend() {
    const u = CX.ui; if (!u.send) return; const busy = running(CX.cur);
    put(u.send, icon(busy ? I.stop : CX.mode === 'image' ? I.picture : I.send)); u.send.setAttribute('aria-label', busy ? 'Stop' : CX.mode === 'image' ? 'Make the picture' : 'Send'); u.send.title = busy ? 'Stop (Esc)' : CX.mode === 'image' ? 'Make the picture (Enter)' : 'Send (Enter)';
    u.send.disabled = !busy && (!u.input.value.trim() && !CX.pending.length && !CX.docs.length && !CX.voice || !!CX.rec);
    for (const b of document.querySelectorAll('.cx-thread .cx-act[aria-label="Write the answer again"], .cx-thread .cx-act[aria-label="Continue the answer"], .cx-thread .cx-act[aria-label="Make another"]')) b.disabled = busy;
  }
  // a line above the message box: what is happening (starting whisper.cpp, transcribing) or what went wrong
  let statusTimer = null;
  function setStatus(text, kind = 'note') {
    CX.status = text ? { text, kind } : null; clearTimeout(statusTimer);
    if (text && kind === 'note') statusTimer = setTimeout(() => { if (CX.status && CX.status.text === text) setStatus(null); }, 6000);
    paintStatus();
  }
  function paintStatus() {
    const u = CX.ui; if (!u.status) return; const st = CX.status;
    u.status.hidden = !st; if (!st) return put(u.status, null);
    const act = st.kind === 'error' && /Settings|Chat helpers/.test(st.text) ? h('button', { class: 'btn quiet', onclick: () => go('settings') }, 'Settings') : st.kind === 'error' && /Engines page/.test(st.text) ? h('button', { class: 'btn quiet', onclick: () => go('engines') }, 'Engines') : null;
    u.status.className = `cx-status ${st.kind}`;
    put(u.status, st.kind === 'busy' ? h('span', { class: 'dot starting' }) : null, h('span', { class: 'grow' }, st.text), act,
      st.kind !== 'busy' ? h('button', { class: 'x', 'aria-label': 'Dismiss', onclick: () => setStatus(null) }, icon(I.x)) : null);
  }

  // ---------- the microphone in the message box ----------
  function setMode(m) { CX.mode = m; const u = CX.ui; if (!u.input) return; u.imgBtn.classList.toggle('on', m === 'image'); u.imgBtn.setAttribute('aria-pressed', String(m === 'image'));
    u.input.placeholder = m === 'image' ? 'Describe the picture to make' : CX.cur && CX.cur.compare ? 'Message both models' : 'Message'; u.composer.classList.toggle('pic', m === 'image'); syncSend(); }
  async function startRec() {
    if (CX.rec || CX.call) return;
    AX.stopSpeaking(); setStatus(null);
    const rec = CX.rec = { starting: true, started: Date.now(), level: 0 };
    paintComposer();
    let mic;
    try { mic = await AX.mic({ onLevel: l => { rec.level = l; paintLevel(); } }); }
    catch (e) { if (CX.rec === rec) CX.rec = null; paintComposer(); setStatus(e.message, 'error'); return; }
    if (CX.rec !== rec) { mic.close(); return; }
    rec.mic = mic; rec.starting = false; mic.record(); rec.started = Date.now();
    rec.timer = setInterval(() => { paintLevel(); if (Date.now() - rec.started > 300000) stopRec(); }, 250);
    paintComposer();
    if (rec.stopWanted) stopRec();
  }
  async function stopRec() {
    const rec = CX.rec; if (!rec) return;
    if (rec.starting) { rec.stopWanted = true; return; }
    CX.rec = null; clearInterval(rec.timer); paintComposer();
    const pcm = await rec.mic.take(); rec.mic.close();
    await takeAudio(pcm);
  }
  function cancelRec() { const rec = CX.rec; if (!rec) return; CX.rec = null; clearInterval(rec.timer); if (rec.mic) { rec.mic.cancel(); rec.mic.close(); } paintComposer(); }
  // What the microphone heard, as 16 kHz samples: into the message box, or sent at once ("Send when I stop talking")
  const quiet = pcm => { if (!pcm || pcm.length < 16000 * 0.25) return true; let peak = 0; for (let k = 0; k < pcm.length; k += 4) peak = Math.max(peak, Math.abs(pcm[k])); return peak < 0.003; };
  const clip = pcm => ({ id: uid(), secs: Math.round(pcm.length / 1600) / 10, data: `data:audio/wav;base64,${AX.b64(AX.wav(pcm))}`, pcm });
  async function takeAudio(pcm) {
    if (!hearsNow()) return writeDown(pcm);
    if (quiet(pcm)) { setStatus('Nothing was heard. Try again, a little closer to the microphone.', 'note'); return ''; }
    CX.voice = clip(pcm); setStatus(null); paintPending(); syncSend();
    const u = CX.ui; if (AX.get().sendOnStop && !running(CX.cur)) u.submit(); else if (u.input) u.input.focus();
    return '';
  }
  async function writeDown(pcm) {
    const c = CX.cur;
    setStatus('Listening back…', 'busy');
    let text;
    try { text = await AX.transcribe(pcm, { onState: t => setStatus(t, 'busy') }); }
    catch (e) { setStatus(e.message, 'error'); return ''; }
    if (!text) { setStatus('No speech was heard. Try again, a little closer to the microphone.', 'note'); return ''; }
    setStatus(null);
    const u = CX.ui; if (CX.cur !== c || !u.input) return text;
    const v = u.input.value; const at = document.activeElement === u.input ? u.input.selectionStart : v.length;
    const before = v.slice(0, at), after = v.slice(at);
    u.input.value = `${before}${before && !/\s$/.test(before) ? ' ' : ''}${text}${after && !/^\s/.test(after) ? ' ' : ''}${after}`;
    CX.draft = u.input.value; u.grow(); syncSend();
    if (AX.get().sendOnStop && !running(c)) u.submit();
    else { u.input.focus(); const p = before.length + text.length + (before && !/\s$/.test(before) ? 1 : 0); u.input.setSelectionRange(p, p); }
    return text;
  }
  CX.takeAudio = takeAudio;
  function paintLevel() {
    const u = CX.ui; const rec = CX.rec; if (!u.recbar || !rec) return;
    const bars = u.recbar.querySelectorAll('.cx-lv i'); const l = rec.level || 0;
    bars.forEach((b, k) => { const want = (Math.sin(k * 1.7 + Date.now() / 160) * 0.25 + 0.75) * l; b.style.transform = `scaleY(${Math.max(0.12, Math.min(1, want * 1.4))})`; });
    const t = u.recbar.querySelector('.cx-rec-time'); if (t) t.textContent = rec.starting ? 'Opening the microphone…' : clock(Date.now() - rec.started);
  }
  // ---------- a voice conversation: listen, answer, read the answer aloud, listen again ----------
  async function startCall() {
    const c = CX.cur; if (CX.call || !c) return;
    if (!c.sides.some(hasModel)) return toast(readyList().length ? 'Choose a model first.' : 'Start a model first.', true);
    cancelRec(); AX.stopSpeaking(); setMode('chat'); setStatus(null);
    if (!c.compare && holdsCall(instOf(c.sides[0]))) return startLive(c, c.sides[0]);
    const call = CX.call = { state: 'starting', note: 'Getting ready…', level: 0, heard: '' };
    paintComposer();
    try { if (!hearsNow()) await AX.ensure('speech', t => { call.note = t; paintCall(); }); }
    catch (e) { if (CX.call === call) { CX.call = null; paintComposer(); } setStatus(e.message, 'error'); return; }
    if (CX.call !== call) return;
    try { call.mic = await AX.mic({ onLevel: l => { call.level = l; paintCallLevel(); }, onLoud: () => { if (call.state === 'speaking' && call.bargeIn) AX.stopSpeaking(); } }); }
    catch (e) { if (CX.call === call) { CX.call = null; paintComposer(); } setStatus(e.message, 'error'); return; }
    if (CX.call !== call) { call.mic.close(); return; }
    while (CX.call === call) {
      call.state = 'listening'; call.note = ''; paintCall();
      const pcm = await call.mic.utterance({ onSpeech: () => { call.state = 'hearing'; paintCall(); } });
      if (CX.call !== call) break;
      if (!pcm || !pcm.length) continue;
      let text = '', voice = null;
      if (hearsNow()) { if (quiet(pcm)) continue; voice = clip(pcm); }
      else { call.state = 'transcribing'; paintCall(); }
      if (!voice) try { text = await AX.transcribe(pcm, { onState: t => { call.note = t; paintCall(); } }); }
      catch (e) { setStatus(e.message, 'error'); endCall(); break; }
      if (CX.call !== call) break;
      if (!text && !voice) continue;
      call.heard = text; call.state = 'thinking'; call.note = ''; paintCall();
      const ok = await sendTurn(text, [], null, [], voice);
      if (CX.call !== call) break;
      if (ok === false) { endCall(); break; }
      const s0 = CX.cur.sides[0]; const bot = [...s0.messages].reverse().find(m => m.role === 'assistant');
      const answer = bot && !bot.error ? split(bot).content : '';
      if (bot && bot.error) { call.note = bot.error; }
      if (answer) { call.state = 'speaking'; paintCall(); call.bargeIn = false; setTimeout(() => { call.bargeIn = true; }, 1200); await AX.speak(answer, { id: bot }); call.bargeIn = false; }
    }
  }
  // The same with a model that hears and speaks by itself. Each answer becomes a turn of the conversation, with the recording
  // of what was said before it.
  async function startLive(c, s) {
    const i = instOf(s), call = CX.call = { state: 'starting', note: 'Getting ready…', level: 0, heard: '', isLive: true, turns: !talksLive(i) }, st = c.settings || {}; const turns = new Map(); paintComposer();
    const mine = () => CX.call === call;
    const on = {
      state: x => { if (!mine() || call.state === x) return; call.state = x; call.note = ''; paintCall(); },
      turn: (id, sound) => {
        if (!mine()) return; if (!c.id) { c.id = uid(); c.created = Date.now(); }
        const turn = uid(), v = sound && !quiet(sound) ? clip(sound) : null, bot = { role: 'assistant', content: '', thinking: '', turn, model: i.modelName, at: Date.now() }; if (v) c.images[v.id] = v.data;
        s.messages.push({ role: 'user', content: '', images: [], docs: [], turn, ...(v ? { voice: { id: v.id, secs: v.secs } } : {}) }, bot); turns.set(id, bot); if (CX.cur === c) paintThreads(true);
      },
      text: (id, more) => { const b = turns.get(id); if (!b) return; b.content += more; const f = paints.get(b); if (f) f(); },
      done: (id, { cut }) => { const b = turns.get(id); if (!b) return; turns.delete(id); b.stopped = cut; b.stats = [cut && 'You talked over it', `${i.modelName} on ${i.engineName}`].filter(Boolean).join(' · ');
        if (!b.content.trim()) { const k = s.messages.indexOf(b); if (k >= 0) s.messages.splice(k, 1); }                      // cut off before a word: only what was said stays
        if (CX.cur === c) paintThreads(false); save(c); },
      ended: why => { if (!mine()) return; endCall(); if (why) setStatus(why, 'error'); },
    };
    try { call.mic = await AX.mic({ onLevel: l => { call.level = l; paintCallLevel(); }, onSamples: (pcm, rate) => { if (call.live) call.live.feed(pcm, rate); } }); }
    catch (e) { if (mine()) { CX.call = null; paintComposer(); } setStatus(e.message, 'error'); return; }
    if (!mine()) { call.mic.close(); return; }
    call.live = window.SBLive.open({ model: i.alias, turns: call.turns, instructions: st.system && st.system.trim(), language: /^zh/i.test(navigator.language || '') ? 'zh' : 'en', on });
  }
  function endCall() { const call = CX.call; if (!call) return; CX.call = null; if (call.live) call.live.close(); if (call.mic) call.mic.close(); AX.stopSpeaking(); paintComposer(); }
  const CALL_TEXT = { starting: 'Getting ready…', listening: 'Listening', hearing: 'Hearing you…', transcribing: 'Writing down what you said…', thinking: 'Thinking…', speaking: 'Speaking' };
  function paintCall() {
    const u = CX.ui; const call = CX.call; if (!u.callBox || !call) return;
    put(u.callBox, h('button', { class: `cx-orb ${call.state}`, title: call.state === 'speaking' ? 'Stop speaking' : '', 'aria-label': call.state === 'speaking' ? 'Stop speaking' : CALL_TEXT[call.state], onclick: () => { if (call.state !== 'speaking') return; if (call.live) call.live.hush(); else AX.stopSpeaking(); } }, h('i')),
      h('div', { class: 'cx-call-t' }, h('b', {}, CALL_TEXT[call.state]), h('small', {}, call.note || (call.isLive ? (call.state === 'speaking' ? 'Talk over it to interrupt.' : call.turns ? 'It hears your voice and answers with its own. A short pause sends it.' : 'A live conversation: it hears your voice and speaks by itself.') : call.state === 'listening' ? `Talk when you are ready. A short pause sends it. ${hearsNow() ? 'The model hears your voice itself.' : 'What you say is written down first: this model reads, it does not hear how you say it.'}` : call.state === 'speaking' ? 'Talk, or press Esc, to interrupt.' : call.heard ? `“${call.heard}”` : ''))),
      h('button', { class: 'btn danger-solid', onclick: endCall }, 'End'));
    paintCallLevel();
  }
  function paintCallLevel() { const u = CX.ui; const call = CX.call; if (!u.callBox || !call) return; const o = u.callBox.querySelector('.cx-orb i'); if (o) o.style.transform = `scale(${1 + Math.min(1, call.level || 0) * (call.state === 'listening' || call.state === 'hearing' ? 0.55 : 0.1)})`; }
  function paintComposer() {
    const u = CX.ui; if (!u.composer) return;
    const rec = CX.rec;
    u.input.hidden = !!rec; u.recbar.hidden = !rec;
    u.composer.classList.toggle('recording', !!rec);
    put(u.mic, icon(rec ? IC.check : I.mic)); u.mic.classList.toggle('on', !!rec); u.mic.setAttribute('aria-label', rec ? 'Stop and use what I said' : 'Talk instead of typing');
    u.mic.title = rec ? 'Stop and use what I said (Enter). Esc cancels.' : 'Talk instead of typing. Click to start and stop, or hold while you talk.';
    if (rec) put(u.recbar, h('span', { class: 'cx-rec-dot' }), h('span', { class: 'cx-rec-time' }, ''), h('span', { class: 'cx-lv', 'aria-hidden': 'true' }, Array.from({ length: 24 }, () => h('i'))),
      h('button', { class: 'btn quiet', onclick: cancelRec }, 'Cancel'));
    u.callBox.hidden = !CX.call; u.composer.hidden = !!CX.call;
    if (CX.call) paintCall();
    paintLevel(); syncSend();
    if (rec && !rec.starting) u.mic.focus({ preventScroll: true });
  }

  // ---------- "/" in the message box: saved prompts and commands ----------
  function slashItems(word) {
    const w = word.toLowerCase();
    const cmds = [{ name: 'image', title: 'Make a picture from a description', cmd: true }];
    return [...cmds, ...AX.promptList()].filter(p => p.name.startsWith(w) || (p.title || '').toLowerCase().includes(w)).slice(0, 12);
  }
  function paintSlash() {
    const u = CX.ui; if (!u.slash) return;
    const m = u.input.value.match(/^\/([\w-]*)$/);
    if (!m || CX.rec) { CX.slash = null; u.slash.hidden = true; return; }
    const items = slashItems(m[1]);
    CX.slash = { items, at: Math.min((CX.slash && CX.slash.at) || 0, Math.max(0, items.length)) };
    const all = [...items, { manage: true }];
    put(u.slash, all.map((p, k) => h('button', { class: `cx-sl${k === CX.slash.at ? ' at' : ''}`, type: 'button', onmousedown: e => e.preventDefault(), onclick: () => useSlash(p) },
      p.manage ? [h('span', { class: 'n' }, AX.promptList().length ? 'Manage saved prompts…' : 'Save a prompt for later…')] : [h('span', { class: 'n mono' }, `/${p.name}`), h('small', {}, p.title || p.text.replace(/\s+/g, ' ').slice(0, 80))])));
    u.slash.hidden = false;
  }
  function useSlash(p) {
    const u = CX.ui; CX.slash = null; u.slash.hidden = true;
    if (p.manage) { if (AX.promptList().length) go('settings'); else AX.editPrompt(null); return; }
    if (p.cmd && p.name === 'image') { u.input.value = ''; setMode('image'); }
    else { u.input.value = p.text; }
    CX.draft = u.input.value; u.grow(); syncSend(); u.input.focus(); u.input.setSelectionRange(u.input.value.length, u.input.value.length);
  }

  // ---------- the list of conversations ----------
  const DAY = 86400000;
  function paintList() {
    const u = CX.ui; if (!u.items) return;
    const list = CX.list;
    if (!list) { put(u.items, h('div', { class: 'cx-list-note' }, 'Loading…')); return; }
    if (!list.length) { put(u.items, h('div', { class: 'cx-list-note' }, CX.q ? 'No conversation matches.' : 'Your conversations will be listed here.')); return; }
    const today = new Date(); today.setHours(0, 0, 0, 0); const t0 = today.getTime();
    const groups = [['Today', t0], ['Yesterday', t0 - DAY], ['Previous 7 days', t0 - 7 * DAY], ['Previous 30 days', t0 - 30 * DAY], ['Older', -Infinity]];
    const out = []; let g = -1;
    for (const c of list) {
      const k = groups.findIndex(([, from]) => c.updated >= from);
      if (k !== g) { g = k; out.push(h('div', { class: 'cx-group' }, groups[k][0])); }
      out.push(listItem(c));
    }
    put(u.items, out);
  }
  function listItem(meta) {
    const on = CX.cur && CX.cur.id === meta.id;
    const row = h('div', { class: `cx-item${on ? ' on' : ''}` });
    const view = () => put(row, h('button', { class: 'cx-item-main', 'aria-current': on ? 'true' : null, onclick: attempt(() => openConv(meta.id)), ondblclick: rename, title: `${meta.title}\n${meta.compare ? 'Compared: ' : ''}${meta.models.join(' and ') || 'No model'}` },
      h('span', { class: 't' }, meta.title), meta.compare ? h('small', {}, meta.models.join(' and ')) : null),
    h('span', { class: 'cx-item-acts' }, actBtn(`Rename ${meta.title}`, IC.pencil, rename), actBtn(`Delete ${meta.title}`, IC.trash, del)));
    function rename(e) {
      if (e) e.stopPropagation();
      const input = h('input', { class: 'field', value: meta.title, 'aria-label': 'Conversation name', maxLength: 200,
        onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); done(true); } else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); done(false); } }, onblur: () => done(true) });
      let finished = false;
      const done = attempt(async keep => {
        if (finished) return; finished = true;
        const t = input.value.trim();
        if (keep && t && t !== meta.title) {
          const r = await api(`chat/${meta.id}/title`, 'POST', { title: t }); Object.assign(meta, r.meta);
          if (CX.cur && CX.cur.id === meta.id) { CX.cur.title = r.meta.title; CX.cur.titleByUser = true; if (CX.ui.title) CX.ui.title.textContent = r.meta.title; }
        }
        view();
      });
      put(row, h('div', { class: 'cx-rename' }, input)); input.focus(); input.select();
    }
    async function del(e) {
      e.stopPropagation();
      if (!await ask({ title: `Delete “${meta.title}”?`, text: 'This conversation and any pictures in it are removed from this computer for good.', action: 'Delete', danger: true, safe: true })) return;
      await attempt(async () => {
        await api(`chat/${meta.id}`, 'DELETE');
        if (CX.cur && CX.cur.id === meta.id) { stopAll(CX.cur); leaving(); CX.cur = newConv(); renderMain(); }
        toast(`Deleted ${meta.title}`); await loadList();
      })();
    }
    view(); return row;
  }
  function setList(open) { CX.listOpen = open; const u = CX.ui; if (!u.root) return; u.root.classList.toggle('list-open', open); u.root.classList.toggle('list-closed', !open); if (u.listBtn) u.listBtn.setAttribute('aria-expanded', String(open)); }

  // ---------- export ----------
  function exportMd(c) {
    const fence = t => (t.includes('```') ? '~~~' : '```');
    const L = [`# ${c.title || 'Chat'}`, '', `Saved from RoundHouse, ${new Date(c.created || Date.now()).toLocaleString()}.`, ''];
    const st = c.settings || {};
    if (st.system && st.system.trim()) L.push('**Instructions for the model:**', '', ...st.system.trim().split('\n').map(x => `> ${x}`), '');
    for (const s of sidesOf(c)) {
      if (c.compare) L.push(`## ${s.modelName || 'Model'}`, '');
      for (const m of s.messages) {
        if (m.role === 'user') {
          L.push('### You', '');
          if (m.content) L.push(m.kind === 'image' ? `_Asked for a picture:_ ${m.content}` : m.content, '');
          if (m.voice) L.push(`_Voice message, ${secsText(m.voice.secs)}_`, '');
          for (const d of m.docs || []) L.push(`_Attached file: ${d.name} (${kb(d.chars)})_`, '');
          for (const k of m.images || []) if (c.images[k]) L.push(`![Picture](${c.images[k]})`, '');
        } else {
          const { content, thinking } = split(m);
          L.push(`### ${m.model || s.modelName || 'Model'}`, '');
          if (thinking) L.push('<details><summary>Thinking</summary>', '', fence(thinking), thinking, fence(thinking), '', '</details>', '');
          if (content) L.push(content, '');
          for (const k of m.images || []) if (c.images[k]) L.push(`![${(m.prompt || 'Picture').replace(/[[\]]/g, '')}](${c.images[k]})`, '');
          if (m.error) L.push(`_${m.error}_`, '');
          if (m.stats) L.push(`<sub>${m.stats}</sub>`, '');
        }
      }
    }
    const name = `${(c.title || 'Chat').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Chat'}.md`;
    const a = h('a', { href: URL.createObjectURL(new Blob([L.join('\n')], { type: 'text/markdown;charset=utf-8' })), download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast(`Saved ${name} to your downloads`);
  }

  // ---------- keyboard ----------
  const KEYS = [['Ctrl+Shift+O', 'New chat'], ['Ctrl+Shift+S', 'Show or hide the conversations'], ['/', 'Go to the message box; at its start, saved prompts'], ['Enter', 'Send'], ['Shift+Enter', 'New line'],
    ['Esc', 'Stop the answer, stop reading aloud, or cancel the recording'], ['Ctrl+Shift+;', 'Copy the last code block'], ['Ctrl+Shift+Y', 'Copy the last answer'], ['Ctrl+/', 'These shortcuts']];
  function shortcuts() {
    sheet({ title: 'Keyboard shortcuts', sub: 'On the Chat page.', body: h('div', { class: 'card rows cx-keys' }, KEYS.map(([k, t]) => h('div', {}, h('div', { class: 'grow' }, t), h('span', { class: 'cx-kbd' }, k.split('+').map((x, n) => [n ? '+' : null, h('kbd', {}, x)]))))) });
  }
  const lastAnswer = () => { const c = CX.cur; if (!c) return null; const s = c.sides[0]; return [...s.messages].reverse().find(m => m.role === 'assistant' && split(m).content) || null; };
  addEventListener('keydown', e => {
    if (S.view !== 'chat' || !CX.ui.root || !CX.ui.root.isConnected) return;
    const inSheet = document.querySelector('.sheet, .dialog');
    const ctrl = e.ctrlKey || e.metaKey; const k = e.key.toLowerCase();
    if (ctrl && e.shiftKey && (k === 'o') && !inSheet) { e.preventDefault(); e.stopPropagation(); startNew(); return; }
    if (ctrl && e.shiftKey && (k === 's') && !inSheet) { e.preventDefault(); e.stopPropagation(); setList(!CX.listOpen); return; }
    if (ctrl && !e.shiftKey && (k === '/') && !inSheet) { e.preventDefault(); e.stopPropagation(); shortcuts(); return; }
    if (ctrl && e.shiftKey && (e.code === 'Semicolon') && !inSheet) { e.preventDefault(); const m = lastAnswer(); const code = m && [...split(m).content.matchAll(/(```|~~~)[^\n]*\n([\s\S]*?)\n\s*\1/g)].pop(); if (code) copy(code[2]); else toast('There is no code block in the last answer.', true); return; }
    if (ctrl && e.shiftKey && (k === 'y') && !inSheet) { e.preventDefault(); const m = lastAnswer(); if (m) copy(split(m).content); else toast('There is no answer to copy yet.', true); return; }
    if (e.key === '/' && !ctrl && !e.altKey && !inSheet && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !document.activeElement.isContentEditable && CX.ui.input && !CX.ui.input.hidden) {
      e.preventDefault(); e.stopPropagation(); CX.ui.input.focus(); return;
    }
    if (e.key === 'Escape' && !inSheet && !menuOff) {
      if (CX.slash && !CX.ui.slash.hidden) { e.preventDefault(); e.stopPropagation(); CX.slash = null; CX.ui.slash.hidden = true; return; }
      if (CX.rec) { e.preventDefault(); e.stopPropagation(); cancelRec(); setStatus('Recording cancelled.', 'note'); return; }
      if (AX.speaking()) { e.preventDefault(); e.stopPropagation(); AX.stopSpeaking(); return; }
      if (running(CX.cur)) { e.preventDefault(); e.stopPropagation(); stopAll(); return; }
      if (CX.call) { e.preventDefault(); e.stopPropagation(); endCall(); return; }
    }
    if (e.key === 'Enter' && CX.rec && !CX.rec.starting && !inSheet) { e.preventDefault(); e.stopPropagation(); stopRec(); }
  }, true);

  // ---------- the page ----------
  VIEWS.chat = () => {
    if (S.chat.inst) {                                      // the Chat button on a running model's card
      const want = S.chat.inst; S.chat.inst = null;
      const i = readyList().find(x => x.id === want);
      if (i) {
        const c = CX.cur;
        if (!c || (c.sides[0].messages.length && !c.compare) || (c.compare && c.sides.every(s => s.messages.length))) { leaving(); CX.cur = newConv(i.id); }
        else if (!c.sides[0].messages.length) Object.assign(c.sides[0], fromInst(i));
      }
    }
    if (!CX.cur) CX.cur = newConv();
    const c = CX.cur;
    for (const s of c.sides) if (!hasModel(s) && !s.messages.length) { const n = sideFor(null, c.sides[0] === s ? null : c.sides[0]); Object.assign(s, { ...n, messages: s.messages }); }
    CX.ui = {}; const u = CX.ui;
    CX.sig = JSON.stringify(S.status.instances.map(i => [i.id, i.status]));
    if (CX.list == null) loadList();
    if (!AX.state.data) AX.load().then(() => { if (CX.cur === c) paintNotices(); }).catch(() => {});

    // the list of conversations
    const search = h('label', { class: 'search' }, icon(I.search), h('input', { class: 'field', type: 'search', placeholder: 'Search conversations', 'aria-label': 'Search conversations', value: CX.q,
      oninput: e => { CX.q = e.target.value.trim(); clearTimeout(search.t); search.t = setTimeout(loadList, 160); } }));
    u.items = h('div', { class: 'cx-items' });
    const aside = h('aside', { class: 'cx-list', 'aria-label': 'Conversations' },
      h('div', { class: 'cx-list-head' }, h('button', { class: 'btn cx-new', title: 'New chat (Ctrl+Shift+O)', onclick: () => startNew() }, 'New chat'),
        h('button', { class: 'cx-act cx-list-close', title: 'Hide conversations', 'aria-label': 'Hide conversations', onclick: () => setList(false) }, icon(I.x))),
      search, u.items);
    paintList();

    const ready = readyList();
    const nothing = !ready.length && !c.sides.some(hasModel) && !c.sides.some(s => s.messages.length) && !onDemand();
    u.listBtn = h('button', { class: 'cx-act big', title: 'Conversations (Ctrl+Shift+S)', 'aria-label': 'Show or hide conversations', 'aria-expanded': String(CX.listOpen), onclick: () => setList(!CX.listOpen) }, icon(IC.side));
    u.title = h('h1', { title: c.title || '' }, c.temp ? 'Temporary chat' : c.id ? c.title || 'Chat' : 'New chat');
    let main;
    if (nothing) {
      main = h('section', { class: 'cx-main' }, h('div', { class: 'cx-head' }, u.listBtn, u.title),
        h('div', { class: 'empty' }, h('h3', {}, 'Start a model to chat'), h('p', {}, live().length ? 'A model is still loading. It will be ready here in a moment.' : 'Chat works with any model you have running. Your saved conversations are on the left.'),
          h('button', { class: 'btn primary', onclick: () => go(live().length ? 'running' : 'models') }, live().length ? 'Show progress' : 'Choose a model')));
    } else {
      const st = c.settings; if (st.top_p == null) st.top_p = '';
      // the model's own answer settings (How it answers) are the placeholders: what is used while these are empty
      if (!S.answers) loadAnswers().then(() => { if (S.view === 'chat') renderMain(); }, () => {});
      const own = answersFor(c.sides[0] && c.sides[0].modelId);
      const runs = instOf(c.sides[0]);
      const ph = (k, dflt) => (own[k] != null ? `${k === 'max_tokens' ? Number(own[k]).toLocaleString('en-US') : own[k]}, this model's setting` : dflt);
      const num = (key, label, p) => h('label', {}, explained(h('span', {}, label), key), h('input', { class: 'field', value: st[key], placeholder: p, 'data-usual': own[key] == null ? key : null, inputMode: 'decimal', oninput: e => { st[key] = e.target.value.trim(); saveSoon(c); } }));
      const opts = h('div', { class: 'chat-opts cx-opts', hidden: !CX.show }, num('temperature', 'Temperature', ph('temperature', `${runs ? runs.engineName : 'The engine'} decides`)), num('top_p', 'Top P', ph('top_p', `${runs ? runs.engineName : 'The engine'} decides`)), num('max_tokens', 'Longest reply, in tokens', ph('max_tokens', 'No limit')),
        h('label', { class: 'wide' }, 'Instructions for the model (this conversation)', h('textarea', { class: 'field', rows: 2, placeholder: own.system ? 'Empty: this model\'s system prompt from How it answers is used.' : 'Optional. For example: answer briefly.', oninput: e => { st.system = e.target.value; saveSoon(c); } }, st.system)));
      if (runs) fillUsual(opts, engineById(runs.engine), runs.model, runs);
      const optBtn = h('button', { class: `btn${CX.show ? ' on' : ''}`, 'aria-expanded': String(CX.show), title: 'Instructions and settings for this conversation', onclick: () => { CX.show = !CX.show; opts.hidden = !CX.show; optBtn.classList.toggle('on', CX.show); optBtn.setAttribute('aria-expanded', String(CX.show)); } }, 'Options');
      const cmpBtn = h('button', { class: `cx-act big${c.compare ? ' on' : ''}`, 'aria-pressed': String(!!c.compare), 'aria-label': 'Compare two models', title: 'Compare: send each message to two models and see both answers side by side',
        onclick: () => { if (running(c)) return toast('Wait for the answer, or stop it first.', true);
          c.compare = !c.compare; if (c.compare && !c.sides[1]) c.sides[1] = sideFor(null, c.sides[0]);
          cmpBtn.classList.toggle('on', c.compare); cmpBtn.setAttribute('aria-pressed', String(c.compare)); paintHeadPicker(); paintThreads(true); paintNotices(); saveSoon(c); setMode(CX.mode); } }, icon(IC.cols));
      u.headPick = h('span', { class: 'cx-head-pick' });
      const paintHeadPicker = () => put(u.headPick, c.compare ? null : picker(c.sides[0], 0));
      u.paintHeadPicker = paintHeadPicker; paintHeadPicker();
      const empty = !c.sides.some(s => s.messages.length);
      const tempBtn = (empty && !c.id) || c.temp ? h('button', { class: `cx-act big${c.temp ? ' on' : ''}`, 'aria-pressed': String(!!c.temp), title: c.temp ? 'Temporary chat: not saved. Click to save it after all.' : 'Temporary chat: not saved',
        'aria-label': 'Temporary chat', onclick: () => { if (c.temp && !empty) { c.temp = false; if (!c.id) { c.id = uid(); c.created = Date.now(); } save(c); toast('This conversation is saved now'); renderMain(); return; } c.temp = !c.temp; renderMain(); } }, icon(IC.ghost)) : null;
      const exportBtn = h('button', { class: 'cx-act big', title: 'Export as Markdown', 'aria-label': 'Export as Markdown', onclick: () => { if (!c.sides.some(s => s.messages.length)) return toast('There is nothing to export yet.', true); exportMd(c); } }, icon(IC.down));
      const newBtn = h('button', { class: 'cx-act big', title: 'New chat (Ctrl+Shift+O)', 'aria-label': 'New chat', onclick: () => startNew() }, icon(IC.compose));

      u.notes = h('div', { class: 'cx-notes' });
      u.cols = h('div', { class: 'cx-cols' });
      u.pending = h('div', { class: 'cx-pending', hidden: true });
      u.status = h('div', { class: 'cx-status', hidden: true, role: 'status', 'aria-live': 'polite' });
      u.slash = h('div', { class: 'cx-slash', hidden: true, role: 'listbox', 'aria-label': 'Saved prompts' });
      u.fileIn = h('input', { type: 'file', accept: 'image/*,.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.xml,.html,.css,.js,.mjs,.ts,.tsx,.jsx,.py,.rb,.go,.rs,.java,.kt,.c,.h,.cpp,.hpp,.cs,.php,.swift,.sh,.ps1,.bat,.sql,.yaml,.yml,.toml,.ini,.cfg,.log,.r,.lua,.tex,.srt,.vtt,text/*', multiple: true, hidden: true, onchange: e => { addFiles(e.target.files); e.target.value = ''; } });
      u.input = h('textarea', { rows: 1, placeholder: c.compare ? 'Message both models' : 'Message', 'aria-label': 'Message', value: CX.draft,
        oninput: () => { CX.draft = u.input.value; grow(); syncSend(); paintSlash(); },
        onkeydown: e => {
          if (CX.slash && !u.slash.hidden) {
            const n = CX.slash.items.length + 1;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); CX.slash.at = (CX.slash.at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; paintSlash(); return; }
            if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) { e.preventDefault(); const all = [...CX.slash.items, { manage: true }]; useSlash(all[CX.slash.at]); return; }
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
        },
        onblur: () => setTimeout(() => { if (document.activeElement !== u.input && u.slash) u.slash.hidden = true; }, 150),
        onpaste: e => { const files = [...(e.clipboardData && e.clipboardData.files) || []]; if (files.length) { e.preventDefault(); addFiles(files); } } });
      const grow = () => { u.input.style.height = 'auto'; u.input.style.height = `${Math.min(200, u.input.scrollHeight)}px`; };
      u.grow = grow;
      u.send = h('button', { class: 'send', 'aria-label': 'Send', onclick: () => (running(c) ? stopAll(c) : submit()) });
      const attach = h('button', { class: 'cx-attach', title: 'Attach a picture or a text file (or paste or drop one)', 'aria-label': 'Attach a picture or a file', onclick: () => u.fileIn.click() }, icon(IC.clip));
      u.imgBtn = h('button', { class: 'cx-tool', type: 'button', 'aria-pressed': 'false', title: 'Make a picture: describe it and send (or type /image)', 'aria-label': 'Make a picture', onclick: () => { setMode(CX.mode === 'image' ? 'chat' : 'image'); u.input.focus(); } }, icon(I.picture));
      u.mic = h('button', { class: 'cx-tool cx-mic', type: 'button', 'aria-label': 'Talk instead of typing' });
      { let downAt = 0, byDown = false, held = false;
        u.mic.addEventListener('pointerdown', e => { if (e.button) return; if (!CX.rec) { byDown = true; downAt = Date.now(); startRec(); } else byDown = false; });
        u.mic.addEventListener('pointerup', () => { if (byDown && CX.rec && Date.now() - downAt > 450) { held = true; byDown = false; stopRec(); } });
        u.mic.addEventListener('click', () => { if (held) { held = false; return; } if (byDown) { byDown = false; return; } if (CX.rec) stopRec(); else startRec(); }); }
      const callBtn = h('button', { class: 'cx-tool', type: 'button', title: 'Voice conversation: talk, hear the answer, talk again', 'aria-label': 'Start a voice conversation', onclick: () => startCall() }, icon(IC.call));
      u.recbar = h('div', { class: 'cx-recbar', hidden: true, role: 'status', 'aria-label': 'Recording' });
      u.callBox = h('div', { class: 'cx-call', hidden: true, role: 'region', 'aria-label': 'Voice conversation' });
      u.composer = h('div', { class: 'composer' }, h('div', { class: 'cx-write' }, u.input, u.recbar), h('div', { class: 'cx-tools' }, attach, u.imgBtn, u.mic, callBtn, h('span', { class: 'grow' }), u.send));
      async function submit() {
        if (CX.rec) return stopRec();
        const raw = u.input.value.trim();
        const asked = raw.match(/^\/image(?:\s+([\s\S]*))?$/i);
        if (CX.mode === 'image' || asked) {
          const wish = asked ? (asked[1] || '').trim() : raw;
          if (!wish) { setMode('image'); u.input.value = ''; CX.draft = ''; grow(); u.input.focus(); return; }
          if (running(c)) return;
          AX.stopSpeaking(); u.input.value = ''; CX.draft = ''; grow(); syncSend();
          const ok = await makePicture(wish);
          if (ok === false && CX.cur === c) { u.input.value = raw; CX.draft = raw; grow(); syncSend(); }
          return;
        }
        if ((!raw && !CX.pending.length && !CX.docs.length && !CX.voice) || running(c)) return;
        if (CX.voice && !hearsNow()) { const pcm = CX.voice.pcm; CX.voice = null; paintPending(); await writeDown(pcm); return; }   // another model was chosen since
        AX.stopSpeaking();
        const pics = CX.pending, docs = CX.docs, voice = CX.voice;
        const keep = { text: u.input.value, pics, docs };
        u.input.value = ''; CX.draft = ''; CX.pending = []; CX.docs = []; CX.voice = null; grow(); paintPending(); syncSend(); paintSlash();
        const ok = await sendTurn(raw, pics, null, docs, voice);
        if (ok === false && CX.cur === c) { u.input.value = keep.text; CX.draft = keep.text; CX.pending = keep.pics; CX.docs = keep.docs; CX.voice = voice; grow(); paintPending(); syncSend(); }
        paintNotices();
        if (CX.cur === c && document.activeElement === document.body) u.input.focus();
      }
      u.submit = submit;
      main = h('section', { class: 'cx-main' },
        h('div', { class: 'cx-head' }, u.listBtn, u.headPick, u.title, c.temp ? h('span', { class: 'cx-temp' }, 'Not saved') : null, optBtn, cmpBtn, tempBtn, exportBtn, newBtn),
        opts, u.notes, u.cols,
        h('div', { class: 'cx-composer' }, u.pending, u.status, u.slash, u.callBox, u.composer, u.fileIn,
          h('div', { class: 'cx-fine' }, 'Answers come from models on this computer and can be wrong.')));
      // drop a picture or a file anywhere on the chat
      let depth = 0;
      const hasFiles = e => [...(e.dataTransfer && e.dataTransfer.types) || []].includes('Files');
      main.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); depth++; main.classList.add('drop'); });
      main.addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
      main.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; main.classList.remove('drop'); } });
      main.addEventListener('drop', e => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; main.classList.remove('drop'); addFiles(e.dataTransfer.files); });
      paintThreads(true); paintNotices(); paintPending(); setMode(CX.mode); paintComposer(); paintStatus();
      setTimeout(() => { grow(); if (S.view === 'chat' && !CX.editing && !CX.rec && !CX.call && !document.querySelector('.sheet, .dialog')) u.input.focus({ preventScroll: true }); });
    }
    u.root = h('div', { class: `cx ${CX.listOpen ? 'list-open' : 'list-closed'}` }, h('div', { class: 'cx-scrim', onclick: () => setList(false) }), aside, main);
    return u.root;
  };

  // reading aloud started or stopped: redraw the speaker buttons
  let spoke = null;
  AX.onSpeakChange.push(() => {
    const c = CX.cur; if (!c || S.view !== 'chat') return;
    const nowMsg = c.sides.flatMap(s => s.messages).find(m => AX.speaking(m)) || null;
    for (const m of [spoke, nowMsg]) if (m) { const f = paints.get(m); if (f) f(); }
    spoke = nowMsg;
  });
  // the core redraws the Chat page when models start or stop and the page looks empty; this page keeps itself current
  HOOKS.boot.push(() => { S.chat.messages = [null]; });
  HOOKS.poll.push(() => {
    if (S.view !== 'chat') { if (CX.rec) cancelRec(); if (CX.call) endCall(); return; }
    const sig = JSON.stringify(S.status.instances.map(i => [i.id, i.status]));
    if (sig === CX.sig) return; CX.sig = sig;
    const c = CX.cur; const u = CX.ui;
    if (!u.cols) { renderMain(); return; }                  // the "start a model" page: draw the chat once one is ready
    if (!readyList().length && !onDemand() && !c.sides.some(hasModel) && !c.sides.some(s => s.messages.length)) { renderMain(); return; }
    for (const s of c.sides) if (!hasModel(s) && !s.messages.length) Object.assign(s, { ...sideFor(null, c.sides[0] === s ? null : c.sides[0]), messages: s.messages });
    if (u.paintHeadPicker && !menuOff) u.paintHeadPicker();
    if (!menuOff) for (const [k, el] of [...u.cols.querySelectorAll('.cx-col-head')].entries()) { const old = el.querySelector('.cx-pickbtn'); if (old) old.replaceWith(picker(sidesOf(c)[k], k)); }
    paintNotices();
  });
  addEventListener('resize', () => { const wide = innerWidth >= 1100; if (wide !== CX.wasWide) { CX.listOpen = wide; if (S.view === 'chat') setList(wide); } CX.wasWide = wide; });
  window.AX.chat = CX;                                  // for checking the page from the browser's console
})();
