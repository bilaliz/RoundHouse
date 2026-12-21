// "Add an engine", way 1: a server that is already running. From an address and what its /v1/models answered, the
// plug-in of a service RoundHouse only attaches to (spec section 30): it never starts, stops or updates it, needs no
// program, and lists the server's models in the library under a format only it uses.
'use strict';

const LOOP = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
// "127.0.0.1:8000", "localhost:8000/v1", "http://[::1]:8000/" -> { base: "http://127.0.0.1:8000", openai: "/v1", host, port }
// The address is only ever http (a server on this computer) and has no user, password, query or fragment.
function address(text) {
  let s = String(text || '').trim();
  if (!s) throw new Error('Type the address the server answers at, such as 127.0.0.1:8000.');
  if (!/^[a-z]+:\/\//i.test(s)) s = `http://${s}`;
  let u; try { u = new URL(s); } catch { throw new Error(`"${String(text).slice(0, 80)}" is not an address RoundHouse can read. Type it as 127.0.0.1:8000.`); }
  if (u.protocol !== 'http:') throw new Error('Use an http:// address. A server on this computer does not need https.');
  if (u.username || u.password) throw new Error('Leave the user name and password out of the address. RoundHouse sends no sign-in to a server added this way.');
  if (u.search || u.hash) throw new Error('Leave anything after ? or # out of the address.');
  if (!u.port) throw new Error('Add the port, such as 127.0.0.1:8000.');
  if (['0.0.0.0', '[::]', '::'].includes(u.hostname)) u.hostname = '127.0.0.1';
  if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
  const p = u.pathname.replace(/\/+$/, '');
  // the OpenAI-style part: what was typed after the port (/v1, /api/v1), else /v1
  const openai = p && /\/v\d+$/.test(p) ? p : p ? `${p}/v1` : '/v1';
  return { base: `http://${u.host}`, openai, host: u.hostname, port: +u.port, loopback: LOOP.has(u.hostname), shown: `${u.host}${openai === '/v1' ? '' : openai.replace(/\/v1$/, '')}` };
}

// The models in a /v1/models answer: { data: [{ id }] } (OpenAI), or { models: [{ name }] } as some servers add
function modelsIn(json) {
  const key = json && typeof json === 'object' ? (Array.isArray(json.data) ? 'data' : Array.isArray(json.models) ? 'models' : null) : null;
  if (!key) return null;
  const out = json[key].map(e => (typeof e === 'string' ? { id: e } : e && typeof e === 'object' ? { id: String(e.id ?? e.name ?? e.model ?? ''), owner: e.owned_by ? String(e.owned_by) : null } : null))
    .filter(e => e && e.id).slice(0, 500);
  out.key = key;
  return out;
}
const OWNERS = { llamacpp: 'llama.cpp server', 'llama.cpp': 'llama.cpp server', vllm: 'vLLM', sglang: 'SGLang', 'llama-swap': 'llama-swap', koboldcpp: 'KoboldCpp', lmdeploy: 'LMDeploy', tabbyapi: 'TabbyAPI', mlx: 'MLX server', openai: null, system: null, organization_owner: null, user: null, library: null };
// A name to start from: what the server says it is (owned_by), and where it answers
function suggestName(models, a) {
  const owner = (models || []).map(m => m.owner).find(o => o && OWNERS[o.toLowerCase()] !== null);
  const who = owner ? (OWNERS[owner.toLowerCase()] || owner) : 'Server';
  return `${who} at ${a.port}`;
}
const idOf = name => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'server';
const NOT_CHAT = /(^|[-_. /])(embed(ding)?s?|rerank(er)?|bge|e5|gte|minilm|nomic-embed|whisper|tts|kokoro)([-_. /]|$)/i;
const kindOf = id => (/(^|[-_. /])(flux|sdxl|sd[-_.]?(1|2|3)|stable-diffusion|qwen-image|z-image|hidream)([-_. /\d]|$)/i.test(String(id)) ? 'images'
  : NOT_CHAT.test(String(id)) ? (/rerank/i.test(id) ? 'rerank' : /whisper/i.test(id) ? 'speech' : /tts|kokoro/i.test(id) ? 'speak' : 'embedding') : 'chat');
// The Hugging Face pipeline tags (spec section 22, "tasks") the server's models and the route that answered the try say
// it serves, so its models land on the right Try page tab and only its chat models are offered for chat
const TASK = { chat: 'text-generation', embedding: 'feature-extraction', rerank: 'text-ranking', images: 'text-to-image', speech: 'automatic-speech-recognition', speak: 'text-to-speech' };
function tasksOf(models, tried) {
  const kinds = new Set((models || []).map(m => kindOf(m.id)));
  if (tried && tried.ok) kinds.add(tried.kind === 'embedding' ? 'embedding' : 'chat');
  return [...kinds].map(k => TASK[k]).filter(Boolean);
}

// The plug-in. tried: { on, route, model, ok } from the Try step, when the person pressed it and it answered.
function plugin({ a, name, id, models, tried = null, today, listKey = 'data' }) {
  const fmt = `attach-${id}`.slice(0, 40);
  const listed = `${a.openai}/models`;
  const where = a.base.replace(/^http:\/\//, '');
  const verified = tried && tried.ok ? { on: today, version: 'not reported by the server', what: `listed ${models.length} model${models.length === 1 ? '' : 's'} at ${where}${listed} and answered a ${tried.kind === 'embedding' ? 'request' : 'chat request'} for ${String(tried.model).slice(0, 80)} at ${tried.route}` } : false;
  return {
    id, name,
    tagline: `A server already running at ${where}, which RoundHouse uses where it runs.`,
    kind: 'service',
    formats: [fmt],
    tasks: tasksOf(models, tried),
    help: [],
    noOptions: `It runs with its own settings. RoundHouse only uses it at ${where}, and never starts, stops or changes it.`,
    install: { manual: 'It was added as a server that was already running on this computer, so there was nothing to install.', summary: 'Start it yourself; RoundHouse uses it where it runs and never starts, stops or updates it.' },
    verified,
    notes: `Added in RoundHouse on ${today} from the server answering at ${where}. RoundHouse attaches to it and never starts, stops or updates it.`,
    service: {
      attach: true,
      address: { candidates: [a.base], ...(a.loopback ? { loopback: true } : {}) },
      health: { http: `GET ${listed}`, expect: listKey, timeoutSec: 3 },
      models: { http: `GET ${listed}`, list: listKey, id: listKey === 'data' ? 'id' : 'name' },
      loaded: { http: `GET ${listed}`, list: listKey, id: listKey === 'data' ? 'id' : 'name' },
      // nothing is loaded or unloaded: the server keeps its models itself. Start checks it still lists the model.
      load: { http: `GET ${listed}`, timeoutSec: 10 },
      unload: { http: `GET ${listed}`, timeoutSec: 10 },
      openai: a.openai,
      format: fmt,
    },
  };
}

module.exports = { address, modelsIn, suggestName, idOf, kindOf, tasksOf, plugin, LOOP };
