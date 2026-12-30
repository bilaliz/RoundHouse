// Update all: every engine that has a newer version, one after the other (docs/ENGINE-SPEC-v2.md, section 38, Update all). Each one goes
// through the same plan, checks and switch as its own Update button; one that fails keeps its old copy, and the next goes on.
//   list()            what would be updated: { items: [{ id, name, have, latest, size, running, skip }], hand: [{ id, name, latest, note }] }
//   start({ stop })   begins; stop: also end the models that run on an engine about to be updated (else that engine is left out)
//   halt()            no further engine after the one being updated now
//   view()            how it goes, for every page: { items: [{ …, state, error, at, out }], startedAt, endedAt, halting }; at: when its
//                     turn began; out: left out from the start, so not counted
//   locked()          while it goes, no installed engine is updated or switched back by hand
'use strict';
const sleep = ms => new Promise(r => setTimeout(r, ms));

module.exports = ({ ctx, summary, planFor, install, currentJob, active, busy, fail }) => {
  let run = null;
  const open = () => !!run && !run.endedAt;

  async function list() {
    const s = await summary(4000), items = [], hand = [];
    // (the newest one is on this computer already and the person went back from it: that is their choice)
    const due = Object.values(s.engines).filter(u => u.installed && u.newer && !(u.previous && u.previous.newer)).sort((a, b) => a.name.localeCompare(b.name));
    for (let k = 0; k < due.length; k += 4) await Promise.all(due.slice(k, k + 4).map(async u => {
      if (!(u.canInstall || u.how === 'strata')) { hand.push({ id: u.id, name: u.name, latest: u.latest, note: u.note || 'It is updated outside RoundHouse.' }); return; }
      const it = { id: u.id, name: u.name, have: u.have || null, latest: u.latest, size: null, running: busy(u.id), skip: null }; items.push(it);
      try {
        if (active(currentJob(u.id))) it.skip = 'It is being installed or updated already.';
        else if (u.how === 'strata') { const d = await install(u.id, { dry: true }); if (!d.changes) it.skip = 'Its own update check finds nothing to install yet.'; }
        else { const p = await planFor(u.id); it.size = typeof p.total === 'number' ? p.total : p.size || null; it.latest = p.version || it.latest;
          if (p.terminal) it.skip = 'It needs one line in a terminal first. Press its own Update.'; else if ((p.asks || []).length) it.skip = 'It asks you something while it updates. Press its own Update.'; }
      } catch (e) { it.skip = busy(u.id) ? null : e.message; }
    }));
    const by = (a, b) => a.name.localeCompare(b.name); return { items: items.sort(by), hand: hand.sort(by) };
  }

  async function one(it, stop) {
    const on = () => ctx.runner.list().filter(i => i.engine === it.id && ['starting', 'ready'].includes(i.status));
    if (busy(it.id)) {
      if (!stop) return ['skipped', 'A model was running on it.'];
      for (const i of on()) await ctx.stopModel(i.id, { by: 'user', why: 'update' });
      for (const until = Date.now() + 60000; busy(it.id) && Date.now() < until;) await sleep(300);
      if (busy(it.id)) return ['failed', 'The model on it did not stop.'];
    }
    const r = await install(it.id); const id = r && r.job && r.job.id; if (!id) return ['skipped', 'There was nothing to install.'];
    for (;;) {
      const j = currentJob(it.id); if (!j || j.id !== id) return ['failed', 'Its update was replaced by another one.'];
      if (!active(j)) return j.step === 'done' ? ['done', null] : j.step === 'cancelled' ? ['skipped', 'You cancelled it.'] : ['failed', j.error || 'The update did not finish.'];
      await sleep(400);
    }
  }

  async function start({ stop = false } = {}) {
    if (open()) throw fail('Engines are being updated already.', 409);
    const mine = run = { items: [], startedAt: Date.now(), endedAt: null, halting: false };      // set first, so that a second press finds it
    let l; try { l = await list(); } catch (e) { run = null; throw e; }
    if (!l.items.length) { run = null; throw fail('No engine has an update RoundHouse can install.', 409); }
    mine.items = l.items.map(it => ({ ...it, state: it.skip ? 'skipped' : 'waiting', error: it.skip, out: !!it.skip, at: null }));
    (async () => {
      for (const it of mine.items) {
        if (it.out) continue;
        if (mine.halting) { it.state = 'skipped'; it.error = 'You stopped before it.'; continue; }
        it.state = 'updating'; it.at = Date.now();
        try { [it.state, it.error] = await one(it, stop); } catch (e) { it.state = 'failed'; it.error = e.message; }
      }
      mine.endedAt = Date.now();
    })();
    return view();
  }
  const view = () => (run ? { items: run.items.map(({ id, name, have, latest, state, error, at, out }) => ({ id, name, have, latest, state, error, at, out })), startedAt: run.startedAt, endedAt: run.endedAt, halting: run.halting } : null);
  return { list, start, view, locked: open, halt: () => { if (open()) run.halting = true; return view(); }, clear: () => { if (!open()) run = null; } };
};
