// ComfyUI in the window (docs/FEATURES.md, engine spec section 30). The driver (lib/comfy) does the talking to ComfyUI;
// this adds what the window and apps need around it:
//   GET  /api/comfyui/jobs                 RoundHouse's own pictures in ComfyUI now: queued (and how many jobs are ahead), running (step of steps), done
//   POST /api/comfyui/cancel { job | instance }   cancels RoundHouse's own job(s), never anything else in ComfyUI's queue
//   POST /api/comfyui/address { address }  the address RoundHouse uses for ComfyUI (127.0.0.1 only); empty goes back to 8188, then 8000
//   GET  /api/comfyui/installed            the ComfyUI copies found on this computer, and how the one RoundHouse starts is doing
//   POST /api/comfyui/start { id? }        starts the person's own ComfyUI (lib/comfy/installed.js); answers at once
//   POST /api/comfyui/stop                 stops it, only when RoundHouse started it
//   POST /api/comfyui/where { path }       the folder it is in, when RoundHouse did not find it; empty: look again
//   GET  /api/comfyui/workflows            the workflows RoundHouse has, the person's own included, and files that could not be used
//   A person's own workflows (engine spec section 35.5), one file each in <data>/comfyui/workflows:
//   POST /api/comfyui/workflows/read { b64 }        what a file is, with the slots RoundHouse worked out; nothing is kept or run
//   POST /api/comfyui/workflows/slot { workflow, name, node, input }   one slot for an input the person chose
//   POST /api/comfyui/workflows/save { id?, workflow, … }   checks it and writes the file (a new one without "id")
//   GET  /api/comfyui/workflows/<id>                the file, and the inputs a slot can use
//   POST /api/comfyui/workflows/<id>/check          what the ComfyUI running now lacks for it, and its nodes that are not ComfyUI's own
//   POST /api/comfyui/workflows/<id>/allow { nodes }   allows those nodes, once, for this workflow as it is
//   POST /api/comfyui/workflows/<id>/duplicate, /delete   a copy; the file put aside (.removed)
//   /v1/images/generations, /v1/images/edits and /v1/videos with "model": "workflow/<id>" run one
//   GET  /v1/images/files/<id>.png         a picture answered with response_format "url", kept in memory for an hour
'use strict';
const fs = require('fs');
const path = require('path');
const comfy = require('../comfy');
const T = require('../comfy/templates');
const W = require('../comfy/workflows');
const I = require('../comfy/installed');

