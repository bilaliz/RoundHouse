// What the adapters share: one request to an instance's own port, and the pieces of an upload.
'use strict';
const http = require('http');
const crypto = require('crypto');

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const HOST = '127.0.0.1';

// { method, body: Buffer | object (sent as JSON), headers, signal, ms: the longest silence, max: the largest answer }
// -> { status, headers, buf, json }. Never an Origin or anything of the app's own headers.
function call(target, p, { method = 'GET', body, headers = {}, signal, ms = 600000, max = 256 << 20 } = {}) {
  const data = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({ host: HOST, port: target.port, path: p, method, signal, timeout: ms,
      headers: { accept: '*/*', ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers } }, res => {
      const chunks = []; let size = 0;
      res.on('data', c => { size += c.length; if (size > max) req.destroy(new Error(`${target.engineName}'s answer was larger than ${Math.round(max / (1 << 20))} MB.`)); else chunks.push(c); });
      res.on('end', () => { const buf = Buffer.concat(chunks); let json = null; if (/json/.test(res.headers['content-type'] || '')) { try { json = JSON.parse(buf.toString('utf8')); } catch { /* not JSON after all */ } } resolve({ status: res.statusCode, headers: res.headers, buf, json }); });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`${target.engineName} did not answer in time.`)));
    req.on('error', e => reject(e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET' ? new Error(`${target.engineName} did not answer: ${e.message}`) : e));
    req.end(data || undefined);
  });
}

// The engine's own reason, from the shapes these engines use ({ detail }, { error }, { message }), shortened.
function reason(r) {
  const j = r.json; let e = j && (j.detail ?? j.error ?? j.message);
  if (Array.isArray(e)) e = e.map(x => (x && x.msg) || '').filter(Boolean).join('; ');
  if (e && typeof e === 'object') e = e.message || e.msg || null;
  return typeof e === 'string' && e.trim() ? e.trim().slice(0, 400) : `it answered ${r.status}`;
}
const failed = (target, r) => refuse(`${target.engineName} refused: ${reason(r)}`, r.status >= 400 && r.status < 500 ? r.status : 502);

const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal && signal.aborted) return reject(new Error('The app went away.'));
  const stop = () => { clearTimeout(t); reject(new Error('The app went away.')); };
  const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', stop); resolve(); }, ms);
  if (signal) signal.addEventListener('abort', stop, { once: true });
});

// A multipart body to send: [{ name, value }] or [{ name, buf, filename, type }]. File names are RoundHouse's own.
function form(fields) {
  const b = `----roundhouse${crypto.randomBytes(16).toString('hex')}`;
  const parts = fields.map(f => Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${f.name}"${f.buf ? `; filename="${f.filename}"\r\nContent-Type: ${f.type}` : ''}\r\n\r\n`), f.buf || Buffer.from(String(f.value)), Buffer.from('\r\n')]));
  return { body: Buffer.concat([...parts, Buffer.from(`--${b}--\r\n`)]), headers: { 'content-type': `multipart/form-data; boundary=${b}` } };
}

// The parts of a multipart body received: { name: { buf, filename? } } (at most 32; the first of a name counts).
function parts(body, contentType) {
  const m = /^multipart\/form-data/i.test(contentType || '') && String(contentType).match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!m || !body) return null;
  const sep = Buffer.from(`\r\n--${m[1] || m[2]}`), first = sep.subarray(2); const out = Object.create(null);
  let at = body.indexOf(first); if (at === -1) return out;
  at += first.length;
  for (let n = 0; n < 32; n++) {
    const end = body.indexOf(sep, at); if (end === -1) break;
    const headEnd = body.indexOf('\r\n\r\n', at);
    if (headEnd !== -1 && headEnd < end) {
      const head = body.subarray(at, headEnd).toString('utf8');
      const name = (head.match(/content-disposition:[^\r\n]*[;\s]name="([^"]*)"/i) || [])[1]; const file = head.match(/filename="([^"]*)"/i);
      if (name && !(name in out)) out[name] = { buf: body.subarray(headEnd + 4, end), ...(file ? { filename: file[1] } : {}) };
    }
    at = end + sep.length;
  }
  return out;
}

// Base64 (a data: address is taken too), or null when it is not.
function base64(s, what, max) {
  const t = String(s).replace(/^data:[\w/+.;=-]*;base64,/, '').replace(/\s+/g, '');
  if (!t || t.length % 4 === 1 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(t)) throw refuse(`${what} must be sent as base64.`);
  if (t.length > max * 4 / 3 + 4) throw refuse(`${what} is too large: at most ${Math.round(max / (1 << 20))} MB.`, 413);
  return Buffer.from(t, 'base64');
}
module.exports = { call, failed, reason, refuse, wait, form, parts, base64 };
