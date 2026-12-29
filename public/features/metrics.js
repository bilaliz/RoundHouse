// Live speed on each Running card, and the Requests page: every request through the shared address.
(() => {
  const M = { list: null, models: [], model: '', sig: '', busy: false };
  const at = NAV.findIndex(n => n[0] === 'running');
  NAV.splice(at < 0 ? NAV.length : at + 1, 0, ['requests', 'Requests']);
  I.requests = 'M8 6h13|M8 12h13|M8 18h13|M3.5 6h.01|M3.5 12h.01|M3.5 18h.01';

  const secs = ms => (ms == null ? null : ms < 100 ? `${Math.max(1, ms)} ms` : ms < 950 ? `${(ms / 1000).toFixed(1)} s` : ms < 60000 ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s` : clock(ms));
  const statsOf = id => { const f = S.status.features && S.status.features.metrics; return f && f.instances ? f.instances[id] : null; };
  // the figure in a running model's row, and what else is known, in the opened row
  const figure = s => (s && s.count && s.tps ? [h('b', {}, String(Math.round(s.tps))), ' tok/s'] : [s && s.count ? '–' : 'No requests yet']);
  const more = id => { const s = statsOf(id); if (!s || !s.count) return 'None yet through the shared address';
    return [`${s.count} request${s.count === 1 ? '' : 's'}`, s.firstMs != null ? `first word after ${s.firstMs < 1000 ? `${Math.round(s.firstMs)} ms` : secs(s.firstMs)}` : null].filter(Boolean).join(', '); };
  window.SBMetrics = { more };

  // Running puts this one in the row's Speed column.
  HOOKS.runningCard.push(i => {
    if (i.status !== 'ready') return null;
    const s = statsOf(i.id);
    return h('div', { class: `mx-line${s && s.tps ? '' : ' none'}`, 'data-mx': i.id, title: 'Over its last few requests through the shared address' }, figure(s));
  });
  const paintLines = () => {
    for (const el of document.querySelectorAll('[data-mx]')) {
      const s = statsOf(el.dataset.mx); const now = h('div', {}, figure(s));
      if (el.textContent !== now.textContent) put(el, ...now.childNodes);
      el.classList.toggle('none', !(s && s.tps));
    }
    for (const el of document.querySelectorAll('[data-mx-more]')) { const t = more(el.dataset.mxMore); if (el.textContent !== t) el.textContent = t; }
  };

  const day = t => { const d = new Date(t), now = new Date();
    const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`; };
  const statusOf = r => (r.status >= 200 && r.status < 300 ? h('span', { class: 'mx-ok' }, h('span', { class: 'dot ready' }), 'Answered')
    : h('span', { class: 'mx-bad', title: r.status ? `The engine answered ${r.status}` : 'No answer came back' }, h('span', { class: 'dot failed' }), r.status ? String(r.status) : 'No answer'));

  async function load() {
    if (M.busy) return; M.busy = true;
    try { const r = await api(`metrics/requests${M.model ? `?model=${encodeURIComponent(M.model)}` : ''}`); M.list = r.requests; M.models = r.models; M.file = r.file; }
    catch (e) { toast(e.message, true); }
    M.busy = false;
    if (S.view === 'requests') paint();
  }

  let bodyEl = null, filterEl = null;
  function paint() {
    if (!bodyEl || !bodyEl.isConnected) return;
    if (filterEl) {
      const want = ['', ...M.models];
      if (M.model && !want.includes(M.model)) want.push(M.model);
      put(filterEl, want.map(m => h('option', { value: m, selected: m === M.model }, m || 'All models')));
      filterEl.disabled = !M.models.length;
    }
    if (!M.list) { put(bodyEl, h('div', { class: 'card empty' }, 'Reading the log…')); return; }
    if (!M.list.length) {
      put(bodyEl, h('div', { class: 'card empty' }, h('h3', {}, M.model ? 'No requests for this model' : 'No requests yet'),
        h('p', {}, M.model ? 'Choose All models to see the rest.' : 'When an app sends a request to the shared address, it appears here with how fast the answer came.'),
        M.model ? h('button', { class: 'btn', onclick: () => { M.model = ''; load(); } }, 'Show all models')
          : h('button', { class: 'btn', onclick: () => copy(S.status.endpoint) }, icon(I.copy), 'Copy the address')));
      return;
    }
    const row = r => h('tr', {},
      h('td', { class: 'mx-time' }, day(r.at)),
      h('td', { class: 'mx-app', title: r.client || '' }, r.app),
      h('td', { class: 'mx-model', title: `${r.model || r.alias || ''}${r.path ? `\n${r.method} ${r.path}` : ''}` }, r.model || r.alias || '–'),
      h('td', {}, r.engineName || r.engine),
      h('td', { class: 'num', title: r.prompt != null ? `${r.prompt} in, ${r.completion ?? 0} out` : 'The engine did not report token counts' }, r.completion != null ? [String(r.completion), r.prompt != null ? h('small', {}, `${r.prompt} in`) : null] : h('span', { class: 'quiet' }, '–')),
      h('td', { class: 'num' }, r.tps ? [`${r.tps >= 100 ? Math.round(r.tps) : r.tps.toFixed(1)} tok/s`, h('small', {}, r.stream && r.firstMs != null ? `first word ${secs(r.firstMs)}` : `${secs(r.totalMs)} in all`)]
        : [h('span', { class: 'quiet' }, '–'), h('small', {}, `${secs(r.totalMs)} in all`)]),
      h('td', {}, statusOf(r), r.retry ? h('small', { class: 'mx-retry', title: `This model ${r.retry}, before any of the answer reached the app.` }, 'Sent on') : r.retried ? h('small', { class: 'mx-retry', title: `Sent here after another did not answer: ${r.retried}.` }, 'Sent here') : null));
    put(bodyEl, h('div', { class: 'card mx-table-wrap' }, h('table', { class: 'mx-table' },
      h('thead', {}, h('tr', {}, ['Time', 'App', 'Model', 'Engine', 'Tokens', 'Speed', 'Status'].map((t, k) => h('th', { class: k === 4 || k === 5 ? 'num' : '' }, t)))),
      h('tbody', {}, M.list.map(row)))),
      h('p', { class: 'mx-foot' }, `${M.list.length === 500 ? 'The latest 500' : M.list.length === 1 ? 'One request' : `${M.list.length} requests`}${M.model ? ` for ${M.model}` : ''}. Speed is tokens per second while the answer arrived.`));
  }

  VIEWS.requests = () => {
    filterEl = h('select', { class: 'field', 'aria-label': 'Model', onchange: e => { M.model = e.target.value; M.list = null; paint(); load(); } });
    const clear = h('button', { class: 'btn', onclick: attempt(async () => {
      const n = (S.status.features && S.status.features.metrics && S.status.features.metrics.total) || (M.list || []).length;
      if (!await ask({ title: 'Clear the request log?', text: `This removes ${n === 1 ? 'the one recorded request' : `all ${n} recorded requests`} and the speeds on the Running page. Running models are not touched.`, action: 'Clear log', danger: true })) return;
      await api('metrics/requests', 'DELETE'); M.model = ''; M.list = null; await load(); await poll(); toast('Request log cleared');
    }) }, 'Clear');
    bodyEl = h('div', {});
    paint(); load();
    return h('div', { class: 'page' }, head('Requests', 'Every request that came through the shared address, newest first, and how fast the answer came. Kept on this computer.', filterEl, clear), bodyEl);
  };

  HOOKS.poll.push(st => {
    paintLines();
    const f = st.features && st.features.metrics; if (!f) return;
    const sig = `${f.total}|${f.lastAt}`;
    if (sig !== M.sig) { const first = !M.sig; M.sig = sig; if (!first && S.view === 'requests') load(); }
  });
})();
