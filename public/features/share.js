// "Share": a result as a post, ready to go out on Reddit, X, Bluesky, Threads or LinkedIn, and as a picture. The person
// sees and may change every word first, and posts it themselves on the site that opens: RoundHouse sends nothing anywhere
// and asks for no account. What a post says is public/features/share-core.js. A page gives its result in that form:
// SBShare.button(() => SBShareCore.ofCompare(run)).
(() => {
  const core = () => window.SBShareCore;
  const kept = (k, v) => { try { if (v === undefined) return localStorage.getItem(`sb.share.${k}`); localStorage.setItem(`sb.share.${k}`, v); } catch { /* not kept */ } return null; };

  // ---------- the picture: the bars of the result, drawn in the colours the app has now ----------
  const W = 1200, MOST = 8;
  function draw(canvas, r, machine) {
    const g = canvas.getContext && canvas.getContext('2d'); if (!g) return;
    const rows = r.bars.rows.slice(0, MOST), rest = r.bars.rows.length - rows.length, top = 168, step = Math.min(88, 403 / rows.length), H = Math.max(440, Math.round(top + step * rows.length + 104));   // at most 1200 x 675
    canvas.width = W; canvas.height = H;
    const css = getComputedStyle(document.documentElement), c = n => css.getPropertyValue(n).trim(), body = c('--font') || 'sans-serif', display = c('--display') || body;
    const font = (size, weight = 400, face = body) => { g.font = `${weight} ${size}px ${face}`; };
    const fit = (text, w) => { let t = String(text); if (g.measureText(t).width <= w) return t; while (t.length > 1 && g.measureText(`${t}…`).width > w) t = t.slice(0, -1); return `${t.trimEnd()}…`; };
    const write = (text, x, y, color, w = W, align = 'left') => { g.fillStyle = c(color); g.textAlign = align; g.fillText(fit(text, w), x, y); };
    const box = (x, y, w, h_, rad, color) => { g.fillStyle = c(color); g.beginPath(); g.roundRect(x, y, Math.max(w, 1), h_, rad); g.fill(); };
    const m = machine ? core().machineOf(r.machine) : null, pad = 56;
    g.textBaseline = 'alphabetic'; g.fillStyle = c('--surface'); g.fillRect(0, 0, W, H);
    font(40, 600, display); const both = r.models.join(' and '); write(r.models.length === 1 || (r.models.length === 2 && g.measureText(both).width <= W - pad * 2) ? both : `${r.models.length} local models`, pad, 92, '--text', W - pad * 2);
    font(22); write(`${r.bars.unit[0].toUpperCase()}${r.bars.unit.slice(1)}${rest ? `, best ${rows.length} of ${r.bars.rows.length}` : ''}`, pad, 130, '--text-2', W - pad * 2);
    const thick = Math.min(32, step * 0.42), labelW = 440, x0 = pad + labelW, barW = W - pad - x0 - 130, most = r.bars.most || Math.max(...rows.map(x => x.value)) || 1;
    const color = seriesOf(r.bars.rows.map(x => x.id));
    rows.forEach((x, i) => {
      const mid = top + step * i + step / 2, own = /var\((--[\w-]+)\)/.exec(color(x.id));
      font(22, 500); write(x.sub ? x.main : x.main || x.label, pad, x.sub ? mid - 3 : mid + 8, '--text', labelW - 24); if (x.sub) { font(18); write(x.sub, pad, mid + 20, '--text-2', labelW - 24); }
      const w = Math.max(3, barW * Math.min(1, x.value / most)); box(x0, mid - thick / 2, w, thick, [0, 4, 4, 0], own ? own[1] : '--c1');
      font(24, 600, display); write(x.text, x0 + w + 14, mid + 8, '--text', 110);
    });
    g.fillStyle = c('--line'); g.fillRect(pad, H - 84, W - pad * 2, 1);
    font(20, 600, display); const mark = 'Measured with RoundHouse', mw = g.measureText(mark).width; write(mark, W - pad, H - 44, '--text', W, 'right');
    font(20); if (m) write(m.text, pad, H - 44, '--text-2', W - pad * 2 - mw - 32);
  }
  const png = canvas => new Promise((ok, no) => canvas.toBlob(b => (b ? ok(b) : no(new Error('The picture could not be made.'))), 'image/png'));

  // ---------- the window ----------
  function open(r) {
    if (!r) return toast('There is nothing measured to share yet.', true);
    const C = core(), back = document.activeElement, hasMachine = !!C.machineOf(r.machine);
    const F = { machine: hasMachine, tab: 'reddit', title: C.titleOf(r, hasMachine), text: C.longPost(r, hasMachine), short: C.shortPost(r, hasMachine), shortOwn: false, sub: kept('sub') ?? C.SUBS[0] };
    const canvas = h('canvas', { class: 'sh-pic', role: 'img', 'aria-label': `A bar chart of ${r.bars.unit}: ${r.bars.rows.map(x => `${x.label} ${x.text}`).join(', ')}` });
    const said = h('p', { class: 'sh-said', role: 'status' });
    const form = h('div', { class: 'sh-form' });
    const name = r.models[0].replace(/[^\w.-]+/g, '-').slice(0, 60) || 'result';
    // the text is copied too: a site that ignores the words in the address still gets them with one paste
    const go = (site, text, paste) => () => { navigator.clipboard.writeText(text()).catch(() => {});
      put(said, paste() ? `${site} is open and your text is copied. Paste it there, look it over, and post it.` : `${site} is open with your text. If it is missing there, paste it: it is copied. Nothing is public until you post it.`); };
    const field = (label, ctl, note) => h('label', { class: 'sh-field' }, h('span', {}, label), ctl, note || null);

    function reddit() {
      const link = h('a', { class: 'btn primary', target: '_blank', rel: 'noopener noreferrer', onclick: go('Reddit', () => F.text, () => !link.href.includes('&text=')) }, 'Open on Reddit');
      const count = h('small', {}), where = h('small', {});
      const relink = () => { link.href = C.redditLink(F.sub, F.title, F.text); count.textContent = `${F.title.length} of 300 letters`; count.className = F.title.length > 300 ? 'sh-over' : '';
        const s = C.subOf(F.sub); where.textContent = s ? `Opens r/${s}. Read its rules first: some ask for a flair.` : F.sub.trim() ? 'That is not a community name. You can choose one on Reddit.' : 'You choose the community on Reddit.'; };
      const sub = h('input', { class: 'field', value: F.sub, spellcheck: false, 'aria-label': 'Community', oninput: e => { F.sub = e.target.value; kept('sub', F.sub); relink(); } });
      const title = h('textarea', { class: 'field sh-title', rows: 3, 'aria-label': 'Title', oninput: e => { F.title = e.target.value.replace(/\n/g, ' '); relink(); } }); title.value = F.title;
      const text = h('textarea', { class: 'field sh-text', rows: 14, 'aria-label': 'Post', oninput: e => { F.text = e.target.value; relink(); } }); text.value = F.text;
      relink();
      return [field('Community', combo(sub, C.SUBS.map(s => [s, '']), v => { sub.value = v; F.sub = v; kept('sub', v); relink(); }, { label: 'the community' }), where), field('Title', title, count), field('Post', text),
        h('div', { class: 'sh-go' }, link, h('button', { class: 'btn', onclick: () => copy(F.text) }, 'Copy post'))];
    }
    function short() {
      const links = C.SITES.map(s => { const a = h('a', { class: 'btn', target: '_blank', rel: 'noopener noreferrer', onclick: go(s.name, () => F.short, () => !!s.paste) }, `Open on ${s.name}`); return { s, a }; });
      const count = h('small', {});
      const relink = () => { const over = links.filter(({ s }) => C.lengthOn(s, F.short) > s.most).map(({ s }) => s.name); for (const { s, a } of links) a.href = s.link(F.short);
        count.textContent = over.length ? `Too long for ${over.join(', ')}` : 'Short enough for every site here'; count.className = over.length ? 'sh-over' : ''; };
      const text = h('textarea', { class: 'field sh-text', rows: 9, 'aria-label': 'Short post', oninput: e => { F.short = e.target.value; F.shortOwn = true; relink(); } }); text.value = F.short; relink();
      return [field('Post', text, count), h('div', { class: 'sh-go' }, links.map(l => l.a), h('button', { class: 'btn', onclick: () => copy(F.short) }, 'Copy post'))];
    }
    const paint = () => { put(form, F.tab === 'reddit' ? reddit() : short()); put(said); };
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Kind of post' }, [['reddit', 'Reddit thread'], ['short', 'Short post']].map(([v, t]) => h('button', { class: F.tab === v ? 'on' : '', 'aria-pressed': String(F.tab === v),
      onclick: e => { F.tab = v; [...seg.children].forEach(b => { b.classList.toggle('on', b === e.currentTarget); b.setAttribute('aria-pressed', String(b === e.currentTarget)); }); paint(); } }, t)));
    const own = h('label', { class: 'sh-own' }, h('input', { type: 'checkbox', class: 'switch', checked: F.machine, disabled: !hasMachine, onchange: e => {
      F.machine = e.target.checked; Object.assign(F, C.withMachine(r, F.machine, F)); if (!F.shortOwn) F.short = C.shortPost(r, F.machine); draw(canvas, r, F.machine); paint(); } }),
      h('span', {}, h('b', {}, 'Say what computer it ran on'), h('small', {}, hasMachine ? C.machineOf(r.machine).text : 'Not noted with this result. Readers will ask, so add your graphics card to the post yourself.')));
    const file = async () => new File([await png(canvas)], `${name}.png`, { type: 'image/png' });
    const canSend = (() => { try { return !!navigator.canShare && navigator.canShare({ files: [new File([''], 'a.png', { type: 'image/png' })] }); } catch { return false; } })();
    const picture = h('section', { class: 'sh-picture' }, h('h3', {}, 'Picture'), canvas, h('div', { class: 'sh-go' },
      h('button', { class: 'btn', onclick: attempt(async () => { await navigator.clipboard.write([new ClipboardItem({ 'image/png': png(canvas) })]); toast('Picture copied. Paste it into your post.'); }) }, 'Copy picture'),
      h('button', { class: 'btn', onclick: attempt(async () => { const a = h('a', { href: URL.createObjectURL(await png(canvas)), download: `${name}.png` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); }) }, 'Save picture'),
      canSend ? h('button', { class: 'btn', title: 'Send the picture and the short post through an app on this computer', onclick: attempt(async () => { try { await navigator.share({ files: [await file()], text: F.short }); } catch (e) { if (e.name !== 'AbortError') throw e; } }) }, 'Send to an app') : null));
    paint();
    sheet({ title: 'Share this result', sub: 'Read it through and change what you like. RoundHouse posts nothing itself: you post it on the site that opens.', wide: true, cls: 'sh-sheet',
      body: [seg, own, form, said, picture], onclose: () => { if (back && back.isConnected) back.focus({ preventScroll: true }); } });
    draw(canvas, r, F.machine);
  }
  const button = (get, cls = 'btn') => h('button', { class: cls, type: 'button', title: 'Post it on Reddit or another site, or save it as a picture', onclick: attempt(async () => open(await get())) }, 'Share');
  window.SBShare = { open, button, draw };
})();
