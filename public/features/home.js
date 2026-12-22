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
    openRun(m, pick && pick.engine.id, { auto, from: 'home', after: (r, e) => { toast(`Starting ${m.name}${e ? ` with ${e.name}` : ''}`); if (S.view === 'home') renderMain(); } });
  }

  function runningBox() {
    const list = live();
    if (!list.length) return null;
    return [h('div', { class: 'section-title' }, 'Running now'),
      h('div', { class: 'card home-live' }, list.map(i => {
        const ready = i.status === 'ready';
        const stop = h('button', { class: 'btn quiet', onclick: attempt(async ev => { ev.currentTarget.disabled = true; await api(`instances/${i.id}/stop`, 'POST'); await poll(); toast(`${i.modelName} stopped`); renderMain(); }) }, 'Stop');
        return h('div', { class: 'home-live-row' },
          h('span', { class: `dot ${i.status}`, title: ready ? 'Running' : 'Starting' }),
          h('div', { class: 'grow', style: { minWidth: 0 } }, h('div', { class: 'title' }, i.modelName),
            h('div', { class: 'sub' }, ready ? `Ready on ${i.engineName}` : `Starting on ${i.engineName}${S.tails[i.id] ? `: ${S.tails[i.id]}` : '…'}`)),
          ready && chatKind(i) ? h('button', { class: 'btn primary', onclick: () => { S.chat.inst = i.id; go('chat'); } }, icon(I.chat), 'Chat') : null,
          stop);
      }))];
  }

  function row(m) {
    const pick = pickEngine(m), fit = fitOf(m);
    const on = live().find(i => i.model === m.id);
    const sub = [KIND[m.category] && m.category !== 'chat' ? KIND[m.category] : null, m.quant, gb(m.size)].filter(Boolean).join(' · ');
    const btn = on ? h('button', { class: 'btn', disabled: on.status !== 'ready' || !chatKind(on), onclick: () => { S.chat.inst = on.id; go('chat'); } }, on.status === 'ready' ? (chatKind(on) ? 'Chat' : 'Running') : 'Starting…')
      : h('button', { class: 'btn primary home-run', title: pick ? `${pick.engine.name}. ${pick.why}.` : '', onclick: ev => run(m, ev.currentTarget) }, 'Run');
    return h('div', { class: 'home-row' },
      h('div', { class: 'tile', style: { '--tint': tileOf(m).tint } }, tileOf(m).text),
      h('div', { style: { minWidth: 0 } },
        h('div', { class: 'title' }, h('span', { class: 't' }, nameEl(m.name))),
        h('div', { class: 'sub' }, pick ? explained(h('span', { class: 'home-eng', style: { '--tint': pick.engine.tint || 'var(--text-3)' }, title: pick.why }, pick.engine.name), `engine:${pick.engine.id}`) : null, sub)),
      fitTag(fit) || h('span', { class: 'fit-none' }), settingsStartBtn(m, pick && pick.engine.id, { from: 'home' }), btn);
  }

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
        hits.length ? h('div', { class: 'card home-list' }, shown.map(row))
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
        h('p', { class: 'lede' }, 'Choose a model and press Run. RoundHouse picks the engine and the settings that suit this computer.'), search),
      runningBox(),
      h('div', { class: 'section-title' }, HM.q ? 'Matches' : 'Your models'),
      listEl);
  };

  // keep Running now current while Home is open; a model that becomes ready gets its Chat button
  let sig = '';
  HOOKS.poll.push(st => {
    if (S.view !== 'home' || sheetClose) return;
    const now = JSON.stringify(st.instances.map(i => [i.id, i.status, S.tails[i.id]]));
    if (now === sig) return; sig = now;
    if (!document.querySelector('.home-search input:focus')) renderMain();
  });
})();
