'use strict';
// A new sign-in link for a RoundHouse that is already running: for when it was started with "node server.js" and the
// link it showed was used or ran out. Run it as the same user, with the same ROUNDHOUSE_PORT and ROUNDHOUSE_DATA,
// if they were set. A port chosen in Settings is found by itself.
// --url prints the link alone, for roundhouse.sh.
// It asks the way the launchers do (roundhouse.sh, launch.ps1): the program on the port must first prove it holds
// launch.key, so the key is never sent to another program that took the port while RoundHouse was down.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { DATA } = require('../lib/platform');                // where the server keeps launch.key; reading it changes nothing

const PORT = require('../lib/port').now();
const BASE = `http://127.0.0.1:${PORT}/`;
const stop = text => { console.error(text); process.exit(1); };

(async () => {
  const nonce = crypto.randomBytes(24).toString('base64url');
  let ping;
  try { ping = await (await fetch(`${BASE}api/ping?nonce=${nonce}`, { signal: AbortSignal.timeout(30000) })).json().catch(() => null); }
  catch (e) { stop(e.name === 'TimeoutError' ? `RoundHouse at ${BASE} did not answer in 30 seconds. The computer may be very busy: try again in a moment.` : `RoundHouse is not running at ${BASE}. Start it with: node server.js`); }
  let key = '';
  try { key = fs.readFileSync(path.join(DATA, 'launch.key'), 'utf8').trim(); } catch { /* said below */ }
  if (!/^[0-9a-f]{64}$/.test(key)) stop(`Could not read RoundHouse's key in ${DATA}. Run this as the user who started RoundHouse, with the same ROUNDHOUSE_DATA.`);
  const want = crypto.createHmac('sha256', key).update(`roundhouse-ping:${nonce}`).digest('hex');
  if (!ping || ping.proof !== want) stop(`The program at ${BASE} did not prove it is this RoundHouse, so nothing was sent to it. If you started RoundHouse with ROUNDHOUSE_PORT or ROUNDHOUSE_DATA, set the same here.`);
  let code = '';
  try {
    const r = await fetch(`${BASE}api/auth/code`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RoundHouse-Key': key }, body: '{}', signal: AbortSignal.timeout(30000) });
    code = (await r.json()).code || '';
  } catch { /* said below */ }
  if (!/^[\w-]+$/.test(code)) stop(`RoundHouse at ${BASE} did not give a sign-in link. Try again.`);
  if (process.argv.includes('--url')) return console.log(`${BASE}#code=${code}`);
  console.log(`Open this link to sign in: ${BASE}#code=${code}\nIt works once, for 2 minutes.`);
})();
