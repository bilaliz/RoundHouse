// Engine updates and one-click installs (lib/features/updates.js). Adds to the Engines page: the state of each engine
// when a newer release is out, with Update and Use previous version; an Install button for engines that are not
// installed yet; a count in the page head and beside Engines in the sidebar; and a section on the Settings page.
const UPD = { data: null, status: null, panels: new Map(), loading: null, seenJobs: {} };
const updLoad = () => (UPD.loading = UPD.loading || api('updates').then(d => { UPD.data = d; UPD.dataAt = Date.now(); return d; }).finally(() => { UPD.loading = null; }));
const updAgo = t => { if (!t) return ''; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const updCount = () => (UPD.status ? UPD.status.count : UPD.data ? UPD.data.count : 0);
const updJob = id => { const live = UPD.status && UPD.status.jobs.filter(j => j.engine === id).pop(); return live || (UPD.data && UPD.data.engines[id] && UPD.data.engines[id].job) || null; };
const updRepaint = () => { if ((S.view === 'engines' || S.view === 'settings' || (S.view === 'try' && document.querySelector('.try-start'))) && !sheetClose && !document.querySelector('.dialog')) renderMain(); };
async function updReload() { try { const [eng] = await Promise.all([api('engines'), updLoad()]); S.engines = eng.engines; } catch { /* shown elsewhere */ } updRepaint(); }

// ---- the confirm, then the install ----
async function updInstall(e, btn) {
  const u = UPD.data && UPD.data.engines[e.id]; if (!u) return;
  const was = btn ? btn.textContent : ''; if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
  try {
    if (u.how === 'strata') {
      const d = await api('updates/install', 'POST', { engine: e.id, dry: true });
      if (!d.changes) { toast(`Strata's own update check finds nothing to install yet. ${d.steps.join(' ')}`); return; }
      const ok = await ask({ title: 'Update Strata?', wide: true, action: 'Update',
        text: 'Strata updates itself with its own updater. It downloads and checks the new parts, tries them, and switches to them only if they start. If a Strata model is loaded, nothing is changed: stop it first.',
        detail: h('ul', { class: 'upd-list' }, d.steps.map(s => h('li', {}, s))) });
      if (!ok) return;
      await api('updates/install', 'POST', { engine: e.id });
    } else {
      let p = await api('updates/plan', 'POST', { engine: e.id });
      // Linux without a desktop to ask for the password: the one line the person runs first (lib/linux.js, 'terminal')
      if (p.terminal) {
        if (!await ask({ title: `${p.name} needs one line in a terminal first`, wide: true, safe: false, action: 'I have run it', text: `${p.terminal.say} Run this once in a terminal, then carry on here. Click it to copy it.`,
          detail: h('div', { class: 'cmd upd-cmd', title: 'Copy', onclick: () => copy(p.terminal.cmd) }, p.terminal.cmd) })) return;
        p = await api('updates/plan', 'POST', { engine: e.id });
        if (p.terminal) throw new Error(`That is not there yet, so ${p.name} was not installed. Run the line in a terminal, then try again.`);
      }
      if (p.running) {
        // the running copy is never changed while in use: stop what runs on it (asked first), then carry on
        const mine = live().filter(i => i.engine === e.id);
        const names = listNames(mine.map(i => i.modelName || i.alias));
        if (!await ask({ title: `${names || 'A model'} is running on ${p.name}`, text: `RoundHouse stops ${mine.length > 1 ? 'them' : 'it'}, then ${p.verb}s ${p.name}. Apps that ask for ${mine.length > 1 ? 'these models' : 'this model'} afterwards start ${mine.length > 1 ? 'them' : 'it'} again on the new version.`, action: `Stop and ${p.verb}`, danger: true })) return;
        if (btn) btn.textContent = 'Stopping…';
        for (const i of mine) await api(`instances/${i.id}/stop`, 'POST', { why: 'update' });
        for (let t = 0; t < 40 && (await api('updates/plan', 'POST', { engine: e.id })).running; t++) await new Promise(r => setTimeout(r, 500));
        p = await api('updates/plan', 'POST', { engine: e.id });
        if (p.running) throw new Error(`The model on ${p.name} did not stop. Stop it on the Running page, then try again.`);
        if (btn) btn.textContent = was;
      }
      if (p.how === 'recipe' && p.update) {
        const ok = await ask({ title: `Update ${p.name}${p.have ? ` from ${p.have}` : ''} to ${p.version}?`, wide: true, safe: false, action: 'Update',
          text: p.inPlace ? `RoundHouse runs these steps one after the other and shows the progress here. They update ${p.name} where it is installed; afterwards it is checked the same way as any installed engine.`
            : `RoundHouse runs these steps one after the other and shows the progress here. The new version is set up in its own place and checked first: RoundHouse switches to it only if it works. ${p.after || 'Your current copy stays where it is, so you can switch back at any time.'}`,
          detail: h('div', { class: 'upd-plan' },
            h('ol', { class: 'upd-steps' }, p.steps.map(x => h('li', {}, h('span', {}, x.say), h('code', { class: 'mono', title: x.cmd }, x.cmd)))),
            h('dl', {}, p.exe ? [h('dt', {}, 'New copy'), h('dd', { class: 'mono', title: p.exe }, p.exe)] : null, h('dt', {}, 'Now using'), h('dd', { class: 'mono', title: p.current }, p.current)),
            p.notes.map(n => h('p', { class: 'del-note warn' }, n)),
            p.release ? h('p', { class: 'del-note' }, h('a', { href: p.release, target: '_blank', rel: 'noopener noreferrer' }, `What's new in ${p.version}`)) : null) });
        if (!ok) return;
        await api('updates/install', 'POST', { engine: e.id });
        toast(`Updating ${p.name}…`); await updLoad(); updRepaint(); return;
      }
      if (p.how === 'recipe') {
        const ok = await ask({ title: `Install ${p.name}?`, wide: true, safe: false, action: (p.asks || []).length ? 'Install, I will answer the window' : 'Install',
          text: `RoundHouse runs these steps one after the other and shows the progress here. When they finish, ${p.name} is checked the same way as any installed engine, and then appears with them.${p.size ? ` Download: ${p.size}.` : ''}`,
          detail: h('div', { class: 'upd-plan' },
            (p.asks || []).length ? h('div', { class: 'notice warn upd-ask' }, h('div', { class: 'grow' }, h('b', {}, 'You will be asked to choose a model'), p.asks.map(a => h('p', {}, a)))) : null,
            h('ol', { class: 'upd-steps' }, p.steps.map(x => h('li', {}, h('span', {}, x.say), h('code', { class: 'mono', title: x.cmd }, x.cmd)))),
            p.exe ? h('dl', {}, h('dt', {}, 'Program'), h('dd', { class: 'mono', title: p.exe }, p.exe)) : null,
            p.notes.map(n => h('p', { class: 'del-note warn' }, n)),
            p.link ? h('p', { class: 'del-note' }, h('a', { href: p.link, target: '_blank', rel: 'noopener noreferrer' }, `${p.name}'s own install guide`)) : null) });
        if (!ok) return;
        await api('updates/install', 'POST', { engine: e.id });
        toast(`Installing ${p.name}…`); await updLoad(); updRepaint(); return;
      }
      const ok = await ask({ title: p.current ? `Update ${p.name} to ${p.version}?` : `Install ${p.name} ${p.version}?`, wide: true, safe: false,
        action: p.targetExists ? 'Use it' : p.current ? 'Download and update' : 'Download and install',
        text: p.targetExists ? `${p.name} ${p.version} is already in its folder from an earlier download. RoundHouse tries it and then uses it.`
          : `Downloads ${gb(p.total)} from GitHub into a new folder. ${p.current ? `RoundHouse then uses the new copy. ${p.after || 'Your current copy stays where it is, so you can switch back at any time.'}` : 'It then appears with your installed engines, ready to use.'}`,
        detail: h('div', { class: 'upd-plan' },
          p.targetExists ? null : h('div', { class: 'del-list' }, p.files.map(f => h('div', {}, h('span', { class: 'mono', title: f.name }, f.name), h('small', {}, gb(f.size))))),
          h('dl', {}, h('dt', {}, 'Into'), h('dd', { class: 'mono', title: p.target }, p.target), p.current ? [h('dt', {}, 'Now using'), h('dd', { class: 'mono', title: p.current }, p.current)] : null),
          h('p', { class: `del-note${p.checked ? '' : ' warn'}` }, p.checksum),
          p.notes.map(n => h('p', { class: 'del-note' }, n)),
          h('p', { class: 'del-note' }, h('a', { href: p.release, target: '_blank', rel: 'noopener noreferrer' }, `What's new in ${p.version}`))) });
      if (!ok) return;
      await api('updates/install', 'POST', { engine: e.id });
    }
    await updLoad(); updRepaint();
  } catch (err) { toast(err.message, true); }
  finally { if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = was; } }
}
const updPrevious = e => attempt(async () => {
  const u = UPD.data.engines[e.id]; const v = u.previous.version ? ` ${showVer(e.id, u.previous.version)}` : '';
  if (!await ask({ title: `Go back to ${e.name}${v}?`, text: `RoundHouse uses the copy at ${u.previous.exe} again. The copy you use now stays where it is, so you can switch back.`, action: 'Switch' })) return;
  const r = await api('updates/previous', 'POST', { engine: e.id });
  toast(`${e.name}${r.version ? ` ${showVer(e.id, r.version)}` : ''} is in use again`); await updReload();
});
const showVer = (id, v) => { const n = (String(v).match(/\d+(?:\.\d+)*/) || [''])[0]; return id === 'llama-cpp' && n ? `b${n}` : n || v; };
const updCancel = j => attempt(async () => { await api(`updates/jobs/${j.id}/cancel`, 'POST'); });
// brings the setup window a job waits on to the front; Windows sometimes only flashes it on the taskbar instead
const updShow = j => attempt(async ev => {
  const b = ev && ev.currentTarget; if (b) b.disabled = true;
  try { const r = await api(`updates/jobs/${j.id}/show`, 'POST'); if (!r.shown) toast(`Windows did not let RoundHouse bring it forward. It is flashing on the taskbar: look for "${j.name}" or a console window there.`); }
  finally { if (b && b.isConnected) b.disabled = false; }
});

