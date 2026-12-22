// Community sharing. In Settings: say yes or no to sharing whether engines work, see exactly what is sent, leave models
// out, take back published speeds, delete everything sent. In a test's results (public/features/evals.js): publish one speed.
// Asked once, after the first finished run, with the real row on screen. "No" is the default and costs nothing.
(() => {
  const C = { s: null, loading: false, askedNow: false };
  const load = async () => { if (C.loading) return; C.loading = true; try { C.s = await api('community'); } catch { /* shown as unavailable */ } finally { C.loading = false; } };
  const when = t => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

  const SENT = ['Engine and its version number', 'Model: its name when a well-known publisher made it and RoundHouse knows it is public, or else only its architecture and size', 'Its quantisation and file format',
    'Graphics card name and its memory, rounded to a size such as 16 GB', 'Windows, Linux or macOS', 'Whether it worked or failed, and for a failure what kind and when', 'Whether the model ran on the graphics card, if that is known',
    'The week (not the day or time)', 'What kind of row it is, and a code for the row', 'This setup\'s random number and secret, so that only you can delete your rows'];
  const NEVER = ['Speed, timings or settings, unless you publish a speed yourself', 'Prompts, answers or any other words', 'File and folder names or paths', 'Your name or your computer\'s name', 'Processor, memory size or how busy the computer was',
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

  async function preview() {
    const d = await api('community/preview');
    const models = d.models.length ? h('div', { class: 'card rows cm-models' }, d.models.map(m => {
      const box = h('input', { type: 'checkbox', checked: !m.excluded, 'aria-label': `Share ${m.name}`,
        onchange: attempt(async e => { await api('community/exclude', 'POST', { model: m.id, excluded: !e.target.checked }); toast(e.target.checked ? `${m.name} will be shared` : `${m.name} is left out`); await load(); renderMain(); }) });
      return h('label', { class: 'cm-model' }, box, h('div', { class: 'grow' }, h('div', {}, m.name), h('small', {}, `${m.runs} run${m.runs === 1 ? '' : 's'}`)));
    })) : h('small', {}, 'No runs recorded yet.');
    sheet({ title: 'What is sent', sub: 'Each finished run becomes one row like this. A speed is sent only when you publish it yourself.', wide: true,
      body: h('div', { class: 'cm-sheet' }, lists(),
        h('div', { class: 'section-title' }, C.s && C.s.on ? 'Waiting to be sent' : 'Your latest runs, as they would be sent'),
        ...rowView(d.rows, C.s && C.s.on ? 'Nothing is waiting to be sent.' : 'No finished runs yet.'),
        h('div', { class: 'section-title' }, 'Models to share'), h('small', { class: 'cm-note' }, 'Untick a model so that its runs are not sent.'), models),
      foot: h('button', { class: 'btn', onclick: closeSheet }, 'Close') });
  }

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
  async function takeBack(id) { C.s = await api('community/bench/forget', 'POST', { id }); toast('Taken back. The speed is no longer on the community site'); }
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
        h('p', { class: 'cm-small' }, 'This setup\'s random number and key go with it, so that only you can take it back. They are not part of the row. Sharing of everyday runs stays as it is. Details are on the ', privacyLink(d), '.'),
        fail) });
    setTimeout(() => cancel.focus(), 50);
  }
  // what stands under a model's speed in a test's results. o: { test, k, m, view: { state, why, id }, site, changed() }
  window.SBPublish = o => {
    const v = o.view; const open = text => h('button', { class: 'btn', onclick: attempt(() => publishSheet(o)) }, text);
    if (v.state === 'no') return h('div', { class: 'cm-pub' }, h('span', { class: 'cm-why' }, v.why));
    if (v.state === 'ready') return h('div', { class: 'cm-pub' }, open('Publish this speed'));
    if (v.state === 'refused') return h('div', { class: 'cm-pub' }, h('span', { class: 'cm-why cm-no' }, `Not published. The community site refused it: ${v.why}`), open('Try again'));
    return h('div', { class: 'cm-pub' }, h('span', { class: 'chip fit' }, 'Published'), o.site ? h('a', { href: o.site, target: '_blank', rel: 'noopener' }, 'See the site') : null,
      h('button', { class: 'btn', onclick: attempt(async () => { await takeBack(v.id); await o.changed(); }) }, 'Take it back'));
  };

  // The one question. Both answers are the same kind of button; "No" has the focus, so Enter says no.
  async function askShare() {
    const d = await api('community/preview').catch(() => ({ rows: [] }));
    const s = C.s || {};
    const no = h('button', { class: 'btn', onclick: () => done(false) }, 'No, keep it here');
    const yes = h('button', { class: 'btn', onclick: () => done(true) }, 'Yes, share');
    let done;
    const answer = await new Promise(resolve => {
      done = v => { resolve(v); closeSheet(); };
      sheet({ title: 'Share whether engines work on your computer?', sub: 'Optional. RoundHouse works the same either way.', wide: true, onclose: () => resolve(null),
        body: h('div', { class: 'cm-sheet' },
          h('p', {}, 'When a run ends, RoundHouse can add one row to the community compatibility list: which engine ran which model on which graphics card, and whether it worked. It helps people see what works before they download. No speed, no prompts, nothing you wrote.'),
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
      else if (!s.available) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Share whether engines work'), h('small', {}, 'The community collection is not open yet. You can already see what would be sent. Once it opens, you can also publish a speed from a finished test.')), h('button', { class: 'btn', onclick: attempt(preview) }, 'See what is sent')));
      else if (!s.on) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Share whether engines work'),
        h('small', {}, 'Off. When on, each run adds one row to ', site(), ': engine, model, graphics card, and whether it worked. Never a speed, prompts or anything that points at you.')),
        h('button', { class: 'btn', onclick: attempt(preview) }, 'See what is sent'), h('button', { class: 'btn', onclick: attempt(askShare) }, 'Share')));
      else {
        rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Sharing whether engines work'),
          h('small', {}, `${s.sentCount} row${s.sentCount === 1 ? '' : 's'} sent · last ${when(s.lastSent)}${s.held ? ` · ${s.held} held for ${s.holdMinutes} minutes` : ''}${s.waiting ? ` · ${s.waiting} ready` : ''}${s.excluded ? ` · ${s.excluded} model${s.excluded === 1 ? '' : 's'} left out` : ''}. See the list on `, site(), '.'),
          s.lastError ? h('small', { class: 'cm-err' }, `Last try failed: ${s.lastError} It will try again later.`) : null, refused(s)),
          h('button', { class: 'btn', onclick: attempt(preview) }, 'See what is sent'),
          s.waiting ? h('button', { class: 'btn', onclick: attempt(async () => { C.s = await api('community/send', 'POST'); toast(C.s.justSent ? `${C.s.justSent} row${C.s.justSent === 1 ? '' : 's'} sent` : 'Nothing to send'); paint(); }) }, 'Send now') : null,
          h('button', { class: 'btn', onclick: attempt(async () => { C.s = await api('community', 'POST', { on: false }); toast('Sharing is off. What was sent stays until you delete it'); paint(); }) }, 'Stop sharing')));
      }
      if (s && s.available && !s.on && s.refused.length) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Rows not accepted'), refused(s))));
      if (s && s.available && s.speeds.length) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Published speeds'), h('small', {}, 'Each one was published by you, from a finished test. They stay on ', site(), ' until you take them back.'))),
        s.speeds.map(x => h('div', { class: 'cm-speed' }, h('div', { class: 'grow' }, h('div', {}, `${x.model} · ${x.engine}`), h('small', {}, `Writes ${tps(x.write)} and reads ${tps(x.read)} tokens a second · published ${new Date(x.at).toLocaleDateString([], { dateStyle: 'medium' })}`)),
          h('button', { class: 'btn', 'aria-label': `Take back the speed of ${x.model} with ${x.engine}`, onclick: attempt(async () => { await takeBack(x.id); paint(); }) }, 'Take it back'))));
      if (s && s.available && (s.on || s.sentCount || s.speeds.length)) rows.push(h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Delete what you have sent'), h('small', {}, 'Removes every row this computer sent, and every speed you published. Your runs and tests here are kept.')),
        h('button', { class: 'btn danger', onclick: attempt(async () => {
          if (!await ask({ title: 'Delete everything you have sent?', text: 'Every row and every published speed from this computer is removed from the community collection. This cannot be undone. Sharing is turned off; if you share again later, you start as a new, unconnected setup.', action: 'Delete everything I sent', danger: true })) return;
          C.s = await api('community/forget', 'POST'); toast('Everything you sent was deleted from the community collection'); paint(); }) }, 'Delete everything')));
      put(box, h('div', { class: 'section-title' }, 'Community sharing'), h('div', { class: 'card rows cm-set' }, rows));
    };
    paint();
    load().then(() => { if (box.isConnected) paint(); });
    return box;
  });
})();
