// Clean up: what engines left behind after a crash or a forced stop, on the Storage page. Files are listed by kind;
// engine programs still running that RoundHouse is not tracking are listed one by one, with their port and memory, and
// each can be ended. Nothing goes without the confirmation that lists it.
(() => {
  const CU = { data: null, at: 0, loading: false, error: null };
  const GROUPS = {
    unpacked: ['Unpacked program copies', 'KoboldCpp and other one-file programs unpack themselves into your temp folder on each start and delete the copy when they close normally. A crash or forced stop leaves it behind.'],
    'unpacked-other': ['Unpacked copies of other programs', 'Left in your temp folder by other one-file programs that are not running now. Safe to remove; they are not engines, so they are not chosen for you.'],
    runs: ['Run folders', 'Files RoundHouse wrote for a model start that is no longer running.'],
    partial: ['Unfinished engine updates', 'An update that stopped halfway. The engine you use is not affected.'],
    crash: ['Crash dumps and reports', 'Saved by Windows when an engine program crashed. Only useful for reporting the crash.'],
    hf: ['Unfinished Hugging Face downloads', 'Parts of model downloads an engine started and never finished.'],
    logs: ['Old engine logs', 'Logs of models that stopped more than a week ago.'],
    downloads: ['Unfinished model downloads', 'Downloads that stopped more than a week ago. Deleting means a new download starts from the beginning.'],
    'old-copy': ['Older engine versions', 'Copies an engine update replaced that RoundHouse does not remove by itself: it did not install them, or they hold files added since. Each is the folder shown, with everything in it. Once one is removed, Use previous version cannot go back to it.'],
    'old-leftover': ['Partly removed engine versions', 'What is left of an old engine copy whose removal stopped halfway. It no longer works as a copy of the engine.'],
  };
  // groups whose items are each chosen on their own, never all at once (each is a whole engine copy)
  const ONE_BY_ONE = new Set(['old-copy', 'old-leftover']);
  const facts = f => [size(f.bytes), f.count != null ? `${f.count} file${f.count === 1 ? '' : 's'}` : null, f.path].filter(Boolean).join(' · ');
  const size = n => (n >= 1e9 ? gb(n) : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n > 0 ? `${Math.max(1, Math.round(n / 1e3))} KB` : '0 MB');
  const when = t => { const m = (Date.now() - t) / 60000; return m < 1 ? 'just now' : m < 60 ? `${Math.round(m)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

  async function load(force) {
    if (CU.loading) return; CU.loading = true; CU.at = Date.now();
    try { CU.data = await api('cleanup'); CU.error = null; } catch (e) { CU.error = e.message; }
    CU.loading = false;
    if (S.view === 'disk' && !sheetClose) renderMain();
    if (force) toast('Checked again');
  }

  const groupsOf = D => {
    const g = new Map();
    for (const f of D.files) { if (!g.has(f.group)) g.set(f.group, []); g.get(f.group).push(f); }
    return [...g.entries()].sort((a, b) => Object.keys(GROUPS).indexOf(a[0]) - Object.keys(GROUPS).indexOf(b[0]));
  };
  const progTitle = x => x.kind === 'docker' ? `${x.name} (Docker container)` : x.kind === 'wsl' ? `${x.engine} inside WSL` : `${x.engine} (${x.name})`;
  function progFacts(x) {
    const bits = [];
    if (x.ports && x.ports.length) bits.push(`port ${x.ports.join(', ')}`);
    if (x.gpu) bits.push(`${size(x.gpu)} of GPU memory`);
    if (x.memory) bits.push(`${size(x.memory)} of memory`);
    if (x.count > 1) bits.push(`${x.count} processes`);
    if (x.kind === 'docker') bits.push(x.status);
    if (x.kind === 'wsl' && x.startedAt) bits.push(`running since ${when(x.startedAt)}`);
    return bits.join(' · ');
  }
  function progWho(x) {
    if (x.fromRoundHouse) return h('span', { class: 'chip warn' }, 'Left by RoundHouse');
    if (x.kind === 'wsl') return h('span', { class: 'chip' }, 'Not started by RoundHouse as far as it knows');
    if (x.startedBy) return h('span', { class: 'chip' }, `Started by ${x.startedBy}, still running`);
    return h('span', { class: 'chip warn' }, 'What started it has ended');
  }

  async function endOne(x) {
    const yours = !x.fromRoundHouse && x.startedBy;
    if (!await ask({ title: `End ${progTitle(x)}?`, danger: true, action: x.kind === 'docker' ? 'Remove container' : 'End it',
      text: yours ? `RoundHouse did not start this. ${x.startedBy} did, and it is still running, so this may be something you use on purpose. Ending it stops whatever model it serves.`
        : 'RoundHouse is not tracking this program, so nothing uses it through RoundHouse. Ending it frees its port and memory. Models and settings are not touched.' })) return;
    const r = await api('cleanup/run', 'POST', { keys: [x.key] });
    toast(r.failed.length ? `Could not end it: ${r.failed[0].why || 'it is still running'}` : r.done ? 'Ended' : 'It had already ended', !!r.failed.length);
    load();
  }

  async function cleanUp(e) {
    const b = e && e.currentTarget; if (b) { b.disabled = true; b.textContent = 'Looking…'; }
    let D; try { D = await api('cleanup'); } finally { if (b && b.isConnected) { b.disabled = false; b.textContent = 'Clean up…'; } }
    CU.data = D;
    const groups = groupsOf(D).filter(([g]) => !ONE_BY_ONE.has(g)).map(([g, fs]) => ({ g, fs, on: fs.some(f => f.checked && !f.inUse), free: fs.filter(f => !f.inUse) }));
    const singles = D.files.filter(f => ONE_BY_ONE.has(f.group) && !f.inUse).map(f => ({ f, on: !!f.checked }));
    const progs = D.programs.map(x => ({ x, on: !!x.checked }));
    if (!groups.some(g => g.free.length) && !progs.length && !singles.length) { toast('Nothing left over'); return load(); }
    const box = h('div', { class: 'cu-pick' },
      groups.filter(g => g.free.length).map(g => h('label', { class: 'cu-opt' }, h('input', { type: 'checkbox', checked: g.on, onchange: e => { g.on = e.target.checked; } }),
        h('div', { class: 'grow' }, h('b', {}, (GROUPS[g.g] || [g.g])[0]), h('small', {}, `${g.free.length} item${g.free.length === 1 ? '' : 's'} · ${size(g.free.reduce((a, f) => a + f.bytes, 0))}`)))),
      singles.map(x => h('label', { class: 'cu-opt' }, h('input', { type: 'checkbox', checked: x.on, onchange: e => { x.on = e.target.checked; } }),
        h('div', { class: 'grow' }, h('b', {}, x.f.label), h('small', { class: 'mono', title: x.f.path }, facts(x.f)), x.f.note ? h('small', {}, x.f.note) : null))),
      progs.map(p => h('label', { class: 'cu-opt' }, h('input', { type: 'checkbox', checked: p.on, onchange: e => { p.on = e.target.checked; } }),
        h('div', { class: 'grow' }, h('b', {}, `End ${progTitle(p.x)}`), h('small', {}, [progFacts(p.x), p.x.fromRoundHouse ? 'left by RoundHouse' : p.x.startedBy ? `started by ${p.x.startedBy}, which is still running` : 'what started it has ended'].filter(Boolean).join(' · ')))))) ;
    if (!await ask({ title: 'Clean up leftovers?', wide: true, safe: true, danger: true, action: 'Clean up', detail: box,
      text: singles.length ? 'Files go permanently. Anything still in use is skipped. An older engine version you tick goes with everything in its folder, including any settings or files kept there.' : 'Files go permanently. Anything still in use is skipped. Your models and settings are not touched.' })) return;
    const keys = [...groups.filter(g => g.on).flatMap(g => g.free.map(f => f.key)), ...singles.filter(x => x.on).map(x => x.f.key), ...progs.filter(p => p.on).map(p => p.x.key)];
    if (!keys.length) { toast('Nothing was chosen'); return; }
    const r = await api('cleanup/run', 'POST', { keys });
    toast(r.failed.length ? `${r.done} cleaned, ${size(r.freed)} freed. ${r.failed.length} could not be removed (in use).` : `${r.done} cleaned, ${size(r.freed)} freed`, !!r.failed.length);
    load(); if (typeof dkLoad === 'function') dkLoad();
    if (singles.some(x => x.on) && window.SBOldCopiesChanged) window.SBOldCopiesChanged();
  }

  function card() {
    if (!CU.loading && Date.now() - CU.at > 15000) load();
    const D = CU.data;
    const title = h('div', { class: 'section-title' }, 'Left over after crashes');
    if (!D) return [title, h('div', { class: 'card rows' }, h('div', {}, h('small', { class: 'grow' }, CU.error || 'Looking…')))];
    const groups = groupsOf(D);
    const fileBytes = D.files.filter(f => !f.inUse).reduce((a, f) => a + f.bytes, 0);
    const count = D.files.filter(f => !f.inUse).length + D.programs.length;
    const auto = h('input', { type: 'checkbox', class: 'switch', checked: D.auto, 'aria-label': 'Clean up by itself',
      onchange: attempt(async e => { const want = e.target.checked; try { await api('cleanup/settings', 'POST', { auto: want }); D.auto = want; toast(`Clean up by itself: ${want ? 'on' : 'off'}`); } catch (err) { e.target.checked = !want; throw err; } }) });
    const lr = D.lastRun;
    return [title,
      h('div', { class: 'card rows cu' },
        h('div', {}, h('div', { class: 'grow' }, h('div', {}, count ? `${count} thing${count === 1 ? '' : 's'} left over${fileBytes ? ` · ${size(fileBytes)} of files` : ''}` : 'Nothing left over'),
          h('small', {}, `Checked ${when(D.at)}. Looks for files and programs engines leave behind when they crash or are stopped forcefully.`)),
          h('button', { class: 'btn', disabled: CU.loading, onclick: () => load(true) }, CU.loading ? 'Checking…' : 'Check again'),
          count ? h('button', { class: 'btn primary', onclick: attempt(cleanUp) }, 'Clean up…') : null),
        D.programs.map(x => h('div', { class: 'cu-prog' },
          h('div', { class: 'grow' }, h('div', { class: 'cu-name' }, h('span', { class: 't', title: x.exe || x.name }, progTitle(x)), progWho(x)), h('small', {}, progFacts(x) || 'Still running')),
          h('button', { class: 'btn danger', onclick: attempt(() => endOne(x)) }, x.kind === 'docker' ? 'Remove…' : 'End…'))),
        groups.map(([g, fs]) => {
          const free = fs.filter(f => !f.inUse), busy = fs.length - free.length;
          if (ONE_BY_ONE.has(g)) return [h('div', {}, h('div', { class: 'grow' }, h('div', {}, (GROUPS[g] || [g])[0]), h('small', {}, (GROUPS[g] || ['', ''])[1]))),
            fs.map(f => h('div', {}, h('div', { class: 'grow' }, h('div', {}, f.label, h('span', { class: 'cu-size' }, ` · ${size(f.bytes)}`)),
              h('small', { class: 'mono', title: f.path }, f.inUse ? `${facts(f)} · in use right now, so it stays` : facts(f)), f.note ? h('small', {}, f.note) : null)))];
          return h('div', {}, h('div', { class: 'grow' }, h('div', {}, (GROUPS[g] || [g])[0], h('span', { class: 'cu-size' }, free.length ? ` · ${free.length} · ${size(free.reduce((a, f) => a + f.bytes, 0))}` : '')),
            h('small', {}, (GROUPS[g] || ['', ''])[1], busy ? ` ${busy} in use right now, so ${busy === 1 ? 'it stays' : 'they stay'}.` : '')));
        }),
        h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Clean up by itself'),
          h('small', {}, 'Removes unpacked engine copies, run folders and unfinished updates when RoundHouse starts, after an engine fails, and once a day. Programs, crash reports and downloads are left for you to decide.',
            lr ? ` Last: ${when(lr.at)}, ${lr.done} removed, ${size(lr.freed)} freed.` : '')), auto)),
    ];
  }

  window.SBCleanup = { card, load };
})();
