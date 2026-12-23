// Community sharing. In Settings: say yes or no to sharing whether engines work, see exactly what is sent, leave models
// out, take back published speeds, delete everything sent, open the detailed results. In a test's results
// (public/features/evals.js): publish one speed, and see how it compares with other computers.
// Asked once, after the first finished run, with the real row on screen. "No" is the default, and RoundHouse itself works
// the same either way. While sharing is off, one run can be shared by itself with a tick box beside Run: empty every time,
// never remembered, and never in the way of starting. Sharing also opens the detailed results on the community site; its basic results are open to everyone.
(() => {
  const C = { s: null, loading: false, askedNow: false, agreed: false, next: false, nextOn: null, box: null };
  const load = async () => { if (C.loading) return; C.loading = true; try { C.s = await api('community'); } catch { /* shown as unavailable */ } finally { C.loading = false; } };
  const when = t => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

  const SENT = ['Engine and its version number', 'Model: its name when a well-known publisher made it and RoundHouse knows it is public, or else only its architecture and size', 'Its quantisation and file format',
    'Graphics card name and its memory, rounded to a size such as 16 GB', 'Windows, Linux or macOS', 'Whether it worked or failed, and for a failure what kind and when', 'Whether the model ran on the graphics card, if that is known',
    'The week (not the day or time)', 'What kind of row it is, and a code for the row', 'This setup\'s random number and secret, so that only you can delete your rows'];
  const NEVER = ['Speed, timings or settings, unless you publish or compare a speed yourself', 'Prompts, answers or any other words', 'File and folder names or paths', 'Your name or your computer\'s name', 'Processor, memory size or how busy the computer was',
    'Network addresses, keys and model aliases', 'Runs of an engine you added or changed yourself'];
  const privacyLink = s => (s && s.site ? h('a', { href: `${s.site}/privacy`, target: '_blank', rel: 'noopener' }, 'privacy page') : 'privacy page');

  const rowView = (rows, empty) => {
    const pre = h('pre', { class: 'cm-json' }, rows.length ? JSON.stringify(rows[0], null, 2) : empty);
    let i = 0;
    const nav = rows.length > 1 ? h('div', { class: 'cm-nav' },
      h('button', { class: 'btn', onclick: () => { i = (i + rows.length - 1) % rows.length; show(); } }, 'Previous'),
      h('small', { class: 'cm-pos' }, ''),
      h('button', { class: 'btn', onclick: () => { i = (i + 1) % rows.length; show(); } }, 'Next')) : null;
    const show = () => { pre.textContent = JSON.stringify(rows[i], null, 2); if (nav) nav.querySelector('.cm-pos').textContent = `Row ${i + 1} of ${rows.length}`; };
    if (rows.length) show();
    return [nav, pre];
  };
  const lists = () => h('div', { class: 'cm-cols' },
    h('div', {}, h('div', { class: 'section-title' }, 'Sent'), h('ul', { class: 'cm-list' }, SENT.map(x => h('li', {}, x)))),
    h('div', {}, h('div', { class: 'section-title' }, 'Never sent'), h('ul', { class: 'cm-list never' }, NEVER.map(x => h('li', {}, x)))));

  // over: shown over the open start sheet, which stays as it is
  function show(o, over) {
    if (!over) return sheet({ ...o, wide: true, foot: h('button', { class: 'btn', onclick: closeSheet }, 'Close') });
    const back = document.activeElement, close = () => { wrap.remove(); if (back && back.isConnected) back.focus({ preventScroll: true }); };
    const button = h('button', { class: 'btn', onclick: close }, 'Close');
    const wrap = h('div', {}, h('div', { class: 'backdrop over', onclick: close }), h('div', { class: 'dialog card wide', role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title }, h('h3', {}, o.title), h('p', {}, o.sub), h('div', { class: 'cm-over', tabIndex: 0 }, o.body), h('div', { class: 'dialog-actions' }, button)));
    document.body.append(wrap); button.focus();
  }
  async function preview(over = false) {
    const d = await api('community/preview');
    const models = d.models.length ? h('div', { class: 'card rows cm-models' }, d.models.map(m => {
      const box = h('input', { type: 'checkbox', checked: !m.excluded, 'aria-label': `Share ${m.name}`,
        onchange: attempt(async e => { await api('community/exclude', 'POST', { model: m.id, excluded: !e.target.checked }); toast(e.target.checked ? `${m.name} will be shared` : `${m.name} is left out`); await load(); renderMain(); }) });
      return h('label', { class: 'cm-model' }, box, h('div', { class: 'grow' }, h('div', {}, m.name), h('small', {}, `${m.runs} run${m.runs === 1 ? '' : 's'}`)));
    })) : h('small', {}, 'No runs recorded yet.');
    show({ title: 'What is sent', sub: 'Each shared run becomes one row like this. A speed is sent only when you publish or compare it yourself.',
      body: h('div', { class: 'cm-sheet' }, lists(),
        h('div', { class: 'section-title' }, C.s && C.s.on ? 'Waiting to be sent' : 'Your latest runs, as they would be sent'),
        ...rowView(d.rows, C.s && C.s.on ? 'Nothing is waiting to be sent.' : 'No finished runs yet.'),
        h('div', { class: 'section-title' }, 'Models to share'), h('small', { class: 'cm-note' }, 'Untick a model so that its runs are not sent.'), models) }, over);
  }
  const seeSent = over => h('button', { class: 'btn quiet', type: 'button', onclick: attempt(() => preview(over)) }, 'See what is sent');

  // ---------- one run shared by itself ----------
  // Offered while sharing is off and the collection is open, for an engine RoundHouse ships and a model that is not left
  // out. What the hub says about it comes with every status (lib/features/community.js "status").
  const about = () => ((S.status || {}).features || {}).community || {};
  const offered = () => !!about().available && !about().on;
  const may = (engine, model) => offered() && !(about().notNamed || []).includes(engine) && !(about().excluded || []).includes(model);
  const has = (list, i) => (about()[list] || []).includes(i.id);
  let count = 0;
  function tickBox(label, cls, over, attrs) {
    const id = `cm-run-${++count}`, input = h('input', { type: 'checkbox', 'aria-describedby': id, ...attrs });
    return { input, el: h('div', { class: `cm-run ${cls}` }, h('div', { class: 'cm-run-top' }, h('label', { class: 'cm-check' }, input, label), seeSent(over)),
      h('p', { id }, `Sends the engine, model, graphics card and whether it worked. Never your name, prompts or files.${about().unlocked ? '' : ' In return, the detailed results open for you.'}`)) };
  }
  window.SBShareRun = {
    // in the start sheet, above its Start button. want: the tick above the list the person pressed Run in
    box(model, want) {
      const { el, input } = tickBox('Share how this run goes with the community', 'cm-start', true, { checked: want }); let engine = null; el.hidden = true;
      const paint = () => { el.hidden = !engine || !may(engine.id, model.id); };
      C.box = () => { if (el.isConnected) paint(); else C.box = null; };
      return { el, on: () => !el.hidden && input.checked,
        engine(e) { engine = e; paint(); if (want && el.hidden) { want = false; toast(`RoundHouse does not share runs of ${model.name} on ${e.name}, so this run is not shared`); } } };
    },
    // above a list where Run starts at once: for the next Run pressed there, then empty again
    next() {
      if (C.nextOn !== S.view) { C.next = false; C.nextOn = S.view; }
      if (!offered() || !S.engines.some(e => e.found && may(e.id))) { C.next = false; return null; }
      return tickBox('Share how the next run goes with the community', 'cm-next', false, { checked: C.next, onchange: e => { C.next = e.target.checked; } }).el;
    },
    take() { const was = C.next && offered(); C.next = false; for (const x of document.querySelectorAll('.cm-next input')) x.checked = false; return was; },
    // on the Running page: the same tick for a run that is going, and what will happen with one that is ticked
    state: i => (offered() ? `${may(i.engine, i.model)} ${has('once', i)} ${has('sent', i)} ${has('refused', i)} ${(about().nothing || {})[i.id]}` : ''),
    running(i, ended) {
      if (!offered() || has('refused', i)) return null;
      if (has('sent', i)) return h('p', {}, 'Shared with the community');
      const why = (about().nothing || {})[i.id]; if (why) return h('p', {}, why === 'answer' ? 'Not shared, because it ended before the model answered anything' : 'Not shared, because RoundHouse knows too little about this model');
      const on = has('once', i); if (!may(i.engine, i.model) || (ended && !on)) return null;
      return [h('label', { class: 'cm-check' }, h('input', { type: 'checkbox', checked: on, 'data-share': i.id, onchange: attempt(async e => {
        const box = e.target, want = box.checked;
        try { C.s = await api('community/once', 'POST', { run: i.id, on: want }); } catch (err) { box.checked = !want; throw err; }
        await poll(); const again = document.querySelector(`[data-share="${i.id}"]`); if (again) again.focus({ preventScroll: true });
      }) }), on ? (ended ? 'Will be shared 10 minutes after it ended' : 'Will be shared 10 minutes after it ends, if the model answered or failed') : 'Share how this run goes with the community'), seeSent(false)];
    },
  };
  HOOKS.modelsHead.push(() => (S.lib.models.length ? window.SBShareRun.next() : null));
  HOOKS.poll.push(() => { if (C.box) C.box(); if (C.nextOn && C.nextOn !== S.view) { C.next = false; C.nextOn = null; } });

  // ---------- one published speed ----------
  const tps = x => Number(x).toLocaleString();
  // the row in words: [name, value], only what it holds
  const LAYERS = { all: 'All', most: 'Most', half: 'About half', some: 'Some', none: 'None' }, PLACE = { direct: 'On this system directly', wsl: 'In WSL', docker: 'In Docker' };
  const DRAFT = { off: 'Off', draft: 'With a draft model', mtp: 'With the model\'s own MTP layers', ngram: 'From repeated text' };
  function inWords(r) {
    const s = r.settings || {};
    return [['Writing', `${tps(r.write)} tokens a second`], ['Reading', `${tps(r.read)} tokens a second`], ['Time to the first word', `${tps(r.firstMs)} ms`],
      ['All requests together', r.total && s.parallel > 1 && `${tps(r.total)} tokens a second`], ['Load time', r.loadMs && `${tps(Math.round(r.loadMs / 100) / 10)} seconds`],
      ['Most graphics memory used', r.peakMb && `${tps(r.peakMb)} MB`], ['Power of the graphics card', r.watts && `${tps(r.watts)} watts`],
      ['Context length', s.context && `${tps(s.context)} tokens, rounded down`], ['Requests at once', s.parallel], ['Layers on the graphics card', LAYERS[s.layers]],
      ['KV cache', s.cache && (s.cache === 'other' ? 'Another format' : `${s.cache} bits`)], ['Flash attention', s.flash && (s.flash === 'on' ? 'On' : 'Off')], ['Batch size', s.batch && tps(s.batch)],
      ['Guessing words ahead', DRAFT[s.draft]], ['Graphics cards used', s.cards], ['Where the engine ran', PLACE[s.place]]].filter(x => x[1]);
  }
  async function takeBack(id) { C.s = await api('community/bench/forget', 'POST', { id }); toast(`Taken back. The speed is no longer on the community site${C.s.unlocked ? '' : ', and its detailed results close again within 7 days'}`); }
  // The sheet: the row the server built, shown as it is. Publish sends this row, or nothing.
  async function publishSheet(o) {
    const d = await api(`community/bench/${o.test}/${o.k}`);
    const fail = h('div', { class: 'cm-fail', role: 'alert' }); let row = d.row;
    const facts = h('dl', { class: 'cm-facts' }, inWords(row).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))]));
    const pre = h('pre', { class: 'cm-json cm-whole' }, JSON.stringify(row, null, 2));
    // a well-known publisher, but RoundHouse does not know that the model is public: only the person can say so
    const name = d.named && h('div', { class: 'cm-name' }, h('label', { class: 'cm-check' }, h('input', { type: 'checkbox', onchange: e => { row = e.target.checked ? d.named : d.row; pre.textContent = JSON.stringify(row, null, 2); } }), 'Name the model'),
      h('p', { class: 'cm-small' }, `RoundHouse does not know whether ${d.named.model.repo} is public, so its name is left out. Tick this only if everyone can see it on Hugging Face.`));
    const go = h('button', { class: 'btn primary', onclick: async () => {
      go.disabled = true; put(fail);
      try {
        C.s = await api('community/bench', 'POST', { test: o.test, k: o.k, row, name: row !== d.row });
        closeSheet(); if (C.s.published) toast('Published. Thank you'); else toast(`The community site refused it: ${C.s.refused}`, true);
        await o.changed();
      } catch (e) { put(fail, h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'Not published'), e.message))); go.disabled = false; }
    } }, 'Publish');
    const cancel = h('button', { class: 'btn', onclick: closeSheet }, 'Cancel');
    sheet({ title: 'Publish this speed', sub: [o.m.modelName, o.m.engineName].filter(Boolean).join(' with '), wide: true, foot: [cancel, go],
      body: h('div', { class: 'cm-sheet' },
        h('p', {}, h('b', {}, 'This row will be public on ', d.site ? h('a', { href: d.site, target: '_blank', rel: 'noopener' }, 'the community site') : 'the community site', '.'), ' Anyone can see it. You can take it back at any time.'),
        h('div', { class: 'section-title' }, 'Speed and settings'), facts,
        h('p', { class: 'cm-small' }, 'Settings are included only as numbers and fixed words. Nothing you typed is sent. A setting RoundHouse is not sure of is left out.'), name,
        h('div', { class: 'section-title' }, 'Exactly this is published'), pre,
        h('div', { class: 'section-title' }, 'Not included'), h('ul', { class: 'cm-list never' }, ['Your name, your computer\'s name, or the day and time', 'Questions, answers, or your scores in other tests', 'File and folder names, addresses and keys', 'Your processor and memory size'].map(x => h('li', {}, x))),
        h('p', { class: 'cm-small' }, 'This setup\'s random number and key go with it, so that only you can take it back. They are not part of the row. Sharing of everyday runs stays as it is. Once the site has accepted a result of yours, its detailed results open for you; they close again, within 7 days, when nothing of yours is left there. Details are on the ', privacyLink(d), '.'),
        fail) });
    setTimeout(() => cancel.focus(), 50);
  }
  // what stands under a model's speed in a test's results. o: { test, k, m, view: { state, why, id }, site, changed() }
  window.SBPublish = o => {
    const v = o.view; const open = text => h('button', { class: 'btn', onclick: attempt(() => publishSheet(o)) }, text);
    if (v.state === 'no') return h('div', { class: 'cm-pub' }, h('span', { class: 'cm-why' }, v.why));
    const others = h('button', { class: 'btn', onclick: attempt(() => compareSheet(o)) }, 'Compare with others');
    if (v.state === 'ready') return h('div', { class: 'cm-pub' }, open('Publish this speed'), others);
    if (v.state === 'refused') return h('div', { class: 'cm-pub' }, h('span', { class: 'cm-why cm-no' }, `Not published. The community site refused it: ${v.why}`), open('Try again'), others);
    return h('div', { class: 'cm-pub' }, h('span', { class: 'chip fit' }, 'Published'), o.site ? h('a', { href: o.site, target: '_blank', rel: 'noopener' }, 'See the site') : null,
      h('button', { class: 'btn', onclick: attempt(async () => { await takeBack(v.id); await o.changed(); }) }, 'Take it back'), others);
  };

  // ---------- the detailed results ----------
  // The tab is opened during the press, or the browser would block it, and gets its address once the site has given one.
  async function openDetails() {
    const tab = window.open('about:blank', '_blank'); if (!tab) throw new Error('Your browser did not let RoundHouse open a tab. Allow it to open tabs, then press the button again.');
    try { tab.opener = null; tab.location.replace((await api('community/pass', 'POST')).url); } catch (e) { tab.close(); throw e; }
  }

  // ---------- this speed beside those of other computers ----------
  // Each measure: its name, how a figure is written, and what more and less of it is called.
  const one = x => (x < 10 ? Math.round(x * 100) / 100 : x < 100 ? Math.round(x * 10) / 10 : Math.round(x)).toLocaleString();
  const rate = x => `${one(x)} tokens/s`, ms = x => (x < 10000 ? `${one(Math.round(x))} ms` : `${one(x / 1000)} s`);
  const COMPARED = [['write', 'Writing', rate, 'faster', 'slower'], ['total', 'All requests together', rate, 'faster', 'slower'], ['read', 'Reading', rate, 'faster', 'slower'],
    ['firstMs', 'Time to the first word', ms, 'longer', 'shorter'], ['answerMs', 'Time for a short answer', ms, 'longer', 'shorter'], ['loadMs', 'Load time', x => `${one(x / 1000)} s`, 'longer', 'shorter'],
    ['peakMb', 'Most graphics memory used', x => `${one(x)} MB`, 'more', 'less'], ['watts', 'Power of the graphics card', x => `${one(x)} watts`, 'more', 'less'], ['perWatt', 'Writing speed for each watt', rate, 'more', 'less']];
  // "12% faster than the middle of 7 other computers with the same settings."
  function inPlain(mine, fig, same, more, less) {
    const by = Math.round(Math.abs(mine / fig.mid - 1) * 100), n = fig.setups;
    const who = n === 1 ? 'the only other computer' : `the middle of ${n.toLocaleString()} other computers`;
    return `${by < 1 ? 'About the same as' : `${by.toLocaleString()}% ${mine > fig.mid ? more : less} than`} ${who}${same ? ' with the same settings' : ', whatever their settings'}.${fig.early ? ` This is early: only ${n} so far.` : ''}`;
  }
  // the middle half of the others as a bar, their middle as a line across it, and the person's own figure as a dot
  function range(mine, fig, say) {
    if (fig.lo === undefined) return h('span', { class: 'cm-few' }, fig.early ? 'Too few for a range' : 'No range given');
    // the line spans at least a tenth of the middle, so that figures that are practically equal also look it
    const low = Math.min(mine, fig.lo), high = Math.max(mine, fig.hi), wide = Math.max(high - low, fig.mid / 10), least = (low + high - wide) / 2, at = v => 4 + (v - least) / wide * 92;
    return [h('span', { class: 'cm-range', role: 'img', 'aria-label': `The middle half of the others runs from ${say(fig.lo)} to ${say(fig.hi)}. Yours, ${say(mine)}, is ${mine < fig.lo ? 'below it' : mine > fig.hi ? 'above it' : 'inside it'}.` },
      h('i', { class: 'cm-half', style: { left: `${at(fig.lo)}%`, width: `${Math.max(1, at(fig.hi) - at(fig.lo))}%` } }), h('i', { class: 'cm-mid', style: { left: `${at(fig.mid)}%` } }), h('b', { class: 'cm-you', style: { left: `${at(mine)}%` } })),
    h('span', { class: 'cm-ends' }, `${say(fig.lo)} to ${say(fig.hi)}`)];
  }
  const th = (text, cls = '') => h('th', { scope: 'col', class: cls }, text);
  function comparison(d, published) {
    // all requests together is the same figure as the writing speed when one is asked at a time
    const rows = COMPARED.filter(([k]) => k !== 'total' || d.mine.total !== d.mine.write).map(([k, name, say, more, less]) => {
      const mine = d.mine[k], same = !!d.same[k], fig = d.same[k] || d.all[k]; if (mine === undefined || !fig) return null;
      return h('tr', {}, h('th', { scope: 'row' }, name, h('small', { class: 'cm-plain' }, inPlain(mine, fig, same, more, less))),
        h('td', { class: 'num', 'data-l': 'Yours' }, h('b', {}, say(mine))), h('td', { class: 'num', 'data-l': 'Middle of the others' }, say(fig.mid)), h('td', { class: 'cm-where', 'data-l': 'Middle half of the others' }, range(mine, fig, say)));
    }).filter(Boolean);
    const nobody = !Object.keys(d.same).length && !Object.keys(d.all).length, most = Math.max(...d.engines.map(e => e.write.mid));
    return [nobody ? h('p', {}, `Nobody else has published this engine with this model and graphics card yet. ${published ? 'Yours is the first.' : 'Yours would be the first.'}`)
        : !rows.length ? h('p', {}, 'Others have published this engine with this model and graphics card, but none of the figures this test has.')
          : [h('div', { class: 'card tb-wrap' }, h('table', { class: 'tb cm-cmp' }, h('thead', {}, h('tr', {}, th('Measure'), th('Yours', 'num'), th('Middle of the others', 'num'), th('Middle half of the others'))), h('tbody', {}, rows))),
            rows.some(x => x.querySelector('.cm-range')) ? h('p', { class: 'cm-key', 'aria-hidden': 'true' }, h('span', {}, h('b', { class: 'cm-you' }), 'Yours'), h('span', {}, h('i', { class: 'cm-mid' }), 'Middle of the others'), h('span', {}, h('i', { class: 'cm-half' }), 'Middle half of the others')) : null,
            Object.keys(d.same).length ? h('p', { class: 'cm-small' }, 'The same settings means that every setting known on both sides is the same.') : null],
      d.engines.length ? [h('div', { class: 'section-title' }, 'Engines for this model and card'),
        h('div', { class: 'card tb-wrap' }, h('table', { class: 'tb cm-engines' }, h('thead', {}, h('tr', {}, th('Engine'), th('Writes, tokens/s', 'num'), th('Computers', 'num'), th(''))),
          h('tbody', {}, d.engines.map(e => h('tr', { class: e.mine ? 'cm-own' : '' }, h('th', { scope: 'row' }, e.name, e.mine ? h('small', {}, 'The one you tested') : null), h('td', { class: 'num' }, one(e.write.mid)),
            h('td', { class: 'num' }, `${e.write.setups.toLocaleString()}${e.write.early ? ', early' : ''}`), h('td', { class: 'cm-bar', 'aria-hidden': 'true' }, h('span', { class: 'vbar' }, h('i', { style: { width: `${e.write.mid / most * 100}%` } })))))))) ,
        h('p', { class: 'cm-small' }, 'The middle writing speed of the other computers, at about the same quantisation and whatever their settings.')] : null];
  }
  async function compareSheet(o) {
    const back = document.activeElement, s = C.s = await api('community');
    const box = h('div', { class: 'cm-sheet cm-compare' }), close = h('button', { class: 'btn', onclick: closeSheet }, 'Close');
    const open = foot => { const { el } = sheet({ title: 'Compare with others', sub: [o.m.modelName, o.m.engineName].filter(Boolean).join(' with '), wide: true, body: box, foot, onclose: () => { if (back && back.isConnected) back.focus({ preventScroll: true }); } }); setTimeout(() => { if (el.isConnected) close.focus(); }, 50); };
    if (!s.unlocked) {
      const way = (title, text, action, run) => h('div', {}, h('div', { class: 'grow' }, h('div', {}, title), h('small', {}, text)), run && h('button', { class: 'btn', onclick: attempt(run) }, action));
      put(box, h('p', {}, 'This shows how the speed, memory and power of this test compare with other computers that ran the same engine and model on the same graphics card, and which engines write fastest there.'),
        h('p', {}, 'It opens for people who share a result of their own. The basic results on ', s.site ? h('a', { href: s.site, target: '_blank', rel: 'noopener' }, 'the community site') : 'the community site', ' are open to everyone, and RoundHouse itself works the same either way.'),
        h('div', { class: 'section-title' }, 'Two ways to share'), h('div', { class: 'card rows cm-set' },
          way('This speed', 'You see the exact row first, and can take it back at any time. This opens as soon as the site has accepted it.', 'Publish this speed', () => publishSheet(o)),
          s.on ? way('Everyday runs', `You already share these. This opens once the first result has been sent, about ${s.holdMinutes} minutes after the next run ends.`)
            : way('Everyday runs', `Whether an engine worked with a model, never a speed. You see what is sent first. You can also share one run, with the tick box beside Run. This opens once the first result has been sent, about ${s.holdMinutes} minutes after the next run ends.`, 'Share everyday runs', askShare)));
      return open(close);
    }
    const go = h('button', { class: 'btn primary', onclick: () => run() }, 'Compare');
    const run = async () => {
      C.agreed = true; go.remove(); const said = h('p', { role: 'status' }, 'Asking the community site…'); put(box, said); close.focus();
      try {
        const d = await api('community/compare', 'POST', { test: o.test, k: o.k });
        const parts = comparison(d, o.view.state === 'published'); put(said, d.engine && d.model && d.card ? `${d.engine} with ${d.model} on ${d.card}, beside other computers.` : 'Beside other computers with the same engine, model and graphics card.'); put(box, said, parts);
      }
      catch (e) { put(box, h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, h('b', {}, 'Not compared'), e.message), h('button', { class: 'btn', onclick: run }, 'Try again'))); }
    };
    if (C.agreed) { open(close); return run(); }
    const { row } = await api(`community/bench/${o.test}/${o.k}`);
    put(box, h('p', {}, 'This test\'s row is sent to the community site to be looked up, and is not kept there.'),
      h('details', { class: 'cm-exact' }, h('summary', {}, 'See exactly what is sent'), h('pre', { class: 'cm-json cm-whole' }, JSON.stringify(row, null, 2)),
        h('p', { class: 'cm-small' }, 'This setup\'s random number and key go with it, so that the site can tell that you share.')));
    open([close, go]);
  }

  // The one question. Both answers are the same kind of button; "No" has the focus, so Enter says no.
  async function askShare() {
    const d = await api('community/preview').catch(() => ({ rows: [] }));
    const s = C.s || {};
    const no = h('button', { class: 'btn', onclick: () => done(false) }, 'No, keep it here');
    const yes = h('button', { class: 'btn', onclick: () => done(true) }, 'Yes, share');
    let done;
    const answer = await new Promise(resolve => {
      done = v => { resolve(v); closeSheet(); };
      sheet({ title: 'Share whether engines work on your computer?', sub: 'Optional. RoundHouse itself works the same either way.', wide: true, onclose: () => resolve(null),
        body: h('div', { class: 'cm-sheet' },
          h('p', {}, 'When a run ends, RoundHouse can add one row to the community compatibility list: which engine ran which model on which graphics card, and whether it worked. It helps people see what works before they download. No speed, no prompts, nothing you wrote.'),
          h('p', {}, 'The basic results on the community site are open to everyone. Sharing also opens the detailed ones there. Deleting everything you sent closes them again within 7 days.'),
          lists(),
          h('div', { class: 'section-title' }, 'Your last run, exactly as it would be sent'),
          ...rowView(d.rows.slice(0, 1), 'No finished run to show.'),
          h('p', { class: 'cm-small' }, 'Only runs from now on are sent, each ', String(s.holdMinutes || 10), ' minutes after it ends, so you can still leave a model out. The rows are kept by the RoundHouse project on Cloudflare, which stores them for us, for 24 months and then only as totals over at least 3 setups. You can stop at any time, and delete every row you sent in Settings. Details are on the ', privacyLink(s), '.')),
        foot: [no, yes] });
      setTimeout(() => no.focus(), 50);
    });
    if (answer === null) return;                            // closed without answering: asked again next time
    C.s = await api('community', 'POST', { on: answer });
    toast(answer ? 'Thank you. Rows from your next runs will be shared' : 'Nothing will be shared');
    if (S.view === 'settings') renderMain();
  }
  // asked once, after the first finished run, when the collection is open and nothing else is on screen
  const maybeAsk = async () => {
    if (C.askedNow || document.hidden) return;
    await load();
    const s = C.s; if (!s || !s.available || s.asked || !s.finishedRuns || document.querySelector('.sheet')) return;
    C.askedNow = true; askShare().catch(() => {}).finally(() => { C.askedNow = false; });
  };
  HOOKS.boot.push(() => { setTimeout(maybeAsk, 1500); const t = setInterval(() => { if (C.s && C.s.asked) clearInterval(t); else maybeAsk(); }, 60000); });

  // rows the collection refused: how many, and its reason
  const refused = s => (s.refused.length ? s.refused.map(x => h('small', { class: 'cm-err' }, `${x.n} row${x.n === 1 ? ' was' : 's were'} refused and will not be sent again: ${x.why}`)) : null);
  HOOKS.settings.push(() => {
    const box = h('div', {});
    const paint = () => {
      const s = C.s;
      const site = () => (s && s.site ? h('a', { href: s.site, target: '_blank', rel: 'noopener' }, 'the community site') : 'the community site');
      const rows = [];
      if (!s) rows.push(h('div', {}, h('div', { class: 'grow' }, h('small', {}, 'Reading…'))));
      else if (!s.available) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Share whether engines work'), h('small', {}, 'The community collection is not open yet. You can already see what would be sent. Once it opens, you can also publish a speed from a finished test.')), h('button', { class: 'btn', onclick: attempt(() => preview()) }, 'See what is sent')));
      else if (!s.on) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Share whether engines work'),
        h('small', {}, 'Off. When on, each run adds one row to ', site(), ': engine, model, graphics card, and whether it worked. Never a speed, a prompt or your name. You can also share one run at a time, with the tick box beside Run.')),
        h('button', { class: 'btn', onclick: attempt(() => preview()) }, 'See what is sent'), h('button', { class: 'btn', onclick: attempt(askShare) }, 'Share')));
      else {
        rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Sharing whether engines work'),
          h('small', {}, `${s.sentCount} row${s.sentCount === 1 ? '' : 's'} sent, last ${when(s.lastSent)}${s.held ? `, ${s.held} held for ${s.holdMinutes} minutes` : ''}${s.waiting ? `, ${s.waiting} ready` : ''}${s.excluded ? `, ${s.excluded} model${s.excluded === 1 ? '' : 's'} left out` : ''}. See the list on `, site(), '.'),
          s.lastError ? h('small', { class: 'cm-err' }, `Last try failed: ${s.lastError} It will try again later.`) : null, refused(s)),
          h('button', { class: 'btn', onclick: attempt(() => preview()) }, 'See what is sent'),
          s.waiting ? h('button', { class: 'btn', onclick: attempt(async () => { C.s = await api('community/send', 'POST'); toast(C.s.justSent ? `${C.s.justSent} row${C.s.justSent === 1 ? '' : 's'} sent` : 'Nothing to send'); paint(); }) }, 'Send now') : null,
          h('button', { class: 'btn', onclick: attempt(async () => { C.s = await api('community', 'POST', { on: false }); toast('Sharing is off. What was sent stays until you delete it'); paint(); }) }, 'Stop sharing')));
      }
      if (s && s.available && !s.on && (s.onceSent || s.onceWaiting)) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Single runs'),
        h('small', {}, `${s.onceSent} shared${s.onceWaiting ? `, ${s.onceWaiting} waiting. Each is sent ${s.holdMinutes} minutes after it ends` : ''}.`),
        s.lastError ? h('small', { class: 'cm-err' }, `Last try failed: ${s.lastError} It will try again later.`) : null)));
      if (s && s.available) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Detailed results'),
        h('small', {}, s.unlocked ? 'Open for you, because you have shared a result. They open on the community site in a new tab.'
          : s.on ? `They open once your first result has been sent, about ${s.holdMinutes} minutes after the next run ends, or when you publish a speed.`
            : 'Sharing your runs, a single run or one speed also opens the detailed results on the community site. The basic ones are open to everyone, and RoundHouse itself works the same either way.')),
      s.unlocked ? h('button', { class: 'btn', onclick: attempt(openDetails) }, 'Open detailed results') : null));
      if (s && s.available && !s.on && s.refused.length) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Rows not accepted'), refused(s))));
      if (s && s.available && s.speeds.length) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Published speeds'), h('small', {}, 'Each one was published by you, from a finished test. They stay on ', site(), ' until you take them back.'))),
        s.speeds.map(x => h('div', { class: 'cm-speed' }, h('div', { class: 'grow' }, h('div', {}, `${x.model}, ${x.engine}`), h('small', {}, `Writes ${tps(x.write)} and reads ${tps(x.read)} tokens a second, published ${new Date(x.at).toLocaleDateString([], { dateStyle: 'medium' })}`)),
          h('button', { class: 'btn', 'aria-label': `Take back the speed of ${x.model} with ${x.engine}`, onclick: attempt(async () => { await takeBack(x.id); paint(); }) }, 'Take it back'))));
      if (s && s.available && (s.on || s.sentCount || s.speeds.length)) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Delete what you have sent'), h('small', {}, 'Removes every row this computer sent, and every speed you published. The detailed results on the site close again within 7 days. Your runs and tests here are kept.')),
        h('button', { class: 'btn danger', onclick: attempt(async () => {
          if (!await ask({ title: 'Delete everything you have sent?', text: 'Every row and every published speed from this computer is removed from the community collection. This cannot be undone. The detailed results on the site close again within 7 days. Sharing is turned off; if you share again later, you start as a new, unconnected setup.', action: 'Delete everything I sent', danger: true })) return;
          C.s = await api('community/forget', 'POST'); toast('Everything you sent was deleted from the community collection'); paint(); }) }, 'Delete everything')));
      put(box, h('div', { class: 'section-title' }, 'Community sharing'), h('div', { class: 'card rows cm-set' }, rows));
    };
    paint();
    load().then(() => { if (box.isConnected) paint(); });
    return box;
  });
})();