// ---- Update all: every engine with an update, one after the other (lib/features/updates/all.js) ----
const updAllNow = () => (UPD.status && UPD.status.all) || null;
const updAllRuns = () => { const a = updAllNow(); return !!a && !a.endedAt; };
// for each engine's own Update and Use previous version: off while Update all goes on
const updOff = () => (updAllRuns() ? { disabled: true, title: 'Update all is running. Available again when it is done.' } : {});
const updAll = attempt(async ev => {
  const b = ev.currentTarget; b.disabled = true; b.textContent = 'Checking…'; let l;
  try { l = await api('updates/all'); } finally { if (b.isConnected) { b.disabled = false; b.textContent = 'Update all'; } }
  const can = l.items.filter(i => !i.skip), not = [...l.items.filter(i => i.skip).map(i => ({ name: i.name, why: i.skip })), ...l.hand.map(i => ({ name: i.name, why: i.note }))];
  if (!can.length) { toast(not.length ? `Nothing RoundHouse can update by itself now. ${not[0].name}: ${not[0].why}` : 'Every engine is up to date'); return; }
  const on = can.filter(i => i.running), total = can.reduce((a, i) => a + (typeof i.size === 'number' ? i.size : 0), 0), unsaid = can.some(i => typeof i.size !== 'number');
  const stop = h('input', { type: 'checkbox' });
  const ok = await ask({ title: `Update ${can.length} engine${can.length > 1 ? 's' : ''}?`, wide: true, safe: false, action: can.length > 1 ? 'Update them all' : 'Update',
    text: 'One after the other. RoundHouse checks each new version, and switches to it only if it works. If one fails, it keeps its old version and the next one goes on.',
    detail: h('div', { class: 'upd-plan' },
      h('div', { class: 'del-list' }, can.map(i => h('div', {}, h('span', {}, i.name), h('small', {}, [`${i.have ? `${i.have} to ` : ''}${i.latest}`, i.size ? (typeof i.size === 'number' ? gb(i.size) : i.size) : null].filter(Boolean).join(', '))))),
      total ? h('p', { class: 'del-note' }, `Downloads ${unsaid ? 'at least ' : ''}${gb(total)}.`) : null,
      on.length ? h('label', { class: 'upd-all-stop' }, stop, h('span', {}, `Stop the models running on ${listNames(on.map(i => i.name))} first. Without this, ${on.length > 1 ? 'they are' : 'it is'} left out.`)) : null,
      not.length ? h('p', { class: 'del-note' }, h('b', {}, 'Left out: '), not.map((x, k) => [k ? ' ' : '', `${x.name}: ${String(x.why).replace(/\.?$/, '.')}`])) : null) });
  if (!ok) return;
  const r = await api('updates/all', 'POST', { stop: stop.checked }); if (UPD.status) UPD.status.all = r.all; await poll(); updRepaint();
});
// Under the page's head: which one it is at, a bar with a part for each engine, and every engine with where it stands
const updAllItem = id => { const a = updAllNow(); return (a && a.items.find(i => i.id === id)) || null; };
const updAllCounts = a => { const items = a.items.filter(i => !i.out); return { items, at: items.findIndex(i => i.state === 'updating'), n: s => items.filter(i => i.state === s).length }; };
function updAllSays(i) {
  if (i.state === 'waiting') return 'Waiting';
  if (i.state === 'done') return 'Updated';
  if (i.state !== 'updating') return `${i.state === 'failed' ? 'Failed, still on its old version' : 'Left out'}: ${i.error || 'no reason was given.'}`;
  const j = updJob(i.id), min = i.at ? Math.floor((Date.now() - i.at) / 60000) : 0;
  return [j && !j.endedAt ? updStep(j) : 'Getting ready…', min ? `(${min} min so far)` : null].filter(Boolean).join(' ');
}
function updAllPart(i) {
  const j = i.state === 'updating' ? updJob(i.id) : null, pct = j && !j.endedAt && j.step === 'downloading' && j.bytesTotal ? Math.min(100, j.bytesDone / j.bytesTotal * 100) : null;
  return h('div', { class: `upd-part ${i.state}${i.state === 'updating' && pct == null ? ' indet' : ''}` }, pct == null ? null : h('i', { style: { width: `${pct}%` } }));
}
function updAllLine() {
  const a = updAllNow(); if (!a) return null; const { items, at, n } = updAllCounts(a), done = n('done');
  const act = a.endedAt ? h('button', { class: 'btn quiet', onclick: attempt(async () => { await api('updates/all/clear', 'POST', {}); if (UPD.status) UPD.status.all = null; updRepaint(); }) }, 'Dismiss')
    : a.halting ? null : h('button', { class: 'btn', onclick: attempt(async () => { const r = await api('updates/all/halt', 'POST', {}); if (UPD.status) UPD.status.all = r.all; updRepaint(); }) }, 'Stop after this one');
  const title = a.endedAt ? (done ? `${done} engine${done > 1 ? 's' : ''} updated` : 'No engine was updated') : at < 0 ? 'Getting the updates ready…' : `Updating ${items[at].name}, ${at + 1} of ${items.length}`;
  const small = [!a.endedAt && done ? `${done} done` : null, n('failed') ? `${n('failed')} failed` : null, a.halting && !a.endedAt ? 'stops after this one' : null].filter(Boolean).join(', ');
  return h('div', { class: 'upd-all' },
    h('div', { class: 'upd-all-head' }, h('div', { class: 'grow' }, h('b', { role: 'status' }, title), h('small', {}, small)), act),
    items.length ? h('div', { class: 'upd-parts', 'aria-hidden': 'true' }, items.map(updAllPart)) : null,
    a.items.length ? h('ul', { class: 'upd-items' }, [...items, ...a.items.filter(i => i.out)].map(i => h('li', { class: i.state, 'aria-current': i.state === 'updating' ? 'step' : null },
      h('b', {}, i.name), h('span', { class: 'ver' }, [i.have, i.latest].filter(Boolean).join(' to ')), h('span', { class: 'say' }, updAllSays(i))))) : null);
}
// Only what changed is put in, so that a moving bar keeps moving and a focused button keeps the focus
function updMorph(was, now) {
  if (was.outerHTML === now.outerHTML) return;
  const A = [...was.children], B = [...now.children];
  if (was.tagName !== now.tagName || was.className !== now.className || A.length !== B.length || was.tagName === 'BUTTON') { was.replaceWith(now); return; }
  if (!B.length) { if (was.textContent !== now.textContent) was.textContent = now.textContent; if (now.style && now.style.width) was.style.width = now.style.width; return; }
  A.forEach((x, k) => updMorph(x, B[k]));
}
// what the page's buttons were last drawn for: they change as each engine's turn comes, and when it ends
const updAllSig = () => { const a = updAllNow(); return a ? `${a.endedAt || ''}|${a.items.map(i => i.id + i.state).join()}` : ''; };

