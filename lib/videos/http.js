// The small pieces lib/videos.js is built from: one request to an engine, reading a JSON answer without holding the
// video that may be inside it, multipart forms, and what a file really is by its first bytes.
'use strict';
const http = require('http');
const crypto = require('crypto');
const { Transform } = require('stream');

const get = (o, dotted) => String(dotted).split('.').reduce((x, k) => (x != null && typeof x === 'object' ? x[k] : undefined), o);
const put = (o, dotted, v) => { const ks = dotted.split('.'); let at = o; for (const k of ks.slice(0, -1)) { if (!at[k] || typeof at[k] !== 'object') at[k] = {}; at = at[k]; } at[ks[ks.length - 1]] = v; };

// ---- one request: gives the answer as a stream. ms: how long the engine may be silent. ----
function open(to, method, path, { headers = {}, body = null, ms = 30000, signal } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers, host: `${to.host}:${to.port}` };
    if (body) h['content-length'] = String(body.length); else if (method !== 'GET') h['content-length'] = '0';
    const req = http.request({ host: to.host, port: to.port, path: `${to.prefix || ''}${path}`, method, headers: h, signal }, resolve);
    if (ms) req.setTimeout(ms, () => req.destroy(Object.assign(new Error('it took too long to answer'), { down: true })));
    req.on('error', e => reject(Object.assign(new Error(e.message), { down: true, aborted: e.name === 'AbortError' })));
    req.end(body || undefined);
  });
}

// Leaves the text of long strings out of a JSON answer as it streams past: a finished job's answer can hold the whole
// video as base64, and its state is all that is wanted.
class Slim extends Transform {
  constructor(max = 4096) { super(); this.max = max; this.inStr = false; this.esc = false; this.n = 0; }
  _transform(c, enc, cb) {
    const out = []; let i = 0;
    while (i < c.length) {
      if (!this.inStr) { const q = c.indexOf(34, i); if (q < 0) { out.push(c.subarray(i)); break; } out.push(c.subarray(i, q + 1)); i = q + 1; this.inStr = true; this.n = 0; continue; }
      if (this.esc) { if (this.n <= this.max) out.push(c.subarray(i, i + 1)); this.n++; if (c[i] === 117 && this.n <= this.max) this.n = Math.min(this.n, this.max - 4); i++; this.esc = false; continue; }   // the four digits after \u stay with it
      let q = c.indexOf(34, i); if (q < 0) q = c.length; let b = c.indexOf(92, i); if (b < 0) b = c.length;
      const end = Math.min(q, b);
      if (end > i) { const keep = Math.max(0, this.max - this.n); if (keep) out.push(c.subarray(i, Math.min(end, i + keep))); this.n += end - i; i = end; continue; }
      if (i === q) { out.push(c.subarray(i, i + 1)); i++; this.inStr = false; continue; }
      if (this.n < this.max) { out.push(c.subarray(i, i + 1)); this.n++; } else this.n = this.max + 2;     // an escape is kept or dropped whole
      i++; this.esc = true;
    }
    cb(null, Buffer.concat(out));
  }
}

// The text of an answer, long strings left out, at most `limit` bytes of it.
function textOf(res, limit = 1 << 20) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0; const s = new Slim();
    s.on('data', c => { n += c.length; if (n > limit) { res.destroy(); reject(new Error('its answer was too long')); } else chunks.push(c); });
    s.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', reject); res.on('close', () => { if (!res.complete) reject(Object.assign(new Error('it stopped partway through its answer'), { down: true })); });
    res.pipe(s);
  });
}
async function call(to, method, path, opts = {}) {
  const res = await open(to, method, path, opts); const text = await textOf(res);
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.statusCode, json, text };
}
// The reason an engine gave, in the shapes engines use: { error: { message } }, { error }, { detail } (FastAPI's list too), { message }.
function reason(r) {
  const j = r.json; const of = v => (typeof v === 'string' ? v : Array.isArray(v) ? v.map(of).filter(Boolean).join('; ') : v && typeof v === 'object' ? of(v.message ?? v.msg ?? v.detail ?? v.error) : '');
  const t = j ? of(j) : /^\s*</.test(r.text || '') ? '' : r.text; return String(t || '').replace(/\s+/g, ' ').trim().slice(0, 400);
}

