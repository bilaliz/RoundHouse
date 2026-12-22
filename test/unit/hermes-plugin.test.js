'use strict';
// The Hermes packages (integrations/hermes): their shape, and the page's JavaScript with stand-ins for Hermes' parts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { TOOLS } = require('../../lib/mcp');

const ROOT = path.join(__dirname, '..', '..', 'integrations', 'hermes');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));

test('each package can be installed alone, and says what it adds', () => {
  const main = read('roundhouse', 'plugin.yaml'), provider = read('roundhouse-provider', 'plugin.yaml');
  assert.match(main, /^name: roundhouse$/m); assert.match(provider, /^name: roundhouse-provider$/m); assert.match(provider, /^kind: model-provider$/m);
  assert.strictEqual(main.match(/^version: (.+)$/m)[1], provider.match(/^version: (.+)$/m)[1]);
  assert.deepStrictEqual([...main.matchAll(/^ {2}- (roundhouse_\w+)$/gm)].map(m => m[1]), TOOLS.map(t => t.name), 'the same six tools as the MCP server');
  assert.strictEqual(read('roundhouse', 'client.py'), read('roundhouse-provider', 'client.py'), 'the client is the same file in both');
  const dash = JSON.parse(read('roundhouse', 'dashboard', 'manifest.json')); assert.strictEqual(dash.name, 'roundhouse');
  for (const f of [dash.entry, dash.api]) assert.ok(fs.existsSync(path.join(ROOT, 'roundhouse', 'dashboard', f)), f);
  assert.ok(read('README.md').split('\n').length <= 60, 'the README fits a screen');
  assert.match(read('roundhouse', 'skills', 'local-models', 'SKILL.md'), /^---\nname: local-models\ndescription: .+\n---\n/);
  assert.deepStrictEqual(files(ROOT).filter(f => /\.pyc$/.test(f)), []);
});

