'use strict';
// The knowledge dictionary for the window: GET /api/glossary gives it as one JSON (lib/glossary), built once and
// cached by the browser until RoundHouse is updated. public/features/glossary.js shows it on hover.
const glossary = require('../glossary');

module.exports = () => ({
  api: async ({ p, M, req, res }) => {
    if (p[0] !== 'glossary' || p.length > 1 || M !== 'GET') return false;
    const { json, etag } = glossary.served();
    const head = { ETag: etag, 'Cache-Control': 'private, no-cache' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); res.end(); return true; }
    res.writeHead(200, { ...head, 'Content-Type': 'application/json; charset=utf-8' }); res.end(json);
    return true;
  },
});
