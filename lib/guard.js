'use strict';
// Request checks that keep other websites and unknown paths out. Kept apart from server.js so tests can load them.

// A browser request from another site to anything but a page: the API, the model addresses (/v1, /ollama) and the
// other API styles. Opening RoundHouse from a link elsewhere (a top-level navigation to a page) is still allowed.
const API_PATH = /^\/(api|v1|ollama)(\/|$)/;
function crossSiteCheck(ownOrigins) {
  const own = new Set(ownOrigins);
  return (req, url) => {
    if (!API_PATH.test(url.pathname)) return false;
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (site === 'cross-site' || site === 'same-site') return true;            // another site, or this computer on another port
    const origin = req.headers.origin;                                          // browsers too old for Sec-Fetch-Site
    return !!(origin && !own.has(origin));
  };
}

// The model addresses RoundHouse passes on to an engine. Others an engine may have (loading adapters, admin and
// debugging addresses) are not reachable through RoundHouse.
const PASSED = /^\/v1\/(chat\/completions|completions|embeddings|models(\/[^/]+)?|responses(\/.*)?|audio\/(transcriptions|translations|speech|music)|documents|images\/(generations|edits|variations)|rerank|classify|score|moderations|videos(\/[\w-]+(\/content)?)?)$/;

module.exports = { crossSiteCheck, PASSED, API_PATH };
