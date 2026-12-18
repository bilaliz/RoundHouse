'use strict';
// Every test runs against a throw-away data folder, never the user's own.
const fs = require('fs'), os = require('os'), path = require('path');
if (!process.env.SWITCHBOARD_DATA) {
  process.env.SWITCHBOARD_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-test-'));
  process.on('exit', () => { try { fs.rmSync(process.env.SWITCHBOARD_DATA, { recursive: true, force: true }); } catch { /* best effort */ } });
}
