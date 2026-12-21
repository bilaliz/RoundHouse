'use strict';
// Runs the whole test suite several times at once, for a few rounds, to load the computer the way other agents' test
// runs or a busy CI machine do, and says which tests failed in which copy:
//
//   node scripts/stress-tests.js [copies=3] [rounds=3] [pattern="test/**/*.test.js"]
//
// Each copy is the same command "npm test" runs (node --test, one test file at a time) in a process of its own. All the
// copies of a round run side by side; the next round starts when they have all ended. Each copy's whole output is kept
// in <temp>/roundhouse-stress-<time>/round<r>-copy<c>.log. Exits with 1 when any copy had a failing test.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const copies = Math.max(1, +process.argv[2] || 3), rounds = Math.max(1, +process.argv[3] || 3), pattern = process.argv[4] || 'test/**/*.test.js';
const ROOT = path.join(__dirname, '..');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), `roundhouse-stress-${Date.now()}-`));

function one(r, c) {
  return new Promise(resolve => {
    const file = path.join(OUT, `round${r}-copy${c}.log`); const out = fs.openSync(file, 'w');
    const child = spawn(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=spec', pattern], { cwd: ROOT, stdio: ['ignore', out, out] });
    child.on('exit', code => {
      fs.closeSync(out);
      const text = fs.readFileSync(file, 'utf8');
      const num = k => +((text.match(new RegExp(`^ℹ ${k} (\\d+)`, 'm')) || [])[1] || 0);
      // the names under "failing tests:" (node's spec reporter lists each failure there once more, with its error)
      const tail = text.split(/^✖ failing tests:/m)[1] || '';
      const failed = [...new Set([...tail.matchAll(/^✖ (.+?) \(\d[\d.]*ms\)$/gm)].map(m => m[1]))];
      resolve({ r, c, code, pass: num('pass'), fail: num('fail'), failed, file });
    });
  });
}

(async () => {
  console.log(`${copies} copies at once, ${rounds} round${rounds === 1 ? '' : 's'}; logs in ${OUT}`);
  let bad = 0;
  for (let r = 1; r <= rounds; r++) {
    const t0 = Date.now();
    const res = await Promise.all(Array.from({ length: copies }, (_, c) => one(r, c + 1)));
    console.log(`round ${r} (${Math.round((Date.now() - t0) / 1000)} s): ${res.map(x => `copy ${x.c} pass ${x.pass} fail ${x.fail}`).join(' | ')}`);
    for (const x of res) { if (x.fail || x.code) bad++; for (const f of x.failed) console.log(`  round ${r} copy ${x.c} failed: ${f}  (${x.file})`); }
  }
  console.log(bad ? `${bad} cop${bad === 1 ? 'y' : 'ies'} had failures.` : 'Every copy passed.');
  process.exit(bad ? 1 : 0);
})();