// Gives the decoded bytes of one base64 string at a dotted path ("result.b64_json", "data.0.b64_json") inside a JSON
// answer, as it arrives. Nothing of the video is held but the piece being decoded.
class PickBase64 extends Transform {
  constructor(dotted) {
    super(); this.want = dotted.split('.'); this.stack = []; this.str = null; this.esc = false; this.isKey = false; this.found = false; this.done = false;
    this.on64 = false; this.carry = ''; this.head = null;
  }
  // where the value that starts now sits, as a list of keys and indexes
  here() { return this.stack.length === this.want.length && this.stack.every((f, i) => String(f.arr ? f.i : f.key) === this.want[i]); }
  text(s) {
    if (this.head != null) {                                   // a data: URL's own start is not part of the bytes
      this.head += s; if (this.head.length < 5 && 'data:'.startsWith(this.head)) return;
      if (this.head.startsWith('data:')) { const c = this.head.indexOf(','); if (c < 0) { if (this.head.length > 300) throw new Error('its video could not be read'); return; } s = this.head.slice(c + 1); } else s = this.head;
      this.head = null;
    }
    const t = this.carry + s; const n = t.length - (t.length % 4); this.carry = t.slice(n);
    if (n) this.push(Buffer.from(t.slice(0, n), 'base64'));
  }
  _transform(c, enc, cb) {
    try {
      for (let i = 0; i < c.length; i++) {
        const b = c[i];
        if (this.str != null) {
          if (this.esc) { this.esc = false; if (this.on64) { if (b === 47) this.text('/'); } else this.str += String.fromCharCode(b); continue; }
          if (b === 92) { this.esc = true; continue; }
          if (b === 34) {
            const f = this.stack[this.stack.length - 1];
            if (this.on64) { if (this.head) { const h = this.head; this.head = null; this.text(h); } if (this.carry) this.push(Buffer.from(this.carry, 'base64')); this.on64 = false; this.found = true; this.done = true; }
            else if (this.isKey) f.key = this.str;
            this.str = null; continue;
          }
          if (this.on64) {                                     // the long stretch: whole pieces at a time
            let q = c.indexOf(34, i); if (q < 0) q = c.length; const e = c.indexOf(92, i); if (e >= 0 && e < q) q = e;
            this.text(c.toString('latin1', i, q)); i = q - 1; continue;
          }
          if (this.str.length < 200) this.str += String.fromCharCode(b);
          continue;
        }
        if (this.done) continue;
        const f = this.stack[this.stack.length - 1];
        if (b === 34) { this.str = ''; this.isKey = !!f && !f.arr && f.wantKey; if (!this.isKey && this.here()) { this.on64 = true; this.head = ''; } }
        else if (b === 123) this.stack.push({ arr: false, key: null, wantKey: true });
        else if (b === 91) this.stack.push({ arr: true, i: 0 });
        else if (b === 125 || b === 93) this.stack.pop();
        else if (b === 58 && f) f.wantKey = false;
        else if (b === 44 && f) { if (f.arr) f.i++; else f.wantKey = true; }
        if (this.stack.length > 64) throw new Error('its answer could not be read');
      }
      cb();
    } catch (e) { cb(e); }
  }
  _flush(cb) { cb(this.found ? null : new Error('it sent no video in its answer')); }
}

// ---- multipart/form-data ----
// The parts of a form: { fields: { name: text }, files: { name: { buf, type } } }. Strict and small: at most 64 parts.
function parseForm(body, type) {
  const m = String(type || '').match(/boundary=(?:"([^"]+)"|([^;\s]+))/i); if (!m) throw Object.assign(new Error('The form has no boundary, so it could not be read.'), { status: 400 });
  const sep = Buffer.from(`--${m[1] || m[2]}`); const out = { fields: Object.create(null), files: Object.create(null) };
  let at = body.indexOf(sep); if (at === -1) throw Object.assign(new Error('The form is empty or uses another boundary than it names, so it could not be read.'), { status: 400 });
  const next = Buffer.concat([Buffer.from('\r\n'), sep]);
  for (let n = 0; at !== -1 && n < 64; n++) {
    const start = at + sep.length; if (body[start] === 45 && body[start + 1] === 45) break;     // "--": the end
    const end = body.indexOf(next, start); if (end === -1) throw Object.assign(new Error('The form ends partway, so it could not be read.'), { status: 400 });
    const headEnd = body.indexOf('\r\n\r\n', start);
    if (headEnd !== -1 && headEnd < end && headEnd - start < 8192) {
      const head = body.toString('utf8', start, headEnd); const name = (head.match(/\bname="([^"]*)"/i) || [])[1];
      const part = body.subarray(headEnd + 4, end);
      if (name) { if (/\bfilename\*?=/i.test(head)) out.files[name] = { buf: part, type: ((head.match(/content-type:\s*([^\r\n;]+)/i) || [])[1] || '').trim() }; else out.fields[name] = part.toString('utf8'); }
    }
    at = end + 2;
  }
  return out;
}
// fields: { name: text }, files: { name: { buf, type, filename } } -> { body, type }
function buildForm(fields, files = {}) {
  const boundary = `----roundhouse${crypto.randomBytes(16).toString('hex')}`; const parts = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  for (const [k, f] of Object.entries(files)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"; filename="${f.filename}"\r\nContent-Type: ${f.type}\r\n\r\n`), f.buf, Buffer.from('\r\n'));
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
}

// ---- what a file is, by its first bytes: never by what somebody says it is ----
function pictureType(b) {
  if (!b || b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
const VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/x-msvideo': 'avi', 'image/webp': 'webp' };
function videoType(b) {
  if (!b || b.length < 12) return null;
  if (b.toString('latin1', 4, 8) === 'ftyp') return 'video/mp4';
  if (b.readUInt32BE(0) === 0x1a45dfa3) return 'video/webm';
  if (b.toString('latin1', 0, 4) === 'RIFF') return b.toString('latin1', 8, 12) === 'AVI ' ? 'video/x-msvideo' : b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null;
  return null;
}

// One "Range: bytes=…" of a file: { start, end }, null for the whole file, or false for one outside it (416).
function rangeOf(header, size) {
  const m = String(header || '').match(/^bytes=(\d*)-(\d*)$/); if (!m || (!m[1] && !m[2])) return null;   // none, several, or not one we know: the whole file
  let start, end;
  if (!m[1]) { const n = Number(m[2]); if (!n) return false; start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; if (m[2] && Number(m[2]) < start) return null; }
  return start >= size ? false : { start, end };
}

module.exports = { get, put, open, call, textOf, reason, Slim, PickBase64, parseForm, buildForm, pictureType, videoType, VIDEO_TYPES, rangeOf };
