// What a running picture model's settings are when nobody sets them (spec section 31), for the Images tab.
//   GET /api/pictures/usual?instance=<id>   { usual, words, offers }
'use strict';
const Usual = require('../mediausual');
module.exports = ctx => ({
  api: async ({ p, M, url, res }) => {
    if (p[0] !== 'pictures') return false;
    if (p[1] !== 'usual' || M !== 'GET') { ctx.fail(res, 404, 'Not found.'); return true; }
    const i = ctx.runner.list().find(x => x.id === url.searchParams.get('instance') && x.status === 'ready');
    if (!i) { ctx.fail(res, 404, 'That model is no longer running.'); return true; }
    const m = ctx.manifestOf(i.engine); ctx.send(res, 200, await Usual.pictures(i, m && m.pictures)); return true;
  },
});
