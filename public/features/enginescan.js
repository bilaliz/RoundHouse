// Engines already on this computer (lib/features/enginescan.js): a scan finds every copy of every engine, tries each, and
// this page lets you decide per copy: use it where it is, install a fresh copy beside it, replace it, remove it, or leave it.
const ES = { data: null, at: 0, loading: false, open: false, poll: null };
const esCount = () => (ES.data ? ES.data.open : 0);
const esName = c => c.exe.split(/[\\/]/).slice(-3).join('\\');

async function esLoad(force) {
  if (ES.loading || (!force && Date.now() - ES.at < 4000)) return ES.data;
  ES.loading = true;
  try { ES.data = await api('enginescan'); ES.at = Date.now(); } catch { /* the hub is restarting */ } finally { ES.loading = false; }
  esWatch(); return ES.data;
}
// while a scan or a replace runs, ask again every few seconds and redraw what shows it
function esWatch() {
  const live = ES.data && (ES.data.scanning || ES.data.groups.some(g => g.copies.some(c => c.busy && c.busy.status === 'running')));
  if (live && !ES.poll) ES.poll = setInterval(async () => {
    const was = ES.data && ES.data.scanning; ES.at = 0; await esLoad(true);
    if (was && ES.data && !ES.data.scanning) { toast(ES.data.open ? `Found ${ES.data.open} engine cop${ES.data.open > 1 ? 'ies' : 'y'} to look at` : 'No other engine copies found on this PC'); S.engines = (await api('engines')).engines; }
    esRepaint();
  }, 3000);
  if (!live && ES.poll) { clearInterval(ES.poll); ES.poll = null; }
}
function esRepaint() { if (ES.open) esSheet(true); else if (S.view === 'engines' && !sheetClose) renderMain(); }

async function esScan() {
  ES.data = await api('enginescan/scan', 'POST'); ES.at = Date.now(); esWatch(); esRepaint();
}

// ---- the panel at the top of the Engines page ----
function esPanel() {
  const d = ES.data; if (!d) return null;
  if (d.scanning) {
    const p = d.progress || {};
    const what = p.phase === 'Trying each copy' ? `Trying each copy it found (${p.tried} of ${p.found})` : p.phase === 'Looking through the drives' ? `Looking through the drives (${(p.dirs || 0).toLocaleString()} folders so far)` : p.phase || 'Starting';
    return h('div', { class: 'notice es-panel', role: 'status' }, h('span', { class: 'es-spin', 'aria-hidden': 'true' }),
      h('div', { class: 'grow' }, h('b', {}, 'Looking for engines already on this PC'), h('small', {}, `${what}. This takes about a minute, and nothing is changed.`)),
      h('button', { class: 'btn quiet', onclick: attempt(async () => { ES.data = await api('enginescan/cancel', 'POST'); esRepaint(); }) }, 'Stop'));
  }
  if (!d.at) return h('div', { class: 'notice es-panel' }, icon(I.search),
    h('div', { class: 'grow' }, h('b', {}, 'Already have engines installed?'), h('small', {}, 'Switchboard can look through this PC for engines you installed yourself or with other apps, check that each one starts, and let you use them here.')),
    h('button', { class: 'btn primary', onclick: attempt(esScan) }, 'Scan this PC'));
  if (!d.open) return null;
  const unused = d.groups.filter(g => g.kind === 'unused' && g.open), extra = d.groups.filter(g => g.kind === 'extra' && g.open);
  const parts = [unused.length ? `${esList(unused.map(g => g.name))} ${unused.length > 1 ? 'are' : 'is'} installed but not used here yet` : null,
    extra.length ? `${esList(extra.map(g => g.name))} ${extra.length > 1 ? 'have' : 'has'} other copies` : null].filter(Boolean);
  return h('div', { class: 'notice es-panel' }, icon(I.search),
    h('div', { class: 'grow' }, h('b', {}, `Found ${d.open} engine cop${d.open > 1 ? 'ies' : 'y'} on this PC`), h('small', {}, `${parts.join('; ')}.`)),
    h('button', { class: 'btn primary', onclick: () => esSheet() }, 'Review'));
}
const esList = a => (a.length <= 2 ? a.join(' and ') : `${a.slice(0, 2).join(', ')} and ${a.length - 2} more`);

