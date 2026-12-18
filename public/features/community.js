// Community benchmarks (Settings): take part or not, see exactly what is sent, leave models out, delete what was sent.
(() => {
  const C = { s: null, loading: false };
  const load = async () => { if (C.loading) return; C.loading = true; try { C.s = await api('community'); } catch { /* shown as unavailable */ } finally { C.loading = false; } };
  const when = t => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

  const NEVER = ['Prompts, answers or any other words', 'File and folder names or paths', 'Your name or your computer\'s name', 'Network addresses, keys and model aliases',
    'The time of day (only the date)', 'Which apps asked for answers'];
  const SENT = ['Engine and its version', 'Model: its published name, source, size, quantisation and format', 'Settings it started with: option names and plain values',
    'Graphics card, processor model, memory size (rounded), Windows or Linux', 'Speed, first word, prompt speed, load time, memory, power and temperature',
    'How many answers, what kind (chat, tools, pictures, embeddings…) and prompt and answer lengths in size bands'];

  async function preview() {
    const d = await api('community/preview');
    const pre = h('pre', { class: 'cm-json' }, d.reports.length ? JSON.stringify(d.reports[0], null, 2) : (C.s && C.s.on ? 'Nothing is waiting: every finished run so far has been sent. The next run\'s report shows here before it goes.' : 'No finished runs yet. Run a model and ask it something, and its report shows here.'));
    let i = 0;
    const nav = d.reports.length > 1 ? h('div', { class: 'cm-nav' },
      h('button', { class: 'btn', onclick: () => { i = (i + d.reports.length - 1) % d.reports.length; show(); } }, 'Previous'),
      h('small', { class: 'cm-pos' }, ''),
      h('button', { class: 'btn', onclick: () => { i = (i + 1) % d.reports.length; show(); } }, 'Next')) : null;
    const show = () => { pre.textContent = JSON.stringify(d.reports[i], null, 2); if (nav) nav.querySelector('.cm-pos').textContent = `Report ${i + 1} of ${d.reports.length}${d.count > d.reports.length ? ` (latest ${d.reports.length} of ${d.count})` : ''}`; };
    if (d.reports.length) show();
    const models = d.models.length ? h('div', { class: 'card rows cm-models' }, d.models.map(m => {
      const box = h('input', { type: 'checkbox', checked: !m.excluded, 'aria-label': `Share ${m.name}`,
        onchange: attempt(async e => { await api('community/exclude', 'POST', { model: m.id, excluded: !e.target.checked }); toast(e.target.checked ? `${m.name} will be shared` : `${m.name} is left out`); await load(); renderMain(); }) });
      return h('label', { class: 'cm-model' }, box, h('div', { class: 'grow' }, h('div', {}, m.name), h('small', {}, `${m.runs} run${m.runs === 1 ? '' : 's'}${m.file && m.file !== m.name ? ` · shown here as ${m.file}` : ''}`)));
    })) : h('small', {}, 'No runs recorded yet.');
    sheet({ title: 'What is sent', sub: 'Each finished run becomes one report like this. Nothing else leaves this computer.', wide: true,
      body: h('div', { class: 'cm-sheet' },
        h('div', { class: 'cm-cols' },
          h('div', {}, h('div', { class: 'section-title' }, 'Sent'), h('ul', { class: 'cm-list' }, SENT.map(x => h('li', {}, x)))),
          h('div', {}, h('div', { class: 'section-title' }, 'Never sent'), h('ul', { class: 'cm-list never' }, NEVER.map(x => h('li', {}, x))))),
        h('div', { class: 'section-title' }, C.s && C.s.on ? 'Waiting to be sent' : 'Your latest runs, as they would be sent'), nav, pre,
        h('div', { class: 'section-title' }, 'Models to share'), h('small', { class: 'cm-note' }, 'Untick a model to keep all of its runs here.'), models),
      foot: h('button', { class: 'btn', onclick: closeSheet }, 'Close') });
  }

  async function join(first) {
    const history = h('input', { type: 'checkbox', id: 'cm-hist' });
    const ok = await new Promise(resolve => sheet({ title: first ? 'Join the community benchmarks?' : 'Share your benchmarks?', sub: 'See how every engine performs on real computers, and add your own runs to it.',
      onclose: () => resolve(null),
      body: h('div', { class: 'cm-sheet' },
        h('p', {}, 'When a run ends, Switchboard sends its figures to the community benchmarks: which engine ran which model, with which settings, on which graphics card, how busy the computer already was, how fast it went, and whether it failed. Prompts, answers, file names and anything that points at you are never sent.'),
        h('p', {}, 'People who share can see every community figure: which engine is fastest for each model, on each graphics card. You can read every report first, leave any model out, stop at any time, and delete your reports. Totals already worked out from them stay.'),
        h('p', {}, h('button', { class: 'btn', onclick: attempt(preview) }, 'See what is sent')),
        h('label', { class: 'cm-check', for: 'cm-hist' }, history, h('span', {}, 'Also share the runs recorded before today'))),
      foot: [h('button', { class: 'btn', onclick: () => { resolve(false); closeSheet(); } }, first ? 'No thanks' : 'Not now'), h('button', { class: 'btn primary', onclick: () => { resolve(true); closeSheet(); } }, 'Share my benchmarks')] }));
    if (ok === false && first) { C.s = await api('community', 'POST', { on: false }); return; }
    if (!ok) return;
    C.s = await api('community', 'POST', { on: true, history: history.checked }); toast('Thank you. Your benchmarks will be shared'); renderMain();
  }

  const openSite = attempt(async () => { const w = window.open('about:blank', '_blank'); const r = await api('community/open', 'POST'); if (w) { w.opener = null; w.location = r.url; } else location.href = r.url; if (!r.pass && C.s && C.s.on) toast(r.why || 'Opened without your pass'); });
  // asked once, on first start, as soon as the collection is open
  HOOKS.boot.push(() => setTimeout(async () => { await load(); if (C.s && C.s.available && !C.s.asked && !document.querySelector('.sheet')) join(true).catch(() => {}); }, 1500));

  HOOKS.settings.push(() => {
    const box = h('div', {});
    const paint = () => {
      const s = C.s;
      const site = s && s.site ? h('a', { href: s.site, target: '_blank', rel: 'noopener' }, 'the community benchmarks') : 'the community benchmarks';
      const rows = [];
      if (!s) rows.push(h('div', {}, h('div', { class: 'grow' }, h('small', {}, 'Reading…'))));
      else if (!s.available) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Share your benchmarks'), h('small', {}, 'The public community collection is not open yet. You can already see what would be sent.')), h('button', { class: 'btn', onclick: attempt(preview) }, 'See what is sent')));
      else if (!s.on) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Share your benchmarks'),
        h('small', {}, 'Off. When on, the figures of each run (engine, model, settings, graphics card, speed and memory) are added to ', site, ', and you can see every community figure. Never prompts, answers or anything that points at you.')),
        h('button', { class: 'btn', onclick: attempt(preview) }, 'See what is sent'), h('button', { class: 'btn primary', onclick: attempt(join) }, 'Share')));
      else {
        rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Sharing your benchmarks'),
          h('small', {}, `${s.sentCount} report${s.sentCount === 1 ? '' : 's'} sent · last ${when(s.lastSent)}${s.waiting ? ` · ${s.waiting} waiting` : ''}${s.excluded ? ` · ${s.excluded} model${s.excluded === 1 ? '' : 's'} left out` : ''}. See them on `, site, '.'),
          s.lastError ? h('small', { class: 'cm-err' }, `Last try failed: ${s.lastError} It will try again later.`) : null),
          h('button', { class: 'btn', onclick: openSite }, 'Open community figures'),
          h('button', { class: 'btn', onclick: attempt(preview) }, 'See what is sent'),
          s.waiting ? h('button', { class: 'btn', onclick: attempt(async () => { C.s = await api('community/send', 'POST'); toast(C.s.justSent ? `${C.s.justSent} report${C.s.justSent === 1 ? '' : 's'} sent` : 'Nothing to send'); paint(); }) }, 'Send now') : null,
          h('button', { class: 'btn', onclick: attempt(async () => { C.s = await api('community', 'POST', { on: false }); toast('Sharing is off. What was sent stays until you delete it'); paint(); }) }, 'Stop sharing')));
      }
      if (s && s.available && (s.on || s.sentCount)) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Delete what you have sent'), h('small', {}, 'Removes every report this computer sent. Totals already worked out from them stay, in a form that no longer points at you. Your runs here are kept.')),
        h('button', { class: 'btn danger', onclick: attempt(async () => {
          if (!await ask({ title: 'Delete everything you have sent?', text: 'Every report from this computer is removed from the community collection. Totals already worked out from them (such as typical speeds) stay, as anonymous summaries. This cannot be undone. Sharing is turned off; if you share again later, you start as a new, unconnected setup.', action: 'Delete my reports', danger: true })) return;
          C.s = await api('community/forget', 'POST'); toast('Your reports were deleted from the community collection'); paint(); }) }, 'Delete my reports')));
      put(box, h('div', { class: 'section-title' }, 'Community benchmarks'), h('div', { class: 'card rows' }, rows));
    };
    paint();
    if (!C.s) load().then(() => { if (box.isConnected) paint(); });
    return box;
  });
})();
