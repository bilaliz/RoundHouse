'use strict';
// Draws the icon files from public/icon.svg (installer/icons/icon-small.svg for 24 pixels and less, where the full
// drawing blurs). Run it after changing either, and commit what it writes:
//   node scripts/make-icons.js --browser <path to Edge, Chrome or Chromium>
// public/icon.ico (16 to 256), public/icon.icns (macOS), installer/icons/roundhouse-<size>.png (Linux packages).
// The browser only turns the drawing into pixels; the .ico and .icns containers are put together here.
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ROOT = path.join(__dirname, '..');
const SIZES = [16, 20, 24, 32, 48, 64, 128, 256, 512, 1024];

// ---- the containers ----
// An .ico: a directory, then each picture. Up to 64 pixels as a plain bitmap, which every reader knows; larger as PNG.
function ico(list) {
  const pics = list.map(({ size, rgba, png }) => {
    if (size > 64) return png;
    const mask = Math.ceil(size / 32) * 4; const b = Buffer.alloc(40 + size * size * 4 + mask * size);
    b.writeUInt32LE(40, 0); b.writeInt32LE(size, 4); b.writeInt32LE(size * 2, 8); b.writeUInt16LE(1, 12); b.writeUInt16LE(32, 14); b.writeUInt32LE(size * size * 4 + mask * size, 20);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {      // rows from the bottom up, blue first
      const from = ((size - 1 - y) * size + x) * 4, to = 40 + (y * size + x) * 4;
      b[to] = rgba[from + 2]; b[to + 1] = rgba[from + 1]; b[to + 2] = rgba[from]; b[to + 3] = rgba[from + 3];
      if (rgba[from + 3] < 128) b[40 + size * size * 4 + y * mask + (x >> 3)] |= 0x80 >> (x & 7);
    }
    return b;
  });
  const head = Buffer.alloc(6 + 16 * list.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(list.length, 4);
  let at = head.length;
  list.forEach(({ size }, i) => { const o = 6 + 16 * i; head[o] = size & 255; head[o + 1] = size & 255; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(pics[i].length, o + 8); head.writeUInt32LE(at, o + 12); at += pics[i].length; });
  return Buffer.concat([head, ...pics]);
}
// An .icns: "icns", the whole length, then type, length and PNG for each size (ic11 to ic14 and ic10 are the "@2x" ones).
function icns(png) {
  const parts = [['icp4', 16], ['icp5', 32], ['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]].map(([type, size]) => {
    const h = Buffer.alloc(8); h.write(type, 0, 'latin1'); h.writeUInt32BE(png(size).length + 8, 4); return Buffer.concat([h, png(size)]);
  });
  const h = Buffer.alloc(8); h.write('icns', 0, 'latin1'); h.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4); return Buffer.concat([h, ...parts]);
}

async function draw(browser) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-icons-'));
  let child = null;
  try {
    const src = f => `data:image/svg+xml;base64,${fs.readFileSync(path.join(ROOT, f)).toString('base64')}`;
    // Apple's icons leave an edge of about a tenth clear around the shape; the others fill the square
    const code = `(async () => { const out = {}; const load = s => new Promise((r, no) => { const i = new Image(); i.onload = () => r(i); i.onerror = no; i.src = s; });
      const big = await load(${JSON.stringify(src('public/icon.svg'))}), small = await load(${JSON.stringify(src('installer/icons/icon-small.svg'))});
      for (const edge of [0, 0.098]) for (const n of ${JSON.stringify(SIZES)}) { const c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d'); const e = n < 64 ? 0 : Math.round(n * edge);
        g.drawImage(n <= 24 ? small : big, e, e, n - 2 * e, n - 2 * e); let raw = ''; if (n <= 64 && !edge) { for (const b of g.getImageData(0, 0, n, n).data) raw += String.fromCharCode(b); raw = btoa(raw); }
        out[(edge ? 'mac' : '') + n] = { png: c.toDataURL('image/png').split(',')[1], raw }; }
      return JSON.stringify(out); })()`;
    // the browser is asked through its own debugging port, on this computer only
    child = spawn(browser, ['--headless=new', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${dir}`, 'about:blank'], { stdio: 'ignore' });
    let port = 0; for (let i = 0; i < 100 && !port; i++) { await sleep(200); try { port = +fs.readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { /* not up yet */ } }
    const tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
    const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r, no) => { ws.onopen = r; ws.onerror = no; });
    const ask = (id, method, params) => new Promise(r => { ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id === id) r(m.result); }); ws.send(JSON.stringify({ id, method, params })); });
    const r = await ask(1, 'Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
    if (!r.result || typeof r.result.value !== 'string') throw new Error('The browser did not draw the icons.');
    ws.send(JSON.stringify({ id: 2, method: 'Browser.close' })); await sleep(1000);
    return JSON.parse(r.result.value);
  } finally { if (child) child.kill(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
}

module.exports = { ico, icns };
if (require.main === module) {
  const browser = process.argv[process.argv.indexOf('--browser') + 1];
  if (!process.argv.includes('--browser') || !fs.existsSync(browser)) { console.error('Say which browser draws them: --browser <path to Edge, Chrome or Chromium>'); process.exit(2); }
  draw(browser).then(got => { const png = n => Buffer.from(got[n].png, 'base64');
    fs.writeFileSync(path.join(ROOT, 'public', 'icon.ico'), ico([16, 20, 24, 32, 48, 64, 256].map(size => ({ size, png: png(size), rgba: Buffer.from(got[size].raw, 'base64') }))));
    fs.writeFileSync(path.join(ROOT, 'public', 'icon.icns'), icns(n => png(`mac${n}`)));
    for (const n of [16, 24, 32, 48, 64, 128, 256, 512]) fs.writeFileSync(path.join(ROOT, 'installer', 'icons', `roundhouse-${n}.png`), png(n));
    console.log('Icons drawn.');
  });
}