// ---- the review sheet ----
function esSheet(redraw) {
  const d = ES.data; if (!d) return;
  const body = h('div', { class: 'es' }, esGroups(d));
  if (redraw && ES.open) { const b = document.querySelector('.sheet .sheet-body'); if (b) { const top = b.scrollTop; put(b, body); b.scrollTop = top; return; } }
  ES.open = true;
  sheet({ title: 'Engines on this PC', wide: true, body, onclose: () => { ES.open = false; renderMain(); },
    sub: d.at ? `Scanned ${esAgo(d.at)}. Every copy was tried with its engine's own check.${d.cut ? ' The scan stopped early on a very large drive, so a copy deep in it can be missed.' : ''}` : '',
    foot: [h('button', { class: 'btn', disabled: d.scanning, onclick: attempt(async () => { closeSheet(); await esScan(); }) }, d.scanning ? 'Scanning…' : 'Scan again'), h('span', { class: 'grow' }), h('button', { class: 'btn primary', onclick: () => closeSheet() }, 'Done')] });
}
const esAgo = t => { const m = (Date.now() - t) / 60000; return m < 1 ? 'just now' : m < 60 ? `${Math.round(m)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

function esGroups(d) {
  const shown = d.groups.filter(g => g.copies.some(c => !c.current));
  if (!shown.length) return h('div', { class: 'empty' }, icon(I.search), h('h3', {}, 'Nothing to decide'), h('p', {}, 'Every engine copy on this PC is either the one Switchboard uses, or part of another app.'));
  const sec = (title, note, gs) => (gs.length ? [h('div', { class: 'section-title' }, title), note ? h('p', { class: 'section-note' }, note) : null, gs.map(esGroup)] : null);
  return [
    sec('Installed, but not used here yet', 'Use a copy where it is, or let Switchboard install its own fresh copy.', shown.filter(g => g.kind === 'unused')),
    sec('Other copies of engines you use', 'Older versions, and copies installed some other way. Switch to one, or remove what you no longer need.', shown.filter(g => g.kind === 'extra')),
    sec('Copies that do not start', 'Switchboard found these, but they fail their check.', shown.filter(g => g.kind === 'broken')),
  ];
}

function esGroup(g) {
  const mine = g.copies.filter(c => !c.current && !c.part && !c.ignored), apps = g.copies.filter(c => !c.current && c.part && !c.ignored), hidden = g.copies.filter(c => !c.current && c.ignored);
  const cur = g.copies.find(c => c.current);
  const appNames = [...new Set(apps.map(c => c.part))];
  return h('div', { class: 'card es-group' },
    h('div', { class: 'es-head' }, h('b', {}, g.name),
      h('small', {}, cur ? h('span', {}, 'Switchboard uses ', cur.version ? h('b', {}, cur.version) : 'the copy', ' in ', h('span', { class: 'mono es-path' }, cur.exe))
        : g.kind === 'broken' ? 'No copy of it starts.' : 'Switchboard is not using it yet.')),
    mine.length ? h('div', { class: 'rows es-rows' }, mine.map(c => esRow(g, c))) : null,
    apps.length ? h('details', { class: 'es-more' }, h('summary', {}, `${apps.length} cop${apps.length > 1 ? 'ies' : 'y'} inside ${esList(appNames)}`),
      h('p', { class: 'section-note' }, `These belong to ${esList(appNames)}. Switchboard can use one, but never removes them, since that would break ${appNames.length > 1 ? 'those apps' : 'that app'}.`),
      h('div', { class: 'rows es-rows' }, apps.map(c => esRow(g, c)))) : null,
    hidden.length ? h('details', { class: 'es-more' }, h('summary', {}, `${hidden.length} left alone`), h('div', { class: 'rows es-rows' }, hidden.map(c => esRow(g, c)))) : null);
}

function esRow(g, c) {
  const chips = [
    c.version ? h('span', { class: 'chip' }, c.version) : null,
    c.best ? h('span', { class: 'chip fit' }, 'Best copy here') : null,
    c.newer ? h('span', { class: 'chip fit' }, 'Newer than the one in use') : null,
    c.managed ? h('span', { class: 'chip' }, 'Installed by Switchboard') : null,
    c.app ? h('span', { class: 'chip' }, `Installed as ${c.app}`) : null,
    c.part ? h('span', { class: 'chip' }, `Part of ${c.part}`) : null,
    !c.ok ? h('span', { class: 'chip warn' }, 'Does not start') : null];
  const b = c.busy; const run = b && b.status === 'running';
  const status = b ? h('small', { class: `es-status${b.status === 'failed' ? ' bad' : ''}` },
    run ? (b.what === 'replace' ? `Installing a fresh copy${b.job && b.job.message ? `: ${b.job.message}` : '…'} This copy is removed once the fresh one works.` : 'Removing…')
      : b.status === 'failed' ? b.error : b.what === 'replace' ? (b.opened ? 'The fresh copy is installed. The old one\'s uninstaller is open.' : 'Replaced with a fresh copy.') : null) : null;
  const act = (label, fn, cls = 'btn') => h('button', { class: cls, disabled: run, onclick: attempt(async ev => { const bt = ev.currentTarget; bt.disabled = true; try { await fn(); } finally { if (bt.isConnected) bt.disabled = false; } }) }, label);
  const acts = [];
  if (c.ignored) acts.push(act('Show again', () => esAct(g, c, 'ignore', { on: false }), 'btn quiet'));
  else {
    if (c.ok) acts.push(act(g.inUse ? 'Use this instead' : 'Use it', () => esUse(g, c), `btn${c.best || c.newer ? ' primary' : ''}`));
    if (!g.inUse && g.canInstall) {
      if (!c.part) acts.push(act('Replace with a fresh copy', () => esReplace(g, c)));
      acts.push(act(c.part ? 'Install a fresh copy' : 'Install fresh, keep this', () => esFresh(g, c)));
    }
    if (!c.part && (g.inUse || !g.canInstall || !c.ok)) acts.push(act('Remove', () => esRemove(g, c), 'btn danger'));
    acts.push(act('Leave it', () => esAct(g, c, 'ignore', { on: true }), 'btn quiet'));
  }
  return h('div', { class: `es-row${c.ignored ? ' off' : ''}` },
    h('div', { class: 'grow' }, h('div', { class: 'es-chips' }, chips), h('div', { class: 'mono es-path', title: c.exe }, c.exe), !c.ok && c.why ? h('small', { class: 'es-why' }, c.why) : null, status),
    h('div', { class: 'acts' }, acts));
}

async function esAct(g, c, action, extra = {}) {
  const r = await api('enginescan/act', 'POST', { engine: g.id, exe: c.exe, action, ...extra });
  await esLoad(true); esRepaint(); return r;
}
async function esUse(g, c) {
  const r = await esAct(g, c, 'use'); toast(r.say || `${g.name} now uses this copy.`);
  S.engines = (await api('engines')).engines; esRepaint();
}
async function esRemove(g, c) {
  const { plan } = await api('enginescan/act', 'POST', { engine: g.id, exe: c.exe, action: 'remove', dry: true });
  if (!plan.can) { toast(plan.why, true); return; }
  const ok = await ask({ title: `Remove this copy of ${g.name}?`, danger: true, action: plan.how === 'uninstaller' ? 'Open the uninstaller' : 'Remove', wide: true,
    text: plan.say, detail: h('div', { class: 'mono es-path es-confirm' }, plan.target) });
  if (!ok) return;
  const r = await esAct(g, c, 'remove'); toast(r.say || 'Removed.');
}
async function esFresh(g, c) {
  const d = await api('updates/install', 'POST', { engine: g.id, dry: true });
  const ok = await ask({ title: `Install a fresh ${g.name}?`, action: 'Install', wide: true,
    text: `Switchboard installs its own copy and uses it. The copy in ${c.exe} stays where it is, and you can switch back to it here at any time.`,
    detail: h('ol', { class: 'upd-steps' }, (d.steps || []).map(s => h('li', {}, typeof s === 'string' ? s : s.say))) });
  if (!ok) return;
  await api('updates/install', 'POST', { engine: g.id }); toast(`Installing ${g.name}. The progress shows on its row in Engines.`); closeSheet();
}
async function esReplace(g, c) {
  const r = await api('enginescan/act', 'POST', { engine: g.id, exe: c.exe, action: 'replace', dry: true });
  if (!r.plan.can) { toast(`${r.plan.why} Use "Install fresh, keep this" instead.`, true); return; }
  const d = await api('updates/install', 'POST', { engine: g.id, dry: true });
  const ok = await ask({ title: `Replace this copy of ${g.name}?`, action: 'Replace', danger: true, wide: true,
    text: `Switchboard installs a fresh copy first. Only when the fresh copy starts is the old one removed: ${r.plan.say.charAt(0).toLowerCase()}${r.plan.say.slice(1)} If the install fails, the old copy stays.`,
    detail: h('ol', { class: 'upd-steps' }, (d.steps || []).map(s => h('li', {}, typeof s === 'string' ? s : s.say))) });
  if (!ok) return;
  const x = await esAct(g, c, 'replace'); toast(x.say);
}

// ---- where it shows: the Engines page, and the Engines count in the sidebar ----
const esBaseView = VIEWS.engines;
VIEWS.engines = () => {
  const page = esBaseView(); esLoad();
  const panel = esPanel(); const after = page.querySelector('.hw-line') || page.querySelector('.page-head');
  if (panel && after) after.after(panel);
  const headEl = page.querySelector('.page-head');
  if (headEl && ES.data && ES.data.at && !ES.data.scanning) headEl.append(h('button', { class: 'btn quiet es-rescan', title: `Last scanned ${esAgo(ES.data.at)}`, onclick: attempt(esScan) }, 'Scan this PC'));
  return page;
};
HOOKS.boot.push(() => { esLoad(true).then(() => { if (S.view === 'engines' && !sheetClose) renderMain(); }); });
