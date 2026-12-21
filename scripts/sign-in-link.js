'use strict';
// A new sign-in link for a Switchboard that is already running: for when it was started with "node server.js" and the
// link it showed was used or ran out. Run it as the same user, with the same SWITCHBOARD_PORT and SWITCHBOARD_DATA.
// It asks the way the launchers do (switchboard.sh, launch.ps1): the program on the port must first prove it holds
// launch.key, so the key is never sent to another program that took the port while Switchboard was down.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { DATA } = require('../lib/platform');                // where the server keeps launch.key; reading it changes nothing

const PORT = +process.env.SWITCHBOARD_PORT || 7777;
const BASE = `http://127.0.0.1:${PORT}/`;
const stop = text => { console.error(text); process.exit(1); };

(async () => {
  const nonce = crypto.randomBytes(24).toString('base64url');
  let ping;
  try { ping = await (await fetch(`${BASE}api/ping?nonce=${nonce}`, { signal: AbortSignal.timeout(5000) })).json().catch(() => null); }
  catch { stop(`Switchboard is not running at ${BASE}. Start it with: node server.js`); }
  let key = '';
  try { key = fs.readFileSync(path.join(DATA, 'launch.key'), 'utf8').trim(); } catch { /* said below */ }
  if (!/^[0-9a-f]{64}$/.test(key)) stop(`Could not read Switchboard's key in ${DATA}. Run this as the user who started Switchboard, with the same SWITCHBOARD_DATA.`);
  const want = crypto.createHmac('sha256', key).update(`switchboard-ping:${nonce}`).digest('hex');
  if (!ping || ping.proof !== want) stop(`The program at ${BASE} did not prove it is this Switchboard, so nothing was sent to it. If you started Switchboard with SWITCHBOARD_PORT or SWITCHBOARD_DATA, set the same here.`);
  let code = '';
  try {
    const r = await fetch(`${BASE}api/auth/code`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Switchboard-Key': key }, body: '{}', signal: AbortSignal.timeout(5000) });
    code = (await r.json()).code || '';
  } catch { /* said below */ }
  if (!/^[\w-]+$/.test(code)) stop(`Switchboard at ${BASE} did not give a sign-in link. Try again.`);
  console.log(`Open this link to sign in: ${BASE}#code=${code}\nIt works once, for 2 minutes.`);
})();
