// ComfyUI in the window (docs/FEATURES.md, engine spec section 30). The driver (lib/comfy) does the talking to ComfyUI;
// this adds what the window and apps need around it:
//   GET  /api/comfyui/jobs                 RoundHouse's own pictures in ComfyUI now: queued (and how many jobs are ahead), running (step of steps), done
//   POST /api/comfyui/cancel { job | instance }   cancels RoundHouse's own job(s), never anything else in ComfyUI's queue
//   POST /api/comfyui/address { address }  the address RoundHouse uses for ComfyUI (127.0.0.1 only); empty goes back to 8188, then 8000
//   GET  /api/comfyui/workflows            the workflows RoundHouse has, the person's own included, and files that could not be used
//   GET  /v1/images/files/<id>.png         a picture answered with response_format "url", kept in memory for an hour
'use strict';
const comfy = require('../comfy');

module.exports = ctx => {
  comfy.setData(ctx.DATA); comfy.setRoots(() => ctx.config.roots || []);
  const ID = 'comfyui';
  return {
    rawRoute: async ({ req, res, url }) => {
      if (!url.pathname.startsWith('/v1/images/files/')) return false;
      const p = req.method === 'GET' || req.method === 'HEAD' ? comfy.picture(url.pathname.slice('/v1/images/files/'.length)) : null;
      if (!p) { ctx.send(res, 404, { error: { message: 'That picture is not kept any more (pictures are kept for an hour).', type: 'roundhouse_not_found' } }); return true; }
      res.writeHead(200, { 'Content-Type': p.type, 'Content-Length': p.buf.length, 'Cache-Control': 'private, max-age=3600' });
      res.end(req.method === 'HEAD' ? undefined : p.buf); return true;
    },
    api: async ({ p, M, body, res }) => {
      if (p[0] !== ID) return false;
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
        ctx.services.forgetAddress(ID);
        const a = await ctx.services.address(m, ctx.engines.resolveExe(m, {}), ctx.config.engines[ID] || {}, true);
        await Promise.race([ctx.rescan(), new Promise(r => setTimeout(r, 100))]);
        ctx.send(res, 200, { url: a.url, up: a.up }); return true;
      }
      if (p[1] === 'workflows' && M === 'GET') { ctx.send(res, 200, comfy.own()); return true; }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
    status: () => { const jobs = comfy.listJobs(); return jobs.length ? { jobs } : null; },
  };
};
