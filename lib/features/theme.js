// How RoundHouse looks, kept for every browser window on this computer (config.theme). Which themes there are, what a
// colour may look like and what an imported theme may hold is decided in public/features/theme-core.js, which the page
// uses too. Nothing from here is ever written into a style sheet: the page sets checked colours one by one.
'use strict';
const crypto = require('crypto');
const T = require('../../public/features/theme-core.js');

module.exports = ctx => {
  let look = T.clean(ctx.config.theme);
  const rev = () => crypto.createHash('sha1').update(JSON.stringify(look)).digest('hex').slice(0, 12);
  const keep = next => { look = T.clean(next); ctx.config.theme = look; ctx.saveConfig(); };
  const answer = (res, more) => ctx.send(res, 200, { ...look, rev: rev(), ...more });
  const newId = () => `own-${crypto.randomBytes(5).toString('hex')}`;
  // a name nobody else has: "My Blueprint", "My Blueprint 2"
  const freeName = (want, not) => { const has = n => look.own.some(t => t.id !== not && t.name === n); let n = want; for (let i = 2; has(n); i++) n = `${want.slice(0, 36).trim()} ${i}`; return n; };
  const full = res => ctx.fail(res, 409, `You have ${T.MOST_OWN} themes of your own, which is the most RoundHouse keeps. Delete one first.`);
  const add = (res, t) => { if (look.own.length >= T.MOST_OWN) return full(res); const id = newId(); keep({ ...look, own: [...look.own, { ...t, id, name: freeName(t.name) }], theme: id }); return answer(res, { added: id }); };

  return {
    // the window asks for the whole of it only when this changes
    status: () => ({ rev: rev() }),
    api: async ({ p, M, body, res }) => {
      if (p[0] !== 'theme') return false;
      const what = p[1] || '';
      if (M === 'GET' && !what) { answer(res); return true; }
      if (M === 'POST' && !what) {                                            // choices: { mode, theme, size, spacing, lettering, corners }
        for (const [k, v] of Object.entries(body || {})) {
          const ok = k === 'theme' ? !!T.ready(v) || look.own.some(t => t.id === v) : Object.hasOwn(T.CHOICES, k) && T.CHOICES[k].includes(v);
          if (!ok) { ctx.fail(res, 400, k === 'theme' ? 'This theme is no longer here.' : 'RoundHouse does not know this choice.'); return true; }
        }
        keep({ ...look, ...body }); answer(res); return true;
      }
      if (M === 'POST' && what === 'reset') { keep({ own: look.own }); answer(res); return true; }          // the start values; own themes stay
      if (M === 'POST' && what === 'import') {
        let t; try { t = T.readShared(body.text); } catch (e) { ctx.fail(res, 400, e.message); return true; }
        add(res, t); return true;
      }
      if (what === 'own') {
        const id = p[2];
        if (M === 'POST' && !id) {                                            // a copy of a ready-made or an own theme
          const t = T.ready(body.from) || look.own.find(x => x.id === body.from); if (!t) { ctx.fail(res, 404, 'This theme is no longer here.'); return true; }
          add(res, { name: T.cleanName(t.from ? `${t.name} copy` : `My ${t.name}`), from: t.from || t.id, light: t.light, dark: t.dark }); return true;
        }
        const old = look.own.find(x => x.id === id); if (!old) { ctx.fail(res, 404, 'This theme is no longer here.'); return true; }
        if (M === 'POST') {
          const next = { ...old }; if (body.name !== undefined) { const n = T.cleanName(body.name); if (!n) { ctx.fail(res, 400, 'Give the theme a name.'); return true; } next.name = freeName(n, id); }
          for (const s of ['light', 'dark']) if (body[s] !== undefined) { const six = T.cleanSix(body[s]); if (!six) { ctx.fail(res, 400, 'Write each colour as # and six figures or letters, like #0f5247.'); return true; } next[s] = six; }
          keep({ ...look, own: look.own.map(x => (x.id === id ? next : x)) }); answer(res); return true;
        }
        if (M === 'DELETE') { keep({ ...look, own: look.own.filter(x => x.id !== id), theme: look.theme === id ? old.from : look.theme }); answer(res); return true; }
      }
      ctx.fail(res, 404, 'Unknown request.'); return true;
    },
  };
};
