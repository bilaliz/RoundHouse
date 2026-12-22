// The RoundHouse icon on the desktop: one line on Home the first time (and once to say that it was made), and the
// "Desktop icon" and "Version" lines in Settings.
{
  const D = { ask: null, line: null, seen: null };
  const act = (what, done) => attempt(async () => { const r = await api(`desktopicon/${what}`, 'POST'); D.ask = r.ask; paintLine(); if (done) toast(done); return r; });
  function paintLine() {
    if (!D.line) return;
    D.line.hidden = !D.ask;
    if (D.ask === 'offer') {
      put(D.line, h('span', { class: 'grow' }, 'Put a RoundHouse icon on your desktop'),
        h('button', { class: 'btn quiet', onclick: act('refuse') }, 'No thanks'), h('button', { class: 'btn primary', onclick: act('add', 'The icon is on your desktop') }, 'Add it'));
    } else if (D.ask === 'made') {
      put(D.line, h('span', { class: 'grow' }, 'RoundHouse put an icon on your desktop, to open it with a double-click'),
        h('button', { class: 'btn quiet', onclick: act('remove', 'The icon is gone. Settings can add it again.') }, 'Remove it'), h('button', { class: 'btn', onclick: act('keep') }, 'Keep it'));
    } else put(D.line);
    // the server is told once that this was really on screen
    if (D.ask && D.seen !== D.ask && D.line.isConnected && !document.hidden) { D.seen = D.ask; api('desktopicon/seen', 'POST').catch(() => { D.seen = null; }); }
  }
  // Home is drawn by its own feature, loaded after this one: the line is put on top of it once everything is here
  HOOKS.boot.push(() => {
    const home = VIEWS.home; if (!home) return;
    VIEWS.home = (...a) => { const page = home(...a); D.line = h('div', { class: 'di-line', role: 'status', hidden: true }); page.prepend(D.line); setTimeout(paintLine, 0); return page; };
    D.ask = (((S.status || {}).features || {}).desktopicon || {}).ask || null;
  });
  HOOKS.poll.push(st => {
    const ask = ((st.features || {}).desktopicon || {}).ask || null;
    if (ask !== D.ask) { D.ask = ask; paintLine(); } else if (ask && D.seen !== ask) paintLine();
  });

  HOOKS.settings.push(() => {
    const iconRow = h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Desktop icon'), h('small', {}, 'Looking at your desktop…')));
    const verRow = h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Version'), h('small', {}, 'Reading…')));
    const change = (what, done) => attempt(async e => { const b = e.currentTarget; b.disabled = true; try { const r = await api(`desktopicon/${what}`, 'POST'); D.ask = r.ask; paintIcon(r); toast(done); } finally { b.disabled = false; } });
    function paintIcon(r) {
      put(iconRow, h('div', { class: 'grow' }, h('div', {}, 'Desktop icon'),
        h('small', { title: r.path || '' }, !r.can ? r.why : r.on ? 'On your desktop. A double-click opens RoundHouse, and starts it first if it is not running.'
          : r.problem ? `RoundHouse could not make it: ${r.problem}` : 'Not on your desktop. With it, a double-click opens RoundHouse.')),
      !r.can ? null : r.on ? h('button', { class: 'btn', onclick: change('remove', 'The icon is gone') }, 'Remove icon') : h('button', { class: 'btn', onclick: change('add', 'The icon is on your desktop') }, 'Add icon'));
    }
    function paintVersion(v, r) {
      const git = v.kind === 'git', installed = !git && v.kind !== 'folder';
      const say = !r ? 'RoundHouse asks GitHub only when you press the button.' : !r.latest ? 'No version has been published for download yet.' : !r.newer ? `This is the newest version.`
        : `Version ${r.latest} is available. ${git ? 'Run git pull in the RoundHouse folder, then start RoundHouse again.' : installed ? 'Download it from its page and open it: it updates this copy and keeps your settings.' : 'Download it from its page. Your settings are kept.'}`;
      const check = attempt(async e => { const b = e.currentTarget; b.disabled = true; try { paintVersion(v, await api('appupdate/check', 'POST')); } finally { b.disabled = false; } });
      put(verRow, h('div', { class: 'grow' }, h('div', {}, `RoundHouse ${v.version}`), h('small', {}, say)),
        r && r.newer ? h('a', { class: 'btn', href: r.page, target: '_blank', rel: 'noopener noreferrer' }, 'Open release page') : h('button', { class: 'btn', onclick: check }, 'Check for updates'));
    }
    api('desktopicon').then(paintIcon).catch(e => put(iconRow, h('div', { class: 'grow' }, h('div', {}, 'Desktop icon'), h('small', {}, e.message))));
    api('appupdate').then(v => paintVersion(v)).catch(e => put(verRow, h('div', { class: 'grow' }, h('div', {}, 'Version'), h('small', {}, e.message))));
    return h('div', { class: 'di-set' }, h('div', { class: 'section-title' }, 'Icon and version'), h('div', { class: 'card rows' }, iconRow, verRow));
  });
}