test('the page never sees the key, and uses only what Hermes gives a plug-in', () => {
  const js = read('roundhouse', 'desktop', 'plugin.js');
  assert.deepStrictEqual([...js.matchAll(/from '([^']+)'/g)].map(m => m[1]), ['@hermes/plugin-sdk', 'react', 'react/jsx-runtime']);
  for (const src of [js, read('roundhouse', 'dashboard', 'dist', 'index.js')]) {
    assert.doesNotMatch(src, /launch\.key|X-RoundHouse-Key|\beval\(|innerHTML|document\.|localStorage/);
    assert.doesNotMatch(src, /#[0-9a-f]{3,8}\b|rgb\(/i, 'colours come from the theme');
  }
});

// ---- stand-ins: jsx() gives { type, props }, a component is run where it stands, hooks answer from "world" ----
const HERMES = ['Button', 'ConfirmDialog', 'EmptyState', 'ErrorState', 'ScrollArea', 'SearchField', 'Skeleton', 'StatusDot', 'Tip'];
function load(world) {
  const jsx = (type, props, key) => ({ type, props, key });
  const sdk = { ...Object.fromEntries(HERMES.map(n => [n, n])), cn: (...c) => c.filter(Boolean).join(' '),
    PALETTE_AREA: 'palette', ROUTES_AREA: 'routes', SIDEBAR_NAV_AREA: 'nav', STATUSBAR_AREAS: { right: 'status' },
    useValue: v => v, useQueryClient: () => ({ invalidateQueries: () => world.log.push('refresh') }),
    useQuery: q => { world.query = q; return { isPending: false, isError: false, isFetching: false, refetch: () => world.log.push('again'), ...world.answer }; },
    useMutation: m => ({ isPending: false, mutate: async v => { try { await m.mutationFn(v); } catch (e) { m.onError(e); } finally { if (m.onSettled) m.onSettled(); } } }),
    host: { state: { focusedSessionId: world.session, activeSessionId: null }, navigate: p => world.log.push(`go ${p}`), notify: n => world.log.push(`${n.kind}: ${n.message}`), notifyError: (e, m) => world.log.push(`error: ${m}`),
      request: async (...a) => { world.asked.push(a); return world.reply ? world.reply(...a) : {}; } } };
  const states = []; let at = 0;
  world.reset = () => { at = 0; };
  const react = { useState: first => { const i = at++; if (!(i in states)) states[i] = first; return [states[i], v => { states[i] = v; }]; } };
  const src = read('roundhouse', 'desktop', 'plugin.js').replace(/import \{([^}]+)\} from '([^']+)'/g, (_, names, from) => `const {${names}} = from(${JSON.stringify(from)})`).replace('export default', 'plugin =');
  const box = { from: n => { const m = { '@hermes/plugin-sdk': sdk, react, 'react/jsx-runtime': { jsx, jsxs: jsx } }[n];
    return new Proxy(m, { get: (o, k) => { assert.ok(k in o, `${String(k)} is not a stand-in`); return o[k]; } }); }, plugin: null };
  vm.runInNewContext(src, box);
  const areas = {};
  box.plugin.register({ register: c => { (areas[c.area] = areas[c.area] || []).push(c); }, os: { openExternal: async u => world.log.push(`open ${u}`) },
    rest: async (p, o = {}) => { world.sent.push([p, o.method || 'GET', o.body && { ...o.body }]); return world.rest ? world.rest(p, o) : { ok: true }; } });
  return { plugin: box.plugin, areas };
}
const world = more => ({ log: [], asked: [], sent: [], session: 's1', ...more });
const draw = n => (n == null || typeof n === 'boolean' ? [] : Array.isArray(n) ? n.flatMap(draw) : typeof n !== 'object' ? [String(n)] : typeof n.type === 'function' ? draw(n.type(n.props)) : [n, ...draw(n.props.children)]);
const words = l => l.flatMap(x => (typeof x === 'string' ? [x] : ['title', 'description', 'label'].map(k => x.props[k]).filter(v => typeof v === 'string'))).join(' | ');
const page = (w, p) => { w.reset(); return draw(p.areas.routes[0].render()); };
const button = (l, name, label) => l.find(x => x.type === 'Button' && x.props.children === name && (!label || x.props['aria-label'] === label));

const RUN = { id: 'r1', model: 'Aurora-8B', modelId: 'm1', engine: 'Engine A', engineId: 'a', state: 'ready', sinceMs: 1, tps: 41.25, context: 131072, name: 'aurora-8b', why: null };
const MODEL = { id: 'm1', name: 'Aurora-8B', engine: 'Engine A', engineId: 'a', kind: 'chat', sizeMb: 5120, fit: 'fits', lastTps: 41.25, running: true };
const seen = more => ({ data: { ok: true, provider: true, app: { url: 'http://127.0.0.1:7901' }, memory: { gpu: { usedMb: 6144, totalMb: 24576 }, ram: { usedMb: null, totalMb: 65536 } }, running: [RUN], models: [MODEL,
  { ...MODEL, id: 'm2', name: 'Borealis-3B', running: false, fit: 'partly', lastTps: null }, { ...MODEL, id: 'm3', name: 'Giant', running: false, fit: 'no' }, { ...MODEL, id: 'm4', name: 'Orphan', running: false, engine: null, engineId: null }], ...more } });

test('the page shows what runs, memory and the models that fit; Start, Stop and Open do what they say', async () => {
  const w = world({ answer: seen() }), p = load(w); let l = page(w, p); const t = words(l);
  assert.deepStrictEqual([p.plugin.id, p.areas.routes[0].data.path, p.areas.nav[0].data.path, p.areas.palette.length], ['roundhouse', '/roundhouse', '/roundhouse', 2]);
  for (const s of ['Aurora-8B', 'Ready', 'Engine A', '41.3 tok/s', '6.0 GB of 24.0 GB', '64.0 GB', 'Borealis-3B', 'Fits in part']) assert.ok(t.includes(s), `${s} in ${t}`);
  for (const s of ['Giant', 'Orphan', 'undefined', 'NaN', 'null']) assert.ok(!t.includes(s), s);
  const meters = l.filter(x => x.props && x.props.role === 'meter').map(x => x.props['aria-valuenow'] ?? x.props['aria-valuetext']); assert.deepStrictEqual(meters, [25, 'Not known']);
  await button(l, 'Stop').props.onClick(); await button(l, 'Start', 'Start Borealis-3B').props.onClick(); await button(l, 'Open RoundHouse').props.onClick(); await new Promise(setImmediate);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(w.sent)), [['/stop', 'POST', { id: 'r1' }], ['/start', 'POST', { model: 'm2' }]]);
  assert.ok(w.log.includes('open http://127.0.0.1:7901') && w.log.includes('refresh'));
  w.rest = async () => ({ ok: false, error: 'It is larger than this memory.' }); await button(l, 'Start').props.onClick(); assert.ok(w.log.includes('error: It is larger than this memory.'));
  assert.strictEqual(w.query.refetchInterval({ state: { data: { running: [{ state: 'starting' }] } } }), 3000);
});

