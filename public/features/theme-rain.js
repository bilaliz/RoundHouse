// Falling code behind the sidebar, for a ready-made theme that has "rain" (theme-core.js). Only drawing: the words in the
// sidebar stay on top of it, and next to them it is dim enough to read them (test/unit/theme.test.js measures that).
// It costs next to nothing beside a running model: about nine small pictures a second, none while the window is out of
// sight, and one that stands still for a person who asked their computer for less motion or chose that in Settings.
{
  const STEP = 110, CELL = 14, LOOK = 18;                                       // milliseconds a step, size of a sign, steps between looks at where the words are
  let box = null, cv = null, g = null, spec = null, moving = true, timer = 0, cols = [], wide = 0, high = 0, signs = null, sized = null, open = [];
  const calm = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

  // half-width katakana where this computer has them (a missing letter is the same box for each), else letters and figures
  function alphabet() {
    const kana = Array.from({ length: 45 }, (_, i) => String.fromCharCode(0xff71 + i)), plain = [...'0123456789ZTHELXKYV:=*+<>'];
    const c = document.createElement('canvas'); c.width = c.height = 20; const d = c.getContext('2d', { willReadFrequently: true }); d.font = '16px monospace';
    const seen = s => { d.clearRect(0, 0, 20, 20); d.fillText(s, 1, 16); return d.getImageData(0, 0, 20, 20).data.join(); };
    return seen(kana[0]) === seen(kana[4]) ? plain : [...kana, ...plain];
  }
  const any = () => signs[Math.floor(Math.random() * signs.length)];
  const drop = (c, rows, anywhere) => { c.at = anywhere ? Math.floor(Math.random() * rows * 1.4) : -Math.floor(Math.random() * 14); c.long = 12 + Math.floor(Math.random() * 22); c.slow = Math.random() < 0.4 ? 2 : 1; return c; };

  function size() {
    const side = box.parentElement; wide = side.clientWidth; high = side.clientHeight; if (!wide || !high) return false;
    const dpr = Math.min(2, window.devicePixelRatio || 1); cv.width = Math.round(wide * dpr); cv.height = Math.round(high * dpr); cv.style.width = `${wide}px`; cv.style.height = `${high}px`; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const rows = Math.ceil(high / CELL), n = Math.floor(wide / CELL); cols = Array.from({ length: n }, (_, i) => cols[i] || drop({ signs: [] }, rows, true));
    for (const c of cols) c.signs = Array.from({ length: rows }, (_, r) => c.signs[r] || any());
    return true;
  }
  // How bright a sign may be at each place, 0 to 1: dim behind words and pictures, bright where the sidebar holds nothing
  function look() {
    const side = box.parentElement, at = side.getBoundingClientRect(), z = at.width / side.offsetWidth || 1; const busy = [];
    const add = r => { if (r.width && r.height) busy.push([(r.left - at.left) / z, (r.top - at.top) / z, (r.right - at.left) / z, (r.bottom - at.top) / z]); };
    const w = document.createTreeWalker(side, NodeFilter.SHOW_TEXT), range = document.createRange();
    for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.trim()) { range.selectNodeContents(n); for (const r of range.getClientRects()) add(r); }
    for (const e of side.querySelectorAll('svg, img, input, .address')) add(e.getBoundingClientRect());
    open = cols.map((c, i) => c.signs.map((_, r) => { const x = i * CELL, y = r * CELL; const near = d => busy.some(([l, t, rt, b]) => x + CELL > l - d && x < rt + d && y + CELL > t - d && y < b + d); return near(5) ? 0 : near(18) ? 0.4 : 1; }));
  }
  let tick = 0;
  function draw(step) {
    if (tick % LOOK === 0 || !step) look();
    g.clearRect(0, 0, wide, high); g.font = `${CELL - 1}px monospace`; g.textAlign = 'center'; tick++;
    cols.forEach((c, i) => {
      const rows = c.signs.length;
      if (step && tick % c.slow === 0) { c.at++; if (c.at >= 0 && c.at < rows) c.signs[c.at] = any(); if (Math.random() < 0.25) c.signs[Math.floor(Math.random() * rows)] = any(); if (c.at - c.long > rows) drop(c, rows); }
      for (let k = 0; k < c.long; k++) {
        const r = c.at - k; if (r < 0 || r >= rows) continue; const lit = (open[i] || [])[r] || 0;
        // dim first, bright over it as far as the place is clear of words
        const x = i * CELL + CELL / 2, y = r * CELL + CELL - 2, fade = 1 - k / c.long; g.save(); g.translate(x, y); g.scale(-1, 1);
        g.globalAlpha = fade; g.fillStyle = spec.dim; g.fillText(c.signs[r], 0, 0);
        if (lit) { g.globalAlpha = fade * lit; g.fillStyle = k ? spec.bright : spec.head; g.fillText(c.signs[r], 0, 0); }
        g.restore();
      }
    });
  }
  function run() {
    clearInterval(timer); timer = 0; if (!cv || document.hidden) return; draw(false);
    if (moving && !calm()) timer = setInterval(() => draw(true), STEP);
  }
  function off() { clearInterval(timer); timer = 0; if (sized) sized.disconnect(); if (box) box.remove(); box = cv = g = sized = null; cols = []; }

  // spec: { dim, bright, head } or nothing; move: false stands still
  function set(next, move) {
    const same = JSON.stringify(next || null) === JSON.stringify(spec) && move === moving; if (same && !!box === !!next) return;
    spec = next || null; moving = move; if (!spec) return off();
    if (!box) {
      const side = document.querySelector('.sidebar'); if (!side) return;
      const c = document.createElement('canvas'); g = c.getContext && c.getContext('2d'); if (!g) return;
      cv = c; box = document.createElement('div'); box.className = 'th-rain'; box.setAttribute('aria-hidden', 'true'); box.append(cv); side.prepend(box);
      signs = signs || alphabet(); size();
      if (window.ResizeObserver) { sized = new ResizeObserver(() => { if (cv && size()) draw(false); }); sized.observe(side); }
    }
    run();
  }
  document.addEventListener('visibilitychange', run);
  try { matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', run); } catch { /* an old browser */ }
  window.SBRain = { set };
}