// ---- progress, the same on a card and in a row ----
function updStep(j, compact) {
  if (j.kind === 'strata') return j.message || 'Strata is updating itself…';
  if (j.kind === 'recipe' && j.step !== 'downloading') {
    if (j.step === 'testing' && j.message) return j.message;
    if (j.step === 'testing') return j.purpose === 'update' ? 'Making sure the new version works…' : 'Checking that it is set up…';
    if (j.step === 'switching') return 'Switching over…';
    if (j.waiting) return compact ? 'Waiting for you in its setup window' : `${j.message}${j.resumed ? ' RoundHouse was restarted meanwhile; the window stayed open.' : ''}`;
    const n = j.steps > 1 ? `Step ${(j.stepIndex || 0) + 1} of ${j.steps}` : '';
    return compact ? [n, j.message || j.say].filter(Boolean).join(': ') : [n ? `${n}: ${j.say || ''}` : j.say, j.message].filter(Boolean).join('. ') || 'Getting ready…';
  }
  const pct = j.bytesTotal ? Math.min(100, j.bytesDone / j.bytesTotal * 100) : 0;
  if (compact && j.step === 'downloading') return j.bytesTotal ? `${gb(j.bytesDone)} of ${gb(j.bytesTotal)}, ${Math.floor(pct)}%` : `${gb(j.bytesDone)} so far`;
  if (compact) return { verifying: 'Checking…', unpacking: 'Unpacking…', testing: 'Trying it…', switching: 'Finishing…' }[j.step] || 'Starting…';
  switch (j.step) {
    case 'downloading': return [`Downloading ${gb(j.bytesDone)}${j.bytesTotal ? ` of ${gb(j.bytesTotal)}` : ' so far'}`, j.bytesTotal ? `${Math.floor(pct)}%` : null, j.speed > 0 ? `${gb(j.speed)} a second` : null, j.files > 1 ? `file ${j.fileIndex + 1} of ${j.files}` : null].filter(Boolean).join(', ');
    case 'verifying': return 'Checking the download against its checksum…';
    case 'unpacking': return 'Unpacking into its own folder…';
    case 'testing': return 'Making sure the new copy starts…';
    case 'switching': return 'Switching over…';
    default: return 'Getting ready…';
  }
}
function updProgress(j, compact) {
  const pct = j.bytesTotal ? Math.min(100, j.bytesDone / j.bytesTotal * 100) : 0;
  const det = j.step === 'downloading' && j.bytesTotal;
  return h('div', { class: `upd-progress${compact ? ' compact' : ''}` },
    h('div', { class: 'upd-line' }, h('div', { class: 'grow' }, compact ? null : h('b', {}, j.kind === 'strata' ? 'Updating Strata' : j.kind === 'recipe' ? (j.purpose === 'repair' ? `Repairing ${j.name}` : j.purpose === 'models' ? `Setting up a model for ${j.name}` : j.purpose === 'update' ? `Updating ${j.name}${j.version ? ` to ${j.version}` : ''}` : `Installing ${j.name}`) : `Installing ${j.version}`), h('small', {}, updStep(j, compact))),
      j.canShow ? h('button', { class: 'btn go', onclick: updShow(j) }, compact ? 'Show' : 'Show the window') : null,
      h('button', { class: 'btn', onclick: updCancel(j) }, 'Cancel')),
    det ? h('div', { class: 'bar' }, h('i', { style: { width: `${pct}%` } })) : h('div', { class: 'indet' }));
}

