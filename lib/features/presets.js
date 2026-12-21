// Saved presets: named settings for one engine, optionally tied to one model. Also each engine's default model.
//   GET    /api/presets                    { presets, defaults }
//   POST   /api/presets                    { name, engine, values, extra, model?, note? }  -> creates one
//   POST   /api/presets/<id>               { name?, note?, values?, extra?, model? }       -> changes one
//   DELETE /api/presets/<id>                                                              -> deletes one
//   POST   /api/presets/defaults/<engine>  { model, preset } sets the default; { model: null } clears it
//   POST   /api/presets/start/<engine>     starts the engine's default model
//   GET    /api/presets/aliases            { aliases }  each with its entries and whether each can start
//   POST   /api/presets/aliases            { name, targets: [{ kind: 'preset' | 'model', id }] }  -> creates one
//   POST   /api/presets/aliases/<id>       { name?, targets? }                                      -> changes one
//   DELETE /api/presets/aliases/<id>
'use strict';
const store = require('./presets/store');

module.exports = ctx => {
  const S = store(ctx);
  const view = () => ({ presets: S.P().items, defaults: S.P().defaults, priority: S.priority(), aliases: aliasView() });
  // each alias with what its entries are now, so the window can say which ones would not start
  const aliasView = () => S.P().aliases.map(a => ({ ...a, entries: a.targets.map(t => { const r = S.aliasTarget(t); return { kind: t.kind, id: t.id, label: r.label, error: r.error || null }; }) }));
  const targetsOf = list => {
    if (!Array.isArray(list) || !list.length) return { error: 'Choose at least one model or preset for the alias.' };
    if (list.length > 20) return { error: 'An alias can hold up to 20 entries.' };
    const out = []; const seen = new Set();
    for (const t of list) {
      const kind = t && t.kind === 'preset' ? 'preset' : t && t.kind === 'model' ? 'model' : null; const id = t && typeof t.id === 'string' ? t.id : '';
      if (!kind || !id) return { error: 'Each entry needs a model or a preset.' };
      if (kind === 'preset' ? !S.preset(id) : !S.model(id)) return { error: kind === 'preset' ? 'One of the presets no longer exists.' : 'One of the models is no longer in the library.' };
      if (seen.has(`${kind}:${id}`)) continue; seen.add(`${kind}:${id}`); out.push({ kind, id });
    }
    return { targets: out };
  };
  const aliasNameError = (name, except) => {
    if (!name) return 'Give the alias a name.';
    if (name.length > 80) return 'Keep the name under 80 characters.';
    if (/[\s/]/.test(name)) return 'Use a name without spaces or slashes, so every app can send it. For example: coder or fast-chat.';
    const taken = S.nameTaken(name, { alias: except });
    return taken ? `"${name}" is already the name of ${taken}. Apps could not tell them apart, so choose another name.` : null;
  };
  const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  // settings as the start sheet keeps them: { "--flag": "text" | true | "on" | "off" }
  const values = v => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (typeof k !== 'string' || !k || k.length > 200) continue;
      if (x === true || (typeof x === 'string' && x !== '' && x.length < 4000) || typeof x === 'number') out[k] = typeof x === 'number' ? String(x) : x;
    }
    return out;
  };
  const nameError = (name, except) => {
    if (!name) return 'Give the preset a name.';
    if (name.length > 80) return 'Keep the name under 80 characters.';
    if (S.P().items.some(p => p.id !== except && S.lower(p.name) === S.lower(name))) return `There is already a preset called "${name}". Choose another name.`;
    if (S.aliasNamed(name)) return `There is already an alias called "${name}". Choose another name.`;
    return null;
  };

  return {
    api: async ({ p, M, body, res, url }) => {
      if (p[0] !== 'presets') return;
      const P = S.P();
      if (M === 'GET' && !p[1]) { ctx.send(res, 200, view()); return true; }

      if (p[1] === 'aliases') {
        const A = P.aliases;
        if (M === 'GET' && !p[2]) { ctx.send(res, 200, { aliases: aliasView() }); return true; }
        if (M === 'POST' && !p[2]) {
          const name = S.clean(body.name); const err = aliasNameError(name);
          if (err) { ctx.fail(res, 400, err); return true; }
          const t = targetsOf(body.targets); if (t.error) { ctx.fail(res, 400, t.error); return true; }
          const item = { id: `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, targets: t.targets, at: Date.now() };
          A.push(item); ctx.saveConfig(); ctx.send(res, 200, { alias: item, ...view() }); return true;
        }
        const a = p[2] && S.aliasItem(p[2]);
        if (!a) { ctx.fail(res, 404, 'That alias no longer exists.'); return true; }
        if (M === 'POST') {
          if ('name' in body) { const name = S.clean(body.name); const err = aliasNameError(name, a.id); if (err) { ctx.fail(res, 400, err); return true; } a.name = name; }
          if ('targets' in body) { const t = targetsOf(body.targets); if (t.error) { ctx.fail(res, 400, t.error); return true; } a.targets = t.targets; }
          a.at = Date.now(); ctx.saveConfig(); ctx.send(res, 200, { alias: a, ...view() }); return true;
        }
        if (M === 'DELETE') { P.aliases = A.filter(x => x.id !== a.id); ctx.saveConfig(); ctx.send(res, 200, view()); return true; }
        ctx.fail(res, 404, 'Not found.'); return true;
      }
      if (p[1] === 'priority' && M === 'POST') {
        const known = new Set(ctx.engines.load().map(m => m.id));
        const order = Array.isArray(body.order) ? [...new Set(body.order.filter(x => typeof x === 'string' && known.has(x)))] : null;
        if (!order) { ctx.fail(res, 400, 'Send the engines in the order to try them.'); return true; }
        P.priority = order; ctx.saveConfig(); ctx.send(res, 200, view()); return true;
      }
      if (p[1] === 'plans' && M === 'GET') {             // how a model would be started, engine by engine
        const id = url.searchParams.get('model');
        ctx.send(res, 200, { plans: S.plansForModel(id).map(x => ({ engine: x.engine, label: x.label })) }); return true;
      }
      if (p[1] === 'defaults' && p[2] && M === 'POST') {
        const m = ctx.manifestOf(p[2]); if (!m) { ctx.fail(res, 404, 'That engine is not in the list.'); return true; }
        if (!body.model) delete P.defaults[m.id];
        else {
          const model = S.model(body.model);
          if (!model) { ctx.fail(res, 400, 'That model is no longer in the library. Scan again and try once more.'); return true; }
          if (!ctx.engines.runsOn(m, model)) { ctx.fail(res, 400, `${m.name} does not run ${model.name}.`); return true; }
          const pr = body.preset ? S.preset(body.preset) : null;
          if (body.preset && (!pr || pr.engine !== m.id)) { ctx.fail(res, 400, `That preset is not one of ${m.name}'s.`); return true; }
          P.defaults[m.id] = { model: model.id, preset: pr ? pr.id : null };
        }
        ctx.saveConfig(); ctx.send(res, 200, view()); return true;
      }

      if (p[1] === 'start' && p[2] && M === 'POST') {
        const m = ctx.manifestOf(p[2]); if (!m) { ctx.fail(res, 404, 'That engine is not in the list.'); return true; }
        const plan = S.defaultPlan(m.id);
        if (!plan) { ctx.fail(res, 400, `${m.name} has no default model yet. Choose one first.`); return true; }
        const model = S.model(plan.model);
        if (!model) { ctx.fail(res, 400, 'The default model is no longer in the library. Choose another one.'); return true; }
        const busy = ctx.runner.list().find(i => i.model === model.id && i.engine === m.id && (i.status === 'starting' || i.status === 'ready'));
        if (busy) { ctx.fail(res, 409, `${model.name} is already ${busy.status === 'ready' ? 'running' : 'starting'} on ${m.name}.`); return true; }
        try {
          const inst = await ctx.startModel({ engine: m.id, model: model.id, values: plan.values, extra: plan.extra, by: 'default', pinned: !!plan.preset });
          ctx.send(res, 200, { instance: { id: inst.id, alias: inst.alias } });
        } catch (e) { ctx.send(res, e.setup ? 409 : 400, { error: e.message, ...(e.setup ? { setup: e.setup } : {}) }); }   // 409: the engine's one-time setup for this model is missing
        return true;
      }

      if (M === 'POST' && !p[1]) {
        const name = S.clean(body.name); const err = nameError(name);
        if (err) { ctx.fail(res, 400, err); return true; }
        const m = ctx.manifestOf(body.engine); if (!m) { ctx.fail(res, 400, 'That engine is not in the list.'); return true; }
        if (body.model && !S.model(body.model)) { ctx.fail(res, 400, 'That model is no longer in the library.'); return true; }
        const item = { id: newId(), name, engine: m.id, values: values(body.values), extra: S.clean(body.extra).slice(0, 4000), model: body.model || null, note: S.clean(body.note).slice(0, 300), at: Date.now() };
        P.items.push(item); ctx.saveConfig(); ctx.send(res, 200, { preset: item, ...view() }); return true;
      }

      const item = p[1] && S.preset(p[1]);
      if (p[1] && !item) { ctx.fail(res, 404, 'That preset no longer exists.'); return true; }
      if (item && M === 'POST') {
        if ('name' in body) { const name = S.clean(body.name); const err = nameError(name, item.id); if (err) { ctx.fail(res, 400, err); return true; } item.name = name; }
        if ('note' in body) item.note = S.clean(body.note).slice(0, 300);
        if ('values' in body) item.values = values(body.values);
        if ('extra' in body) item.extra = S.clean(body.extra).slice(0, 4000);
        if ('model' in body) { if (body.model && !S.model(body.model)) { ctx.fail(res, 400, 'That model is no longer in the library.'); return true; } item.model = body.model || null; }
        item.at = Date.now(); ctx.saveConfig(); ctx.send(res, 200, { preset: item, ...view() }); return true;
      }
      if (item && M === 'DELETE') {
        P.items = P.items.filter(x => x.id !== item.id);
        for (const d of Object.values(P.defaults)) if (d && d.preset === item.id) d.preset = null;   // the default stays, with the last settings
        ctx.saveConfig(); ctx.send(res, 200, view()); return true;
      }
      ctx.fail(res, 404, 'Not found.'); return true;
    },
    // used by the ondemand feature
    store: S,
  };
};
