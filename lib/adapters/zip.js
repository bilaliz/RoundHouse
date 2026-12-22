// The files of a small ZIP held in memory ({ name: Buffer }), with a limit on what it may unpack to. Nothing is written
// to disk, so the names in it are only names.
'use strict';
const zlib = require('zlib');
function unzip(buf, { max = 256 << 20, files = 2000 } = {}) {
  let end = -1; for (let i = buf.length - 22; i >= 0 && i > buf.length - 65600; i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('The result is not a ZIP file.');
  const count = buf.readUInt16LE(end + 10); let at = buf.readUInt32LE(end + 16), left = max; const out = Object.create(null);
  if (count > files) throw new Error('The result holds too many files.');
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('The result\'s ZIP file is damaged.');
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), nameLen = buf.readUInt16LE(at + 28), skip = buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32), local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen); at += 46 + nameLen + skip;
    if (name.endsWith('/')) continue;
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28); const raw = buf.subarray(from, from + size);
    if (method !== 0 && method !== 8) throw new Error('The result\'s ZIP file is packed in a way RoundHouse cannot read.');
    if (left <= 0 || (method === 0 && raw.length > left)) throw new Error('The result is too large.');
    let data; try { data = method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: left }) : Buffer.from(raw); } catch (e) { throw new Error(e.code === 'ERR_BUFFER_TOO_LARGE' ? 'The result is too large.' : 'The result\'s ZIP file is damaged.'); }
    left -= data.length; out[name] = data;
  }
  return out;
}
module.exports = { unzip };