// ---- on an installed engine's card ----
function updPanelFill(el, e) {
  const u = UPD.data && UPD.data.engines[e.id]; const j = updJob(e.id);
  el.className = 'upd'; el.hidden = false;
  if (j && !j.endedAt) { el.classList.add('busy'); put(el, updProgress(j)); return; }
  const parts = [];
  if (j && j.step === 'failed' && !UPD.seenJobs[`x${j.id}`]) parts.push(h('div', { class: 'upd-box bad' }, h('div', { class: 'upd-line bad' }, h('div', { class: 'grow' }, h('b', {}, j.purpose === 'repair' ? `${e.name} was not repaired` : j.purpose === 'models' ? `${e.name}'s model was not set up` : `${e.name} was not ${j.kind === 'strata' || j.purpose === 'update' ? 'updated' : 'installed'}`), h('small', {}, j.error || 'Something went wrong.')),
    h('button', { class: 'btn quiet', onclick: () => { UPD.seenJobs[`x${j.id}`] = true; updPanelFill(el, e); } }, 'Dismiss'))));
  // a model's setup that finished: which model and settings file, or the warning in full, with its details to copy
  const setupDone = j && j.step === 'done' && j.purpose === 'models' && j.result;
  if (setupDone && !UPD.seenJobs[`w${j.id}`]) {
    const gone = () => { UPD.seenJobs[`w${j.id}`] = true; updPanelFill(el, e); };
    const other = (j.result.warnings || []).filter(w => w !== j.result.warning);
    parts.push(j.result.warning
      ? h('div', { class: 'upd-box' }, h('div', { class: 'upd-line' }, h('div', { class: 'grow' }, h('b', {}, 'The setup finished. Worth a look:')),
          j.result.details ? h('button', { class: 'btn quiet', onclick: () => copy(updDetails(j)) }, 'Copy details') : null,
          h('button', { class: 'btn quiet', onclick: gone }, 'Dismiss')),
        h('small', {}, j.result.warning), other.length ? h('ul', { class: 'upd-list' }, other.map(w => h('li', {}, w))) : null)
      : h('div', { class: 'upd-line quiet' }, h('small', { class: 'grow' }, j.message || `${e.name}'s setup finished.`), h('button', { class: 'btn quiet', onclick: gone }, 'Dismiss')));
  }
  // installed, with something to look at: what the old copy had next to it, or what the engine's own check says
  const warn = j && j.step === 'done' && j.purpose !== 'models' && j.result && Array.isArray(j.result.warnings) ? j.result.warnings : [];
  // what an update did with the old copies: removed (and the space freed), or kept until the new one has run a model
  if (j && j.step === 'done' && j.result && j.result.oldSay && !warn.length && !UPD.seenJobs[`o${j.id}`]) parts.push(h('div', { class: 'upd-line quiet' }, h('small', { class: 'grow' }, j.result.oldSay),
    h('button', { class: 'btn quiet', onclick: () => { UPD.seenJobs[`o${j.id}`] = true; updPanelFill(el, e); } }, 'Dismiss')));
  if (warn.length && !UPD.seenJobs[`w${j.id}`]) parts.push(h('div', { class: 'upd-box' }, h('div', { class: 'upd-line' }, h('div', { class: 'grow' }, h('b', {}, `${e.name} ${j.version || ''} is in use. Worth a look:`),
    h('ul', { class: 'upd-list' }, warn.map(w => h('li', {}, w))), j.result.oldSay ? h('small', {}, j.result.oldSay) : null),
    h('button', { class: 'btn quiet', onclick: () => { UPD.seenJobs[`w${j.id}`] = true; updPanelFill(el, e); } }, 'Dismiss'))));
  if (u && u.newer && !(j && j.step === 'done' && j.endedAt > (UPD.dataAt || 0))) {   // just installed: the list catches up a moment later
    const what = u.notes ? h('a', { href: u.notes, target: '_blank', rel: 'noopener noreferrer' }, 'What\'s new') : null;
    const kept = u.previous && u.previous.newer && showVer(e.id, u.previous.version) === u.latest;   // the newest is installed already: switch back to it
    const act = kept ? h('button', { class: 'btn go', ...updOff(), onclick: updPrevious(e) }, `Use ${u.latest}`)
      : u.canInstall || u.how === 'strata' ? h('button', { class: 'btn go', ...updOff(), onclick: ev => updInstall(e, ev.currentTarget) }, 'Update') : null;
    const how = !act && u.note ? h('small', {}, u.note) : null;
    const hint = u.hint ? h('div', { class: 'cmd upd-cmd', title: 'Copy', onclick: () => copy(u.hint) }, u.hint) : null;
    const other = u.how === 'installer' && e.install && e.install.url ? h('a', { class: 'btn', href: e.install.url, target: '_blank', rel: 'noopener noreferrer' }, 'How to get it') : null;
    parts.push(h('div', { class: 'upd-box' }, h('div', { class: 'upd-line' }, h('div', { class: 'grow' }, h('b', {}, `Update available: ${u.latest}`), h('small', {}, u.have ? `You have ${u.have}. ` : 'A newer release is out. ', what)), act, other), how, hint));
    el.classList.add('has-update');
  }
  if (u && u.previous && !(u.previous.newer && u.newer && showVer(e.id, u.previous.version) === u.latest)) parts.push(h('div', { class: 'upd-line quiet' }, h('small', { class: 'grow', title: u.previous.exe }, u.previous.newer ? `${showVer(e.id, u.previous.version)} is still installed` : `Your previous copy${u.previous.version ? ` (${showVer(e.id, u.previous.version)})` : ''} is kept`),
    h('button', { class: 'btn quiet', ...updOff(), onclick: updPrevious(e) }, u.previous.newer ? `Use ${showVer(e.id, u.previous.version)} again` : 'Use previous version')));
  if (u && u.modelSetup) parts.push(h('div', { class: 'upd-line quiet' }, h('small', { class: 'grow' }, `${e.name} sets up each model once with its own setup.`),
    h('button', { class: 'btn', onclick: ev => updModels(e, ev.currentTarget) }, 'Set up a model')));
  if (!parts.length) { el.hidden = true; put(el); return; }
  put(el, parts);
}
// From the engine's card (no model), or "Set up this model" (model, and why: the reason a start gave). Gives true once
// the setup has started; the job then checks that what it wrote is for that model.
async function updModels(e, btn, model = null, why = null) {
  if (btn) btn.disabled = true;
  try {
    const { plan: p } = await api('updates/models', 'POST', { engine: e.id, dry: true, ...(model ? { model: model.id } : {}) });
    const ok = await ask({ title: model ? `Set up ${model.name} for ${e.name}?` : `Set up a model for ${e.name}?`, wide: true, action: model ? 'Set up this model' : 'Open the setup window',
      text: model ? `${e.name}'s own setup opens in a separate window. When it asks which model to set up, choose ${model.name} (the file below). It may ask you to confirm or press a key. Answer it there. RoundHouse waits, then checks which model the settings file it wrote is for.`
        : `${e.name}'s own setup opens in a separate window. It asks which model to set up (it can download one, or use model files you already have) and may ask you to confirm or press a key. Answer it there. RoundHouse waits, then adds the model to your library when the window closes.`,
      detail: h('div', { class: 'upd-plan' }, why ? h('div', { class: 'notice warn upd-ask' }, h('div', { class: 'grow' }, why)) : null,
        h('ol', { class: 'upd-steps' }, p.steps.map(x => h('li', {}, h('span', {}, x.say), h('code', { class: 'mono', title: x.cmd }, x.cmd)))),
        h('dl', {}, model && model.file ? [h('dt', {}, 'Model'), h('dd', { class: 'mono', title: model.file }, model.file)] : null, h('dt', {}, 'New models go to'), h('dd', { class: 'mono', title: p.library }, p.library))) });
    if (!ok) return false;
    await api('updates/models', 'POST', { engine: e.id, ...(model ? { model: model.id } : {}) });
    toast(`${e.name}'s setup window is opening…`); await updLoad(); updRepaint(); return true;
  } catch (err) { toast(err.message, true); return false; } finally { if (btn && btn.isConnected) btn.disabled = false; }
}
window.SBSetup = (e, model, why) => updModels(e, null, model, why);
// Clean up removed an older engine copy: "Use previous version" and the space old copies take are read again
window.SBOldCopiesChanged = () => { UPD.old = null; updReload(); };
// What a setup that finished with a warning found, as text to paste into a report: the details the job keeps.
function updDetails(j) {
  const d = (j.result && j.result.details) || {}; const out = [`${j.name}: what its setup wrote`, j.result.warning || ''];
  for (const l of d.looked || []) out.push(`Looked for ${l.name} in ${l.dir}`);
  for (const f of d.files || []) {
    out.push('', `Settings file: ${f.file}`, `  For: ${f.for || 'no model in the library'}`);
    if (f.error) out.push(`  Could not be read: ${f.error}`);
    for (const n of f.names || []) out.push(`  Names ${n.path} (${n.where})`);
  }
  return out.join('\n');
}
HOOKS.engineCard.push(e => {
  const u = UPD.data && UPD.data.engines[e.id];
  if (!u) return null;
  if (u.how === 'link' || u.how === 'none') return u.link ? h('a', { class: 'btn quiet', href: u.link, target: '_blank', rel: 'noopener noreferrer', title: u.note || '' }, u.how === 'link' ? 'What\'s new' : 'Recent changes') : null;
  const el = h('div', { class: 'upd' }); UPD.panels.set(e.id, { el, e }); updPanelFill(el, e); return el;
});

