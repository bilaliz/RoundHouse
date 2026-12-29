// Saved conversations for the Chat page: one file per conversation in data/chat/<id>.json.
// Pictures live inside the conversation file (they are resized in the window first), but arrive one per request so no
// single request comes near the core's 4 MB limit for /api bodies.
'use strict';
const fs = require('fs');
const path = require('path');

const ID = /^[a-z0-9][a-z0-9-]{5,47}$/;
const IMAGE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;
const VOICE = /^data:audio\/wav;base64,[A-Za-z0-9+/]+=*$/, MAX_VOICE = 14 << 20;   // five minutes of 16 kHz speech
const MAX_IMAGE = 6 << 20;             // characters of one data URL (a resized picture is far smaller)
const MAX_DOC = 120000;               // characters of one attached text file (the window keeps them smaller)

module.exports = ctx => {
  const DIR = path.join(ctx.DATA, 'chat');
  const fileOf = id => path.join(DIR, `${id}.json`);
  const index = new Map();             // id -> { meta, text } so the list and search never read every file again

  const str = (v, n = 200000) => (typeof v === 'string' ? v.slice(0, n) : '');
  const num = v => (Number.isFinite(+v) ? +v : 0);
  // A title from the first thing said: no model is asked
  function titleFrom(c) {
    const first = (c.sides[0] && c.sides[0].messages.find(m => m.role === 'user')) || null;
    if (!first) return 'New chat';
    const t = first.content.replace(/\s+/g, ' ').trim();
    if (!t) return first.images && first.images.length ? 'Picture' : first.voice ? 'Voice message' : 'New chat';
    if (t.length <= 60) return t;
    const cut = t.slice(0, 60); const sp = cut.lastIndexOf(' ');
    return `${(sp > 30 ? cut.slice(0, sp) : cut).replace(/[\s,.;:!?-]+$/, '')}…`;
  }
  function cleanMessage(m) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null;
    const out = { role: m.role, content: str(m.content), turn: str(m.turn, 40) };
    // pictures: attached by the user, or made by a picture model for an answer
    if (Array.isArray(m.images)) out.images = m.images.filter(x => typeof x === 'string' && ID.test(x)).slice(0, 16);
    if (m.kind === 'image') out.kind = 'image';
    // what the user said, for a model that hears it itself: the sound is kept with the pictures
    if (m.role === 'user' && m.voice && ID.test(String(m.voice.id))) out.voice = { id: String(m.voice.id), secs: num(m.voice.secs) };
    // text files attached to a message, sent to the model as context
    if (m.role === 'user' && Array.isArray(m.docs)) out.docs = m.docs.filter(d => d && typeof d === 'object').slice(0, 8).map(d => ({ name: str(d.name, 200), chars: num(d.chars), text: str(d.text, MAX_DOC) }));
    if (m.role === 'assistant') {
      for (const k of ['thinking', 'stats', 'error', 'errorDetail', 'model', 'prompt', 'size', 'via']) if (m[k]) out[k] = str(m[k]);
      if (m.at) out.at = num(m.at);
      if (m.seed != null && m.seed !== '') out.seed = num(m.seed);
    }
    return out;
  }
  function cleanSide(s) {
    if (!s || typeof s !== 'object') return null;
    return { alias: str(s.alias, 300), modelId: str(s.modelId, 100), modelName: str(s.modelName, 300), engine: str(s.engine, 100), engineName: str(s.engineName, 200),
      messages: (Array.isArray(s.messages) ? s.messages : []).map(cleanMessage).filter(Boolean).slice(0, 5000) };
  }
  // A conversation as the window sent it, checked field by field. Pictures already stored are kept.
  function clean(id, b, old) {
    const sides = (Array.isArray(b.sides) ? b.sides : []).slice(0, 2).map(cleanSide).filter(Boolean);
    if (!sides.length) sides.push(cleanSide({}));
    const st = b.settings && typeof b.settings === 'object' ? b.settings : {};
    const c = { id, title: str(b.title, 200).trim(), titleByUser: !!b.titleByUser, created: num(b.created) || (old && old.created) || Date.now(), updated: Date.now(),
      compare: !!b.compare && sides.length > 1, settings: { system: str(st.system, 20000), temperature: str(String(st.temperature ?? ''), 20), top_p: str(String(st.top_p ?? ''), 20), max_tokens: str(String(st.max_tokens ?? ''), 20) },
      sides, images: {} };
    if (!c.titleByUser || !c.title) { c.titleByUser = false; c.title = titleFrom(c); }
    const used = new Set(sides.flatMap(s => s.messages.flatMap(m => [...(m.images || []), ...(m.voice ? [m.voice.id] : [])])));
    const had = (old && old.images) || {};
    for (const k of used) if (had[k]) c.images[k] = had[k];
    return c;
  }
  const metaOf = c => ({ id: c.id, title: c.title, created: c.created, updated: c.updated, compare: !!c.compare,
    models: [...new Set(c.sides.slice(0, c.compare ? 2 : 1).map(s => s.modelName).filter(Boolean))], count: c.sides[0] ? c.sides[0].messages.filter(m => m.role === 'user').length : 0 });
  const textOf = c => `${c.title}\n${c.sides.flatMap(s => s.messages.map(m => m.content)).join('\n')}`.toLowerCase();

  function read(id) { try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); } catch { return null; } }
  function write(c) {
    fs.mkdirSync(DIR, { recursive: true });
    const tmp = `${fileOf(c.id)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(c)); fs.renameSync(tmp, fileOf(c.id));
    index.set(c.id, { meta: metaOf(c), text: textOf(c) });
  }
  function load() {
    index.clear();
    let files = []; try { files = fs.readdirSync(DIR).filter(f => f.endsWith('.json')); } catch { return; }
    for (const f of files) {
      const id = f.slice(0, -5); if (!ID.test(id)) continue;
      const c = read(id); if (!c || !Array.isArray(c.sides)) continue;
      index.set(id, { meta: metaOf(c), text: textOf(c) });
    }
  }
  // one write at a time per conversation, in the order they came
  const queues = new Map();
  const serial = (id, fn) => { const next = (queues.get(id) || Promise.resolve()).then(fn, fn); queues.set(id, next.catch(() => {})); return next; };

  return {
    ready: async () => load(),
    status: () => ({ saved: index.size }),
    api: async ({ p, M, body, url, res }) => {
      if (p[0] !== 'chat') return false;
      const { send, fail } = ctx;
      if (!p[1]) {
        if (M !== 'GET') return fail(res, 405, 'Not allowed.'), true;
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        const words = q.split(/\s+/).filter(Boolean);
        const list = [...index.values()].filter(e => words.every(w => e.text.includes(w))).map(e => e.meta).sort((a, b) => b.updated - a.updated);
        send(res, 200, { conversations: list }); return true;
      }
      const id = p[1];
      if (!ID.test(id)) { fail(res, 400, 'That conversation name is not valid.'); return true; }
      if (!p[2]) {
        if (M === 'GET') { const c = read(id); if (!c) fail(res, 404, 'This conversation is no longer saved.'); else send(res, 200, c); return true; }
        if (M === 'PUT' || M === 'POST') {
          const c = await serial(id, () => { const old = read(id); const n = clean(id, body || {}, old); write(n); return n; });
          send(res, 200, { meta: metaOf(c) }); return true;
        }
        if (M === 'DELETE') {
          await serial(id, () => { try { fs.unlinkSync(fileOf(id)); } catch (e) { if (e.code !== 'ENOENT') throw e; } index.delete(id); });
          send(res, 200, { ok: true }); return true;
        }
      }
      if (p[2] === 'title' && M === 'POST') {
        try {
          const meta = await serial(id, () => {
            const c = read(id); if (!c) throw new Error('This conversation is no longer saved.');
            const t = str(body.title, 200).replace(/\s+/g, ' ').trim();
            if (t) { c.title = t; c.titleByUser = true; } else { c.titleByUser = false; c.title = titleFrom(c); }
            write(c); return metaOf(c);
          });
          send(res, 200, { meta });
        } catch (e) { fail(res, 404, e.message); }
        return true;
      }
      // one picture, kept inside the conversation; the conversation is made if it is not saved yet
      if (p[2] === 'images' && M === 'POST') {
        const key = String(body.id || ''); const data = String(body.data || '');
        if (!ID.test(key)) { fail(res, 400, 'That picture name is not valid.'); return true; }
        const voice = data.startsWith('data:audio/');
        if (voice ? data.length > MAX_VOICE || !VOICE.test(data) : data.length > MAX_IMAGE || !IMAGE.test(data)) { fail(res, 400, voice ? 'Only WAV recordings of up to five minutes can be kept.' : 'Only PNG, JPEG, WebP or GIF pictures can be kept, up to a few megabytes.'); return true; }
        await serial(id, () => {
          const c = read(id) || clean(id, { sides: [{}] }, null);
          c.images = { ...(c.images || {}), [key]: data }; write(c);
        });
        send(res, 200, { ok: true }); return true;
      }
      fail(res, 404, 'Not found.'); return true;
    },
  };
};
