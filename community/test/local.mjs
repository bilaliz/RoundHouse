// Runs the collector on this computer, with a SQLite file standing in for D1: node test/local.mjs [port] [dbfile]
// Nothing goes online. Used to try Switchboard's sharing end to end before the collection is published.
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';

const PORT = +(process.argv[2] || 8787);
const db = new DatabaseSync(process.argv[3] || ':memory:');

// the parts of the D1 API the Worker uses
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  first: async () => db.prepare(sql).get(...args) ?? null,
  all: async () => ({ results: db.prepare(sql).all(...args) }),
  run: async () => db.prepare(sql).run(...args),
  _run: () => db.prepare(sql).run(...args),
});
const DB = { prepare: sql => stmt(sql), batch: async list => { db.exec('BEGIN'); try { for (const s of list) s._run(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } return []; } };
globalThis.caches = { default: { match: async () => null, put: async () => {} } };

http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const request = new Request(`http://127.0.0.1:${PORT}${req.url}`, { method: req.method, headers: { ...req.headers, 'cf-connecting-ip': req.socket.remoteAddress }, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body });
  const out = await worker.fetch(request, { DB, ADMIN_TOKEN: process.env.ADMIN_TOKEN }, { waitUntil: () => {} });
  res.writeHead(out.status, Object.fromEntries(out.headers)); res.end(Buffer.from(await out.arrayBuffer()));
}).listen(PORT, '127.0.0.1', () => console.log(`collector on http://127.0.0.1:${PORT}`));
