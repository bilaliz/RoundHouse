// The pass that opens the detailed results to people who share: an expiry day, signed with a key only this Worker has.
// Everybody who asks on the same day gets the same one, so it cannot say who is looking. Nothing about it is stored.
import { clock, dayOf } from './store.js';

const DAYS = 7, PURPOSE = 'roundhouse detailed results until ', KEY = 'pass-key';
const bytes = s => new TextEncoder().encode(s);
const text = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const back = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

// made once, by whichever Worker needs it first. The daily clean-up leaves it alone: it deletes only salts from this table
async function key(db) {
  const read = () => db.prepare(`SELECT v FROM meta WHERE k = ?`).bind(KEY).first();
  let k = await read();
  if (!k) { await db.prepare(`INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)`).bind(KEY, text(crypto.getRandomValues(new Uint8Array(32)))).run(); k = await read(); }
  return crypto.subtle.importKey('raw', back(k.v), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

// good until the start (UTC) of the seventh day after today
export async function givePass(env) {
  const day = dayOf(clock(env) + DAYS * 864e5), signed = await crypto.subtle.sign('HMAC', await key(env.DB), bytes(PURPOSE + day));
  return { pass: `${day}.${text(signed)}`, until: `${day}T00:00:00.000Z` };
}

// is the header "Bearer <pass>" with a pass from here that has not run out
export async function passFits(env, header) {
  const m = /^Bearer (\d{4}-\d\d-\d\d)\.([\w-]{43})$/i.exec(header || '');
  if (!m || !(Date.parse(m[1]) > clock(env))) return false;
  const signed = back(m[2]);
  return text(signed) === m[2] && crypto.subtle.verify('HMAC', await key(env.DB), signed, bytes(PURPOSE + m[1]));      // one spelling only
}
