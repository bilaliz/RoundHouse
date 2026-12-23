// What a shared result says (public/features/share.js shows it): a post with a title and a table for Reddit, a short one
// for the other sites, and the bars of its picture. Nothing of the page is in here, so the window and the tests use the
// same functions.
// Left out on purpose, because a post is public: file paths, ports, commands, error texts, a prompt the person wrote
// themselves, and every start setting that is not on the short list below (a key or token could be among them).
(() => {
  const HOME = 'https://github.com/bilaliz/RoundHouse';
  const num = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: 1 });
  const ms = v => (v == null ? '–' : v < 1000 ? `${Math.max(1, Math.round(v))} ms` : `${num(v / 1000)} s`);
  const gb = v => (v == null ? '–' : `${num(v / 1024)} GB`);
  const tps = v => (v == null ? '–' : num(v));
  const pct = v => `${Math.round(v * 100)}%`;
  const list = a => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
  const uniq = a => [...new Set(a.filter(Boolean))];

  // ---- the start settings that may be named, each with plain values only ----
  const SETTINGS = [[/^(-c|--ctx-size|--n-ctx|--context|--context-?size|--context-length|--max-model-len|--max-seq-len|--max-total-tokens|num_ctx|n_ctx|context_length)$/, 'context'],
    [/^(-ngl|--ngl|--n-gpu-layers|--gpu-?layers|--n_gpu_layers)$/, 'GPU layers'], [/^(-ncmoe|--n-cpu-moe)$/, 'MoE layers on the CPU'],
    [/^(-ctk|--cache-type-k)$/, 'cache K'], [/^(-ctv|--cache-type-v)$/, 'cache V'], [/^(--kv-cache-dtype|--quantkv)$/, 'cache type'], [/^(-fa|--flash-attn|--flashattention)$/, 'flash attention'],
    [/^(-b|--batch-size|--blasbatchsize)$/, 'batch'], [/^(-ub|--ubatch-size)$/, 'micro-batch'], [/^(-t|--threads)$/, 'threads'], [/^(-np|--parallel|--max-num-seqs)$/, 'requests at once'],
    [/^(--gpu-memory-utilization|--mem-fraction-static)$/, 'share of GPU memory'], [/^--dtype$/, 'dtype'], [/^--quantization$/, 'quantization'], [/^--tensor-parallel-size$/, 'cards'],
    [/^(--draft-max|--draft|--spec-draft-n-max)$/, 'draft tokens']];
  const PLAIN = /^[A-Za-z0-9][A-Za-z0-9_.%-]{0,15}$/;
  function settingsOf(given) {
    const pairs = Array.isArray(given) ? given.flatMap((f, i) => { const eq = /^(--[\w-]+)=(.*)$/.exec(f); return eq ? [[eq[1], eq[2]]] : /^-/.test(f) ? [[f, given[i + 1] == null || /^--?[a-z]/i.test(given[i + 1]) ? true : given[i + 1]]] : []; }) : Object.entries(given || {});
    const out = [];
    for (const [flag, v] of pairs) {
      const known = SETTINGS.find(([re]) => re.test(flag)); if (!known || v === false || v == null || v === '') continue;
      if (v === true) out.push(known[1]); else if (PLAIN.test(String(v))) out.push(`${known[1]} ${/^\d{4,}$/.test(String(v)) ? num(v) : v}`);
    }
    return uniq(out).join(', ');
  }

  // ---- the computer it ran on: { gpus: [{ name, totalMb }], ramMb }, noted with the result when it was made ----
  const even = mbs => { const g = mbs / 1024; return g > 12 ? Math.round(g / 4) * 4 : Math.round(g); };   // 63.5 GB of 64 fitted
  const shortGpu = n => String(n).replace(/^(NVIDIA|AMD|Intel(\(R\))?)\s+/i, '').replace(/^GeForce\s+/i, '');
  function machineOf(m) {
    const gpus = ((m && m.gpus) || []).filter(g => g.name); if (!m || (!gpus.length && !m.ramMb)) return null;
    const many = uniq(gpus.map(g => g.name)).map(n => { const same = gpus.filter(g => g.name === n); return `${same.length > 1 ? `${same.length} x ` : ''}${n}${same[0].totalMb ? ` (${even(same[0].totalMb)} GB)` : ''}`; });
    return { text: [...many, m.ramMb ? `${even(m.ramMb)} GB memory` : null].filter(Boolean).join(', '), short: gpus.length ? uniq(gpus.map(g => shortGpu(g.name))).join(' + ') : null };
  }

  // ---- what each kind of result comes to ----
  // { models, title, lead, bars: { unit, better, rows: [{ label, id, value, text }] }, tables: [{ title?, head, rows }],
  //   notes: [[name, text]], ask, short: [line], machine }
  // the format is said only where the name does not tell it ("…-Q4_K_M" is a GGUF, "…-AWQ" says so itself)
  const named = (name, format) => `${name}${format && !/(^|[-_. ])(i?q\d|b?f16|gguf|awq|gptq|mlx|exl\d|safetensors)/i.test(name) ? ` (${String(format).toUpperCase()})` : ''}`;
  const ver = v => (v && /^[\w.+-]{1,24}$/.test(v) ? ` ${v}` : '');

  function ofCompare(run) {
    const done = run.pairs.filter(p => p.state === 'done' && p.timed && p.timed.tps).sort((a, b) => b.timed.tps - a.timed.tps); if (!done.length) return null;
    const models = uniq(run.pairs.map(p => named(p.modelName, p.format))), one = models.length === 1;
    const label = p => `${one ? '' : `${named(p.modelName, p.format)} on `}${p.engineName}`;
    const set = done.map(p => [p.engineName, settingsOf(p.values)]).filter(([, s]) => s);
    const gone = run.pairs.filter(p => p.state === 'failed').map(label);
    return { models, bars: { unit: 'tokens per second', rows: done.map(p => ({ label: label(p), ...(one ? {} : { main: named(p.modelName, p.format), sub: p.engineName }), id: p.engine, value: p.timed.tps, text: tps(p.timed.tps) })) },
      title: `${one ? `${models[0]}: ` : ''}${done.slice(0, 3).map(p => `${label(p)} ${tps(p.timed.tps)}`).join(', ')} tokens/s`,
      lead: done.length > 1 ? `I ran the same prompt on ${list(models)} with ${done.length} engines, one at a time.` : `I measured ${models[0]} on ${done[0].engineName}.`,
      tables: [{ head: ['Engine', ...(one ? [] : ['Model']), 'Tokens/s', 'First token', 'Load', 'GPU memory', 'Tokens written'],
        rows: done.map(p => [`${p.engineName}${ver(p.engineVersion)}`, ...(one ? [] : [named(p.modelName, p.format)]), tps(p.timed.tps), ms(p.timed.ttftMs), p.reused ? '–' : ms(p.loadMs), gb(p.vramDeltaMb), num(p.timed.tokens)]) }],
      notes: [['Prompt', run.prompt.id === 'custom' ? 'one of my own' : run.prompt.id === 'document' ? 'a document of about 10,000 tokens, to be sorted and summarised' : run.prompt.text],
        run.maxTokens ? ['Longest answer allowed', `${num(run.maxTokens)} tokens`] : null,
        set.length ? ['Main settings', set.map(([e, s]) => `${e}: ${s}`).join('; ')] : null, gone.length ? ['Did not finish', list(gone)] : null,
        ['How it was measured', 'each engine got a short greeting to warm up, then the prompt once, at temperature 0. Tokens/s counts only the time the answer was being written. It is one run each, so small gaps may mean nothing.']].filter(Boolean),
      ask: done.length > 1 ? 'Which engine is fastest for you with this model?' : 'What speed do you get with this model?',
      short: done.map(p => `${label(p)}: ${tps(p.timed.tps)} tokens/s`), machine: run.machine || null };
  }

  function ofTests(run, meta = {}) {
    const ms_ = run.models.filter(m => m.scores && Object.keys(m.scores).length); if (!ms_.length) return null;
    const speedId = run.suites.map(s => s.id).find(id => (meta[id] || {}).speed), scored = run.suites.filter(s => !(meta[s.id] || {}).speed && ms_.some(m => m.scores[s.id] && m.scores[s.id].rate != null));
    const twice = uniq(ms_.map(m => m.modelName)).length < ms_.length, label = m => `${m.modelName}${twice ? ` on ${m.engineName}` : ''}`;
    const sp = m => (speedId && m.scores[speedId]) || {}, models = uniq(ms_.map(m => m.modelName));
    const by = scored.length ? m => m.overall : m => sp(m).tg, show = scored.length ? pct : tps;
    const order = ms_.filter(m => by(m) != null).sort((a, b) => by(b) - by(a)); if (!order.length) return null;
    const asked = scored.reduce((n, s) => n + s.n, 0), pub = scored.some(s => s.id.startsWith('ds:')), own = scored.some(s => !s.id.startsWith('ds:')), speeds = order.some(m => sp(m).tg || sp(m).pp);
    const tables = [{ head: ['Model', 'Engine', ...(scored.length ? ['Score'] : []), ...(speeds ? ['Reads, tokens/s', 'Writes, tokens/s'] : [])],
      rows: order.map(m => [m.modelName, `${m.engineName}${ver(m.ran && m.ran.engineVersion)}`, ...(scored.length ? [pct(m.overall)] : []), ...(speeds ? [tps(sp(m).pp), tps(sp(m).tg)] : [])]) }];
    if (scored.length > 1 && order.length <= 4) tables.push({ title: 'Score on each test', head: ['Test', 'Questions', ...order.map(label)],
      rows: scored.map(s => [(meta[s.id] || {}).name || s.id, String(s.n), ...order.map(m => (m.scores[s.id] && m.scores[s.id].rate != null ? pct(m.scores[s.id].rate) : '–'))]) });
    return { models, bars: { unit: scored.length ? 'share of answers graded right' : 'tokens per second', most: scored.length ? 1 : null, rows: order.map(m => ({ label: label(m), id: scored.length || !twice ? m.modelName : m.engine, value: by(m), text: show(by(m)) })) },
      title: scored.length ? `I tested ${order.length > 1 ? `${order.length} local models` : order[0].modelName} on ${num(asked)} questions: ${order.slice(0, 3).map(m => `${order.length > 1 ? `${label(m)} ` : ''}${pct(m.overall)}`).join(', ')}`
        : `${order.slice(0, 3).map(m => `${label(m)} ${tps(sp(m).tg)}`).join(', ')} tokens/s`,
      lead: scored.length ? `I gave ${list(order.slice(0, 6).map(label))} the same ${num(asked)} questions on my own computer.` : `I measured how fast ${list(order.slice(0, 6).map(label))} ${order.length > 1 ? 'read and write' : 'reads and writes'} on my own computer.`,
      tables, notes: [scored.length ? ['About the questions', [own ? 'RoundHouse\'s own, written in the style of well-known tests, so these are not official benchmark scores' : null, pub ? `public test sets (${list(scored.filter(s => s.id.startsWith('ds:')).map(s => (meta[s.id] || {}).name || s.id.slice(3)))})` : null].filter(Boolean).join('; also ') + '.'] : null,
        ['How it was measured', `temperature ${run.temperature}, seed ${run.seed}, ${run.maxTokens ? `answers up to ${num(run.maxTokens)} tokens` : 'answers as long as the model allows'}. ${scored.length ? 'A program grades every answer. With few questions, small differences may mean nothing.' : 'Reading is a prompt of about 512 tokens, writing an answer of 128.'}`]].filter(Boolean),
      ask: scored.length ? 'Which local model does best for you?' : 'What speeds do you get?',
      short: order.map(m => `${label(m)}: ${show(by(m))}${scored.length ? '' : ' tokens/s'}`), machine: run.machine || null };
  }

  // Runs kept by the performance records, or groups of them with the same settings ("typical": the middle value of several).
  function ofRuns(runs, { typical = false } = {}) {
    const ok = runs.filter(r => r.tps != null).sort((a, b) => b.tps - a.tps); if (!ok.length) return null;
    const models = uniq(ok.map(r => r.modelName)), engines = uniq(ok.map(r => r.engineName)), one = models.length === 1, sets = ok.map(r => settingsOf(r.values || r.settings));
    // told apart by the engine where that is enough, else by the settings as well. A run whose settings are not on the
    // list above is only numbered: "engine defaults" might not be true of it.
    const plainOf = (r, i) => { const same = ok.filter(x => x.engineName === r.engineName && x.modelName === r.modelName).length > 1; return `${one ? '' : `${r.modelName} on `}${r.engineName}${same && sets[i] ? `, ${sets[i]}` : ''}`; };
    const names = ok.map(plainOf), label = (r, i) => { const nth = names.slice(0, i + 1).filter(n => n === names[i]).length; return nth > 1 ? `${names[i]} (${nth})` : names[i]; };
    const cards = uniq(ok.map(r => r.gpu)), first = ok.find(r => r.gpu);
    return { models, bars: { unit: 'tokens per second', rows: ok.map((r, i) => ({ label: label(r, i), main: one ? r.engineName : r.modelName, sub: one ? (ok.length > engines.length ? sets[i] || null : null) : `${r.engineName}${sets[i] && ok.length > models.length ? `, ${sets[i]}` : ''}`, id: engines.length > 1 ? r.engine : r.modelName, value: r.tps, text: tps(r.tps) })) },
      title: `${one ? `${models[0]}: ` : ''}${ok.slice(0, 3).map(r => `${one ? '' : `${r.modelName} on `}${r.engineName} ${tps(r.tps)}`).join(', ')} tokens/s`,
      lead: ok.length > 1 ? `${one ? `How ${models[0]} runs` : 'How these models run'} on my own computer with ${engines.length > 1 ? `${engines.length} engines` : one ? `${engines[0]} and different settings` : engines[0]}.` : `How ${models[0]} runs with ${engines[0]} on my own computer.`,
      tables: [{ head: [...(one ? [] : ['Model']), 'Engine', 'Main settings', 'Tokens/s', 'First token', 'Reads, tokens/s', 'Load', 'GPU memory'],
        rows: ok.map((r, i) => [...(one ? [] : [r.modelName]), `${r.engineName}${ver(r.engineVersion)}`, sets[i] || '–', tps(r.tps), ms(r.firstMs), tps(r.promptTps), ms(r.loadMs), gb(r.vramMb)]) }],
      notes: [['How it was measured', `RoundHouse timed the answers of everyday use, not one fixed prompt${typical ? '; each figure is the middle value of the runs with those settings' : ''}. Other prompts and lengths give other speeds.`]],
      ask: 'What do you get, and with which settings?', short: ok.map((r, i) => `${label(r, i)}: ${tps(r.tps)} tokens/s`),
      machine: cards.length === 1 ? { gpus: [{ name: first.gpu, totalMb: first.vramTotalMb }] } : null };
  }

  // ---- the posts ----
  const cellText = s => String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ');
  const plain = s => String(s).replace(/\s+/g, ' ').trim();
  // a column nobody has a figure for is left out; figures stand at the right, words at the left
  const tidy = t => { const keep = t.head.map((_, i) => i === 0 || t.rows.some(r => r[i] !== '–')), only = r => r.filter((_, i) => keep[i]); return { ...t, head: only(t.head), rows: t.rows.map(only) }; };
  const tableText = given => { const t = tidy(given); return [t.head, t.head.map((_, i) => (i && t.rows.every(r => /^(–|[\d.,]+( ?(ms|s|GB|%))?)$/.test(r[i])) ? '--:' : ':--')), ...t.rows].map((r, k) => `| ${r.map(k === 1 ? String : cellText).join(' | ')} |`).join('\n'); };
  const machineLine = r => { const m = machineOf(r.machine); return m ? `**Hardware:** ${m.text}` : null; };
  const titleMachine = r => { const m = machineOf(r.machine); return m && m.short ? ` (${m.short})` : ''; };
  const TITLE_MOST = 300;                                 // Reddit's own limit
  const titleOf = (r, machine) => { const end = machine ? titleMachine(r) : '', t = plain(r.title), most = TITLE_MOST - end.length; return (t.length > most ? `${t.slice(0, most - 1)}…` : t) + end; };
  function longPost(r, machine) {
    return [r.lead, ...r.tables.flatMap(t => [t.title ? `**${t.title}**` : null, tableText(t)]), machine ? machineLine(r) : null, ...r.notes.map(([k, v]) => `**${k}:** ${plain(v)}`), r.ask, `Measured with RoundHouse: ${HOME}`].filter(Boolean).join('\n\n');
  }
  // As many lines as fit in most characters. Bluesky takes 300 and X 280, where a link counts as 23.
  function shortPost(r, machine, most = 270) {
    const m = machine && machineOf(r.machine), head = `${r.models.length === 1 ? r.models[0] : `${r.models.length} local models`}${m && m.short ? ` on ${m.short}` : ''}`, end = `\n\nMeasured with RoundHouse\n${HOME}`;
    const lines = []; let left = most - head.length - end.length - 2;
    for (const l of r.short) { if (l.length + 1 > left - (r.short.length > lines.length + 1 ? 10 : 0)) break; lines.push(l); left -= l.length + 1; }
    const more = r.short.length - lines.length;
    return `${head.slice(0, 120)}\n\n${lines.join('\n')}${more ? `${lines.length ? '\n' : ''}and ${more} more` : ''}${end}`;
  }
  // The computer is put in or taken out of a text the person may have changed already: only its own words move.
  function withMachine(r, on, { title, text }) {
    const line = machineLine(r), end = titleMachine(r); if (!line) return { title, text };
    const t = text.split(`${line}\n\n`).join('').split(line).join(''), n = end ? title.split(end).join('') : title; if (!on) return { title: n, text: t };
    const at = t.search(/\n\n\*\*(Prompt|Longest answer allowed|Main settings|Did not finish|About the questions|How it was measured):\*\*/);
    return { title: n + end, text: at < 0 ? `${t}\n\n${line}` : `${t.slice(0, at)}\n\n${line}${t.slice(at)}` };
  }

  // ---- where a post can go ----
  // Each opens the site's own page for writing a post. RoundHouse sends nothing and has no account there.
  const SUB = /^[A-Za-z0-9][A-Za-z0-9_]{1,20}$/, LINK_MOST = 7000;
  const subOf = v => { const s = String(v || '').trim().replace(/^(https?:\/\/)?(\w+\.)?reddit\.com/i, '').replace(/^\/?r\//i, '').replace(/\/.*$/, ''); return SUB.test(s) ? s : null; };
  function redditLink(sub, title, text) {
    const s = subOf(sub), base = `https://www.reddit.com/${s ? `r/${s}/` : ''}submit?type=TEXT&title=${encodeURIComponent(title)}`, whole = `${base}&text=${encodeURIComponent(text)}`;
    return whole.length <= LINK_MOST ? whole : base;      // a longer address may be refused: the text is on the clipboard
  }
  const SITES = [
    { id: 'x', name: 'X', most: 280, link: t => `https://x.com/intent/tweet?text=${encodeURIComponent(t)}` },
    { id: 'bluesky', name: 'Bluesky', most: 300, link: t => `https://bsky.app/intent/compose?text=${encodeURIComponent(t)}` },
    { id: 'threads', name: 'Threads', most: 500, link: t => `https://www.threads.com/intent/post?text=${encodeURIComponent(t)}` },
    { id: 'linkedin', name: 'LinkedIn', most: 3000, paste: true, link: () => 'https://www.linkedin.com/feed/' },
  ];
  const lengthOn = (site, t) => [...(site.id === 'x' ? t.replace(/https?:\/\/\S+/g, 'x'.repeat(23)) : t)].length;

  const api = { HOME, SITES, SUBS: ['LocalLLaMA', 'LocalLLM', 'ollama', 'selfhosted'], settingsOf, machineOf, ofCompare, ofTests, ofRuns, titleOf, longPost, shortPost, withMachine, redditLink, subOf, lengthOn };
  if (typeof module === 'object' && module.exports) module.exports = api; else window.SBShareCore = api;
})();
