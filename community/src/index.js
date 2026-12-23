// RoundHouse's shared results: the public collection. A Cloudflare Worker with one D1 database. It takes rows from people
// who chose to share, checks every field against a strict shape (anything unknown or out of range is refused), and serves
// the public site and its figures.
//
//   POST /v1/compat  { install, secret, rows: [..] }   compat/1 rows (at most 50): whether an engine ran a model on a card
//   POST /v1/bench   { install, secret, rows: [..] }   bench/1 rows (at most 50): a speed the person chose to publish. The
//                                                      same id again replaces that setup's row
//   POST /v1/forget  { install, secret, ids? }         with ids (at most 50) delete those speeds, else everything it sent
//   POST /v1/pass    { install, secret }               a pass for the detailed results, for a setup that has rows here
//   POST /v1/compare { install, secret, row }          one bench/1 row beside the speeds of others. The row is not kept
//   GET  /api/results                                  the figures over everything: writing and reading speed
//   GET  /api/model?key=…                              the same for one model
//   GET  /api/settings                                 every setting's values, how many use each, and where the page starts
//   GET  /api/view?model=…&card=…&context=…            what every chart shows for one set of settings (see view.js)
// The last two give everything only with "Authorization: Bearer <pass>" (pass.js), and else the open part (rules.js).
//   GET  /  and  /privacy                              the site
//
// Files: rules.js what a row may hold and what of it may be shown, store.js the database and the daily work, figures.js the
// figures over everything, view.js the figures for one set of settings. lists.js and site.js are made by build.mjs.
//
// Privacy: no network address is stored. Against floods the address is hashed with a salt made new each day; hash, salt and
// that day's counters are deleted by the first request of the next day. The install id is random and made by the app; its
// secret is stored only as a hash.
import { SITE, PRIVACY, BUILD } from './site.js';
import { checkCompat, checkBench, publicForm, failureKind, inTime, modelName, knownOwner, ROW_ID } from './rules.js';
import { schema, daily, checkRepos, addRepo, dropRepos, bump, countOf, clock, dayOf } from './store.js';
import { results } from './figures.js';
import { slice, readView, answer, openOverview, settings, compare } from './view.js';
import { givePass, passFits } from './pass.js';

const MAX_BODY = 128 * 1024;     // bytes; 50 full rows are about 25 KB
const MAX_ROWS = 50;
const PER_INSTALL_DAY = 400;     // rows a day from one setup
const PER_ADDRESS_DAY = 2000;    // rows a day from one network address
const NEW_INSTALLS_DAY = 20;     // new setups a day from one network address
const FRESH = 300;               // seconds the figures may be old: the privacy page says 5 minutes

class Refuse extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const SAFE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SAFE, ...extra } });
const OPEN = { 'access-control-allow-origin': '*' };                  // the open figures may be read from any site. Rows come only from the app, and answers to a pass are for this site alone
const page = p => new Response(p.html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300', 'content-security-policy': p.csp, ...SAFE } });
const hexOf = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
const hash = async s => hexOf(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));

// ---------- a request from the app ----------
// The body, read piece by piece and given up on at the limit: a content-length can be missing or wrong.
async function read(req) {
  // a web page cannot send this type to another site without asking first, and it is told no: only the app posts rows
  if (!/^application\/json\b/i.test(req.headers.get('content-type') || '')) throw new Refuse('Send JSON.', 415);
  if (+req.headers.get('content-length') > MAX_BODY) throw new Refuse('Too large.', 413);
  const parts = []; let size = 0;
  if (req.body) { const reader = req.body.getReader(); for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > MAX_BODY) { await reader.cancel().catch(() => {}); throw new Refuse('Too large.', 413); } parts.push(value); } }
  const all = new Uint8Array(size); let at = 0; for (const p of parts) { all.set(p, at); at += p.byteLength; }
  let body; try { body = JSON.parse(new TextDecoder().decode(all)); } catch { throw new Refuse('Not JSON.'); }
  if (!body || typeof body !== 'object') throw new Refuse('Not JSON.');
  if (typeof body.install !== 'string' || !/^[a-f0-9]{32}$/.test(body.install) || typeof body.secret !== 'string' || !/^[a-f0-9]{64}$/.test(body.secret)) throw new Refuse('Missing install id or secret.');
  return { ...body, secret: await hash(body.secret) };
}

