// Is there a newer RoundHouse? Asked only when the person presses the button in Settings. Nothing is downloaded: an
// installed copy opens the release page, where the same installer updates it in place; a copy from git is updated by git.
//   GET  /api/appupdate        { version, kind }                  kind: how this copy was installed, "git" or "folder"
//   POST /api/appupdate/check  { latest, newer, page }            latest: null when nothing has been published yet
'use strict';
const fs = require('fs');
const path = require('path');
const { VERSION } = require('../version');
const { INFO } = require('../installed');

const REPO = 'bilaliz/RoundHouse';
const nums = v => (String(v).match(/\d+(?:\.\d+)*/) || ['0'])[0].split('.').map(Number);
const newer = (a, b) => { const x = nums(a), y = nums(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; } return false; };

module.exports = ctx => {
  // for tests: another program on this computer in place of GitHub
  const own = process.env.ROUNDHOUSE_APP_RELEASES; const api = own && /^http:\/\/127\.0\.0\.1:\d+$/.test(own) ? own : 'https://api.github.com';
  const kind = INFO ? INFO.kind : fs.existsSync(path.join(ctx.ROOT, '.git')) ? 'git' : 'folder';
  return {
    api: async ({ p, M, res }) => {
      if (p[0] !== 'appupdate') return false;
      if (M === 'GET' && !p[1]) return ctx.send(res, 200, { version: VERSION, kind }), true;
      if (M !== 'POST' || p[1] !== 'check') return ctx.fail(res, 404, 'Not found.'), true;
      try {
        const r = await fetch(`${api}/repos/${REPO}/releases/latest`, { headers: { 'User-Agent': 'RoundHouse', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
        if (r.status === 404) return ctx.send(res, 200, { version: VERSION, kind, latest: null, newer: false, page: null }), true;
        if (!r.ok) throw new Error(r.status === 403 || r.status === 429 ? 'GitHub is limiting requests from this network. Try again in an hour.' : `GitHub answered ${r.status}. Try again later.`);
        const tag = String((await r.json()).tag_name || ''); if (!/^v?\d+(\.\d+)*[\w.-]*$/.test(tag)) throw new Error('GitHub\'s answer could not be read. Try again later.');
        return ctx.send(res, 200, { version: VERSION, kind, latest: tag.replace(/^v/, ''), newer: newer(tag, VERSION), page: `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}` }), true;
      } catch (e) { return ctx.fail(res, 502, /^GitHub/.test(e.message) ? e.message : 'GitHub could not be reached. Check the internet connection and try again.'), true; }
    },
  };
};
module.exports.newer = newer;