// what the engine's line says first: work under way, work that failed, a newer release
HOOKS.engineState.push(e => {
  if (e.broken) return null; const j = updJob(e.id), u = UPD.data && UPD.data.engines[e.id];
  if (j && !j.endedAt) return stateEl(j.waiting ? 'starting still' : 'starting', j.waiting ? 'Waiting for you' : j.purpose === 'repair' ? 'Repairing…' : j.purpose === 'models' ? 'Setting up a model…' : 'Updating…', updStep(j));
  if (j && j.step === 'failed' && !UPD.seenJobs[`x${j.id}`]) return stateEl('failed', j.purpose === 'repair' ? 'Not repaired' : j.purpose === 'models' ? 'Setup failed' : 'Update failed', j.error);
  if (j && j.step === 'done' && j.result && (j.result.warning || (j.result.warnings || []).length) && !UPD.seenJobs[`w${j.id}`]) return stateEl('starting still', 'Worth a look', 'Open the line: there is something to check');
  const inAll = updAllRuns() ? updAllItem(e.id) : null;
  if (inAll && inAll.state === 'updating') return stateEl('starting', 'Updating…', 'Update all is at this one');
  if (inAll && inAll.state === 'waiting') return stateEl('starting still', 'Update waiting', 'Update all comes to this one');
  return u && u.newer ? stateEl('starting still', 'Update available', `${u.latest} is out${u.have ? `. You have ${u.have}` : ''}`) : null;
});
HOOKS.engineMain.push(e => {
  const u = UPD.data && UPD.data.engines[e.id], j = updJob(e.id), all = updAllRuns(); if (!u || !u.newer || e.broken || (!all && j && !j.endedAt) || !(u.canInstall || u.how === 'strata')) return null;
  return h('button', { class: 'btn', title: `Update ${e.name} to ${u.latest}. Asks first.`, ...updOff(), onclick: ev => updInstall(e, ev.currentTarget) }, 'Update');
});

