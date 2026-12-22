// MinerU (4.4.6, mineru/parser/api_server.py): a document is a task. POST /v1/tasks says what comes, PUT sends the
// file, GET /v1/tasks/<id> tells how far it is, and the result is a ZIP with markdown.md, structured_content.json and
// images/. The engine can also fetch documents from web addresses: that is never used. The document's own name is not
// passed on, so it is in no log.
'use strict';
const { call, failed, refuse, wait, parts, base64 } = require('./call');
const { unzip } = require('./zip');

const LIMIT = 60 * 60 * 1000, MAX_PIECES = 100 << 20;
const IMAGE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' };
const KINDS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'jp2', 'docx', 'pptx', 'xlsx', 'epub', 'ofd', 'rtf', 'odt', 'ods', 'odp', 'html', 'htm', 'csv']);

function kindOf(buf, name) {
  const s = buf.toString('latin1', 0, 12);
  if (s.startsWith('%PDF')) return 'pdf';
  if (s.startsWith('\x89PNG')) return 'png';
  if (s.startsWith('\xff\xd8\xff')) return 'jpg';
  if (s.startsWith('RIFF') && s.slice(8) === 'WEBP') return 'webp';
  const ext = (/\.([A-Za-z0-9]+)$/.exec(name || '') || [])[1]; const k = ext && ext.toLowerCase();
  if (k && KINDS.has(k)) return k;
  throw refuse('Send a PDF or a picture (PNG, JPEG, WebP), or an Office, HTML or CSV file with its file name.');
}

function read({ parsed, body, req }) {
  const form = parsed ? null : parts(body, req.headers['content-type']);
  if (!form && (!parsed || typeof parsed !== 'object')) throw refuse('Send the document as a form with "file", or as JSON with "file" in base64 and "name".');
  const get = k => (form ? (form[k] ? form[k].buf.toString('utf8') : undefined) : parsed[k]);
  const buf = form ? form.file && form.file.buf : parsed.file ? base64(parsed.file, 'The document', 64 << 20) : null;
  if (!buf || !buf.length) throw refuse('No document was sent: "file" is missing or empty.');
  const name = String((form ? form.file.filename : parsed.name) || '').split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200);
  const pages = String(get('pages') ?? '').trim(); if (pages && !/^[\d,\s~-]{1,200}$/.test(pages)) throw refuse('"pages" must be page numbers, such as "1-5,8".');
  const ocr = String(get('ocr') || 'auto').toLowerCase(); if (!['auto', 'txt', 'ocr'].includes(ocr)) throw refuse('"ocr" must be auto, txt (use the text in the file) or ocr (read the pages as pictures).');
  const format = String(get('response_format') || 'json').toLowerCase(); if (!['json', 'markdown'].includes(format)) throw refuse('"response_format" must be json or markdown.');
  return { buf, name, kind: kindOf(buf, name), pages, ocr, format };
}

module.exports = {
  routes: {
    '/v1/documents': async o => {
      const { target, signal } = o; const d = read(o);
      const made = await call(target, '/v1/tasks', { method: 'POST', signal, max: 1 << 20, body: { files: [{ file_name: `document.${d.kind}`, bytes: d.buf.length }], ocr_mode: d.ocr, ...(d.pages ? { page_range: d.pages.replace(/\s+/g, '') } : {}), output_formats: ['default'] } });
      const t = made.json; const f = t && Array.isArray(t.files) && t.files[0];
      if (made.status >= 300 || !f || !/^[\w-]+$/.test(String(t.task_id)) || !/^[\w-]+$/.test(String(f.file_id))) throw failed(target, made);
      const task = `/v1/tasks/${t.task_id}`; let over = false;
      try {
        // the place to send it is worked out here, never taken from the answer's address
        const put = await call(target, `${task}/uploads/${f.file_id}`, { method: 'PUT', body: d.buf, headers: { 'content-type': 'application/octet-stream' }, signal, max: 1 << 20 });
        if (put.status >= 300) throw failed(target, put);
        for (const until = Date.now() + LIMIT; ;) {
          const r = await call(target, task, { signal, max: 4 << 20 });
          if (r.status !== 200 || !r.json) throw failed(target, r);
          const file = (r.json.files || [])[0] || {}; const st = r.json.status;
          if (st === 'completed' || st === 'partial') {
            over = true; const z = await call(target, `/v1/files/${f.file_id}/content`, { signal });
            if (z.status !== 200) throw failed(target, z);
            return shape(z.buf, d, file);
          }
          if (st === 'failed' || st === 'canceled') { over = true; throw refuse(`${target.engineName} could not read this document: ${String((file.error && file.error.message) || 'its log has the reason').slice(0, 400)}`, 422); }
          if (Date.now() > until) throw refuse(`${target.engineName} did not finish the document within an hour.`, 504);
          await wait(700, signal);
        }
      } catch (e) {
        if (!over) call(target, `${task}/cancel`, { method: 'POST', body: {}, ms: 5000, max: 1 << 20 }).catch(() => {});   // the app went away, or it failed: the engine stops working on it
        throw e;
      }
    },
  },
};

function shape(zip, d, file) {
  let files; try { files = unzip(zip); } catch (e) { throw refuse(e.message, 502); }
  const names = Object.keys(files); const pick = n => names.find(x => x === n || x.endsWith(`/${n}`));
  const md = pick('markdown.md'); if (!md) throw refuse('The engine\'s result holds no text.', 502);
  const text = files[md].toString('utf8');
  if (d.format === 'markdown') return { type: 'text/markdown; charset=utf-8', buf: Buffer.from(text) };
  const base = md.slice(0, md.length - 'markdown.md'.length); const pieces = []; let size = 0, left = 0;
  for (const n of names) {
    const ext = (/\.(\w+)$/.exec(n) || [])[1]; const type = ext && IMAGE[ext.toLowerCase()];
    if (!type) continue;
    if (size + files[n].length > MAX_PIECES || pieces.length >= 500) { left++; continue; }
    size += files[n].length; pieces.push({ name: n.startsWith(base) ? n.slice(base.length) : n, type, data: files[n].toString('base64') });
  }
  let structure = null; const s = pick('structured_content.json'); if (s) { try { structure = JSON.parse(files[s].toString('utf8')); } catch { /* left out */ } }
  return { json: { object: 'document', name: d.name || null, format: 'markdown', text, pieces, ...(left ? { pieces_left_out: left } : {}), structure, ...(file.parse && file.parse.tier ? { tier: file.parse.tier } : {}) } };
}