// The part of an address that names a network: a home with IPv6 has more addresses than could ever be counted, all with
// the same first half.
export function network(ip) {
  if (!ip.includes(':')) return ip;
  const [a, b] = ip.toLowerCase().split('::'), head = a ? a.split(':') : [], tail = b ? b.split(':') : [];
  return (b === undefined ? head : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail]).slice(0, 4).map(x => x.replace(/^0+(?=.)/, '')).join(':');
}

// Counts n rows against the address and the setup, and makes sure the setup is who it says. Every limit is one statement
// that adds only while there is room, so requests at the same moment cannot pass it together.
async function admit(req, env, { install, secret }, n) {
  const db = env.DB, day = dayOf(clock(env)), k = `salt:${day}`;
  await db.prepare(`INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)`).bind(k, hexOf(crypto.getRandomValues(new Uint8Array(32)))).run();
  const salt = (await db.prepare(`SELECT v FROM meta WHERE k = ?`).bind(k).first()).v;
  const gate = await hash(`${salt}:${network(req.headers.get('cf-connecting-ip') || 'unknown')}`);
  const room = await db.prepare(`INSERT INTO gate (key, day, n, installs) VALUES (?1, ?2, ?3, 0) ON CONFLICT (key) DO UPDATE SET n = n + ?3 WHERE n + ?3 <= ${PER_ADDRESS_DAY} RETURNING n`).bind(gate, day, n).first();
  if (!room) throw new Refuse('Too many rows from this network today. Try again tomorrow.', 429);
  if (!await db.prepare(`SELECT 1 AS x FROM installs WHERE id = ?`).bind(install).first()) {
    const slot = await db.prepare(`UPDATE gate SET installs = installs + 1 WHERE key = ? AND installs < ${NEW_INSTALLS_DAY} RETURNING installs`).bind(gate).first();
    if (!slot) throw new Refuse('Too many new setups from this network today. Try again tomorrow.', 429);
    await db.prepare(`INSERT OR IGNORE INTO installs (id, secret, day, n) VALUES (?, ?, ?, 0)`).bind(install, secret, day).run();
  }
  const ok = await db.prepare(`UPDATE installs SET n = CASE WHEN day = ?3 THEN n ELSE 0 END + ?4, day = ?3 WHERE id = ?1 AND secret = ?2 AND CASE WHEN day = ?3 THEN n ELSE 0 END + ?4 <= ${PER_INSTALL_DAY} RETURNING n`).bind(install, secret, day, n).first();
  if (ok) return;
  const own = await db.prepare(`SELECT secret FROM installs WHERE id = ?`).bind(install).first();
  if (own && own.secret !== secret) throw new Refuse('That install id belongs to another setup.', 403);
  // this setup is at its limit and will try again: that must not use up the limit of others on its network
  await db.prepare(`UPDATE gate SET n = n - ? WHERE key = ?`).bind(n, gate).run();
  throw new Refuse('Too many rows from this setup today. Try again tomorrow.', 429);
}

const KINDS = {
  compat: { check: checkCompat, verb: 'INSERT OR IGNORE', extra: c => ({ outcome: c.outcome, failure: c.outcome === 'fails' ? failureKind(c.failure) : null }) },
  bench: { check: checkBench, verb: 'INSERT OR REPLACE', extra: c => ({ settings: JSON.stringify(c.settings), measures: JSON.stringify(c.measures) }) },
};
async function add(req, env, kind) {
  const body = await read(req), { rows, install } = body, db = env.DB;
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_ROWS) throw new Refuse(`Send 1 to ${MAX_ROWS} rows at a time.`);
  await admit(req, env, body, rows.length);
  const ok = [], refused = [];
  for (const r of rows) {
    const c = KINDS[kind].check(r), why = typeof c === 'string' ? c : inTime(c.week, clock(env)) ? null : 'That week is in the future or more than 24 months ago.';
    if (why) refused.push({ id: r && typeof r.id === 'string' ? r.id.slice(0, 24) : null, why }); else ok.push(c);
  }
  if (ok.length) await db.batch([bump(db, 'changes'), ...(kind === 'bench' ? [bump(db, 'speeds')] : []), ...ok.flatMap(c => {
    const row = { install, id: c.id, week: c.week, ...publicForm(c), ...KINDS[kind].extra(c) }, cols = Object.keys(row);
    // only while the setup exists: a delete that comes in between must not be followed by its rows
    const put = db.prepare(`${KINDS[kind].verb} INTO ${kind} (${cols.join(', ')}) SELECT ${cols.map(() => '?').join(', ')} WHERE EXISTS (SELECT 1 FROM installs WHERE id = ?)`).bind(...Object.values(row), install);
    return c.model.repo && knownOwner(c.model.repo) ? [put, addRepo(db, c.model.repo)] : [put];
  })]);
  return json({ accepted: ok.length, refused });
}

