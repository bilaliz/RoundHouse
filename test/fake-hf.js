'use strict';
// A stand-in for Hugging Face's dataset viewer (/rows), on a spare local port, for tests. Rows are made up from their
// index. plan(request) may answer instead: { status, headers, body } , 'hang' (never answers), or nothing for rows.
const http = require('http');

const ROWS = {
  gsm8k: i => ({ question: `What is ${i} plus 0?`, answer: `It stays the same.\n#### ${i}` }),
  hellaswag: i => ({ ctx: `Scene ${i} starts and`, endings: ['ends one way.', 'ends another way.', 'stops.', 'goes on.'], label: String(i % 4), activity_label: `Activity ${i % 7}` }),
};

async function fakeHf({ totals = {}, plan = () => null } = {}) {
  const log = []; const hanging = new Set();
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); const q = Object.fromEntries(u.searchParams);
    const r = { path: u.pathname, dataset: q.dataset, config: q.config, split: q.split, offset: +q.offset, length: +q.length, auth: req.headers.authorization || null, n: log.length };
    log.push(r);
    const special = plan(r);
    if (special === 'hang') { hanging.add(res); res.on('close', () => hanging.delete(res)); return; }
    if (special) { res.writeHead(special.status, { 'Content-Type': 'application/json', ...(special.headers || {}) }); return res.end(JSON.stringify(special.body || { error: 'fake error' })); }
    const set = Object.keys(ROWS).find(k => q.dataset.toLowerCase().includes(k)) || 'gsm8k';
    const total = totals[set] || 250;
    const rows = []; for (let i = r.offset; i < Math.min(total, r.offset + Math.min(100, r.length)); i++) rows.push({ row_idx: i, row: ROWS[set](i), truncated_cells: [] });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ features: [], rows, num_rows_total: total, num_rows_per_page: 100, partial: false }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, log, close: () => new Promise(r => { for (const res of hanging) res.destroy(); server.close(r); server.closeAllConnections && server.closeAllConnections(); }) };
}

module.exports = { fakeHf, ROWS };
