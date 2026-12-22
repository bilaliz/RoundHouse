// What the window needs around videos (spec section 34); the videos themselves are at the shared address (lib/videos.js).
//   GET /api/videos/limits?instance=<id>   { limits } what the running model (or workflow/<id>) takes, or { none: why }
// status() gives { sig, active, keep: { text, maxMb } }: how many are being made, and how long finished ones are kept.
'use strict';
module.exports = ctx => ({
  ready: async () => ctx.videos.resume(),
  quit: async () => ctx.videos.quit(),
  status: () => ctx.videos.status(),
  api: async ({ p, M, url, res }) => {
    if (p[0] !== 'videos') return false;
    if (p[1] !== 'limits' || M !== 'GET') { ctx.fail(res, 404, 'Not found.'); return true; }
    const id = url.searchParams.get('instance');
    let i = ctx.runner.list().find(x => x.id === id && x.status === 'ready');
    if (!i) { try { for (const f of ctx.features()) if (!i && f.target) i = await f.target(id); } catch (e) { ctx.send(res, 200, { none: e.message }); return true; } }
    if (!i) { ctx.fail(res, 404, 'That model is no longer running.'); return true; }
    try { const limits = await ctx.videos.limits(i); ctx.send(res, 200, limits ? { limits } : { none: `${i.engineName} does not make videos.` }); }
    catch (e) { ctx.send(res, 200, { none: e.message }); }
    return true;
  },
});