// is this setup known. Someone else's secret is refused, whatever was asked
async function known(db, { install, secret }) {
  const own = await db.prepare(`SELECT secret FROM installs WHERE id = ?`).bind(install).first();
  if (own && own.secret !== secret) throw new Refuse('That install id belongs to another setup.', 403);
  return !!own;
}
// The detailed results are for people who share: a setup with at least one row here now. Asking stores and counts nothing.
async function sharing(db, body) {
  const has = await known(db, body) && await db.prepare(`SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM compat WHERE install = ?1) OR EXISTS (SELECT 1 FROM bench WHERE install = ?1)`).bind(body.install).first();
  if (!has) throw new Refuse('Nothing from this setup is in the collection yet.', 409);
}
async function pass(req, env) { await sharing(env.DB, await read(req)); return json(await givePass(env)); }
async function beside(req, env) {
  const body = await read(req); await sharing(env.DB, body);
  const c = checkBench(body.row); if (typeof c === 'string') throw new Refuse(c);
  return json(await compare(env, c, body.install));
}

async function forget(req, env, state) {
  const { install, secret, ids } = await read(req), db = env.DB;
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > MAX_ROWS || !ids.every(x => typeof x === 'string' && ROW_ID.test(x)))) throw new Refuse(`Name 1 to ${MAX_ROWS} results to delete, or none to delete everything.`);
  const gone = await known(db, { install, secret }) ? await db.batch([
    ...(ids ? [db.prepare(`DELETE FROM bench WHERE install = ? AND id IN (SELECT value FROM json_each(?)) RETURNING id`).bind(install, JSON.stringify(ids))]
      : [db.prepare(`DELETE FROM compat WHERE install = ? RETURNING id`).bind(install), db.prepare(`DELETE FROM bench WHERE install = ? RETURNING id`).bind(install), db.prepare(`DELETE FROM installs WHERE id = ? RETURNING NULL AS id`).bind(install)]),
    dropRepos(db), db.prepare(`DELETE FROM kept`), bump(db, 'changes'), bump(db, 'speeds'), bump(db, 'forgets'),       // forgets: tells a sweep at work that its sums are out of date
  ]) : [];
  // the kept figures are gone too. Another Worker that still has them in memory drops them when they are 5 minutes old
  state.kept.clear();
  return json({ deleted: gone.flatMap(r => r.results || []).filter(r => r.id).length });
}

// ---------- the figures, at most 5 minutes old ----------
// Made once for everyone and kept in the database, and in the memory of each Worker. They are made again only when they
// are 5 minutes old and the count they depend on has moved. Every address is answered from these copies. (Cloudflare's cache
// is not used: it does nothing on a workers.dev address, and each of its places would keep deleted rows on its own.)
//   results, overview     made together, from every row                          count: changes
//   card:…, model:…       the speeds of one card, or of one model (view.js)     count: speeds
// "make" gives { name: figures } of everything that comes from the same work.
const MAX_KEPT = 1.9e6;          // D1 holds at most 2 MB in one row; larger figures are made by each Worker for itself
const IN_MEMORY = 24;            // of the slices; the one asked for longest ago goes first
async function figures(env, state, k, count, make) {
  const db = env.DB, had = state.kept, fresh = (env.FRESH_SECONDS ?? FRESH) * 1000, young = d => !!d && clock(env) - Date.parse(d.made) < fresh;
  const hold = (name, d) => { had.delete(name); had.set(name, d); if (had.size > IN_MEMORY) had.delete(had.keys().next().value); return d; };
  if (young(had.get(k))) return hold(k, had.get(k));
  const now = await countOf(db, count);
  const kept = await db.prepare(`SELECT changes, body FROM kept WHERE k = ?`).bind(k).first();
  // unchanged ones are as good as new ones, and count as made now. Another build may have made them differently
  if (kept) {
    const d = JSON.parse(kept.body);
    if (d.build === BUILD && young(d)) return hold(k, d);
    if (d.build === BUILD && kept.changes === now) return hold(k, { ...d, made: new Date(clock(env)).toISOString() });
  }
  const all = Object.entries(await make()).map(([name, d]) => [name, { ...d, build: BUILD }]);
  const put = all.map(([name, d]) => [name, JSON.stringify(d)]).filter(([, body]) => body.length < MAX_KEPT);
  if (put.length) await db.batch(put.map(([name, body]) => db.prepare(`INSERT OR REPLACE INTO kept (k, changes, body) VALUES (?, ?, ?)`).bind(name, now, body)));
  for (const [name, d] of all) hold(name, d);
  return had.get(k);
}

