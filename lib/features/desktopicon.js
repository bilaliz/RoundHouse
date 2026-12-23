// The desktop icon (lib/desktopicon.js). A copy that no installer set up asks once, in one line on Home; the owner of
// the product wants yes to be what happens when nobody answers, so after that visit the icon is made at the first model
// the person starts, or at the next start of RoundHouse, and the page says so with "Remove it". Refused or removed once
// (also by throwing the icon away), it is never offered or made again. Settings adds or removes it at any time.
//   GET  /api/desktopicon         { can, why, on, path, ask }     ask: 'offer', 'made' (tell the person) or null
//   POST /api/desktopicon/seen    the page has shown the question, or that the icon was made (then it is not said again next time)
//   POST /api/desktopicon/add, /remove, /refuse, /keep
'use strict';
const fs = require('fs');
const path = require('path');
const DI = require('../desktopicon');
const { VERSION } = require('../version');
const { INFO } = require('../installed');

module.exports = ctx => {
  const P = ctx.platform;
  const I = DI.on({ os: P.OS, root: ctx.ROOT, data: ctx.DATA, port: require('../port').toSay(), env: process.env, home: P.HOME, wsl: P.WSL, version: VERSION, installed: !!INFO && INFO.kind === 'linux' });
  let ask = null;
  let last = Promise.resolve();                             // one change at a time: two at once could undo each other
  const lock = fn => { const p = last.then(fn); last = p.catch(() => {}); return p; };
  // A copy with a data folder of its own is a test or second copy: it asks for nothing by itself.
  const byItself = () => !I.whyNot() && (!process.env.ROUNDHOUSE_DATA || !!process.env.ROUNDHOUSE_DESKTOP_DIR);

  async function makeUnanswered() {
    const n = I.note(); if (!n || n.state !== 'offered') return;
    try { await I.add('roundhouse', { tell: true }); ask = 'made'; }
    catch (e) { ask = null; I.setNote({ state: 'failed', why: e.message, root: ctx.ROOT }); console.error(`Desktop icon: ${e.message}`); }
  }
  async function start() {
    if (!byItself()) return;
    const n = I.note();
    if (!n) { const f = await I.find(); if (f) I.setNote({ state: 'made', by: 'earlier', path: f, root: ctx.ROOT }); else if (await I.dir()) ask = 'offer'; return; }
    if (n.state === 'offered') return makeUnanswered();
    if (n.state !== 'made') return;
    const f = await I.find();
    if (!f) return I.setNote({ state: 'removed', by: 'person', root: ctx.ROOT });
    // the folder this icon opens is gone (moved or replaced by this copy): it is pointed here
    if (n.root && !P.samePath(n.root, ctx.ROOT) && !fs.existsSync(path.join(n.root, 'server.js'))) { await I.write(f); I.setNote({ ...n, path: f, root: ctx.ROOT }); }
    if (n.tell) ask = 'made';
  }
  async function view() {
    const why = I.whyNot() || (await I.dir() ? null : 'No desktop folder was found on this computer.');
    const file = why ? null : await I.find(); const n = I.note();
    return { os: P.OS, can: !why, why, on: !!file, path: file, ask, problem: n && n.state === 'failed' ? n.why : null };
  }
  const ACTS = {
    seen: async () => { const n = I.note(); if (ask === 'offer' && !n) I.setNote({ state: 'offered', root: ctx.ROOT }); else if (ask === 'made' && n && n.tell) { delete n.tell; I.setNote(n); } },
    add: async () => { await I.add('person'); ask = null; },
    remove: async () => { await I.remove(); ask = null; },
    refuse: async () => { I.setNote({ state: 'refused', by: 'person', root: ctx.ROOT }); ask = null; },
    keep: async () => { const n = I.note(); if (n && n.tell) { delete n.tell; I.setNote(n); } ask = null; },
  };
  return {
    api: async ({ p, M, res }) => {
      if (p[0] !== 'desktopicon') return false;
      try {
        if (M === 'POST' && Object.hasOwn(ACTS, p[1] || '')) await lock(ACTS[p[1]]);
        else if (M !== 'GET' || p[1]) return ctx.fail(res, 404, 'Not found.'), true;
        await last; return ctx.send(res, 200, await view()), true;
      } catch (e) { return ctx.fail(res, 400, `The desktop icon could not be changed: ${e.message}`), true; }
    },
    started: (inst, { by } = {}) => { if (by === 'user' && ask === 'offer') lock(makeUnanswered); },
    status: () => ({ ask }),
    ready: async () => { lock(start).catch(e => console.error(`Desktop icon: ${e.message}`)); },     // not waited for: asking Windows where the desktop is takes a moment
  };
};