test('"Use in this chat" changes one chat only, asks when Hermes wants a yes, and is offered only where it can work', async () => {
  const w = world({ answer: seen(), reply: (m, a) => (a.confirm_expensive_model ? {} : { confirm_required: true, confirm_message: 'Sure?' }) }), p = load(w);
  await button(page(w, p), 'Use in this chat').props.onClick();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(w.asked[0])), ['config.set', { session_id: 's1', key: 'model', value: 'aurora-8b --provider roundhouse --session' }]);
  const d = page(w, p).find(x => x.type === 'ConfirmDialog'); assert.deepStrictEqual([d.props.open, d.props.description], [true, 'Sure?']);
  await d.props.onConfirm(); assert.strictEqual(w.asked[1][1].confirm_expensive_model, true); assert.ok(w.log.includes('success: Aurora-8B now answers in this chat.'));
  for (const [more, say] of [[{ provider: false }, /roundhouse-provider/], [{ running: [{ ...RUN, context: 8192 }] }, /context is 8,192 tokens, and Hermes needs 64,000 or more for a chat\. In RoundHouse, open Start settings for it, raise Context length/], [{ running: [{ ...RUN, context: 8192 }], models: [{ ...MODEL, maxContext: 32768 }] }, /can take 32,768 at most/], [{ models: [{ ...MODEL, kind: 'embedding' }] }, /does not chat/]]) {
    const w2 = world({ answer: seen(more) }), l = page(w2, load(w2)); assert.ok(!button(l, 'Use in this chat')); assert.match(words(l), say);
  }
  const alone = world({ answer: seen(), session: null }); assert.ok(!button(page(alone, load(alone)), 'Use in this chat'), 'no chat, no button');
});

test('a failed start gives its reason; RoundHouse closed, or the plug-in off, is said calmly', async () => {
  const show = answer => { const w = world({ answer }); const p = load(w); w.reset(); return { w, p, l: page(w, p), bar: words(draw(p.areas.status[0].render())) }; };
  const f = show(seen({ running: [{ ...RUN, state: 'failed', tps: null, why: 'Not enough memory.' }] })); assert.match(words(f.l), /Failed.*/); assert.ok(words(f.l).includes('Not enough memory.')); assert.ok(!button(f.l, 'Stop'));
  const off = show({ data: { ok: false, off: true, error: 'RoundHouse is not running.' } }); assert.match(words(off.l), /Your local models will be here.*RoundHouse is not running\./); assert.ok(button(off.l, 'Try again')); assert.match(off.bar, /RoundHouse is not running/);
  assert.match(words(show({ isError: true }).l), /plugin did not answer/); assert.ok(show({ isPending: true }).l.some(x => x.type === 'Skeleton'));
  assert.match(words(show(seen({ running: [] })).l), /No model is running\. Start one below\./);
  assert.match(show(seen()).bar, /Aurora-8B 41\.3 tok\/s/); assert.match(show(seen({ running: [{ ...RUN, state: 'starting' }] })).bar, /Starting Aurora-8B/);
  off.w.rest = async () => ({ ok: false, error: 'RoundHouse is not running.' }); await off.p.areas.palette[1].data.run(); assert.ok(off.w.log.includes('warning: RoundHouse is not running.'));
});

test('the web dashboard tab draws the same answer', async () => {
  const sent = []; let Tab, states = [], at = 0; const el = (type, props, ...children) => ({ type, props: { ...props, children } });
  const SDK = { React: { createElement: el }, components: { Button: 'Button', Card: 'Card', CardContent: 'CardContent', CardHeader: 'CardHeader', CardTitle: 'CardTitle' },
    hooks: { useState: f => { const i = at++; if (!(i in states)) states[i] = f; return [states[i], v => { states[i] = v; }]; }, useEffect: () => {}, useCallback: f => f }, fetchJSON: async (u, o) => { sent.push([u, o && o.body]); return seen().data; } };
  vm.runInNewContext(read('roundhouse', 'dashboard', 'dist', 'index.js'), { window: { __HERMES_PLUGIN_SDK__: SDK, __HERMES_PLUGINS__: { register: (n, c) => { Tab = c; } } }, setInterval, clearInterval });
  const show = data => { states = data ? [data] : []; at = 0; return draw(Tab({})); };
  assert.match(words(show()), /Asking RoundHouse/); assert.match(words(show({ ok: false, off: true, error: 'Open it.' })), /not running.*Open it\./);
  const l = show(seen().data); assert.match(words(l), /Aurora-8B.*Ready on Engine A, 41\.25 tokens per second.*Borealis-3B/); assert.ok(!words(l).includes('Giant'));
  const stop = l.find(x => x.type === 'Button' && x.props.children.includes('Stop')); await stop.props.onClick(); assert.deepStrictEqual(sent[0], ['/api/plugins/roundhouse/stop', '{"id":"r1"}']);
});
