'use strict';
// The number in RoundHouse's own address (http://127.0.0.1:7777). ROUNDHOUSE_PORT wins; else the number the person chose,
// kept alone in port.txt in the data folder, so that the launchers can read it before anything runs; else 7777.
// Settings changes it while RoundHouse runs (server.js, movePort), a launcher when another program has the port
// (scripts/port.js), and "npm run port -- 7800" by hand.
const fs = require('fs'), path = require('path'), net = require('net');
const { DATA } = require('./platform');

const USUAL = 7777, HOST = '127.0.0.1', LOW = 1024, HIGH = 65535;
// Browsers refuse to open these, whatever answers there (the "bad ports" of the Fetch standard, from 1024 up).
const BLOCKED = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
const file = (data = DATA) => path.join(data, 'port.txt');
const valid = n => Number.isInteger(n) && n >= LOW && n <= HIGH && !BLOCKED.has(n);

// what a launcher finds by itself, and what this process uses
const saved = data => { try { const t = fs.readFileSync(file(data), 'utf8').replace(/^\uFEFF/, '').trim(); return /^\d{4,5}$/.test(t) && valid(+t) ? +t : USUAL; } catch { return USUAL; } };
const fixed = () => +process.env.ROUNDHOUSE_PORT || null;
let mine = null;
const now = () => mine || (mine = fixed() || saved());
// This port when something that opens RoundHouse has to be told it (a shortcut, a coding tool), else null.
const toSay = () => (fixed() && fixed() !== saved() ? fixed() : null);

function save(n, data = DATA) {
  if (n === USUAL) return fs.rmSync(file(data), { force: true });
  fs.mkdirSync(data, { recursive: true }); const part = `${file(data)}.${process.pid}.new`;
  fs.writeFileSync(part, `${n}\n`); fs.renameSync(part, file(data));
}
const set = n => { save(n); mine = n; };

// Something answers there. Asked as well as trying to listen: Windows lets two programs listen on one port when one of
// them listens on every network and the other on this computer only.
const answers = n => new Promise(resolve => { const s = net.connect({ port: n, host: HOST }); const end = v => { s.destroy(); resolve(v); }; s.setTimeout(700, () => end(false)); s.once('connect', () => end(true)); s.once('error', () => end(false)); });
const listens = n => new Promise(resolve => { const s = net.createServer(); s.once('error', e => resolve(e.code)); s.listen(n, HOST, () => s.close(() => resolve(null))); });
const network = data => { try { const p = JSON.parse(fs.readFileSync(path.join(data || DATA, 'config.json'), 'utf8').replace(/^\uFEFF/, '')).network; return p && p.enabled ? p.port : null; } catch { return null; } };

const says = (n, code) => (code === 'EACCES' ? `This computer does not allow programs to use port ${n}. Choose another one.` : `Port ${n} is already used by another program. Choose another one.`);
// Why a port cannot be RoundHouse's, in words, or null. others: the port for other devices (Settings), when it is known.
async function whyNot(n, others = network()) {
  if (!Number.isInteger(n) || n < LOW || n > HIGH) return `Choose a port number from ${LOW} to ${HIGH}.`;
  if (BLOCKED.has(n)) return `Web browsers do not open port ${n}. Choose another one.`;
  if (n === others) return `Port ${n} is the one for other devices. Choose another one.`;
  if (await answers(n)) return says(n);
  const code = await listens(n); return code ? says(n, code) : null;
}
// A free one near the usual one. Not from 7801 on, where the engines get theirs, and not 7778, which other devices use.
async function free() {
  for (let n = USUAL + 2; n < 7800; n++) if (n !== saved() && !await whyNot(n)) return n;
  for (let n = 17770; n < 17800; n++) if (!await whyNot(n)) return n;
  return null;
}

module.exports = { USUAL, BLOCKED, saved, fixed, now, toSay, save, set, whyNot, says, free, file };
