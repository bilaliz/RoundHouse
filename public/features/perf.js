// A page behind each model: how it is running now (live tiles and charts), how it ran before on each engine and set of
// settings, every past run with its full record, and a comparison of any runs side by side (other engines, other
// settings, other models). Small figures from the latest measured run also show on each model card. The measuring is
// lib/features/perf.js.
(() => {
  const P = {
    sum: {}, sumKey: '', sig: null,
    model: sessionStorage.getItem('sb.perfModel') || null, data: null, group: null, timer: null,
    sel: (() => { try { return JSON.parse(sessionStorage.getItem('sb.perfSel') || '[]'); } catch { return []; } })(),
    all: null,
  };
  const saveSel = () => sessionStorage.setItem('sb.perfSel', JSON.stringify(P.sel));
  window.SBPerf = { sum: id => P.sum[id] || null, open: id => { P.model = id; sessionStorage.setItem('sb.perfModel', id); P.data = null; P.group = null; go('model'); } };
  I.gauge = 'M12 14 16 9|M3.5 17a9 9 0 1 1 17 0';

  // ---------- numbers ----------
  const fTps = v => (v == null ? '—' : `${v >= 100 ? Math.round(v) : (+v).toFixed(1)} tok/s`);
  const fMs = ms => (ms == null ? '—' : ms < 1000 ? `${Math.round(ms)} ms` : ms < 60000 ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s` : clock(ms));
  const fMb = v => (v == null ? '—' : mb(Math.round(v)));
  const fPct = v => (v == null ? '—' : `${Math.round(v)}%`);
  const fW = v => (v == null ? '—' : `${Math.round(v)} W`);
  const fC = v => (v == null ? '—' : `${Math.round(v)}°C`);
  const fN = v => (v == null ? '—' : Number(v).toLocaleString());
  const when = t => { const d = new Date(t), now = new Date();
    const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === now.toDateString() ? `Today ${time}` : `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`; };
  const lasted = r => clock((r.endedAt || Date.now()) - r.startedAt);
  // the settings that matter to a person: the command line without the program, the model and the port
  const settingsText = r => {
    const a = r.settings || [], out = [];
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (/\{(model|port)\}/.test(x) || /^(127\.0\.0\.1|0\.0\.0\.0|localhost)$/.test(x)) continue;
      if (/^--?(alias|served-model-name|model-alias|name)$/.test(x) && a[i + 1] != null) { i++; continue; }   // the name it answers to, different for every model
      if (/^-/.test(x) && a[i + 1] != null && (/\{(model|port)\}/.test(a[i + 1]) || /^(127\.0\.0\.1|0\.0\.0\.0|localhost)$/.test(a[i + 1]))) { i++; continue; }   // -m {model}, --port {port}, --host 127.0.0.1
      out.push(x);
    }
    return out.join(' ');
  };
  const short = (t, n = 60) => (!t ? 'Engine defaults' : t.length > n ? `${t.slice(0, n - 1)}…` : t);
  const memOf = r => (r.viaVm ? r.sysRamMb : r.ramMb);   // inside WSL or Docker only the system's figure is whole

  // ---------- charts (one measure each: one axis, one colour) ----------
  const NS = 'http://www.w3.org/2000/svg';
  const sv = (tag, attrs, ...kids) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v); for (const k of kids.flat(Infinity)) if (k != null) el.append(k.nodeType ? k : document.createTextNode(k)); return el; };
  const W = 560, H = 170, L = 70, R = 12, T = 12, B = 28;   // drawn smaller than this on most screens: text and marks are sized to stay readable
  const niceMax = v => { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)); const n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; };
  // points: [{ t, v, tip }]; dots: a point per answer rather than a line through samples
  function chart({ title, points, fmt, t0, t1, dots, maxV, empty }) {
    const pts = points.filter(p => p.v != null && Number.isFinite(p.v));
    const box = h('div', { class: 'pf-chart' }, h('div', { class: 'pf-chart-head' }, h('b', {}, title), h('span', {}, pts.length ? fmt(pts[pts.length - 1].v) : '')));
    if (!pts.length) { box.append(h('div', { class: 'pf-chart-empty' }, empty || 'Nothing measured yet')); return box; }
    const a = t0 ?? pts[0].t, b = Math.max(t1 ?? pts[pts.length - 1].t, a + 1000);
    const top = maxV || niceMax(Math.max(...pts.map(p => p.v)) * 1.05);
    const x = t => L + (t - a) / (b - a) * (W - L - R), y = v => T + (1 - Math.min(v, top) / top) * (H - T - B);
    const grid = [0, 0.5, 1].map(f => [sv('line', { x1: L, x2: W - R, y1: y(top * f), y2: y(top * f), class: 'pf-grid' }), sv('text', { x: L - 8, y: y(top * f) + 5, 'text-anchor': 'end', class: 'pf-axis' }, fmt(top * f))]);
    const xl = [sv('text', { x: L, y: H - 6, class: 'pf-axis' }, '0:00'), sv('text', { x: W - R, y: H - 6, 'text-anchor': 'end', class: 'pf-axis' }, clock(b - a))];
    const marks = dots ? pts.map(p => sv('circle', { cx: x(p.t), cy: y(p.v), r: 6, class: 'pf-dot' }))
      : [sv('polyline', { points: pts.map(p => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' '), class: 'pf-line' })];
    const hair = sv('line', { y1: T, y2: H - B, class: 'pf-hair', visibility: 'hidden' });
    const ring = sv('circle', { r: 7, class: 'pf-ring', visibility: 'hidden' });
    const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pf-svg', role: 'img', 'aria-label': `${title}: ${pts.length} readings, latest ${fmt(pts[pts.length - 1].v)}, highest ${fmt(Math.max(...pts.map(p => p.v)))}` }, grid, xl, marks, hair, ring);
    const tip = h('div', { class: 'pf-tip', hidden: true });
    const at = e => { const r = svg.getBoundingClientRect(); const px = (e.clientX - r.left) / r.width * W; let best = pts[0]; for (const p of pts) if (Math.abs(x(p.t) - px) < Math.abs(x(best.t) - px)) best = p; return { best, r }; };
    svg.addEventListener('pointermove', e => {
      const { best, r } = at(e); const cx = x(best.t), cy = y(best.v);
      hair.setAttribute('x1', cx); hair.setAttribute('x2', cx); hair.setAttribute('visibility', 'visible');
      ring.setAttribute('cx', cx); ring.setAttribute('cy', cy); ring.setAttribute('visibility', 'visible');
      tip.hidden = false; tip.replaceChildren(h('b', {}, fmt(best.v)), h('span', {}, `at ${clock(best.t - a)}`), ...(best.tip || []).map(s => h('span', {}, s)));
      const left = cx / W * r.width; tip.style.left = `${Math.min(Math.max(left, 60), r.width - 60)}px`; tip.style.top = `${cy / H * r.height}px`;
    });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; hair.setAttribute('visibility', 'hidden'); ring.setAttribute('visibility', 'hidden'); });
    box.append(h('div', { class: 'pf-plot' }, svg, tip));
    return box;
  }
  const tile = (label, value, sub, why) => h('div', { class: 'pf-tile', title: why || '' }, h('span', { class: 'pf-tile-l' }, label), h('b', {}, value), sub ? h('small', {}, sub) : null);

  // the figures of one run as tiles, and its charts
  function tiles(r) {
    const last = (r.requests || []).filter(q => q.status >= 200 && q.status < 300).slice(-1)[0];
    const s = (r.samples || []).slice(-1)[0] || {};
    const live = !r.endedAt;
    return h('div', { class: 'pf-tiles' },
      tile('Speed', fTps(live && last ? last.tps : r.tps), live && last ? `typical ${fTps(r.tps)}` : r.bestTps ? `best ${fTps(r.bestTps)}` : 'no answers yet', 'Tokens per second while the answer arrived'),
      tile('First word', fMs(r.firstMs), r.promptTps ? `reads ${fTps(r.promptTps)}` : null, 'From the request to the first piece of a streamed answer; below it, how fast the prompt was read'),
      tile('Graphics memory', fMb(live ? (s.vram != null && r.vramBaseMb != null ? Math.max(0, s.vram - r.vramBaseMb) : null) : r.vramMb), r.peakVramMb != null ? `peak ${fMb(r.peakVramMb)}${r.shared ? ', shared' : ''}` : r.vramBaseMb == null ? 'not known for this run' : null,
        r.shared ? 'Another model ran at the same time, so this includes its share' : 'What the card had in use, less what it had in use before this model started'),
      tile(r.viaVm ? 'Memory (whole computer)' : 'Memory', fMb(live ? (r.viaVm ? s.sysRam : s.ram) : memOf(r)), r.viaVm ? 'runs inside WSL or Docker' : r.peakRamMb ? `peak ${fMb(r.peakRamMb)}` : null,
        r.viaVm ? 'The engine runs inside WSL or Docker, whose memory is not counted per program, so this is the whole computer' : 'The engine and every program it started'),
      tile('Graphics card busy', fPct(live ? s.util : r.gpuUtil), live ? `${fC(s.temp)} · ${fW(s.watts)}` : `peak ${fC(r.peakTemp)} · ${fW(r.watts)} typical`),
      tile('Load time', fMs(r.loadMs), r.readyAt ? null : 'still loading', 'From Start until the engine said it was ready'),
      tile('Answers', fN(r.requestCount || 0), r.failedCount ? `${r.failedCount} failed` : `${fN(r.tokensOut || 0)} tokens out`),
      tile(live ? 'Running for' : 'Ran for', lasted(r), r.ended === 'unknown' ? 'RoundHouse was closed meanwhile' : null));
  }
  function charts(r) {
    const s = r.samples || [], t0 = r.startedAt, t1 = r.endedAt || Date.now();
    const ok = (r.requests || []).filter(q => q.status >= 200 && q.status < 300);
    const base = r.vramBaseMb;
    return h('div', { class: 'pf-charts' },
      chart({ title: 'Speed of each answer', dots: true, t0, t1, fmt: fTps, empty: 'No answers yet. Send it a message in Chat or from an app.',
        points: ok.map(q => ({ t: q.t, v: q.tps, tip: [q.firstMs != null ? `first word ${fMs(q.firstMs)}` : null, q.completion != null ? `${q.completion} tokens out, ${q.prompt ?? '?'} in` : null].filter(Boolean) })) }),
      chart({ title: 'First word', dots: true, t0, t1, fmt: fMs, empty: 'Measured on streamed answers only', points: ok.map(q => ({ t: q.t, v: q.firstMs, tip: q.promptTps ? [`read the prompt at ${fTps(q.promptTps)}`] : [] })) }),
      chart({ title: base == null ? 'Graphics memory (whole card)' : 'Graphics memory', t0, t1, fmt: fMb, maxV: base == null && r.vramTotalMb ? r.vramTotalMb : null,
        points: s.map(x => ({ t: x.t, v: x.vram == null ? null : base == null ? x.vram : Math.max(0, x.vram - base) })) }),
      chart({ title: 'Graphics card busy', t0, t1, fmt: fPct, maxV: 100, points: s.map(x => ({ t: x.t, v: x.util })) }),
      chart({ title: r.viaVm ? 'Memory (whole computer)' : 'Memory', t0, t1, fmt: fMb, points: s.map(x => ({ t: x.t, v: r.viaVm ? x.sysRam : x.ram })) }),
      chart({ title: 'Processor (whole computer)', t0, t1, fmt: fPct, maxV: 100, points: s.map(x => ({ t: x.t, v: x.cpu })) }),
      chart({ title: 'Graphics card temperature', t0, t1, fmt: fC, points: s.map(x => ({ t: x.t, v: x.temp })) }),
      chart({ title: 'Graphics card power', t0, t1, fmt: fW, points: s.map(x => ({ t: x.t, v: x.watts })) }));
  }

  // ---------- one run in full (from a history row) ----------
  async function openRunSheet(id) {
    let r; try { r = await api(`perf/run/${encodeURIComponent(id)}`); } catch (e) { return toast(e.message, true); }
    const reqs = (r.requests || []).slice().reverse();
    sheet({ title: `${r.modelName} on ${r.engineName}`, sub: `${when(r.startedAt)} · ran for ${lasted(r)}`, wide: true,
      body: h('div', { class: 'pf-sheet' }, tiles(r), charts(r),
        h('div', { class: 'section-title' }, 'Settings'),
        h('div', { class: 'cmd mono pf-cmd' }, [r.program, ...(r.settings || [])].filter(Boolean).join(' ')),
        h('div', { class: 'section-title' }, `Answers (${reqs.length})`),
        reqs.length ? h('div', { class: 'card pf-table-wrap' }, h('table', { class: 'pf-table' },
          h('thead', {}, h('tr', {}, ['Time', 'Tokens out', 'Tokens in', 'Speed', 'First word', 'Prompt speed', 'Total', 'Status'].map((t, k) => h('th', { class: k ? 'num' : '' }, t)))),
          h('tbody', {}, reqs.map(q => h('tr', {}, h('td', {}, new Date(q.t).toLocaleTimeString()), h('td', { class: 'num' }, fN(q.completion)), h('td', { class: 'num' }, fN(q.prompt)), h('td', { class: 'num' }, fTps(q.tps)),
            h('td', { class: 'num' }, fMs(q.firstMs)), h('td', { class: 'num' }, fTps(q.promptTps)), h('td', { class: 'num' }, fMs(q.totalMs)), h('td', { class: 'num' }, q.status >= 200 && q.status < 300 ? 'OK' : String(q.status || 'No answer')))))))
          : h('p', { class: 'pf-note' }, 'This run answered nothing.')),
      foot: [h('div', { class: 'grow' }), h('button', { class: 'btn', onclick: () => { addSel(r.id); closeSheet(); go('perf-compare'); } }, 'Compare with others')] });
  }
  const addSel = id => { if (!P.sel.includes(id)) P.sel = [...P.sel, id].slice(-8); saveSel(); };

  // ---------- the model's page ----------
  async function loadModel() {
    if (!P.model) return;
    try { P.data = await api(`perf/model/${encodeURIComponent(P.model)}`); } catch (e) { P.data = { runs: [], live: [], error: e.message }; }
    if (S.view === 'model') paintModel();
  }
  let bodyEl = null;
  // runs with the same engine and settings, put together
  function groups(runs) {
    const map = new Map();
    for (const r of runs) { const k = `${r.engine}\n${settingsText(r)}`; const g = map.get(k) || { key: k, engine: r.engine, engineName: r.engineName, settings: settingsText(r), runs: [] }; g.runs.push(r); map.set(k, g); }
    const med = (a, f) => { const v = a.map(f).filter(x => x != null).sort((x, y) => x - y); return v.length ? v[v.length >> 1] : null; };
    return [...map.values()].map(g => ({ ...g, tps: med(g.runs, r => r.tps), firstMs: med(g.runs, r => r.firstMs), promptTps: med(g.runs, r => r.promptTps), vramMb: med(g.runs, r => r.vramMb),
      loadMs: med(g.runs, r => r.loadMs), answers: g.runs.reduce((a, r) => a + (r.requestCount || 0), 0) })).sort((a, b) => (b.tps || 0) - (a.tps || 0));
  }
  function paintModel() {
    if (!bodyEl || !bodyEl.isConnected) return;
    const d = P.data;
    if (!d) { put(bodyEl, h('div', { class: 'card empty' }, 'Reading its history…')); return; }
    const out = [];
    if (d.error) out.push(h('div', { class: 'notice warn' }, d.error));
    for (const r of d.live) {
      out.push(h('div', { class: 'section-title pf-live-title' }, h('span', { class: `dot ${r.readyAt ? 'ready' : 'starting'}` }), `Now on ${r.engineName}`, h('span', { class: 'pf-sub' }, short(settingsText(r), 80))),
        tiles(r), charts(r));
    }
    const done = d.runs.filter(r => r.endedAt || !d.live.some(l => l.id === r.id));
    const measured = d.runs.filter(r => r.requestCount > 0);
    // by engine and settings
    out.push(h('div', { class: 'section-title' }, 'By engine and settings'));
    const gs = groups(measured);
    if (!gs.length) out.push(h('div', { class: 'card empty' }, icon(I.gauge), h('h3', {}, 'Nothing measured yet'),
      h('p', {}, 'Start this model and send it a few messages. Each engine and set of settings you try is measured and kept here, so you can see which runs it best.')));
    else {
      const top = Math.max(...gs.map(g => g.tps || 0)) || 1;
      out.push(h('div', { class: 'card pf-table-wrap' }, h('table', { class: 'pf-table pf-groups' },
        h('thead', {}, h('tr', {}, ['Engine and settings', 'Runs', 'Speed', 'First word', 'Prompt speed', 'Graphics memory', 'Load time'].map((t, k) => h('th', { class: k ? 'num' : '' }, t)))),
        h('tbody', {}, gs.map((g, k) => h('tr', { class: `pf-click${P.group === g.key ? ' on' : ''}`, tabindex: 0, title: 'Show only these runs below',
          onclick: () => { P.group = P.group === g.key ? null : g.key; paintModel(); }, onkeydown: e => { if (e.key === 'Enter') { P.group = P.group === g.key ? null : g.key; paintModel(); } } },
          h('td', {}, h('span', { class: 'chip engine', style: { '--tint': (engineById(g.engine) || {}).tint } }, g.engineName), k === 0 && gs.length > 1 ? h('span', { class: 'pf-best' }, 'Fastest') : null,
            h('div', { class: 'pf-set mono', title: g.settings || 'Engine defaults' }, short(g.settings, 70))),
          h('td', { class: 'num' }, String(g.runs.length)),
          h('td', { class: 'num pf-barcell' }, h('span', {}, fTps(g.tps)), h('i', { class: 'pf-bar', style: { width: `${(g.tps || 0) / top * 100}%` } })),
          h('td', { class: 'num' }, fMs(g.firstMs)), h('td', { class: 'num' }, fTps(g.promptTps)), h('td', { class: 'num' }, fMb(g.vramMb)), h('td', { class: 'num' }, fMs(g.loadMs))))))));
      out.push(h('p', { class: 'pf-note' }, 'Typical figures (the middle value) over the runs that answered something. Choose a row to see only its runs.'));
    }
    // history
    const shown = done.filter(r => !P.group || `${r.engine}\n${settingsText(r)}` === P.group);
    const pick = shown.filter(r => P.sel.includes(r.id)).length;
    out.push(h('div', { class: 'pf-hist-head' }, h('div', { class: 'section-title' }, P.group ? 'Runs with these settings' : 'Every run'),
      P.group ? h('button', { class: 'btn quiet', onclick: () => { P.group = null; paintModel(); } }, 'Show all') : null,
      h('div', { class: 'grow' }),
      h('button', { class: 'btn', disabled: !P.sel.length, onclick: () => go('perf-compare') }, P.sel.length ? `Compare ${P.sel.length} selected` : 'Select runs to compare')));
    if (!shown.length) out.push(h('div', { class: 'card empty' }, h('p', {}, d.live.length ? 'Its first run is the one above. It is kept here when it stops.' : 'No runs yet.')));
    else out.push(h('div', { class: 'card pf-table-wrap' }, h('table', { class: 'pf-table' },
      h('thead', {}, h('tr', {}, ['', 'When', 'Engine and settings', 'Ran for', 'Answers', 'Speed', 'First word', 'Graphics memory', 'Load time'].map((t, k) => h('th', { class: k > 2 ? 'num' : '' }, t)))),
      h('tbody', {}, shown.map(r => h('tr', { class: 'pf-click', tabindex: 0, onclick: () => openRunSheet(r.id), onkeydown: e => { if (e.key === 'Enter') openRunSheet(r.id); } },
        h('td', { class: 'pf-check', onclick: e => e.stopPropagation() }, h('input', { type: 'checkbox', checked: P.sel.includes(r.id), 'aria-label': `Compare the run of ${when(r.startedAt)}`,
          onchange: e => { P.sel = e.target.checked ? [...P.sel, r.id].slice(-8) : P.sel.filter(x => x !== r.id); saveSel(); paintModel(); } })),
        h('td', {}, when(r.startedAt)),
        h('td', {}, h('span', { class: 'chip engine', style: { '--tint': (engineById(r.engine) || {}).tint } }, r.engineName), h('div', { class: 'pf-set mono', title: settingsText(r) || 'Engine defaults' }, short(settingsText(r), 56))),
        h('td', { class: 'num' }, lasted(r)), h('td', { class: 'num' }, fN(r.requestCount || 0)), h('td', { class: 'num' }, fTps(r.tps)), h('td', { class: 'num' }, fMs(r.firstMs)),
        h('td', { class: 'num' }, fMb(r.vramMb)), h('td', { class: 'num' }, fMs(r.loadMs))))))));
    if (pick === 0 && P.sel.length) out.push(h('p', { class: 'pf-note' }, `${P.sel.length} run${P.sel.length === 1 ? '' : 's'} of other models ${P.sel.length === 1 ? 'is' : 'are'} selected too.`));
    put(bodyEl, ...out);
  }

  VIEWS.model = () => {
    const m = S.lib.models.find(x => x.id === P.model);
    const name = m ? m.name : (P.data && P.data.runs[0] && P.data.runs[0].modelName) || 'Model';
    const runs = live().filter(i => i.model === P.model);
    const meta = m ? [m.quant, m.format && m.format.toUpperCase(), m.size ? gb(m.size) : null, m.meta && m.meta.params, m.meta && m.meta.ctx ? `${kctx(m.meta.ctx)} context` : null].filter(Boolean).join(' · ') : 'No longer in your model folders';
    const acts = [
      runs.length ? h('button', { class: 'btn', onclick: attempt(async () => { for (const i of runs) await api(`instances/${i.id}/stop`, 'POST'); toast('Stopping'); await poll(); }) }, icon(I.stop), 'Stop') : null,
      m ? h('button', { class: 'btn', title: 'Every start setting for this model on each engine, and how it answers', onclick: () => openAnswers(m) }, 'Settings') : null,
      m ? settingsStartBtn(m, (pickEngine(m) || { engine: {} }).engine.id, { text: true }) : null,
      m ? h('button', { class: 'btn primary', onclick: () => quickStart(m) }, runs.length ? 'Open' : 'Start') : null];
    bodyEl = h('div', {});
    paintModel(); loadModel();
    clearInterval(P.timer);
    P.timer = setInterval(() => { if (S.view !== 'model') { clearInterval(P.timer); P.timer = null; return; } if (live().some(i => i.model === P.model)) loadModel(); }, 3000);
    return h('div', { class: 'page' },
      h('button', { class: 'btn quiet pf-back', onclick: () => go('models') }, h('span', { 'aria-hidden': 'true' }, '‹ '), 'Models'),
      head(nameEl(name), meta, ...acts), bodyEl);
  };

  // ---------- comparing runs ----------
  const METRICS = [
    ['Speed', r => r.tps, fTps, 'high'], ['Best answer speed', r => r.bestTps, fTps, 'high'], ['First word', r => r.firstMs, fMs, 'low'], ['Prompt speed', r => r.promptTps, fTps, 'high'],
    ['Load time', r => r.loadMs, fMs, 'low'], ['Graphics memory', r => r.vramMb, fMb, 'low'], ['Graphics memory, peak', r => r.peakVramMb, fMb, 'low'],
    ['Memory', r => memOf(r), fMb, 'low'], ['Graphics card busy', r => r.gpuUtil, fPct, null], ['Graphics card power', r => r.watts, fW, 'low'], ['Hottest', r => r.peakTemp, fC, 'low'],
    ['Answers', r => r.requestCount, fN, null], ['Tokens out', r => r.tokensOut, fN, null], ['Ran for', r => (r.endedAt || Date.now()) - r.startedAt, clock, null],
  ];
  let cmpEl = null;
  async function loadAll() { try { P.all = (await api('perf/runs')).runs; } catch (e) { toast(e.message, true); P.all = []; } if (S.view === 'perf-compare') paintCompare(); }
  function paintCompare() {
    if (!cmpEl || !cmpEl.isConnected) return;
    if (!P.all) { put(cmpEl, h('div', { class: 'card empty' }, 'Reading the runs…')); return; }
    const runs = P.sel.map(id => P.all.find(r => r.id === id)).filter(Boolean);
    const picker = h('select', { class: 'field', 'aria-label': 'Add a run', onchange: e => { if (e.target.value) { addSel(e.target.value); paintCompare(); } } },
      h('option', { value: '' }, P.all.length ? 'Add a run…' : 'No runs recorded yet'),
      [...new Set(P.all.map(r => r.modelName))].map(name => h('optgroup', { label: name }, P.all.filter(r => r.modelName === name && !P.sel.includes(r.id)).map(r =>
        h('option', { value: r.id }, `${r.engineName} · ${when(r.startedAt)} · ${r.tps != null ? fTps(r.tps) : 'no answers'}${settingsText(r) ? ` · ${short(settingsText(r), 40)}` : ''}`)))));
    const out = [h('div', { class: 'pf-cmp-bar' }, picker, runs.length ? h('button', { class: 'btn quiet', onclick: () => { P.sel = []; saveSel(); paintCompare(); } }, 'Clear') : null)];
    if (runs.length < 2) {
      out.push(h('div', { class: 'card empty' }, icon(I.gauge), h('h3', {}, runs.length ? 'Add one more run' : 'Choose runs to compare'),
        h('p', {}, 'Pick runs from the list above: the same model on different engines, other settings, or different models altogether. Up to 8.')));
    }
    if (runs.length) {
      const col = r => h('th', { class: 'num pf-cmp-col' }, h('b', {}, r.modelName), h('span', { class: 'chip engine', style: { '--tint': (engineById(r.engine) || {}).tint } }, r.engineName),
        h('small', {}, when(r.startedAt)), h('small', { class: 'mono', title: settingsText(r) || 'Engine defaults' }, short(settingsText(r), 34)),
        h('button', { class: 'btn quiet pf-x', 'aria-label': 'Take this run out', onclick: () => { P.sel = P.sel.filter(x => x !== r.id); saveSel(); paintCompare(); } }, 'Remove'));
      const rows = METRICS.map(([label, get, fmt, better]) => {
        const vals = runs.map(get); const ok = vals.filter(v => v != null);
        const best = better && ok.length > 1 && new Set(ok).size > 1 ? (better === 'high' ? Math.max(...ok) : Math.min(...ok)) : null;   // no winner when all are the same
        return h('tr', {}, h('th', { scope: 'row' }, label, better ? h('small', {}, better === 'high' ? 'higher is better' : 'lower is better') : null),
          vals.map(v => h('td', { class: `num${best != null && v === best ? ' pf-win' : ''}` }, fmt(v), best != null && v === best ? h('span', { class: 'pf-best' }, 'Best') : null)));
      });
      out.push(h('div', { class: 'card pf-table-wrap' }, h('table', { class: 'pf-table pf-cmp' }, h('thead', {}, h('tr', {}, h('th', {}, ''), runs.map(col))), h('tbody', {}, rows))));
      // bars for the figures that decide most
      const bars = ([label, get, fmt, better]) => {
        const vals = runs.map(get); const top = Math.max(...vals.filter(v => v != null), 0) || 1;
        return h('div', { class: 'pf-chart' }, h('div', { class: 'pf-chart-head' }, h('b', {}, label), h('span', {}, better === 'high' ? 'longer is better' : 'shorter is better')),
          h('div', { class: 'pf-hbars' }, runs.map((r, k) => h('div', { class: 'pf-hbar' }, h('span', { class: 'pf-hbar-l', title: `${r.modelName} on ${r.engineName}` }, `${r.engineName} · ${r.modelName}`),
            h('div', { class: 'pf-hbar-track' }, vals[k] != null ? h('i', { style: { width: `${vals[k] / top * 100}%` } }) : null), h('span', { class: 'pf-hbar-v' }, fmt(vals[k]))))));
      };
      if (runs.length > 1) out.push(h('div', { class: 'pf-charts' }, [METRICS[0], METRICS[2], METRICS[3], METRICS[4], METRICS[5], METRICS[7]].map(bars)));
    }
    put(cmpEl, ...out);
  }
  VIEWS['perf-compare'] = () => {
    cmpEl = h('div', {}); paintCompare(); loadAll();
    return h('div', { class: 'page' },
      h('button', { class: 'btn quiet pf-back', onclick: () => (P.model ? go('model') : go('models')) }, h('span', { 'aria-hidden': 'true' }, '‹ '), P.model ? 'Back to the model' : 'Models'),
      head('Compare runs', 'Any runs side by side: one model on several engines, other settings, or different models. Figures are measured the same way for every engine.'), cmpEl);
  };

  // ---------- the small figures on each model card ----------
  HOOKS.modelRow.push(m => {
    const s = P.sum[m.id]; if (!s || (s.tps == null && s.vramMb == null)) return null;
    return h('span', { class: 'pf-mini', title: `Last measured on ${s.engineName || 'an engine'}${s.firstMs != null ? `, first word in ${fMs(s.firstMs)}` : ''}. Choose the model to see all its runs.` },
      icon(I.gauge), [s.tps != null ? fTps(s.tps) : null, s.vramMb != null ? fMb(s.vramMb) : null].filter(Boolean).join(' · '));
  });
  async function loadSummary() {
    try {
      const r = await api('perf/summary'); P.sum = r.models;
      const key = JSON.stringify(Object.entries(r.models).map(([k, v]) => [k, v.tps, v.vramMb == null ? null : Math.round(v.vramMb / 256)]));
      if (key !== P.sumKey) { P.sumKey = key; if (S.view === 'models') renderMain(); }
    } catch { /* shown elsewhere */ }
  }
  let lastSum = 0;
  HOOKS.poll.push(st => {
    const f = st.features && st.features.perf; if (!f) return;
    if (f.sig !== P.sig && Date.now() - lastSum > 5000) { P.sig = f.sig; lastSum = Date.now(); loadSummary(); }
  });
  HOOKS.boot.push(() => { loadSummary(); if (S.view === 'model' && !P.model) go('models'); });
})();
