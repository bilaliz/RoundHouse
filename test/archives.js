'use strict';
// Archives made by the tests themselves, to unpack: what a real one holds, and what a bad one tries.
// tar([{ name, body, type, link, mode }]) and zip([{ name, body, mode }]) give a Buffer.
const zlib = require('zlib');
function tar(entries) {
  const out = [];
  for (const e of entries) {
    const body = Buffer.from(e.body || ''); const h = Buffer.alloc(512); const oct = (n, at, len) => h.write(n.toString(8).padStart(len - 1, '0'), at);
    h.write(e.name.slice(0, 100), 0); oct(e.mode == null ? 0o644 : e.mode, 100, 8); oct(0, 108, 8); oct(0, 116, 8); oct(body.length, 124, 12); oct(0, 136, 12);
    h.write(e.type || '0', 156); if (e.link) h.write(e.link.slice(0, 100), 157); h.write('ustar\0' + '00', 257, 'latin1');
    h.fill(32, 148, 156); let sum = 0; for (const b of h) sum += b; h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    out.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return Buffer.concat([...out, Buffer.alloc(1024)]);
}
// a pax header before an entry: { path, linkpath, size } (long names, as GNU tar and Python write them)
const pax = o => { const rec = Object.entries(o).map(([k, v]) => { const s = ` ${k}=${v}\n`; let n = Buffer.byteLength(s) + 1; while (String(n).length + Buffer.byteLength(s) !== n) n++; return `${n}${s}`; }).join(''); return { name: 'pax', type: 'x', body: rec }; };
function zip(entries) {
  const parts = [], list = []; let at = 0;
  for (const e of entries) {
    const body = Buffer.from(e.body || ''), packed = zlib.deflateRawSync(body), name = Buffer.from(e.name), crc = zlib.crc32(body);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(8, 8); l.writeUInt32LE(crc, 14); l.writeUInt32LE(packed.length, 18); l.writeUInt32LE(body.length, 22); l.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(e.mode ? 0x0314 : 20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(body.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(((e.mode || 0) * 65536) >>> 0, 38); c.writeUInt32LE(at, 42);
    parts.push(l, name, packed); list.push(c, name); at += 30 + name.length + packed.length;
  }
  const dir = Buffer.concat(list); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}
module.exports = { tar, pax, zip, gz: b => zlib.gzipSync(b), zst: b => zlib.zstdCompressSync(b) };
