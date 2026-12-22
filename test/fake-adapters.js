'use strict';
// Stand-ins for the engines behind lib/adapters, answering in the shapes of their own source at the versions the
// adapters name. Usage: node test/fake-adapters.js --as pocket-tts --port N. GET /debug says what each was sent.
const http = require('http'), zlib = require('zlib');
const { parts } = require('../lib/adapters/call');
const arg = n => { const i = process.argv.lastIndexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : null; };
const AS = arg('as'), log = []; let polls = 0, uploaded = null, cancelled = false, stopped = [];
const WAV = Buffer.concat([Buffer.from('RIFF\x24\0\0\0WAVEfmt ', 'latin1'), Buffer.alloc(28)]);

// a ZIP as Python's zipfile writes it: { name: text or Buffer }, deflated
function zip(files) {
  const local = [], central = []; let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const raw = zlib.deflateRawSync(Buffer.from(data)), n = Buffer.from(name);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(raw.length, 18); l.writeUInt32LE(Buffer.byteLength(data), 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(raw.length, 20); c.writeUInt32LE(Buffer.byteLength(data), 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    local.push(l, n, raw); central.push(c, n); at += 30 + n.length + raw.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...local, cd, e]);
}
module.exports = { zip };
if (require.main !== module) return;

const ENGINES = {
  'pocket-tts': (m, p, q, body, type, say, raw) => {
    if (p === '/health') return say(200, { status: 'healthy' });
    if (m !== 'POST' || p !== '/tts') return say(404, { detail: 'Not Found' });
    const f = parts(body, type) || {};
    log.push({ text: f.text && f.text.buf.toString(), voice_url: f.voice_url && f.voice_url.buf.toString(), wav: f.voice_wav && { name: f.voice_wav.filename, bytes: f.voice_wav.buf.length } });
    if (f.voice_url && f.voice_wav) return say(400, { detail: 'Cannot provide both voice_url and voice_wav' });
    if (f.text.buf.toString() === 'fail') return say(500, { detail: 'The server has no default voice loaded.' });
    return raw(200, 'audio/wav', WAV);
  },
  'fish-speech': (m, p, q, body, type, say, raw) => {
    if (p === '/v1/health') return say(200, { status: 'ok' });
    if (p === '/v1/references/list') return say(200, { success: true, reference_ids: ['anna'], message: 'ok' });
    if (m !== 'POST' || p !== '/v1/tts') return say(404, { statusCode: 404, message: 'Not Found' });
    const j = JSON.parse(body); log.push(j); return raw(200, 'audio/mpeg', Buffer.from('ID3fake'));
  },
  'ace-step': (m, p, q, body, type, say, raw) => {
    if (p === '/health') return say(200, { data: { status: 'ok', service: 'ACE-Step API' }, code: 200, error: null });
    if (p === '/release_task') { const j = JSON.parse(body); log.push(j); polls = 0; return say(200, { data: { task_id: `t-${j.prompt}`, status: 'queued', queue_position: 1 }, code: 200, error: null }); }
    if (p === '/query_result') {
      const id = JSON.parse(body).task_id_list[0];
      if (++polls < 2) return say(200, { data: [{ task_id: id, status: 0, result: '[]' }], code: 200, error: null });
      if (id === 't-bad') return say(200, { data: [{ task_id: id, status: 2, result: JSON.stringify([{ file: '', status: 2, error: 'CUDA out of memory' }]) }], code: 200, error: null });
      return say(200, { data: [{ task_id: id, status: 1, result: JSON.stringify([{ file: `/v1/audio?path=${encodeURIComponent(`${process.env.ACESTEP_TMPDIR}/api_audio/a b.mp3`)}`, status: 1 }]) }], code: 200, error: null });
    }
    if (p === '/v1/audio' && q.get('path').startsWith(process.env.ACESTEP_TMPDIR)) return raw(200, 'audio/mpeg', Buffer.from('ID3song'));
    return say(404, { detail: 'Not Found' });
  },
  mineru: (m, p, q, body, type, say, raw) => {
    if (p === '/v1/health') return say(200, { status: 'ok' });
    if (p === '/v1/tasks' && m === 'POST') { const j = JSON.parse(body); log.push(j); polls = 0; cancelled = false; return say(202, { task_id: 'task_1', status: 'waiting-file', files: [{ file_id: 'file_1', file_name: j.files[0].file_name, status: 'waiting-file', upload: { url: 'http://example.invalid/elsewhere', headers: {} } }] }); }
    if (p === '/v1/tasks/task_1/uploads/file_1' && m === 'PUT') { uploaded = body.toString('latin1'); return say(200, {}); }
    if (p === '/v1/tasks/task_1/cancel') { cancelled = true; return say(200, { status: 'canceled' }); }
    if (p === '/v1/tasks/task_1') {
      if (/slow/.test(uploaded)) return say(200, { task_id: 'task_1', status: 'running', files: [{ file_id: 'file_1' }] });
      if (/broken/.test(uploaded)) return say(200, { task_id: 'task_1', status: 'failed', files: [{ file_id: 'file_1', error: { code: 'x', message: 'The PDF is password protected.' } }] });
      return say(200, { task_id: 'task_1', status: ++polls < 2 ? 'running' : 'completed', files: [{ file_id: 'file_1', result_url: '/v1/files/file_1/content', parse: { tier: 'basic' } }] });
    }
    if (p === '/v1/files/file_1/content') return raw(200, 'application/zip', zip({ 'markdown.md': '# Title\n\n![](images/a.jpg)\n', 'structured_content.json': '[{"type":"title"}]', 'images/a.jpg': 'JPEG', 'middle_json.json': '{}' }));
    return say(404, { error: { code: 'not_found', message: 'Not Found' } });
  },
  lightx2v: (m, p, q, body, type, say, raw) => {
    if (p === '/health') return say(200, { status: 'ok' });
    if (p === '/v1/tasks/video/' && m === 'POST') { const j = JSON.parse(body); log.push(j); polls = 0; return say(200, { task_id: 'v1', task_status: 'pending', save_result_path: j.save_result_path }); }
    if (p === '/v1/tasks/v1/status') return say(200, stopped.length ? { task_id: 'v1', status: 'cancelled' } : { task_id: 'v1', status: ['pending', 'processing', 'completed'][Math.min(polls++, 2)] });
    if (p === '/v1/tasks/bad/status') return say(200, { task_id: 'bad', status: 'failed', error: 'out of memory' });
    if (p === '/v1/tasks/v1/result') return raw(200, 'video/mp4', Buffer.from('ftypisom'));
    if (p === '/v1/tasks/v1' && m === 'DELETE') { stopped.push(1); return say(200, { stop_status: 'success', reason: 'stopped' }); }
    if (p === '/v1/images/generations') { log.push(JSON.parse(body)); return say(200, { created: 1, data: [{ b64_json: 'AAAA' }] }); }
    return say(404, { detail: 'Not Found' });
  },
};
http.createServer((req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
    const u = new URL(req.url, 'http://x'); const raw = (s, t, b) => { res.writeHead(s, { 'Content-Type': t }); res.end(b); }; const say = (s, o) => raw(s, 'application/json', JSON.stringify(o));
    if (u.pathname === '/debug') return say(200, { log, uploaded, cancelled, llm: process.env.ACESTEP_INIT_LLM || null });
    try { ENGINES[AS](req.method, u.pathname, u.searchParams, Buffer.concat(chunks), req.headers['content-type'], say, raw); } catch (e) { say(500, { detail: e.message }); }
  });
}).listen(+arg('port'), '127.0.0.1');
