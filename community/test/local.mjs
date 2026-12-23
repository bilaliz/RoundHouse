// The collector on this computer, with SQLite standing in for D1. Nothing goes online: Hugging Face is never asked, and
// every name of a known publisher counts as existing unless CHECK_REPO says otherwise.
//   by hand:  node test/local.mjs [port] [dbfile] [--seed[=few|some|many]]     --seed fills it with invented results
//   in tests: const c = collector({ env }); await c.post('/v1/compat', {...}); await c.get('/api/results')
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { makeWorker } from '../src/index.js';

// the parts of the D1 API the Worker uses, with its limits on statement size and parameters
function d1(db) {
  const run = (sql, args) => {
    if (sql.length > 100000 || args.length > 100) throw new Error('D1 would refuse this statement');
    // D1 takes ?1 and ? alike as places in one list; node:sqlite wants the numbered ones by name
    const numbered = /\?\d/.test(sql), s = db.prepare(numbered ? sql.replace(/\?(\d+)/g, '$p$1') : sql);
    return { results: numbered ? s.all(Object.fromEntries(args.map((a, i) => [`p${i + 1}`, a]))) : s.all(...args) };
  };
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => run(sql, args).results[0] ?? null, all: async () => run(sql, args), run: async () => run(sql, args), _run: () => run(sql, args) });
  return { prepare: sql => stmt(sql), batch: async list => { db.exec('BEGIN'); try { const out = list.map(s => s._run()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
}

export function collector({ file = ':memory:', env = {} } = {}) {
  const db = new DatabaseSync(file), all = { DB: d1(db), CHECK_REPO: async () => ({ state: 'yes' }), ...env };
  let worker = makeWorker(), waiting = [];
  const settle = async () => { while (waiting.length) await Promise.all(waiting.splice(0)); };
  const fetch = (path, init) => worker.fetch(new Request(new URL(path, 'http://127.0.0.1'), init), all, { waitUntil: p => waiting.push(p) });
  return { db, env: all, settle, fetch,
    restart: () => { worker = makeWorker(); },                          // a fresh Worker over the same database
    post: async (path, body, headers = {}) => { const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.1', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }); await settle(); return { status: r.status, ...await r.json() }; },
    get: async (path, headers = {}) => { const r = await fetch(path, { headers }); await settle(); return { status: r.status, ...await r.json() }; } };
}

export function serve({ port = 0, ...o } = {}) {
  const c = collector(o);
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const x of req) chunks.push(x);
    // the seed speaks for many homes from one computer, so here (and only here) a request may name its own address
    const headers = { ...req.headers, 'cf-connecting-ip': req.headers['x-test-address'] || req.socket.remoteAddress };
    const out = await c.fetch(req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
    res.writeHead(out.status, Object.fromEntries(out.headers)); res.end(Buffer.from(await out.arrayBuffer())); await c.settle();
  });
  return new Promise((ok, no) => server.on('error', no).listen(port, '127.0.0.1', () => ok({ ...c, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2).filter(a => !a.startsWith('--seed')), seeded = process.argv.find(a => a.startsWith('--seed'));
  const s = await serve({ port: +(args[0] || 18787), file: args[1], env: { FRESH_SECONDS: seeded ? 5 : 0 } });
  if (seeded) console.log(await (await import('../seed.mjs')).seed(s.url, seeded.split('=')[1]));
  console.log(`collector on ${s.url}`);
}
