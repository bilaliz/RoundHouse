'use strict';
// Words in model names the dictionary does not know, explained from the model's own page (lib/names.js). Asked by the
// window when such a word is pointed at, and ahead of time for the models a list on the Models page shows.
//   GET /api/names?source=&repo=&word=&updated=&base=   a model with an address on Hugging Face or ModelScope
//   GET /api/names?word=                                 any other: only what was learned before; nothing is sent anywhere
//   GET /api/names/maker?source=huggingface&name=        what else an account publishes: { name, models: [names] }
const path = require('path');
const names = require('../names');

module.exports = ctx => {
  const N = names({ dir: path.join(ctx.DATA, 'names'), card: (repo, ms, source) => ctx.hub.card(repo, ms, source) });
  const makers = new Map();
  async function maker(name) {
    if (!/^[\w.-]{1,96}$/.test(name) || /^\.+$/.test(name)) throw new Error('That is not an account name.');
    const have = makers.get(name); if (have && Date.now() < have.until) return have.value;
    const value = { name, models: await ctx.hub.modelsOf(name) }; if (makers.size > 500) makers.clear(); makers.set(name, { value, until: Date.now() + 86400000 }); return value;
  }
  return {
    api: async ({ p, M, url, res }) => {
      if (p[0] !== 'names' || M !== 'GET') return false;
      const q = url.searchParams;
      try {
        if (p[1] === 'maker') return ctx.send(res, 200, await maker(q.get('name') || '')), true;
        if (p[1]) return ctx.fail(res, 404, 'Not found.'), true;
        if (!q.get('repo')) return ctx.send(res, 200, N.learned(q.get('word')) || { word: q.get('word') || '', role: 'unknown', quote: null }), true;
        return ctx.send(res, 200, await N.explain({ source: q.get('source') || 'huggingface', repo: q.get('repo'), word: q.get('word'), updated: q.get('updated'), base: q.get('base') })), true;
      } catch (e) { return ctx.fail(res, /^(That is not|No word)/.test(e.message) ? 400 : 502, /^(That is not|No word)/.test(e.message) ? e.message : 'The page of this model could not be read right now.'), true; }
    },
  };
};
