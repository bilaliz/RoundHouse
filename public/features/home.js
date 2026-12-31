// Home: the first page. Pick a model on this computer and press Run. RoundHouse picks the engine (the fastest here,
// the one used last, or the reference one) and its saved settings, the same as Start on the Models page.
// What is running shows on top, with Chat and Stop.
I.home = 'M3 10.5 12 3l9 7.5|M5.5 9v11h13V9|M10 20v-5.5h4V20';
NAV.unshift(['home', 'Home']);

(() => {
  const HM = { q: '', all: false };
  const SHOW = 8;
  const KIND = { chat: 'Chat', embedding: 'Embeddings', speech: 'Speech to text' };
  const runnable = m => !/^(projector|media)$/.test(m.category);
  const lastAt = m => { const s = window.SBPerf && window.SBPerf.sum(m.id); return (s && s.lastAt) || 0; };
  const fitRank = f => (!f ? 1 : { fits: 0, cpu: 1, part: 2, no: 3 }[f.state] ?? 1);
  const chatKind = i => { const m = S.lib.models.find(x => x.id === i.model); return !m || m.category === 'chat'; };

  function run(m, btn) {
    const pick = pickEngine(m), fit = fitOf(m);
    const auto = !!pick && !pick.hold && (!fit || fit.state === 'fits' || fit.state === 'cpu');   // held back: the sheet says why
    if (btn) { btn.disabled = true; setTimeout(() => { btn.disabled = false; }, 1500); }
    openRun(m, pick && pick.engine.id, { auto, from: 'home', share: !!window.SBShareRun && window.SBShareRun.take(), after: (r, e) => { toast(`Starting ${m.name}${e ? ` with ${e.name}` : ''}`); if (S.view === 'home') renderMain(); } });
  }

  // The yard: a roundhouse from above. Every engine that is ready to use stands in its own stall; the turntable lines up
  // with the ones that are running. The names and actions beside it say the same in words, so the drawing is left out
  // for a screen reader.
  const NS = 'http://www.w3.org/2000/svg';
  const g = (tag, a, ...kids) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a || {})) if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v); el.append(...kids.filter(k => k != null)); return el; };
  function yard(list) {
    const lit = new Map(list.map(i => [i.engine, i.status]));
    const all = S.engines.filter(e => e.found || lit.has(e.id)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 48);
    if (!all.length) return null;
    const CX = 170, CY = 164, HUB = 48, IN = 96, OUT = 156, step = Math.PI / all.length, pad = Math.min(.012, step * .1);
    const at = (r, a) => `${(CX - r * Math.cos(a)).toFixed(1)} ${(CY - r * Math.sin(a)).toFixed(1)}`;
    return g('svg', { class: 'yard-map', viewBox: '0 0 340 164', 'aria-hidden': 'true' },
      ...all.map((e, k) => g('path', { class: `track ${lit.get(e.id) || ''}`, d: `M${at(HUB + 4, (k + .5) * step)}L${at(IN - 4, (k + .5) * step)}` })),
      ...all.map((e, k) => { const a0 = k * step + pad, a1 = (k + 1) * step - pad;
        return g('path', { class: `stall ${lit.get(e.id) || ''}`, onclick: () => go('engines'), d: `M${at(IN, a0)}L${at(OUT, a0)}A${OUT} ${OUT} 0 0 1 ${at(OUT, a1)}L${at(IN, a1)}A${IN} ${IN} 0 0 0 ${at(IN, a0)}Z` }, g('title', {}, e.name)); }),
      g('path', { class: 'table', d: `M${CX - HUB} ${CY}A${HUB} ${HUB} 0 0 1 ${CX + HUB} ${CY}Z` }),
      g('text', { class: 'yard-n', x: CX, y: CY - 20, 'text-anchor': 'middle' }, String(all.length)), g('text', { class: 'yard-say', x: CX, y: CY - 6, 'text-anchor': 'middle' }, all.length === 1 ? 'engine' : 'engines'));
  }

  function runningBox() {
    const list = live();
    return h('section', { class: 'yard', 'aria-label': 'Running now' },
      h('div', { class: 'yard-list' }, h('h2', {}, list.length ? 'Running now' : 'Nothing is running'),
        list.length ? list.map(i => {
          const ready = i.status === 'ready', since = i.readyAt || i.startedAt;
          const stop = h('button', { class: 'btn', onclick: attempt(async ev => { ev.currentTarget.disabled = true; await api(`instances/${i.id}/stop`, 'POST'); await poll(); toast(`${i.modelName} stopped`); renderMain(); }) }, 'Stop');
          return h('div', { class: 'yard-row' },
            h('div', { class: 'yard-name' }, h('div', { class: 'title', title: i.modelName }, i.modelName),
              h('div', { class: 'sub' }, ready ? [`On ${i.engineName}, up `, h('span', { 'data-up': since }, clock(Date.now() - since))] : `Starting on ${i.engineName}${S.tails[i.id] ? `: ${S.tails[i.id]}` : '…'}`)),
            ready && chatKind(i) && window.SBMetrics ? window.SBMetrics.speed(i) : null,
            ready && chatKind(i) ? h('button', { class: 'btn primary', onclick: () => { S.chat.inst = i.id; go('chat'); } }, 'Chat') : null,
            stop);
        }) : h('p', {}, 'Press Run beside a model. Its engine lights up here once it is ready.')),
      yard(list));
  }

  // One line of the table: the model, what will run it, how it fits, how fast it was, and what to press.
  function row(m) {
    const pick = pickEngine(m), fit = fitOf(m), seen = window.SBPerf && window.SBPerf.sum(m.id);
    const on = live().find(i => i.model === m.id); const now = on && engineById(on.engine), eng = now || (pick && pick.engine);   // while it runs: the engine it is on, not the one Run would pick
    const btn = on ? h('button', { class: 'btn', disabled: on.status !== 'ready' || !chatKind(on), onclick: () => { S.chat.inst = on.id; go('chat'); } }, on.status === 'ready' ? (chatKind(on) ? 'Chat' : 'Running') : 'Starting…')
      : h('button', { class: 'btn home-run', title: pick ? `${pick.engine.name}. ${pick.why}.` : '', onclick: ev => run(m, ev.currentTarget) }, 'Run');
    return h('div', { class: `home-row${on ? ' on' : ''}`, role: 'row' },
      h('div', { class: 'c-model', role: 'cell' }, h('span', { class: 't' }, nameEl(m.name)), KIND[m.category] && m.category !== 'chat' ? h('small', {}, KIND[m.category]) : null),
      h('div', { class: 'c-engine', role: 'cell', title: now ? 'Running on it now' : pick ? pick.why : '' }, eng ? explained(h('span', {}, eng.name), `engine:${eng.id}`) : null),
      h('div', { class: 'c-fit', role: 'cell' }, fitTag(fit)),
      h('div', { class: 'c-num', role: 'cell' }, gb(m.size)),
      h('div', { class: 'c-num c-speed', role: 'cell', title: seen && seen.tps != null ? `Last measured on ${seen.engineName || 'an engine'}` : 'Not measured yet' }, seen && seen.tps != null ? [h('b', {}, seen.tps >= 100 ? Math.round(seen.tps) : seen.tps.toFixed(1)), ' tok/s'] : '–'),
      h('div', { class: 'c-acts', role: 'cell' }, settingsStartBtn(m, pick && pick.engine.id, { from: 'home' }), btn));
  }
  const cols = () => h('div', { class: 'home-row home-cols', role: 'row' }, [['c-model', 'Model'], ['c-engine', 'Runs on'], ['c-fit', 'Graphics card'], ['c-num', 'Size'], ['c-num c-speed', 'Last speed']].map(([c, w]) => h('div', { class: c, role: 'columnheader' }, w)), h('div', { class: 'c-acts', role: 'columnheader', 'aria-label': 'Actions' }));

  VIEWS.home = () => {
    const models = S.lib.models.filter(runnable);
    const ready = models.filter(m => pickEngine(m));
    const stuck = models.length - ready.length;
    const listEl = h('div', {});
    const paint = () => {
      const q = HM.q.trim().toLowerCase();
      const hits = ready.filter(m => !q || `${m.name} ${m.repo || ''} ${m.quant || ''} ${m.meta.arch || ''}`.toLowerCase().includes(q))
        .sort((a, b) => (a.category === 'chat' ? 0 : 1) - (b.category === 'chat' ? 0 : 1) || lastAt(b) - lastAt(a) || fitRank(fitOf(a)) - fitRank(fitOf(b)) || a.name.localeCompare(b.name));
      const shown = q || HM.all ? hits : hits.slice(0, SHOW);
      put(listEl,
        hits.length ? h('div', { class: 'card home-list', role: 'table', 'aria-label': 'Your models' }, cols(), shown.map(row))
          : h('div', { class: 'card empty' }, h('h3', {}, q ? 'Nothing matches' : 'No model can run yet'),
            h('p', {}, q ? 'Try another name, or find new models on the Models page.' : ready.length === 0 && models.length ? 'Your models need an engine that is not installed yet.' : 'Add the folder where your models are, or download one.'),
            h('div', { class: 'empty-acts' }, q ? h('button', { class: 'btn', onclick: () => { S.modelsTab = 'discover'; localStorage.setItem('sb.modelsTab', 'discover'); go('models'); } }, 'Find models')
              : [h('button', { class: 'btn primary', onclick: () => { S.modelsTab = 'discover'; localStorage.setItem('sb.modelsTab', 'discover'); go('models'); } }, 'Find models'),
                models.length ? h('button', { class: 'btn', onclick: () => go('engines') }, 'Engines') : h('button', { class: 'btn', onclick: () => go('settings') }, 'Add a model folder')])),
        !q && !HM.all && hits.length > SHOW ? h('button', { class: 'linkish home-more', onclick: () => { HM.all = true; paint(); } }, `Show all ${hits.length}`) : null,
        stuck > 0 && !q ? h('p', { class: 'home-foot' }, `${stuck} other model${stuck > 1 ? 's' : ''} need${stuck > 1 ? '' : 's'} an engine that is not installed. `, h('button', { class: 'linkish', onclick: () => go('models') }, 'See them in Models')) : null);
    };
    const search = h('label', { class: 'search home-search' }, icon(I.search),
      h('input', { class: 'field', type: 'search', placeholder: `Search your ${ready.length} model${ready.length === 1 ? '' : 's'}`, value: HM.q, 'aria-label': 'Search your models',
        oninput: e => { HM.q = e.target.value; paint(); },
        onkeydown: e => { if (e.key === 'Enter') { const b = listEl.querySelector('.home-run'); if (b) b.click(); } } }));
    paint();
    return h('div', { class: 'page home' },
      h('div', { class: 'home-hero' }, h('h1', {}, 'Run a model'),
        h('p', { class: 'lede' }, 'RoundHouse picks the engine and the settings that suit this computer.')),
      runningBox(),
      h('div', { class: 'home-head' }, h('h2', { class: 'section-title' }, HM.q ? 'Matches' : 'Your models'), search),
      ready.length && window.SBShareRun ? window.SBShareRun.next() : null,
      listEl);
  };

  // keep Running now current while Home is open; a model that becomes ready gets its Chat button
  setInterval(() => { for (const el of document.querySelectorAll('.yard [data-up]')) el.textContent = clock(Date.now() - +el.dataset.up); }, 1000);
  let sig = '';
  HOOKS.poll.push(st => {
    if (S.view !== 'home' || sheetClose) return;
    const now = JSON.stringify(st.instances.map(i => [i.id, i.status, S.tails[i.id]]));
    if (now === sig) return; sig = now;
    if (!document.querySelector('.home-search input:focus')) renderMain();
  });
})();
