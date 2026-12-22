'use strict';
// What a setting is when nobody sets it (spec section 42): the value the engine then uses, or in a few words what it
// depends on. Every settings sheet shows it in the box, so no box is empty and none says only "Default".

const FIELDS = ['value', 'text', 'models', 'source'];
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isValue = v => (typeof v === 'string' && v.trim() !== '' && v.length <= 200) || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean';

// The reason a plug-in's "usual" is wrong, or null.
function checkPlugin(u) {
  if (!plain(u)) return 'must be an object with one entry per setting, such as { "--steps": { "value": 20, "source": "https://…" } }.';
  for (const [flag, e] of Object.entries(u)) {
    const bad = why => `has "${flag}", which ${why}`;
    if (!/^(?:-{1,2})?[A-Za-z0-9][\w.-]*=?$/.test(flag)) return bad('is not a setting\'s name. Use the engine\'s own name for it, such as "--steps".');
    if (!plain(e)) return bad('must be an object, such as { "value": 20, "source": "https://…" }.');
    const odd = Object.keys(e).find(k => !FIELDS.includes(k));
    if (odd) return bad(`has "${odd}", which RoundHouse does not know. It knows ${FIELDS.join(', ')}.`);
    if (e.value == null && e.text == null) return bad('needs "value", what the engine uses when nobody sets it, or "text", what that depends on.');
    if (e.value != null && !isValue(e.value)) return bad('has a "value" that must be a text, a number, true or false.');
    if (e.text != null && (typeof e.text !== 'string' || !e.text.trim() || e.text.length > 60)) return bad('has a "text" that must be at most 60 characters.');
    if (typeof e.source !== 'string' || !/^https:\/\/\S+$/.test(e.source)) return bad('needs "source": the https page of the engine\'s makers that says so.');
    if (e.models != null) {
      if (!Array.isArray(e.models) || !e.models.length) return bad('has "models", which must be a list such as [{ "match": "wan", "value": 40 }].');
      for (const x of e.models) {
        if (!plain(x) || Object.keys(x).some(k => !['match', 'value'].includes(k)) || !isValue(x.value)) return bad('has an entry in "models" that must be { "match", "value" }.');
        const why = require('./startpresets/field').badPattern(x.match); if (why) return bad(`has a "match" that is refused: it ${why}`);
      }
    }
  }
  return null;
}

module.exports = { checkPlugin, FIELDS };
