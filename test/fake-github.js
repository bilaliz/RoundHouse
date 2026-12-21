'use strict';
// A stand-in for api.github.com, for "Add an engine" way 3: it answers with the releases and READMEs recorded from
// real projects on 2026-12-21 (test/fixtures/addengine/github/<name>/), and keeps every request it was sent.
// Usage: node test/fake-github.js --port N
//   GET /repos/<owner>/<name>                 repo.json's "repo"
//   GET /repos/<owner>/<name>/releases/latest latest.json (404 when there is none)
//   GET /repos/<owner>/<name>/releases        releases.json, else [latest]
//   GET /repos/<owner>/<name>/readme          readme.md (raw)
//   GET /debug/requests                       { requests: [{ method, path, auth }] }
const http = require('http'), fs = require('fs'), path = require('path');
const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const DIR = path.join(__dirname, 'fixtures', 'addengine', 'github');
const projects = {};
for (const d of fs.readdirSync(DIR)) { const r = JSON.parse(fs.readFileSync(path.join(DIR, d, 'repo.json'), 'utf8')); projects[r.repo.full_name.toLowerCase()] = d; }
const seen = [];
const read = (d, f) => { try { return fs.readFileSync(path.join(DIR, d, f), 'utf8'); } catch { return null; } };
http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  if (p === '/debug/requests') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ requests: seen })); }
  seen.push({ method: req.method, path: req.url, auth: req.headers.authorization || null, accept: req.headers.accept || null });
  const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const m = p.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/); if (!m || req.method !== 'GET') return json(404, { message: 'Not Found' });
  const d = projects[`${m[1]}/${m[2]}`.toLowerCase()]; if (!d) return json(404, { message: 'Not Found' });
  const rest = m[3] || '';
  if (!rest) return json(200, JSON.parse(read(d, 'repo.json')).repo);
  if (rest === '/releases/latest') { const l = read(d, 'latest.json'); return l ? json(200, JSON.parse(l)) : json(404, { message: 'Not Found' }); }
  if (rest === '/releases') { const r = read(d, 'releases.json'); return json(200, r ? JSON.parse(r) : [JSON.parse(read(d, 'latest.json'))]); }
  if (rest === '/readme') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(read(d, 'readme.md') || ''); }
  json(404, { message: 'Not Found' });
}).listen(+arg('port', 8096), '127.0.0.1', () => console.log(`fake github listening on http://127.0.0.1:${arg('port', 8096)}`));
process.on('SIGTERM', () => process.exit(0));
// --exit-after MS: ends by itself after that long (a manual browser pass leaves nothing running)
if (+arg('exit-after', 0)) setTimeout(() => process.exit(0), +arg('exit-after', 0)).unref();