// ---- on an engine that is not installed yet ----
function updRowFill(el, e) {
  const u = UPD.data && UPD.data.engines[e.id]; const j = updJob(e.id);
  if (j && !j.endedAt) return put(el, updProgress(j, true));
  if (j && j.step === 'done' && j.purpose !== 'repair') return put(el, h('small', {}, 'Installed'));
  if (!u || !u.canInstall) return put(el);
  put(el, j && j.step === 'failed' ? h('small', { class: 'bad', title: j.error }, 'Not installed') : null,
    h('button', { class: 'btn go', title: u.via === 'recipe' ? `Install ${e.name} and set it up` : `Download ${e.name} ${u.latest} from GitHub and set it up`, onclick: ev => updInstall(e, ev.currentTarget) }, j && j.step === 'failed' ? 'Try again' : 'Install'));
}
HOOKS.availableRow.push(e => {
  if (!UPD.data || !UPD.data.engines[e.id]) return null;
  const el = h('span', { class: 'upd-row' }); UPD.panels.set(e.id, { el, e, row: true }); updRowFill(el, e); return el;
});

// a start that failed because something is missing from the engine's install (lib/runner.js): the same Repair here
HOOKS.runningCard.push(i => {
  const e = i.status === 'failed' && i.incomplete && S.engines.find(x => x.id === i.engine); if (!e) return null;
  return h('button', { class: 'btn primary', title: 'Says first what it will download', onclick: async ev => { if (await repairEngine(e, ev.currentTarget)) go('engines'); } }, `Repair ${e.name}…`);
});

