'use strict';
require('../setup');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-plugins-'));
const shipped = path.join(dir, 'shipped'), yours = path.join(dir, 'yours');
fs.mkdirSync(shipped); process.env.ROUNDHOUSE_ENGINES = shipped; process.env.ROUNDHOUSE_USER_ENGINES = yours;
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

const test = require('node:test');
const assert = require('node:assert');
const engines = require('../../lib/engines');

const plug = (id, name) => ({ id, name, formats: ['gguf'], command: ['{exe}', '-m', '{model}', '--port', '{port}'] });
fs.writeFileSync(path.join(shipped, 'alpha.json'), JSON.stringify(plug('alpha', 'Alpha shipped')));
const find = id => engines.load().find(m => m.id === id);

test('shipped plug-ins load and are marked as shipped', () => {
  assert.strictEqual(find('alpha').source, 'shipped');
});

test('saving writes to the user folder and never to the app folder', () => {
  engines.save(plug('beta', 'Beta'));
  assert.ok(fs.existsSync(path.join(yours, 'beta.json')));
  assert.ok(!fs.existsSync(path.join(shipped, 'beta.json')));
  assert.strictEqual(find('beta').source, 'yours');
});

test('a change to a shipped plug-in is kept as the user own copy, which wins', () => {
  engines.save(plug('alpha', 'Alpha changed'));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(shipped, 'alpha.json'), 'utf8')).name, 'Alpha shipped', 'the shipped file is untouched');
  const m = find('alpha');
  assert.strictEqual(m.name, 'Alpha changed'); assert.strictEqual(m.source, 'yours'); assert.strictEqual(m.replacesShipped, true);
  assert.strictEqual(engines.load().filter(x => x.id === 'alpha').length, 1);
});

test('removing a shipped plug-in hides it without deleting the file', () => {
  engines.remove('alpha');
  assert.ok(fs.existsSync(path.join(shipped, 'alpha.json')));
  assert.ok(fs.existsSync(path.join(yours, 'alpha.json.removed')), 'the user copy is set aside');
  assert.strictEqual(find('alpha'), undefined);
  engines.save(plug('alpha', 'Alpha back'));
  assert.strictEqual(find('alpha').name, 'Alpha back', 'saving it again brings it back');
});

test('each call gets its own objects', () => {
  const a = find('beta'); a.name = 'mutated';
  assert.strictEqual(find('beta').name, 'Beta');
});

test('a file edited by hand shows up within two seconds', () => {
  // the list is read again at most every two seconds: a clock of the test's own says when two seconds have gone by
  let t = 1e12; engines.setClock(() => t);
  try {
    engines.forgetLoad(); find('beta');                       // read now, at t
    fs.writeFileSync(path.join(yours, 'beta.json'), JSON.stringify(plug('beta', 'Beta by hand')));
    t += 1999; assert.strictEqual(find('beta').name, 'Beta', 'not read again within two seconds');
    t += 1; assert.strictEqual(find('beta').name, 'Beta by hand', 'read again once two seconds have gone by');
  } finally { engines.setClock(null); }
});