export function makeWorker() {
  const state = { ready: false, day: null, kept: new Map() };       // of this Worker's memory only
  const baseOf = repo => modelName(repo).toLowerCase().replace(/_/g, '-');
  return {
    async fetch(req, env, ctx) {
      const { pathname: at, searchParams: q } = new URL(req.url), get = req.method === 'GET' || req.method === 'HEAD', post = req.method === 'POST';
      try {
        // no allow-headers: a page on another site cannot send a pass, so it can read only the open answers
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...OPEN, 'access-control-allow-methods': 'GET', 'access-control-max-age': '86400' } });
        if (!state.ready) { await schema(env.DB); state.ready = true; }
        // the work of a new day, and asking about new names, go on after the answer
        const later = work => ctx.waitUntil(work().catch(e => console.error('later:', e && e.message)));
        if (state.day !== dayOf(clock(env))) later(() => daily(env, state));
        if (post && (at === '/v1/compat' || at === '/v1/bench')) { const res = await add(req, env, at.slice(4)); later(() => checkRepos(env, baseOf)); return res; }
        if (post && at === '/v1/forget') return await forget(req, env, state);
        if (post && at === '/v1/pass') return await pass(req, env);
        if (post && at === '/v1/compare') return await beside(req, env);
        if (get && at === '/') return page(SITE);
        if (get && at === '/privacy') return page(PRIVACY);
        const all = async k => {
          const was = state.kept.get(k), d = await figures(env, state, k, 'changes', () => results(env));
          if (d !== was) later(() => checkRepos(env, baseOf));       // names still waiting for an answer
          return d;
        };
        if (get && (at === '/api/settings' || at === '/api/view')) {
          // without a pass everything below works from the open lists, in which nothing else can be asked for
          const sharer = await passFits(env, req.headers.get('authorization')), full = await all('overview'), o = sharer ? full : openOverview(full), to = sharer ? {} : OPEN;
          if (at === '/api/settings') return json(settings(o), 200, to);
          const v = readView(q, o);
          // only a card and a model that are in the lists get this far, so made-up ones cost nothing
          const part = (kind, key) => figures(env, state, `${kind}:${key}`, 'speeds', async () => ({ [`${kind}:${key}`]: await slice(env, kind, key) }));
          return json(o.empty ? { made: o.made, empty: true, open: !sharer } : answer(v, o, await part('card', v.want.card), await part('model', v.want.model)), 200, to);
        }
        if (get && (at === '/api/results' || at === '/api/model')) {
          const d = await all('results');
          if (at === '/api/results') return json(d, 200, OPEN);
          const model = d.models.find(m => m.key === q.get('key'));
          return model ? json({ made: d.made, minSetups: d.minSetups, model }, 200, OPEN) : json({ error: 'There are no results for that model yet.' }, 404, OPEN);
        }
        return json({ error: 'Not found.' }, 404);
      } catch (e) {
        if (e instanceof Refuse) return json({ error: e.message }, e.status);
        console.error(e && e.stack || e);
        return json({ error: 'Something went wrong here. Please try again later.' }, 500, get ? OPEN : {});
      }
    },
  };
}
export default makeWorker();
export { checkCompat, checkBench };