// ---- the count: in the Engines page head, and beside Engines in the sidebar ----
const baseEnginesView = VIEWS.engines;
VIEWS.engines = () => {
  const page = baseEnginesView(); UPD.allSig = updAllSig(); const headEl = page.querySelector('.page-head');
  if (headEl && UPD.data) {
    const n = updCount(); const checking = UPD.status ? UPD.status.checking : UPD.data.checking;
    const btn = h('button', { class: 'btn quiet', disabled: checking || updAllRuns(), onclick: attempt(async ev => {
      const b = ev.currentTarget; b.disabled = true; b.textContent = 'Checking…';
      try { UPD.data = await api('updates/check', 'POST'); UPD.dataAt = Date.now(); S.engines = (await api('engines')).engines; toast(UPD.data.count ? `${UPD.data.count} update${UPD.data.count > 1 ? 's' : ''} available` : 'Every engine is up to date'); updRepaint(); }
      finally { if (b.isConnected) { b.disabled = false; b.textContent = 'Check for updates'; } } }) }, checking ? 'Checking…' : 'Check for updates');
    headEl.querySelector('.add-engine').before(h('div', { class: 'upd-head' },
      n ? h('button', { class: 'upd-badge', title: 'Open the first one', onclick: () => { const x = Object.entries(UPD.data.engines).find(([id, u]) => u.newer && engineLine(id)); if (x) { toggleEngine(x[0], { open: true, focus: true }); engineLine(x[0]).scrollIntoView({ behavior: 'smooth', block: 'center' }); } } }, `${n} update${n > 1 ? 's' : ''} available`)
        : h('small', {}, UPD.data.checkedAt ? `Up to date, checked ${updAgo(UPD.data.checkedAt)}` : 'Not checked yet'),
      btn, n || updAllRuns() ? h('button', { class: 'btn upd-all-btn', title: 'Every engine with an update, one after the other. Asks first.', ...updOff(), onclick: updAll }, updAllRuns() ? 'Updating all…' : 'Update all') : null));
    const line = updAllLine(); if (line) headEl.after(line);
  }
  return page;
};
function updNav() {
  const nav = document.getElementById('nav'); if (!nav) return;
  const item = nav.querySelector('.nav-item[data-id="engines"]'); if (!item) return;
  const all = updAllRuns() ? updAllCounts(updAllNow()) : null;       // on every page: which of how many it is at
  const n = all && all.items.length ? `${Math.max(all.at, 0) + 1}/${all.items.length}` : updCount(); let badge = item.querySelector('.count.upd');
  if (!n) { if (badge) badge.remove(); return; }
  if (!badge) { badge = h('span', { class: 'count upd' }); item.append(badge); }
  const title = all ? 'Update all is running' : 'Engine updates available'; if (badge.title !== title) badge.title = title;
  if (badge.textContent !== String(n)) badge.textContent = String(n);
}

// ---- Settings ----
// Old engine versions: the choice, one sentence each, how much space old copies take now, and Remove them now
const UPD_OLD = [['all', 'Keep all', 'Nothing is removed. Old copies stay until you remove them yourself.'],
  ['one', 'Keep one', 'The copy an update replaces stays, so Use previous version still works. Older copies RoundHouse installed are removed.'],
  ['none', 'Keep none', 'The copy an update replaces is removed once the new one has started a model here. After that there is no going back to it. For an engine that runs as a service, which cannot say which copy started a model, this works as Keep one.']];
function updOldRows(d, setIt) {
  if (!UPD.old && !UPD.oldLoading) { UPD.oldLoading = true; api('updates/old').then(x => { UPD.old = x; }).catch(() => { UPD.old = { usage: null }; }).finally(() => { UPD.oldLoading = false; if (S.view === 'settings' && !document.querySelector('.dialog')) renderMain(); }); }
  const cur = d.oldVersions || 'one'; const u = UPD.old && UPD.old.usage;
  const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Old engine versions' }, UPD_OLD.map(([v, t]) => h('button', { class: cur === v ? 'on' : '', role: 'radio', 'aria-checked': String(cur === v),
    onclick: attempt(async () => { if (v === cur) return; await setIt({ oldVersions: v })(); toast(`Old engine versions: ${t.toLowerCase()}. ${v === 'all' ? 'Nothing is removed from now on.' : 'This applies at the next update, or now with Remove them now.'}`); }) }, t)));
  const space = !UPD.old ? 'Working out how much space old copies take…' : !u ? 'The space old copies take could not be worked out.' : !u.count ? 'There are no old copies on this computer now.'
    : `Old copies take ${gb(u.marked + u.unmarked)} now.${u.unmarked ? ` ${u.marked ? `${gb(u.unmarked)} of that is` : 'All of it is'} copies RoundHouse did not install, or installed before it marked its own. It never removes those: you can, on the Storage page, under Clean up.` : ''}`;
  const remove = attempt(async ev => {
    const one = cur === 'one';
    if (!await ask({ title: 'Remove old engine versions now?', danger: true, action: 'Remove them',
      text: one ? 'Each engine keeps the copy Use previous version goes back to. Every older copy RoundHouse installed is deleted for good. Copies it did not install, and copies that hold files added since, are not touched.'
        : 'Every old copy RoundHouse installed is deleted for good, except the one Use previous version goes back to, which goes only once the copy in use has started a model here (for a service engine it stays). Copies it did not install, and copies that hold files added since, are not touched.' })) return;
    const b = ev && ev.target; if (b) b.disabled = true;
    try { const r = await api('updates/old/remove', 'POST', {}); UPD.old = { ...(UPD.old || {}), usage: r.usage }; toast(r.say); await updReload(); }
    finally { if (b && b.isConnected) b.disabled = false; }
  });
  return [
    h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Old engine versions'), h('small', {}, `${UPD_OLD.find(o => o[0] === cur)[2]} RoundHouse only ever removes copies it installed itself, and only while they hold nothing added since.`)), seg),
    h('div', {}, h('div', { class: 'grow' }, h('small', {}, space, cur === 'all' ? '' : ' A new choice applies at the next update, or now with Remove them now.')),
      cur === 'all' ? null : h('button', { class: 'btn', onclick: remove }, 'Remove them now'))];
}
HOOKS.settings.push(() => {
  const d = UPD.data; if (!d) return null;
  const setIt = body => attempt(async () => { UPD.data = await api('updates/settings', 'POST', body); UPD.dataAt = Date.now(); UPD.old = null; renderMain(); });
  return [h('div', { class: 'section-title' }, 'Engine updates'),
    h('div', { class: 'card rows' },
      h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Check for new engine versions'), h('small', {}, 'RoundHouse asks GitHub at most once every 6 hours for each engine and shows what is new on the Engines page. Nothing is downloaded or installed until you choose to.')),
        h('input', { type: 'checkbox', class: 'switch', checked: d.auto, 'aria-label': 'Check for new engine versions', onchange: ev => setIt({ auto: ev.target.checked })() })),
      d.canInstall ? h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Where engines are installed'), h('div', { class: 'mono', title: d.runtimeDir }, d.runtimeDir),
        h('small', {}, 'Each version gets a folder of its own here. Basalt keeps its versions beside each other in its own folder.')),
        d.runtimeDirSet ? h('button', { class: 'btn quiet', onclick: setIt({ runtimeDir: null }) }, 'Use default') : null,
        h('button', { class: 'btn', onclick: attempt(async () => { const p = await choosePath('folder'); if (p) await setIt({ runtimeDir: p })(); }) }, 'Change')) : null,
      d.canInstall ? updOldRows(d, setIt) : null)];
});

