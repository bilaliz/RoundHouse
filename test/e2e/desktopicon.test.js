'use strict';
// The question at the first start, what happens when nobody answers it, and Settings, with a temporary folder as the desktop.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { startHub, waitFor } = require('../harness');
const { openWindow } = require('../window');

async function start(t, more = {}) {
  const desk = fs.mkdtempSync(path.join(os.tmpdir(), 'rh desk é ')), home = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-home-')); t.after(() => { for (const d of [desk, home]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const hub = await startHub({ ...more, env: { ROUNDHOUSE_DESKTOP_DIR: desk, XDG_DATA_HOME: home, ...more.env } }); t.after(() => hub.stop());
  const note = () => { try { return JSON.parse(fs.readFileSync(path.join(hub.data, 'desktop-icon.json'), 'utf8')); } catch { return null; } };
  const ask = async () => (await hub.api('desktopicon')).ask; const again = async () => { await hub.api('quit', { method: 'POST' }).catch(() => {}); await hub.exited(); await hub.restart(); };
  const window = async (view = 'home') => { const W = await openWindow(hub, { view }); return W; };
  return { hub, desk, note, ask, again, window, icons: () => fs.readdirSync(desk) };
}
const line = W => { const l = W.doc.querySelector('.di-line'); return l && !l.hidden ? l : null; };
const button = (box, text) => box.querySelectorAll('button').find(b => b.textContent === text);

test('asked once; "Add it" makes the icon, and Settings takes it away and back', { timeout: 120000 }, async t => {
  const { hub, note, again, window, icons, ask } = await start(t);
  await waitFor(async () => (await ask()) === 'offer', 20000, 'the question');
  const W = await window(); const l = await waitFor(() => line(W), 10000, 'the line on Home');
  assert.match(l.textContent, /Put a RoundHouse icon on your desktop/); assert.ok(button(l, 'Add it').classList.contains('primary')); assert.ok(button(l, 'No thanks'));
  await waitFor(() => (note() || {}).state === 'offered', 5000, 'the note that it was shown');
  button(l, 'Add it').click(); await waitFor(() => icons().length === 1 && !line(W), 30000, 'the icon'); assert.equal(note().state, 'made'); W.close();
  await again(); await waitFor(async () => (await hub.api('desktopicon')).on, 20000, 'the icon seen'); assert.equal(await ask(), null, 'nothing more to say');
  const S = await window('settings'); const row = await waitFor(() => S.doc.querySelectorAll('.di-set .rows > div').find(d => /Desktop icon/.test(d.textContent) && button(d, 'Remove icon')), 10000, 'the line in Settings');
  button(row, 'Remove icon').click(); await waitFor(() => !icons().length && button(row, 'Add icon'), 20000, 'it is gone'); assert.equal(note().state, 'removed');
  button(row, 'Add icon').click(); await waitFor(() => icons().length === 1 && button(row, 'Remove icon'), 30000, 'it is back'); S.close();
});

test('refused: never made or asked again', { timeout: 120000 }, async t => {
  const { note, again, window, icons, ask } = await start(t);
  const W = await window(); const l = await waitFor(() => line(W), 20000, 'the line'); button(l, 'No thanks').click(); await waitFor(() => (note() || {}).state === 'refused', 5000, 'the refusal'); W.close();
  await again(); await new Promise(r => setTimeout(r, 1500)); assert.equal(await ask(), null); assert.deepEqual(icons(), []);
});

test('not answered: made at the next start, which says so with "Remove it"; removed stays removed', { timeout: 120000 }, async t => {
  const { note, again, window, icons, ask } = await start(t);
  await waitFor(async () => (await ask()) === 'offer', 20000, 'the question');
  await again(); await waitFor(async () => (await ask()) === 'offer', 20000, 'the question again: nobody has seen it yet'); assert.deepEqual(icons(), []);
  let W = await window(); await waitFor(() => (note() || {}).state === 'offered', 20000, 'shown'); W.close();
  await again(); await waitFor(() => icons().length === 1, 30000, 'the icon');
  W = await window(); const l = await waitFor(() => line(W), 10000, 'the message'); assert.match(l.textContent, /put an icon on your desktop/); assert.ok(button(l, 'Keep it'));
  button(l, 'Remove it').click(); await waitFor(() => !icons().length && !line(W), 20000, 'it is gone'); W.close();
  await again(); await new Promise(r => setTimeout(r, 1500)); assert.equal(await ask(), null); assert.deepEqual(icons(), []); assert.equal(note().state, 'removed');
});

test('not answered: made when the person starts a first model; an icon thrown away by hand is not made again', { timeout: 120000 }, async t => {
  const { hub, desk, note, again, window, icons, ask } = await start(t);
  const W = await window(); await waitFor(() => (note() || {}).state === 'offered', 20000, 'shown'); W.close();
  const model = (await hub.api('library')).models[0].id; await hub.api('launch', { method: 'POST', body: { engine: 'fake', model } });
  await waitFor(() => icons().length === 1, 30000, 'the icon'); assert.equal(await ask(), 'made');
  for (const f of icons()) fs.rmSync(path.join(desk, f), { recursive: true });
  await again(); await waitFor(() => note().state === 'removed', 20000, 'noticed'); assert.equal(await ask(), null); assert.deepEqual(icons(), []);
});

test('a copy in a test without a stand-in desktop asks for nothing and cannot make one', { timeout: 60000 }, async t => {
  const hub = await startHub(); t.after(() => hub.stop()); const r = await hub.api('desktopicon'); assert.equal(r.ask, null); assert.equal(r.can, false); await assert.rejects(hub.api('desktopicon/add', { method: 'POST' }), /tests/);
});

test('"Check for updates" asks only when pressed, and opens the release page', { timeout: 60000 }, async t => {
  let tag = null, asked = 0; const gh = http.createServer((q, a) => { asked++; a.statusCode = tag ? 200 : 404; a.end(JSON.stringify({ tag_name: tag })); }); await new Promise(r => gh.listen(0, '127.0.0.1', r)); t.after(() => gh.close());
  const { hub, window } = await start(t, { env: { ROUNDHOUSE_APP_RELEASES: `http://127.0.0.1:${gh.address().port}` } });
  const W = await window('settings'); const row = await waitFor(() => W.doc.querySelectorAll('.di-set .rows > div').find(d => button(d, 'Check for updates')), 10000, 'the line'); assert.equal(asked, 0);
  button(row, 'Check for updates').click(); await waitFor(() => /No version has been published/.test(row.textContent), 10000, 'none yet');
  tag = 'v99.1.0'; button(row, 'Check for updates').click(); await waitFor(() => /Version 99\.1\.0 is available/.test(row.textContent), 10000, 'the new one');
  assert.equal(row.querySelector('a').getAttribute('href'), 'https://github.com/bilaliz/RoundHouse/releases/tag/v99.1.0'); W.close();
  tag = '"><script>'; await assert.rejects(hub.api('appupdate/check', { method: 'POST' }), /could not be read/);
});
