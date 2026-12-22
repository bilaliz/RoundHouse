// Run history: the last runs of each engine and of each model, how each one went and how it ended, with its logs. The
// records are the performance records (lib/features/perf.js, data/metrics/runs/<id>.json): this file only reads them,
// pages through their logs and clears them. Everything stays in the data folder; nothing is sent anywhere.
//
//   GET    /api/history/summary                 { engines: { id: { runs, lastAt, lastHow } }, models: { … }, sig }
//   GET    /api/history/engine/<id>?before=&limit=   { summary, runs: [one-line rows, newest first], more, sig }
//   GET    /api/history/model/<id>?before=&limit=    the same for a model
//   GET    /api/history/run/<id>                { run, logs: [{ index, kind, name, path, size, gone, note }], ctxEngine }
//   GET    /api/history/run/<id>/log/<n>?before=&max=   a slice of that run's log n, read backwards: { text, start, end, from, more }
//   POST   /api/history/run/<id>/log/<n>/open   opens the log in this computer's own program for it
//   POST   /api/history/run/<id>/log/<n>/reveal shows it in its folder
//   DELETE /api/history/engine/<id>, /api/history/model/<id>   "Clear history" (a run still going is kept)
//
// A log is only ever one the run recorded, chosen by its number: never a path the page sends.
'use strict';
const { maskRun, secretsOf } = require('../secrets');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const SLICE = 16384, SLICE_MAX = 65536, PAGE = 10, PAGE_MAX = 50, NOTICE_MS = 15 * 60000;
const median = a => { const v = a.filter(x => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

// how a run ended; records from before the history kept "end" are read from what they had
function howOf(x) {
  if (x.end && x.end.how) return x.end.how;
  if (!x.endedAt) return 'running';
  return x.ended === 'failed' ? (x.readyAt ? 'ended-by-itself' : 'never-ready') : x.ended === 'unknown' ? 'found-gone' : 'stopped';
}
const row = x => ({ id: x.id, engine: x.engine, engineName: x.engineName, model: x.model, modelName: x.modelName, startedAt: x.startedAt, readyAt: x.readyAt || null, endedAt: x.endedAt || null,
  loadMs: x.loadMs ?? null, how: howOf(x), why: (x.end && x.end.why) || null, exitCode: x.end && Number.isFinite(x.end.exitCode) ? x.end.exitCode : null, reason: (x.end && x.end.reason) || x.reason || null,
  tps: x.tps ?? null, bestTps: x.bestTps ?? null, requests: x.requestCount || 0, failed: x.failedCount || 0, tokensIn: x.tokensIn || 0, tokensOut: x.tokensOut || 0, startedBy: x.startedBy || null });
function summaryOf(runs) {
  const done = runs.filter(x => howOf(x) !== 'running' || x.readyAt);
  return { runs: runs.length, tried: done.length, worked: done.filter(x => x.readyAt).length, loadMs: median(runs.map(x => x.loadMs)), tps: median(runs.map(x => x.tps)),
    lastAt: runs.length ? Math.max(...runs.map(x => x.startedAt || 0)) : null, crashed: runs.filter(x => howOf(x) === 'ended-by-itself').length };
}

module.exports = ctx => {
  const store = () => { const f = (ctx.features() || []).find(x => x.name === 'perf'); return f && f.store; };
  const listOf = (kind, id) => { const s = store(); return s ? s.list().filter(x => (kind === 'engine' ? x.engine : x.model) === id) : []; };

  // the logs of a run, each with whether it is still there and what part of it belongs to the run
  function logsOf(s, r) {
    const list = (!r.endedAt && s.logsNow(r.id)) || r.logs || [];
    return list.map((l, index) => {
      let size = null; try { size = fs.statSync(l.path).size; } catch { /* gone */ }
      const from = l.from || 0;
      const note = size == null ? 'This log is no longer there. Clean up removes engine logs older than a week.'
        : size < from ? 'This log has been started again since, so the part written during this run is gone.' : null;
      return { index, kind: l.kind, name: path.basename(l.path), path: l.path, from, to: l.to ?? null, size, gone: !!note, note };
    });
  }
  // a piece of a log that belongs to the run, ending at "before" (the end of the run's part when not given), read
  // backwards so "Show more" pages towards the start. A partial first line is left out unless it is the run's first.
  function slice(l, beforeQ, maxQ) {
    const size = fs.statSync(l.path).size;
    const from = l.from || 0, to = Math.min(l.to ?? size, size);
    const end = beforeQ != null && /^\d+$/.test(beforeQ) ? Math.max(from, Math.min(+beforeQ, to)) : to;
    const max = Math.min(SLICE_MAX, Math.max(1024, +maxQ || SLICE));
    let start = Math.max(from, end - max);
    const b = Buffer.alloc(end - start);
    if (b.length) { const fd = fs.openSync(l.path, 'r'); try { fs.readSync(fd, b, 0, b.length, start); } finally { fs.closeSync(fd); } }
    let buf = b;
    if (start > from) { const nl = b.indexOf(10); if (nl >= 0 && nl < b.length - 1) { buf = b.subarray(nl + 1); start += nl + 1; } }
    return { text: buf.toString('utf8').replace(ANSI, ''), start, end, from, to, more: start > from };
  }
  const opener = (file, folder) => {
    const child = ctx.platform.WIN
      ? spawn('explorer.exe', [folder ? `/select,"${file}"` : `"${file}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true })
      : (o => spawn(o.exe, o.args, { detached: true, stdio: 'ignore' }))(ctx.platform.opener(file, { select: folder }));
    child.on('error', () => {}); child.unref();
  };

  return {
    // runs that ended by themselves or never became ready in the last minutes, so the window can say so
    status: () => {
      const s = store(); if (!s) return null;
      const now = Date.now();
      const ended = s.list().filter(x => x.endedAt && now - x.endedAt < NOTICE_MS && /^(ended-by-itself|never-ready)$/.test(howOf(x))).slice(0, 5).map(row);
      return { sig: s.sig(), ended };
    },
    api: async ({ p, M, url, res }) => {
      if (p[0] !== 'history') return false;
      const s = store(); if (!s) { ctx.fail(res, 503, 'The run history is not available: the performance records did not load.'); return true; }
      const q = url.searchParams;
      if (p[1] === 'summary' && M === 'GET') {
        const engines = {}, models = {};
        for (const x of s.list()) for (const [bag, k] of [[engines, x.engine], [models, x.model]]) {
          const o = bag[k] || (bag[k] = { runs: 0, lastAt: 0, lastHow: null });
          o.runs++; if ((x.startedAt || 0) > o.lastAt) { o.lastAt = x.startedAt || 0; o.lastHow = howOf(x); }
        }
        ctx.send(res, 200, { engines, models, sig: s.sig() }); return true;
      }
      if ((p[1] === 'engine' || p[1] === 'model') && p[2]) {
        if (M === 'DELETE') { const ids = listOf(p[1], p[2]).filter(x => !s.live(x.id)).map(x => x.id); ctx.send(res, 200, { cleared: s.forget(ids) }); return true; }
        if (M !== 'GET') return ctx.fail(res, 405, 'Not allowed.'), true;
        const all = listOf(p[1], p[2]);
        const before = /^\d+$/.test(q.get('before') || '') ? +q.get('before') : Infinity;
        const limit = Math.min(PAGE_MAX, Math.max(1, +q.get('limit') || PAGE));
        const older = all.filter(x => (x.startedAt || 0) < before);
        ctx.send(res, 200, { summary: summaryOf(all), runs: older.slice(0, limit).map(row), more: older.length > limit, sig: s.sig() }); return true;
      }
      if (p[1] === 'run' && p[2]) {
        const r = s.read(p[2]);
        if (!r) { ctx.fail(res, 404, 'That run is no longer kept.'); return true; }
        const logs = logsOf(s, r);
        if (!p[3] && M === 'GET') {
          const { samples, requests, ...rest } = r;   // eslint-disable-line no-unused-vars
          // the context length the engine said it uses, where its log says so (llama.cpp: "n_ctx = 8192")
          let ctxEngine = null; const main = logs.find(l => l.kind === 'roundhouse' && !l.gone);
          if (main) { try { const fd = fs.openSync(main.path, 'r'); const b = Buffer.alloc(Math.min(262144, main.size)); fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd); const m = b.toString('utf8').match(/\bn_ctx\s*=\s*(\d+)/); if (m) ctxEngine = +m[1]; } catch { /* unreadable */ } }
          // settings, extra arguments and command masked, with "secret" saying so; the real values only from .../secrets
          ctx.send(res, 200, { run: { ...maskRun({ ...row(r), ...rest }), how: howOf(r) }, logs, ctxEngine }); return true;
        }
        // the real settings and command of a run, asked for on their own when the person presses Show (or Start again)
        if (p[3] === 'secrets' && !p[4] && M === 'GET') { ctx.send(res, 200, secretsOf(r)); return true; }
        if (p[3] === 'log' && /^\d+$/.test(p[4] || '')) {
          const l = logs[+p[4]];
          if (!l) { ctx.fail(res, 404, 'That run has no such log.'); return true; }
          if (l.gone) { ctx.fail(res, 410, l.note); return true; }
          const entry = l;                                   // the path is the run's own record of it
          if (!p[5] && M === 'GET') { try { ctx.send(res, 200, slice(entry, q.get('before'), q.get('max'))); } catch (e) { ctx.fail(res, 410, `The log could not be read: ${e.message}`); } return true; }
          if ((p[5] === 'open' || p[5] === 'reveal') && M === 'POST') { opener(entry.path, p[5] === 'reveal'); ctx.send(res, 200, { ok: true }); return true; }
        }
      }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
  };
};
