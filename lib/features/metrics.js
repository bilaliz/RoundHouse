// Live speed and a request log: every request through the shared /v1 address, with its timing and token counts.
// The last 500 are kept in memory and every one is appended to data/metrics/requests.jsonl (about 5 MB, then the file
// is set aside once as requests.1.jsonl and a new one begun). Each running model gets a rolling speed from its last few.
'use strict';
const fs = require('fs');
const path = require('path');

const KEEP = 500, ROLL = 5, CAP = 5 * 1024 * 1024;

// The app behind a request, from its user agent: a friendly name where it is recognisable, else its first word.
const APPS = [
  [/^RoundHouse-MCP/i, 'Coding tool (RoundHouse tools)'], [/^codex/i, 'Codex'], [/claude-cli|claude-code/i, 'Claude Code'], [/^Anthropic\/Python/i, 'Anthropic library (Python)'], [/^Anthropic\/JS/i, 'Anthropic library (JavaScript)'],
  [/^ollama-python/i, 'Ollama library (Python)'], [/^ollama-js/i, 'Ollama library (JavaScript)'],
  [/^RoundHouse-Compare/i, 'Compare'], [/open-?webui/i, 'Open WebUI'], [/SillyTavern/i, 'SillyTavern'], [/AnythingLLM/i, 'AnythingLLM'],
  [/LibreChat/i, 'LibreChat'], [/Msty/i, 'Msty'], [/Chatbox/i, 'Chatbox'], [/\bJan\//i, 'Jan'], [/Continue/i, 'Continue'], [/\bCline\b/i, 'Cline'],
  [/Roo-?Code/i, 'Roo Code'], [/\bCursor\//i, 'Cursor'], [/\bZed\//i, 'Zed'], [/Obsidian/i, 'Obsidian'], [/aider/i, 'Aider'], [/litellm/i, 'LiteLLM'],
  [/langchain/i, 'LangChain'], [/llama-?index/i, 'LlamaIndex'], [/OpenAI\/Python/i, 'OpenAI library (Python)'], [/OpenAI\/JS/i, 'OpenAI library (JavaScript)'],
  [/python-requests/i, 'Python'], [/python-httpx|^httpx/i, 'Python'], [/aiohttp/i, 'Python'], [/^curl\//i, 'curl'], [/PowerShell/i, 'PowerShell'],
  [/^Wget/i, 'wget'], [/^(node-fetch|undici|node)\b/i, 'Node.js'], [/^okhttp/i, 'Java app'], [/^Go-http-client/i, 'Go app'],
  [/Mozilla\/.*(Firefox|Chrome|Safari|Edg)/i, 'Web browser'],
];
function appOf(ua, own) {
  if (own) return 'RoundHouse Chat';
  const s = String(ua || '').trim();
  if (!s) return 'Unknown app';
  for (const [re, name] of APPS) if (re.test(s)) return name;
  const first = s.split(/[\s/;(]/)[0].replace(/[-_]+/g, ' ').trim();
  return first ? first.slice(0, 28) : 'Unknown app';
}

module.exports = ctx => {
  const DIR = path.join(ctx.DATA, 'metrics');
  const FILE = path.join(DIR, 'requests.jsonl'), OLD = path.join(DIR, 'requests.1.jsonl');
  let recent = [];                       // oldest first
  const byInst = new Map();              // instance id -> { count, last: [records] }
  let total = 0, lastAt = 0, seq = 0;
  const seen = [];                       // { ua, path, own, at } from beforeRoute, matched to requestStarted

  const note = r => {
    let s = byInst.get(r.instance); if (!s) byInst.set(r.instance, s = { count: 0, last: [] });
    s.count++;
    s.last.push(r); if (s.last.length > ROLL) s.last.shift();
  };
  const summary = s => {
    const fast = s.last.filter(r => r.tps > 0), first = s.last.filter(r => r.firstMs != null && r.stream);
    const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    return { count: s.count, tps: avg(fast.map(r => r.tps)), firstMs: avg(first.map(r => r.firstMs)), at: s.last.length ? s.last[s.last.length - 1].at : 0 };
  };

  function write(r) {
    try {
      fs.mkdirSync(DIR, { recursive: true });
      let size = 0; try { size = fs.statSync(FILE).size; } catch { /* first one */ }
      if (size > CAP) { try { fs.rmSync(OLD, { force: true }); } catch { /* in use */ } fs.renameSync(FILE, OLD); }
      fs.appendFileSync(FILE, `${JSON.stringify(r)}\n`);
    } catch (e) { console.error('Request log could not be written:', e.message); }
  }

  function record(x) {
    const ended = x.endedAt || Date.now();
    const u = x.usage || {};
    const prompt = Number.isFinite(+u.prompt_tokens) ? +u.prompt_tokens : null;
    const completion = Number.isFinite(+u.completion_tokens) ? +u.completion_tokens : null;
    // tokens per second over the time the answer was arriving. An answer that came back in one piece (not streamed)
    // has no such stretch, so its whole time counts, which includes reading the prompt.
    const genMs = x.stream && x.firstAt ? ended - x.firstAt : ended - x.startedAt;
    const tps = completion && genMs >= 30 ? completion / (genMs / 1000) : null;
    const r = { id: `${Date.now().toString(36)}${(seq++).toString(36)}`, at: x.startedAt, app: appOf(x.client, x.own), client: String(x.client || '').slice(0, 160),
      instance: x.instance, model: x.model, alias: x.alias, engine: x.engine, path: x.path, method: x.method, api: x.via || 'openai', stream: !!x.stream, status: x.status || 0,
      firstMs: x.firstAt ? x.firstAt - x.startedAt : null, totalMs: ended - x.startedAt, prompt, completion, tps: tps && Math.round(tps * 10) / 10,
      ...(x.retry ? { retry: String(x.retry).slice(0, 200) } : {}), ...(x.retried ? { retried: String(x.retried).slice(0, 200) } : {}) };   // plan B: this one was sent on / this one is the second try
    recent.push(r); if (recent.length > KEEP) recent = recent.slice(-KEEP);
    total++; lastAt = Date.now(); note(r); write(r);
  }

  function load() {
    const lines = [];
    for (const f of [OLD, FILE]) { try { lines.push(...fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)); } catch { /* none yet */ } }
    recent = lines.slice(-KEEP).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    for (const r of recent) note(r);
    total = recent.length; lastAt = recent.length ? Date.now() : 0;
  }

  const engineNames = () => Object.fromEntries(ctx.engines.load().map(m => [m.id, m.name]));

  return {
    ready: async () => load(),
    // the request's own headers are only seen here: whether it came from RoundHouse's own window, and the full agent
    beforeRoute: async ({ req, url }) => {
      const origin = req.headers.origin || req.headers.referer || '';
      const own = /^http:\/\/(127\.0\.0\.1|localhost):(\d+)/.test(origin) && +origin.match(/:(\d+)/)[1] === ctx.PORT;
      seen.push({ ua: req.headers['user-agent'] || '', path: url.pathname, own, at: Date.now() });
      while (seen.length > 50 || (seen.length && Date.now() - seen[0].at > 600000)) seen.shift();
    },
    requestStarted: x => {
      const k = seen.findIndex(s => s.ua === (x.client || '') && s.path === x.path);
      if (k >= 0) { x.own = seen[k].own; seen.splice(k, 1); }
    },
    afterRequest: x => record(x),
    status: () => {
      const instances = {};
      const ids = new Set(ctx.runner.list().map(i => i.id));
      for (const [id, s] of byInst) if (ids.has(id)) instances[id] = summary(s);
      return { total, lastAt, instances };
    },
    api: async ({ p, M, url, res }) => {
      if (p[0] !== 'metrics') return false;
      if (p[1] === 'requests' && M === 'GET') {
        const model = url.searchParams.get('model') || '';
        const names = engineNames();
        const list = recent.filter(r => !model || r.model === model).slice().reverse().map(r => ({ ...r, engineName: names[r.engine] || r.engine }));
        const models = [...new Set(recent.map(r => r.model).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
        ctx.send(res, 200, { requests: list, models, total, lastAt, file: FILE });
        return true;
      }
      if (p[1] === 'requests' && M === 'DELETE') {
        recent = []; byInst.clear(); total = 0; lastAt = Date.now();
        for (const f of [FILE, OLD]) { try { fs.rmSync(f, { force: true }); } catch { /* in use */ } }
        ctx.send(res, 200, { ok: true });
        return true;
      }
      if (p[1] === 'instances' && M === 'GET') { ctx.send(res, 200, { instances: Object.fromEntries([...byInst].map(([id, s]) => [id, summary(s)])) }); return true; }
      ctx.fail(res, 404, 'Not found.');
      return true;
    },
  };
};