module.exports = ctx => {
  comfy.setData(ctx.DATA); comfy.setRoots(() => ctx.config.roots || []);
  const ID = 'comfyui', OWN = 'comfyui-own';
  // where a workflow can run: the ComfyUI the person runs, then a copy RoundHouse runs now
  comfy.setPlaces(async () => {
    const out = []; const m = ctx.manifestOf(ID);
    if (m && !m.broken) { const a = await ctx.services.address(m, ctx.engines.resolveExe(m, {}), ctx.config.engines[ID] || {}).catch(() => null); if (a && a.url && comfy.loopback(a.url)) out.push({ base: a.url, name: 'your ComfyUI', instance: null, engine: ID, engineName: m.name }); }
    for (const i of ctx.runner.list()) if (i.engine === OWN && i.status === 'ready') out.push({ base: `http://127.0.0.1:${i.port}`, name: 'RoundHouse\'s copy of ComfyUI', instance: i, engine: i.engine, engineName: i.engineName });
    return out;
  });
  // ---- the person's own ComfyUI, found and started ----
  const server = I.starter({ file: path.join(ctx.DATA, 'comfyui', 'started.json'), log: path.join(ctx.DATA, 'logs', 'comfyui.log'), env: () => ({ ...require('../envpolicy').engineEnv(ctx.manifestOf(ID) || {}) }) });
  const kept = () => ctx.config.engines[ID] || {};
  const copies = fresh => I.find({ chosen: kept().dir || null, fresh });
  const answers = async () => { const m = ctx.manifestOf(ID); if (!m || m.broken) return { up: false }; const a = await ctx.services.address(m, null, kept(), true).catch(() => null); return a || { up: false }; };
  const ownView = fresh => { const c = copies(fresh)[0] || null, s = server.state(); return { step: s.step, error: s.error, mine: s.mine, name: c && c.name, from: c && c.from, dir: c && c.dir, version: c && c.version, can: !!(c && c.python), why: c && c.why }; };
  async function own({ p, M, body, res }) {
    const bad = (msg, code = 400) => { ctx.fail(res, code, msg); return true; }, ok = o => { ctx.send(res, 200, o); return true; };
    if (p[1] === 'installed' && M === 'GET') return ok({ copies: copies(true).map(({ args, python, ...c }) => ({ ...c, can: !!python })), ...ownView() });
    if (M !== 'POST') return bad('Not found.', 404);
    if (p[1] === 'where') {
      const at = String(body.path || '').trim().replace(/^"(.*)"$/, '$1');
      if (at && !path.isAbsolute(at)) return bad('Give the full path of the folder.');
      if (at && !I.codeIn(at)) return bad('That folder does not hold ComfyUI. Choose the one with main.py and nodes.py in it, or the folder above it.');
      ctx.config.engines[ID] = { ...kept(), dir: at || undefined }; ctx.saveConfig(); return ok(ownView(true));
    }
    if (p[1] === 'stop') { const ended = await server.stop(); ctx.services.forgetAddress(ID); comfy.forgetUp(); return ok({ stopped: ended }); }
    const a = await answers(); if (a.up) return ok({ up: true, url: a.url });
    const c = copies(true).find(x => !body.id || x.id === body.id); if (!c) return bad('No ComfyUI was found on this computer. Show RoundHouse the folder it is in.', 404);
    const port = +new URL(a.url || 'http://127.0.0.1:8188').port || 8188;
    try { await server.start(c, port, async () => { const up = (await answers()).up; if (up) { comfy.forgetUp(); Promise.resolve(ctx.rescan()).catch(() => {}); } return up; }); } catch (e) { return bad(e.message, 409); }
    return ok(ownView());
  }
  const dir = path.join(ctx.DATA, 'comfyui', 'workflows');
  const MAX_FILES = 200;
  const view = t => ({ id: t.id, name: t.name, makes: t.makes, model: `workflow/${t.id}`, slots: Object.fromEntries(Object.entries(t.slots).map(([k, s]) => [k, { label: s.label || null }])), match: t.match || null, pictures: comfy.picturesOf(t) });
  const raw = t => JSON.parse(fs.readFileSync(t.file, 'utf8').replace(/^\uFEFF/, ''));
  const idFor = name => { const b = String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || 'workflow'; const taken = new Set(comfy.templates().list.map(t => t.id)); let id = b; for (let k = 2; taken.has(id) || fs.existsSync(path.join(dir, `${id}.json`)); k++) id = `${b}-${k}`; return id; };
  // Only the fields a workflow file has are kept from what the page sends, and the whole is checked as a hand-written one is.
  function write(file, id, b) {
    const t = { id, name: String(b.name || '').trim().slice(0, 80), makes: b.makes, ...(Number.isFinite(b.order) ? { order: b.order } : {}), ...(typeof b.from === 'string' ? { from: b.from.slice(0, 300) } : {}) };
    for (const k of ['match', 'slots', 'swap', 'byName', 'output', 'withPicture', 'workflow']) if (b[k] != null) t[k] = b[k];
    const text = JSON.stringify(t, null, 2); if (text.length > 2 << 20) throw new Error('The workflow is larger than 2 MB.');
    try { T.check(JSON.parse(text), 'workflow'); } catch (e) { throw new Error(e.message.replace(/^workflow: /, '').replace(/^./, c => c.toUpperCase())); }
    fs.mkdirSync(dir, { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file);
  }
  async function workflows({ p, M, body, res }) {
    const bad = (msg, code = 400) => { ctx.fail(res, code, msg); return true; }; const ok = o => { ctx.send(res, 200, o); return true; };
    if (!p[2] && M === 'GET') { const o = comfy.own(); return ok({ ...o, up: (await comfy.answering()).map(x => x.name), yours: comfy.mine().map(view) }); }
    if (M === 'POST' && !p[3]) {
      try {
        if (p[2] === 'read') {
          const r = W.read(Buffer.from(String(body.b64 || ''), 'base64'));
          if (r.kind === 'template') { T.check(r.template, 'workflow'); return ok({ from: 'roundhouse', draft: { ...r.template, id: undefined }, inputs: W.inputs(r.template.workflow) }); }
          const g = W.guess(r.graph); return ok({ from: r.from, draft: { name: '', makes: g.makes, slots: g.slots, output: g.output, workflow: r.graph }, inputs: W.inputs(r.graph) });
        }
        if (p[2] === 'slot') { if (!body.workflow || typeof body.workflow !== 'object') return bad('Send the workflow.'); return ok({ slot: W.slotFor(body.workflow, String(body.name), String(body.node), String(body.input)) }); }
        if (p[2] === 'save') {
          const old = body.id != null ? comfy.mine().find(t => t.id === body.id) : null; if (body.id != null && !old) return bad('That workflow is not there any more.', 404);
          if (!old && comfy.mine().length >= MAX_FILES) return bad(`RoundHouse keeps up to ${MAX_FILES} workflows. Delete one first.`);
          if (!String(body.name || '').trim()) return bad('Give the workflow a name.');
          const id = old ? old.id : idFor(body.name); write(old ? old.file : path.join(dir, `${id}.json`), id, body); ctx.rescan(); return ok({ id });
        }
      } catch (e) { return bad(e.message, e.status || 400); }
    }
    const t = p[2] && comfy.mine().find(x => x.id === p[2]); if (!t) return bad('That workflow is not there any more.', 404);
    if (!p[3] && M === 'GET') { const file = raw(t); return ok({ workflow: file, inputs: W.inputs(file.workflow) }); }
    if (M !== 'POST') return bad('Not found.', 404);
    if (p[3] === 'check') return ok(await comfy.checkWorkflow(t));
    if (p[3] === 'allow') {
      const c = await comfy.checkWorkflow(t); if (!c.up) return bad('ComfyUI is not running, so RoundHouse cannot see which nodes these are.', 409);
      // only what the person was shown is allowed: a list that changed since is shown again
      const saw = JSON.stringify((Array.isArray(body.nodes) ? body.nodes : []).map(String).sort());
      if (saw !== JSON.stringify(c.others.map(o => o.class).sort())) return bad('The nodes changed since they were shown. Press Check again.', 409);
      comfy.approve(t, c.others); return ok({ allowed: true });
    }
    if (p[3] === 'duplicate') { const f = raw(t); const name = `${t.name} (copy)`; const id = idFor(name); try { write(path.join(dir, `${id}.json`), id, { ...f, name }); } catch (e) { return bad(e.message); } ctx.rescan(); return ok({ id }); }
    if (p[3] === 'delete') { fs.renameSync(t.file, `${t.file}.removed`); ctx.rescan(); return ok({ removed: `${path.basename(t.file)}.removed` }); }
    return bad('Not found.', 404);
  }
  return {
    // A video workflow as something a video can be asked of (docs/FEATURES.md "target"): without "at" where a new request
    // goes, with it the ComfyUI an earlier one went to, whether the workflow is still there or not.
    target: async (name, at) => {
      if (typeof name !== 'string' || !name.startsWith('workflow/')) return null;
      if (!at) return comfy.videoTarget(name);
      if (at.base) return comfy.loopback(at.base) ? comfy.workflowTarget(name, { base: at.base, engine: ID, engineName: (ctx.manifestOf(ID) || {}).name }) : null;
      const i = ctx.runner.list().find(x => x.id === at.instance && x.engine === OWN);
      const t = comfy.workflowTarget(name, { base: `http://127.0.0.1:${i ? i.port : 0}`, instance: { id: at.instance }, engine: OWN, engineName: (ctx.manifestOf(OWN) || {}).name });
      return { ...t, status: !i || i.status === 'stopped' ? 'failed' : i.status, reason: (i && i.reason) || null };
    },
    beforeRoute: async ({ req, res, url, parsed, wanted }) => {
      if (typeof wanted !== 'string' || !wanted.startsWith('workflow/') || url.pathname.startsWith('/v1/videos')) return false;
      const origin = req.via === 'network' && /^[\w.:[\]-]+$/.test(String(req.headers.host || '')) ? `http://${req.headers.host}` : `http://${ctx.HOST}:${ctx.PORT}`;
      // while it runs in RoundHouse's copy, that copy counts as in use (load on demand would stop an idle one)
      const using = place => { const i = place.instance; if (!i) return null; const seen = { instance: i.id, engine: i.engine, model: i.modelName, alias: i.alias, path: url.pathname, method: req.method, via: req.via || null, stream: false, startedAt: Date.now(), firstAt: null, endedAt: null, status: null };
        const tell = k => { for (const f of ctx.features()) if (f[k]) { try { f[k](seen); } catch { /* a feature must not break a request */ } } };
        tell('requestStarted'); return () => { seen.endedAt = seen.firstAt = Date.now(); seen.status = res.statusCode; tell('afterRequest'); }; };
      await comfy.answerWorkflow({ req, res, url, parsed, name: wanted, origin, using }); return true;
    },
    // workflows are listed for apps while a ComfyUI answers
    moreModels: async () => { const mine = comfy.mine(); if (!mine.length || !(await comfy.answering()).length) return []; return mine.map(t => ({ id: `workflow/${t.id}`, object: 'model', created: Math.floor((() => { try { return fs.statSync(t.file).mtimeMs; } catch { return Date.now(); } })() / 1000), owned_by: 'comfyui' })); },
    rawRoute: async ({ req, res, url }) => {
      if (!url.pathname.startsWith('/v1/images/files/')) return false;
      const p = req.method === 'GET' || req.method === 'HEAD' ? comfy.picture(url.pathname.slice('/v1/images/files/'.length)) : null;
      if (!p) { ctx.send(res, 404, { error: { message: 'That picture is not kept any more (pictures are kept for an hour).', type: 'roundhouse_not_found' } }); return true; }
      res.writeHead(200, { 'Content-Type': p.type, 'Content-Length': p.buf.length, 'Cache-Control': 'private, max-age=3600' });
      res.end(req.method === 'HEAD' ? undefined : p.buf); return true;
    },
    api: async ({ p, M, body, res }) => {
      if (p[0] !== ID) return false;
      if (p[1] === 'workflows') return workflows({ p, M, body, res });
      if (['installed', 'start', 'stop', 'where'].includes(p[1])) return own({ p, M, body, res });
      if (p[1] === 'jobs' && M === 'GET') { ctx.send(res, 200, { jobs: comfy.listJobs() }); return true; }
      if (p[1] === 'cancel' && M === 'POST') {
        const ours = comfy.listJobs().filter(j => !j.endedAt && (j.id === body.job || j.instance === body.instance));
        if (!ours.length) { ctx.send(res, 200, { cancelled: false }); return true; }
        await Promise.all(ours.map(j => comfy.cancel(j.id)));
        ctx.send(res, 200, { cancelled: true }); return true;
      }
      if (p[1] === 'address' && M === 'POST') {
        const m = ctx.manifestOf(ID); if (!m) { ctx.fail(res, 404, 'The ComfyUI plug-in is not loaded.'); return true; }
        const raw = String(body.address || '').trim();
        const url = raw ? ctx.services.normalizeUrl(raw, 8188) : null;
        if (raw && (!url || !comfy.loopback(url))) { ctx.fail(res, 400, 'Use an address on this computer, such as 127.0.0.1:8188. RoundHouse does not send workflows to other computers.'); return true; }
        ctx.config.engines[ID] = { ...(ctx.config.engines[ID] || {}), address: url || undefined }; ctx.saveConfig();
        ctx.services.forgetAddress(ID); comfy.forgetUp();
        const a = await ctx.services.address(m, ctx.engines.resolveExe(m, {}), ctx.config.engines[ID] || {}, true);
        await Promise.race([ctx.rescan(), new Promise(r => setTimeout(r, 100))]);
        ctx.send(res, 200, { url: a.url, up: a.up }); return true;
      }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
    status: () => { const jobs = comfy.listJobs(); const m = ctx.manifestOf(ID); return { ...(jobs.length ? { jobs } : {}), ...(m && !m.broken ? { own: ownView() } : {}) }; },
  };
};
