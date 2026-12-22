// Coding tools: the tools on this computer that can use RoundHouse, connecting each, and opening one with a local model for
// one session. Server side, and how to add a tool: lib/features/codingtoolspage.js.
{
  NAV.push(['codingtools', 'Coding tools']); NAV_MORE.splice(NAV_MORE.indexOf('accounts'), 0, 'codingtools');
  I.codingtools = 'M4 5h16v14H4Z|m8 10 3 2.5-3 2.5|M13 15h4';
  const CT = { data: null, error: null, open: new Set(), busy: null, box: null, asking: false };
  const tool = id => CT.data.tools.find(t => t.id === id);
  const STATE = { on: ['ready', 'Connected'], again: ['starting still', 'Needs connecting again'], off: ['', 'Not connected'], unknown: ['starting still', 'Could not tell'], hand: ['', 'Add it by hand'] };

  async function load(fresh) {
    if (CT.asking) return; CT.asking = true;
    try {
      if (!CT.data) { CT.data = await api('codingtools'); paint(); }
      CT.data = await api(`codingtools?wait=1${fresh ? '&fresh=1' : ''}`); CT.error = null;
    } catch (e) { CT.error = e instanceof TypeError ? 'RoundHouse does not answer. What is shown here may be old.' : e.message; } finally { CT.asking = false; }
    paint();
  }

  // ---- the table ----
  const press = (key, label, onclick, cls = 'btn') => h('button', { class: cls, type: 'button', 'data-k': key, onclick: e => { e.stopPropagation(); onclick(e); } }, label);
  function mainButton(t) {
    const k = `${t.id}:main`, say = (text, fn) => { const b = press(k, text, fn, 'btn go'); b.setAttribute('aria-label', `${text.replace('…', '')} ${t.name}`); return b; };
    if (CT.busy) { const b = say(CT.busy === t.id ? 'Working…' : t.state === 'on' ? 'Open…' : 'Connect…', () => {}); b.disabled = true; return b; }
    if (t.state === 'hand') return say('Show how…', () => handSheet(t));
    if (t.state === 'off' || t.state === 'again') return say(t.state === 'again' ? 'Connect again…' : 'Connect…', () => planSheet(t, true));
    if (t.state === 'on') return t.open ? say('Open…', () => openSheet(t)) : say('Disconnect…', () => planSheet(t, false));
    if (t.state === 'unknown') return say('Check again', () => recheck());
    const b = say('Connect…', () => {}); b.disabled = true; return b;
  }
  const recheck = () => { for (const t of CT.data.tools) t.state = null; paint(); return load(true); };
  function row(t) {
    const open = CT.open.has(t.id), toggle = () => { if (open) CT.open.delete(t.id); else CT.open.add(t.id); paint(); };
    const [dot, word] = STATE[t.state] || ['checking', 'Looking…'];
    return h('div', { class: `tbl-item${open ? ' open' : ''}`, role: 'rowgroup' },
      h('div', { class: 'tbl-row ct-row', role: 'row', onclick: rowClick(toggle) },
        rowName(t.name, { 'aria-expanded': String(open), 'data-k': `${t.id}:name`, onclick: e => { e.stopPropagation(); toggle(); } }),
        h('div', { class: 'c-state', role: 'cell' }, h('span', { class: 'state', title: t.why || '' }, h('span', { class: `dot ${dot}`, 'aria-hidden': 'true' }), word)),
        h('div', { class: 'c-gives', role: 'cell' }, t.gives),
        h('div', { class: 'c-acts', role: 'cell' }, mainButton(t))),
      open ? rowMore('', 4, details(t)) : null);
  }
  function details(t) {
    const p = t.plan || {}, on = t.state === 'on' || t.state === 'again';
    return [t.why ? h('p', { class: 'warn-text' }, t.why) : null,
      factList([['Version', t.version], ['Program', t.file, { mono: true, wide: true }], on && p.where ? ['Added to', p.where, { mono: /[\\/]/.test(p.where), wide: true }] : null]),
      h('div', { class: 'actions' },
        t.open ? press(`${t.id}:open`, 'Open with a local model…', () => openSheet(t)) : null,
        on ? press(`${t.id}:off`, 'Disconnect…', () => planSheet(t, false)) : null,
        press(`${t.id}:check`, 'Check again', () => recheck(), 'btn quiet'))];
  }
  function paint() {
    const box = CT.box; if (!box || !box.isConnected) return;
    if (!CT.data) { put(box, CT.error ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, CT.error), h('button', { class: 'btn', onclick: () => load() }, 'Try again')) : h('div', { class: 'card empty' }, 'Looking for your coding tools…')); return; }
    const at = document.activeElement, key = at && box.contains(at) && at.getAttribute('data-k');
    const here = CT.data.tools.filter(t => t.found), not = CT.data.tools.filter(t => !t.found);
    put(box, CT.error ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, CT.error), h('button', { class: 'btn', onclick: () => load() }, 'Try again')) : null,
      here.length ? h('div', { class: 'card tbl', role: 'table', 'aria-label': 'Coding tools on this computer' }, colHeads('ct-row', [['c-model', 'Tool'], ['c-state', 'RoundHouse in it'], ['c-gives', 'What you get in it'], ['c-acts', '']]), here.map(row))
        : h('div', { class: 'card empty' }, 'None of the coding tools RoundHouse knows is on this computer. Install one from its own page below, then check again.', h('div', {}, h('button', { class: 'btn', onclick: () => recheck() }, 'Check again'))),
      here.length ? h('p', { class: 'ct-note' }, 'Connecting adds RoundHouse\'s own tools. It never changes the model a tool uses or its sign-in.') : null,
      not.length ? [h('div', { class: 'section-title' }, 'Not on this computer'), h('ul', { class: 'ct-not' }, not.map(t => h('li', {}, h('span', {}, t.name), h('a', { href: t.page, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `Home page of ${t.name}` }, t.page.replace(/^https:\/\//, '')))))] : null);
    if (key) { const b = [...box.querySelectorAll('[data-k]')].find(x => x.getAttribute('data-k') === key); if (b) b.focus({ preventScroll: true }); }
  }

  // ---- connecting and disconnecting: what happens, before it does ----
  const lines = list => h('div', { class: 'cmd' }, list.join('\n'));
  const file = text => h('p', { class: 'ct-path mono' }, text);
  function planSheet(t, on) {
    const p = t.plan, verb = on ? (t.state === 'again' ? 'Connect again' : 'Connect') : 'Disconnect';
    const go1 = h('button', { class: 'btn primary big', disabled: on && !!t.missing, onclick: () => act(t, on) }, verb);
    const undo = p.undo.length ? [h('p', {}, on ? 'Press Disconnect on this page. RoundHouse then runs:' : null), lines(p.undo), p.undoFolders.length ? [h('p', {}, 'and deletes the folder it added:'), file(p.undoFolders.join('\n'))] : null] : [h('p', {}, on ? 'Press Disconnect on this page. RoundHouse then takes this one entry out of the file again:' : 'RoundHouse takes its one entry out of this file. The rest of the file stays as it is.'), file(p.undoEdits)];
    sheet({ title: `${verb} ${t.name}`, cls: 'ct-sheet', sub: on ? 'Nothing happens until you press the button.' : 'Takes away exactly what connecting added.',
      body: on ? [
        t.missing ? h('div', { class: 'notice warn' }, t.missing) : null,
        sheetHead('What is added'), h('p', {}, `${p.what}.`), h('p', {}, `What you get: ${t.gives[0].toLowerCase()}${t.gives.slice(1)}.`), p.entry ? h('div', { class: 'cmd' }, p.entry) : null,
        sheetHead('Where'), p.copies ? h('p', {}, p.copies) : null, /[\\/]/.test(p.where) ? file(p.where) : null,
        p.runs.length ? [h('p', {}, p.runs.length > 1 ? `RoundHouse runs ${t.name}\'s own commands:` : `RoundHouse runs ${t.name}\'s own command:`), lines(p.runs)] : h('p', {}, `RoundHouse adds the entry to the file and leaves the rest as it is, your comments too.${p.backup ? ` A copy of the file as it is now is kept beside it, named ${p.backup}.` : ''}`),
        p.note ? h('p', { class: 'warn-text' }, p.note) : null,
        sheetHead('How to undo it'), undo] : [sheetHead('What happens'), undo],
      foot: [h('div', { class: 'grow' }, `${t.name}\'s model and sign-in stay as they are.`), h('button', { class: 'btn big', onclick: closeSheet }, 'Cancel'), go1] });
  }
  async function act(t, on) {
    closeSheet(); CT.busy = t.id; paint();
    try { CT.data = await api(`codingtools/${on ? 'connect' : 'disconnect'}`, 'POST', { id: t.id }); toast(on ? `${t.name} is connected. If it is open, start it again.` : `${t.name} is disconnected`); }
    catch (e) { problem(on ? `${t.name} is not connected` : `${t.name} is still connected`, e.message); try { CT.data = await api('codingtools?wait=1'); } catch { /* said already */ } }
    finally { CT.busy = null; paint(); }
  }
  const problem = (title, text) => sheet({ title, cls: 'ct-sheet', body: [h('p', {}, text)], foot: [h('div', { class: 'grow' }), h('button', { class: 'btn primary big', onclick: closeSheet }, 'Close')] });
  function handSheet(t) {
    const x = t.plan.hand;
    sheet({ title: `Add RoundHouse to ${t.name}`, cls: 'ct-sheet', sub: `${t.name} has no command for this, and RoundHouse does not edit its file.`, body: [h('p', {}, x.where), h('div', { class: 'cmd ct-pre' }, x.text)],
      foot: [h('div', { class: 'grow' }), h('button', { class: 'btn primary big', onclick: () => copy(x.text) }, 'Copy')] });
  }

  // ---- opening one with a local model ----
  const contextOf = i => { const r = i.reported && i.reported.context, a = i.asked && i.asked.context; return r != null && a != null && i.reported.parallel > 1 && r * i.reported.parallel === a ? a : r != null ? r : a; };
  function choices() {
    const running = S.status.instances.filter(i => i.status === 'ready').map(i => ({ i, m: S.lib.models.find(m => m.id === i.model) })).filter(x => !x.m || x.m.category === 'chat' || !x.m.category)
      .map(({ i, m }) => ({ key: `i:${i.id}`, inst: i, m, text: `${i.modelName || i.alias}, running` }));
    const fits = S.lib.models.filter(m => m.category === 'chat' && !live().some(i => i.model === m.id) && enginesFor(m).some(e => e.found)).filter(m => { const f = fitOf(m); return f && (f.state === 'fits' || f.state === 'cpu'); })
      .sort((a, b) => b.size - a.size).map(m => ({ key: `m:${m.id}`, m, text: `${m.name}, not running yet` }));
    return [...running, ...fits];
  }
  function openSheet(t, chosen) {
    const list = choices(), needs = CT.data.needs, why = CT.data.noWindow || (t.openNeeds && t.state !== 'on' ? `Connect ${t.name} first: its plugin is what lets it use RoundHouse\'s models.` : null);
    let c = list.find(x => x.key === chosen) || list[0];
    if (!c) { sheet({ title: `Open ${t.name} with a local model`, cls: 'ct-sheet', body: [h('p', {}, 'No chat model is running, and none here fits this computer\'s memory by itself. Get a smaller one, or start one with settings of your own.')], foot: [h('div', { class: 'grow' }), h('button', { class: 'btn primary big', onclick: () => { closeSheet(); go('models'); } }, 'Open Models')] }); return; }
    const folder = h('input', { class: 'field mono', 'aria-label': 'Folder to work in', spellcheck: false, value: localStorage.getItem('sb.codingFolder') || '', placeholder: onLinux() ? '/home/you/project' : 'C:\\path\\to\\project', oninput: () => paintFoot() });
    const about = h('div', { class: 'ct-about', 'aria-live': 'polite' });
    const openBtn = h('button', { class: 'btn primary big', onclick: attempt(() => begin()) }, 'Open'), copyBtn = h('button', { class: 'btn big', onclick: attempt(async () => copy((await api('codingtools/command', 'POST', { id: t.id, instance: c.inst.id })).command)) }, 'Copy command');
    const sel = h('select', { class: 'field wide-field', 'aria-label': 'Model', onchange: e => { c = list.find(x => x.key === e.target.value) || c; paintAbout(); } }, list.map(x => h('option', { value: x.key, selected: x === c }, x.text)));
    const settings = () => { const m = c.m; keep(); openRun(m, c.inst ? c.inst.engine : null, { after: r => whenReady(t, r, null) }); };
    function paintAbout() {
      const n = c.inst ? contextOf(c.inst) : null;
      const btn = c.m ? h('button', { class: 'btn', type: 'button', onclick: settings }, 'Start settings') : null;
      put(about, c.inst ? (typeof n === 'number' && n < needs ? h('div', { class: 'notice warn' }, h('div', { class: 'grow' }, `This model runs with a context length of ${fmtNum(n)} tokens. A coding tool needs about ${fmtNum(needs)} or more, or it loses track of the work.`), btn)
          : h('p', { class: 'sheet-note' }, typeof n === 'number' ? `Context length ${fmtNum(n)} tokens.` : `The engine does not say how long the context is. A coding tool needs about ${fmtNum(needs)} tokens or more.`))
        : h('div', { class: 'ct-line' }, h('p', { class: 'sheet-note' }, `RoundHouse starts this model first. A coding tool needs a context length of about ${fmtNum(needs)} tokens or more.`), btn));
      paintFoot();
    }
    function paintFoot() { openBtn.disabled = !!why || !folder.value.trim(); openBtn.textContent = c.inst ? 'Open' : 'Start and open'; openBtn.title = why || (folder.value.trim() ? '' : 'Choose a folder first'); copyBtn.disabled = !c.inst || (t.openNeeds && t.state !== 'on'); copyBtn.title = c.inst ? '' : 'Start the model first'; }
    const keep = () => { if (folder.value.trim()) localStorage.setItem('sb.codingFolder', folder.value.trim()); };
    async function begin() {
      keep(); const where = folder.value.trim();
      if (c.inst) { openBtn.disabled = true; try { await api('codingtools/open', 'POST', { id: t.id, instance: c.inst.id, folder: where }); closeSheet(); toast(`${t.name} opens in a new window`); } finally { paintFoot(); } return; }
      const pick = pickEngine(c.m); openRun(c.m, pick && pick.engine.id, { auto: !!pick && !pick.hold, after: r => whenReady(t, r, where) });
    }
    const browse = attempt(async () => {
      const typed = () => askPath({ title: 'Type the folder path', text: 'RoundHouse cannot open a folder chooser here. Type or paste the full path of the folder to work in.', placeholder: folder.placeholder, action: 'Use this folder' });
      const r = S.status.system && S.status.system.canPick === false ? { manual: true } : await api('pick', 'POST', { kind: 'work' }); const p = r.path || (r.manual ? await typed() : null); if (p) { folder.value = p; paintFoot(); }
    });
    sheet({ title: `Open ${t.name} with a local model`, cls: 'ct-sheet', sub: `For this one session. ${t.name}\'s own settings and sign-in are not touched.`,
      body: [why ? h('div', { class: 'notice warn' }, why) : null, sheetHead('Model'), sel, about, sheetHead('Folder to work in'), h('div', { class: 'pathline' }, folder, h('button', { class: 'btn', type: 'button', onclick: browse }, 'Browse…')),
        h('p', { class: 'sheet-note ct-after' }, `Copy command gives you the same as text${onLinux() ? '' : ', for PowerShell'}, to run in a terminal yourself.`)],
      foot: [h('div', { class: 'grow' }), copyBtn, openBtn] });
    paintAbout();
  }
  // a model was started for it: open the tool once the model answers (where: the folder, or null to ask again)
  async function whenReady(t, r, where) {
    const id = r && r.instance && r.instance.id; if (!id) return;
    toast(`${t.name} opens when the model is ready`);
    for (;;) {
      const i = S.status.instances.find(x => x.id === id);
      if (i && i.status === 'ready') break;
      if (!i || i.status !== 'starting') { toast(`${i ? i.modelName : 'The model'} did not start, so ${t.name} was not opened. Running says why.`, true); return; }
      await new Promise(done => setTimeout(done, 1000));
    }
    if (!where) { if (!sheetClose) openSheet(t, `i:${id}`); return; }
    try { await api('codingtools/open', 'POST', { id: t.id, instance: id, folder: where }); toast(`${t.name} opens in a new window`); } catch (e) { toast(e.message, true); }
  }

  VIEWS.codingtools = () => {
    CT.box = h('div', { class: 'ct' }); setTimeout(() => { paint(); if (!CT.busy) load(); }, 0);
    return h('div', { class: 'page' }, head('Coding tools', 'Use your local models from the coding tools you already have.'), CT.box);
  };
}