// ---- a setup window waiting for an answer, shown on every page so it is never lost ----
function updWaitBar(jobs) {
  const waiting = jobs.filter(j => !j.endedAt && j.waiting);
  let bar = document.getElementById('upd-wait');
  if (!waiting.length) { if (bar) bar.remove(); return; }
  const sig = waiting.map(j => `${j.id}:${j.canShow}`).join(',');
  if (bar && bar.dataset.sig === sig) return;
  if (!bar) { bar = h('div', { id: 'upd-wait', role: 'status' }); document.body.append(bar); }
  bar.dataset.sig = sig;
  put(bar, waiting.map(j => h('div', { class: 'upd-wait-row' },
    h('div', { class: 'grow' }, h('b', {}, `${j.name}'s setup window is waiting for you`), h('small', {}, 'Answer it there. RoundHouse carries on when it closes.')),
    j.canShow ? h('button', { class: 'btn primary', onclick: updShow(j) }, 'Show it') : null,
    S.view === 'engines' ? null : h('button', { class: 'btn quiet', onclick: () => go('engines') }, 'Engines'))));
}

// ---- keeping in step ----
HOOKS.poll.push(st => {
  const f = st.features && st.features.updates; if (!f) return;
  const before = UPD.status; UPD.status = f;
  for (const j of f.jobs) {
    const was = UPD.seenJobs[j.id];
    if (was && was !== j.step && j.endedAt) {
      if (j.step === 'done' && j.purpose === 'models') toast(j.result && j.result.warning ? `${j.name}'s setup finished. Open it on the Engines page: there is something to check.` : j.message || `${j.name}'s setup finished.`, !!(j.result && j.result.warning));
      else if (j.step === 'done') { toast(`${j.kind === 'strata' ? 'Strata is updated' : `${j.name}${j.version ? ` ${j.version}` : ''} is ready and in use`}${j.result && j.result.warnings && j.result.warnings.length ? '. Open it on the Engines page: there is something to check.' : '.'}${j.result && j.result.oldSay ? ` ${j.result.oldSay}` : ''}`); UPD.old = null; }
      else if (j.step === 'failed') toast(j.error || (j.purpose === 'models' ? `${j.name}'s model was not set up` : `${j.name} was not installed`), true);
      else if (j.step === 'cancelled') toast(j.purpose === 'models' ? `Stopped setting up a model for ${j.name}.` : `Stopped installing ${j.name}. Nothing was changed.`);
      updReload();
      // a model's setup changes which models need one: the library says so again
      if (j.purpose === 'models') api('library').then(l => { S.lib = l; if ((S.view === 'models' || S.view === 'home') && !sheetClose) renderMain(); }).catch(() => {});
    }
    UPD.seenJobs[j.id] = j.step;
  }
  for (const [id, p] of UPD.panels) {
    if (!p.el.isConnected) { UPD.panels.delete(id); continue; }
    const j = updJob(id), u = UPD.data && UPD.data.engines[id];
    const sig = JSON.stringify([j && [j.id, j.step, j.bytesDone, j.message, j.canShow, !!UPD.seenJobs[`w${j.id}`], !!UPD.seenJobs[`o${j.id}`]], u && [u.newer, u.latest, u.canInstall, u.previous && u.previous.version], updAllRuns()]);
    if (sig === p.sig) continue; p.sig = sig;
    if (p.row) updRowFill(p.el, p.e); else updPanelFill(p.el, p.e);
  }
  if (S.view === 'engines') {
    paintStates(); const line = document.querySelector('.upd-all'), now = updAllLine();
    if (!!line !== !!now || UPD.allSig !== updAllSig()) updRepaint(); else if (line) updMorph(line, now);
  }
  if (before && (f.fetched !== before.fetched || f.count !== before.count)) updLoad().then(updRepaint).catch(() => {});
  updNav(); updWaitBar(f.jobs);
});
HOOKS.boot.push(() => {
  updLoad().then(() => { updNav(); updRepaint(); }).catch(() => {});
  const nav = document.getElementById('nav'); if (nav) new MutationObserver(updNav).observe(nav, { childList: true });
});
