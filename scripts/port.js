'use strict';
// RoundHouse's port, for when it is not running. When it is, Settings changes it at once.
//   npm run port              shows it
//   npm run port -- 7800      chooses another one, used from the next start
// For the launchers: --free prints a port no program uses.
const P = require('../lib/port');

(async () => {
  const [a] = process.argv.slice(2);
  if (a === '--free') { const n = await P.free(); if (!n) process.exit(1); return console.log(n); }
  if (a == null) return console.log(`RoundHouse's address is http://127.0.0.1:${P.now()}`);
  const n = /^\d{1,5}$/.test(a) ? +a : NaN;
  if (P.fixed()) { console.error('ROUNDHOUSE_PORT is set, and it wins over this. Change it there, or take it away first.'); process.exit(1); }
  const why = n === P.saved() ? null : await P.whyNot(n);
  if (why) { console.error(why); process.exit(1); }
  P.save(n);
  console.log(`RoundHouse opens on port ${n} from its next start: http://127.0.0.1:${n}`);
})();
