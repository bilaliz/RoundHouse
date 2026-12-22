'use strict';
// Stars, forks and the date of the last change for each engine's GitHub project, for sorting the Engines page, and
// which systems each engine runs on, for filtering it. GitHub is asked at most once a day per project: first its API
// (60 requests an hour without a sign-in), then, when that limit is reached, the project's public page and its
// commit feed. Answers are kept in data/repos/repos.json.
const fs = require('fs');
const path = require('path');

// projects whose plug-ins do not name a GitHub address (variants share their base engine's project)
const KNOWN = {
  vllm: 'vllm-project/vllm', sglang: 'sgl-project/sglang', lmdeploy: 'InternLM/lmdeploy', trtllm: 'NVIDIA/TensorRT-LLM',
  lightllm: 'ModelTC/lightllm', max: 'modular/modular', 'mlc-llm': 'mlc-ai/mlc-llm', ignis: 'gpillon/ignis',
  'llama-cpp': 'ggml-org/llama.cpp', ollama: 'ollama/ollama', basalt: 'jesdga95/basalt', strata: 'Niko1221/Strata',
};
const CLOSED = new Set(['lm-studio', 'nim-docker']);              // no public source
const base = id => id.replace(/-(wsl|docker|windows|gguf)$/, '');

module.exports = ctx => {
  const dir = path.join(ctx.DATA, 'repos'); const file = path.join(dir, 'repos.json');
  let cache = {}; try { cache = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
  const save = () => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(cache, null, 1)); } catch { /* next time */ } };
  const DAY = 864e5;
  let apiBlockedUntil = 0, busy = null;

  // every plug-in file, including ones for the other system, read as written
  function plugins() {
    // shipped ones, then the user's own (which replace a shipped one with the same id)
    const byId = new Map();
    for (const edir of [ctx.engines.ENGINE_DIR, ctx.engines.USER_DIR]) {
      let files = []; try { files = fs.readdirSync(edir).filter(f => f.endsWith('.json') && f !== 'removed.json'); } catch { continue; }
      for (const f of files) { try { const m = JSON.parse(fs.readFileSync(path.join(edir, f), 'utf8').replace(/^\uFEFF/, '')); byId.set(m.id || path.basename(f, '.json'), m); } catch { /* a broken file is shown by the core */ } }
    }
    return [...byId.values()];
  }
  function repoOf(m) {
    if (CLOSED.has(m.id)) return null;
    if (typeof m.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(m.repo)) return m.repo;
    const s = JSON.stringify([m.website, m.install, m.linux && m.linux.install, m.windows && m.windows.install]);
    const hit = s.match(/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?=[/#?"\\]|$)/);
    if (hit && !/^(orgs|features|settings)$/.test(hit[1])) return `${hit[1]}/${hit[2]}`;
    return KNOWN[m.id] || KNOWN[base(m.id)] || null;
  }
  // the systems an engine runs on, as tags: windows, wsl, docker, linux, mac
  function systems(m) {
    const t = new Set(); const plats = Array.isArray(m.platforms) ? m.platforms : ['windows', 'linux'];
    if (/-docker$/.test(m.id) || (m.install && m.install.needs === 'docker')) { t.add('docker'); if (plats.includes('mac')) t.add('mac'); return [...t]; }
    if (/-wsl$/.test(m.id) || (m.install && m.install.needs === 'wsl')) { t.add('wsl'); return [...t]; }
    if (plats.includes('windows') && !(m.install && m.install.needs === 'linux')) t.add('windows');
    if (plats.includes('linux') && (m.linux || !m.platforms || !plats.includes('windows'))) t.add('linux');
    if (m.platforms && plats.length === 1 && plats[0] === 'linux') t.add('linux');
    if (plats.includes('mac')) t.add('mac');
    return [...t];
  }

  const fetchText = async (url, accept) => { const r = await fetch(url, { headers: { 'user-agent': 'roundhouse-local', accept: accept || '*/*', ...require('../accounts').githubAuth(url) }, signal: AbortSignal.timeout(15000) }); return r; };
  async function viaApi(repo) {
    if (Date.now() < apiBlockedUntil) return null;
    const r = await fetchText(`https://api.github.com/repos/${repo}`, 'application/vnd.github+json');
    if (r.status === 403 || r.status === 429) { apiBlockedUntil = (+r.headers.get('x-ratelimit-reset') || 0) * 1000 || Date.now() + 3600e3; return null; }
    if (r.status === 404) return { missing: true };
    if (!r.ok) return null;
    const j = await r.json();
    return { stars: j.stargazers_count, forks: j.forks_count, updated: j.pushed_at, archived: !!j.archived, name: j.full_name };
  }
  async function viaPage(repo) {
    const r = await fetchText(`https://github.com/${repo}`, 'text/html'); if (r.status === 404) return { missing: true }; if (!r.ok) return null;
    const html = await r.text();
    const num = re => { const m = html.match(re); return m ? +m[1].replace(/[^\d]/g, '') : null; };
    // the page carries the numbers in its embedded data ("stargazerCount":98830) and, on older layouts, in counter titles
    const stars = num(/"stargazerCount":(\d+)/) ?? num(/id="repo-stars-counter-star"[^>]*title="([\d,]+)"/);
    const forks = num(/"forksCount":(\d+)/) ?? num(/id="repo-network-counter"[^>]*title="([\d,]+)"/);
    let updated = null;
    const a = await fetchText(`https://github.com/${repo}/commits.atom`, 'application/atom+xml').catch(() => null);
    if (a && a.ok) { const m = (await a.text()).match(/<updated>([^<]+)<\/updated>/); if (m) updated = m[1]; }
    if (stars == null && updated == null) return null;
    return { stars, forks, updated, archived: /This repository has been archived/.test(html), name: repo };
  }
  async function refresh(force = false) {
    if (busy) return busy;
    busy = (async () => {
      const repos = [...new Set(plugins().map(repoOf).filter(Boolean))];
      const due = repos.filter(r => force || !cache[r] || cache[r].stars == null || Date.now() - cache[r].at > DAY);
      for (const repo of due) {
        try {
          const got = (await viaApi(repo)) || (await viaPage(repo));
          if (got) { cache[repo] = { ...got, at: Date.now() }; save(); }
        } catch { /* try again next time */ }
      }
    })().finally(() => { busy = null; });
    return busy;
  }

  return {
    ready: async () => { setTimeout(() => refresh().catch(() => {}), 5000); setInterval(() => refresh().catch(() => {}), 6 * 3600e3).unref(); },
    status: () => ({ busy: !!busy }),
    api: async ({ p, M, res }) => {
      if (p[0] !== 'repos') return;
      if (M === 'POST' && p[1] === 'refresh') { refresh(true).catch(() => {}); ctx.send(res, 200, { ok: true }); return true; }
      if (M !== 'GET') return;
      const here = ctx.platform.OS;                    // 'windows', 'linux' or 'mac'
      const all = plugins();
      const loaded = new Set(ctx.engines.load().map(m => m.id));
      const engines = all.map(m => {
        const repo = repoOf(m); const c = repo && cache[repo];
        return { id: m.id, name: m.name || m.id, tagline: m.tagline || '', tint: m.tint || null, repo, closed: CLOSED.has(m.id), systems: systems(m), here: loaded.has(m.id),
          install: m.install || null, stars: c ? c.stars : null, forks: c ? c.forks : null, updated: c ? c.updated : null, archived: c ? c.archived : false };
      });
      ctx.send(res, 200, { engines, os: here, checking: !!busy || engines.some(e => e.repo && !cache[e.repo]) });
      if (engines.some(e => e.repo && !cache[e.repo])) refresh().catch(() => {});
      return true;
    },
  };
};
