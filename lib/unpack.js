// Unpacks a downloaded archive into one folder, on Linux and macOS (Windows has its own tar.exe): .tar, .tar.gz / .tgz,
// .tar.zst and .zip. Read here with what is part of Node, because a fresh Ubuntu has no unzip and may have no zstd, and
// so that one rule holds for every archive, whoever made it: nothing is ever written outside the folder. An entry is
// refused, and the unpacking stops, when
//   - its name is absolute or has a ".." in it;
//   - it is a link that leads out of the folder (absolute, or by "..");
//   - it would be written through a link that leads out of the folder;
//   - it is neither a file, a folder nor a link (a device, a pipe).
// Links are followed as the system follows them: the place an entry is written to is read back from the disk (realpath),
// not worked out from its name. The executable bit is kept; set-user-id bits are not.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ARCHIVE = /\.(tar|tar\.gz|tgz|tar\.zst|tzst|zip)$/i;
const isArchive = name => ARCHIVE.test(String(name));
const refuse = (name, why) => { throw new Error(`The archive was not unpacked: "${String(name).slice(0, 200)}" ${why}.`); };

// an entry's name as path parts inside the folder ([] is the folder itself)
function partsOf(name) {
  const n = String(name);
  if (/\0/.test(n)) refuse(n.replace(/\0/g, '?'), 'has a name that is not a file name');
  if (/^[\\/]/.test(n) || /^[A-Za-z]:/.test(n)) refuse(n, 'names a place outside its own folder');
  const parts = n.split('/').filter(p => p && p !== '.');
  if (parts.includes('..') || (path.sep === '\\' && /\\/.test(n))) refuse(n, 'names a place outside its own folder');
  return parts;
}
const inside = (root, p) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const lstat = p => { try { return fs.lstatSync(p); } catch { return null; } };

// writes entries under root; strip leaves out that many leading folders of every name (a name that is only those is skipped)
function writer(dir, strip = 0) {
  fs.mkdirSync(dir, { recursive: true });
  const root = fs.realpathSync(dir); let files = 0;
  // the real folder an entry goes in, made when it is not there; never outside root, whatever links lie on the way
  function folder(parts, name) {
    let at = root;
    for (const p of parts) {
      const next = path.join(at, p); const st = lstat(next);
      if (!st) fs.mkdirSync(next);
      let real; try { real = fs.realpathSync(next); } catch { refuse(name, 'would be written through a link that leads nowhere'); }
      if (!inside(root, real)) refuse(name, 'would be written outside its own folder');
      if (!fs.statSync(real).isDirectory()) refuse(name, 'is inside something that is not a folder');
      at = real;
    }
    return at;
  }
  // where an entry goes: null when it is stripped away. Something that is there already is replaced, a link itself, not
  // what it leads to
  function place(name) {
    const parts = partsOf(name).slice(strip); if (!parts.length) return null;
    const to = path.join(folder(parts.slice(0, -1), name), parts[parts.length - 1]);
    const st = lstat(to); if (st) { if (st.isDirectory()) refuse(name, 'would replace a folder'); fs.unlinkSync(to); }
    return to;
  }
  return {
    dir(name) { const parts = partsOf(name).slice(strip); if (parts.length) folder(parts, name); },
    async file(name, mode, chunks) {
      const to = place(name);
      if (!to) { for await (const _ of chunks) { /* skipped */ } return; }
      const out = await fs.promises.open(to, 'wx', 0o600);
      try { for await (const c of chunks) await out.writeFile(c); } finally { await out.close(); }
      fs.chmodSync(to, (mode & 0o777) | 0o600); files++;
    },
    symlink(name, target) {
      const t = String(target); const parts = partsOf(name).slice(strip); if (!parts.length) return;
      const up = folder(parts.slice(0, -1), name);
      // ".." only at the start of the target: after a name it would mean another place once that name is a link
      const seg = t.split('/').filter(p => p && p !== '.'); const first = seg.findIndex(p => p !== '..');
      if (!t || /^[\\/]/.test(t) || /^[A-Za-z]:/.test(t) || /\0/.test(t) || (first >= 0 && seg.slice(first).includes('..')) || !inside(root, path.resolve(up, ...seg))) refuse(name, `is a link that leads outside its own folder (${t.slice(0, 100)})`);
      fs.symlinkSync(t, place(name)); files++;
    },
    // a second name for a file that was unpacked before it
    hardlink(name, target) {
      const from = partsOf(target).slice(strip); if (!from.length) refuse(name, 'is a link to nothing');
      let real; try { real = fs.realpathSync(path.join(root, ...from)); } catch { refuse(name, `is a link to a file that is not in it (${String(target).slice(0, 100)})`); }
      if (!inside(root, real) || !fs.statSync(real).isFile()) refuse(name, 'is a link that leads outside its own folder');
      if (path.join(root, ...partsOf(name).slice(strip)) === real) return;
      const to = place(name); if (to) { fs.copyFileSync(real, to); fs.chmodSync(to, fs.statSync(real).mode & 0o777); files++; }
    },
    count: () => files,
  };
}

// ---- tar ----
// takes exact byte counts from a stream
class Bytes {
  constructor(stream) { this.it = stream[Symbol.asyncIterator](); this.buf = Buffer.alloc(0); this.done = false; }
  async more() { if (this.done) return false; const r = await this.it.next(); if (r.done) { this.done = true; return false; } this.buf = this.buf.length ? Buffer.concat([this.buf, r.value]) : r.value; return true; }
  async take(n) { while (this.buf.length < n && await this.more()) { /* read on */ } if (this.buf.length < n) { if (!this.buf.length && !n) return this.buf; if (!this.buf.length) return null; throw new Error('The archive ends too early: the download is not complete.'); } const b = this.buf.subarray(0, n); this.buf = this.buf.subarray(n); return b; }
  async * chunks(n) {
    while (n > 0) {
      if (!this.buf.length && !await this.more()) throw new Error('The archive ends too early: the download is not complete.');
      const b = this.buf.subarray(0, Math.min(n, this.buf.length)); this.buf = this.buf.subarray(b.length); n -= b.length; yield b;
    }
  }
}
const text = b => { const i = b.indexOf(0); return (i < 0 ? b : b.subarray(0, i)).toString('utf8'); };
const number = b => { if (b[0] & 0x80) { let n = BigInt(b[0] & 0x7f); for (const x of b.subarray(1)) n = n * 256n + BigInt(x); return Number(n); } return parseInt(text(b).trim() || '0', 8); };
function pax(b) {
  const out = {};
  for (let i = 0; i < b.length;) { const sp = b.indexOf(32, i); const len = sp > 0 ? parseInt(b.subarray(i, sp).toString(), 10) : 0; if (!(len > 0)) break;
    const rec = b.subarray(sp + 1, i + len - 1).toString('utf8'); const eq = rec.indexOf('='); if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1); i += len; }
  return out;
}
async function untar(stream, w, check) {
  const src = new Bytes(stream); let ext = {}, longName = null, longLink = null, seen = 0;
  for (;;) {
    check();
    const h = await src.take(512); if (!h) break;
    if (h.every(x => x === 0)) break;                         // the end mark
    let sum = 256; for (let i = 0; i < 512; i++) if (i < 148 || i > 155) sum += h[i];
    if (sum !== number(h.subarray(148, 156))) throw new Error('The archive cannot be read: it is damaged, or not the kind its name says.');
    seen++;
    const type = h[156] ? String.fromCharCode(h[156]) : '0';
    const ustar = h.subarray(257, 262).toString() === 'ustar' && h[262] === 0; const prefix = ustar ? text(h.subarray(345, 500)) : '';
    const special = 'xgLK'.includes(type);
    const size = !special && ext.size != null ? +ext.size : number(h.subarray(124, 136));
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('The archive cannot be read: a size in it makes no sense.');
    const pad = (512 - (size % 512)) % 512;
    if (special) {
      if (size > 1 << 20) throw new Error('The archive cannot be read: a name in it is too long.');
      const b = Buffer.from(size ? await src.take(size) || refuse('', 'ends too early') : []); if (pad) await src.take(pad);
      if (type === 'x') ext = pax(b); else if (type === 'L') longName = text(b); else if (type === 'K') longLink = text(b);
      continue;
    }
    const name = ext.path || longName || (prefix ? `${prefix}/` : '') + text(h.subarray(0, 100));
    const link = ext.linkpath || longLink || text(h.subarray(157, 257)); const mode = number(h.subarray(100, 108)) || 0o644;
    ext = {}; longName = longLink = null;
    if ((type === '0' || type === '7') && !name.endsWith('/')) await w.file(name, mode, src.chunks(size));
    else {
      if (type === '5' || type === '0') w.dir(name);
      else if (type === '2') w.symlink(name, link);
      else if (type === '1') w.hardlink(name, link);
      else refuse(name, 'is neither a file, a folder nor a link');
      for await (const _ of src.chunks(size)) { /* nothing to keep */ }
    }
    if (pad) await src.take(pad);
  }
  if (!seen) throw new Error('The archive is empty.');
}

// ---- zip ----
async function unzip(file, w, check) {
  const fd = fs.openSync(file, 'r');
  try {
    const total = fs.fstatSync(fd).size; const read = (at, n) => { const b = Buffer.alloc(n); if (fs.readSync(fd, b, 0, n, at) !== n) throw new Error('The archive ends too early: the download is not complete.'); return b; };
    const tail = read(Math.max(0, total - 65557), Math.min(total, 65557)); const e = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (e < 0) throw new Error('The archive cannot be read: it is damaged, or not the kind its name says.');
    const count = tail.readUInt16LE(e + 10), size = tail.readUInt32LE(e + 12), start = tail.readUInt32LE(e + 16);
    if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) throw new Error('The archive is a zip of the large kind (zip64), which RoundHouse cannot unpack here.');
    const list = read(start, size);
    for (let i = 0, n = 0; n < count; n++) {
      check();
      const rec = i; if (list.readUInt32LE(i) !== 0x02014b50) throw new Error('The archive cannot be read: its list of files is damaged.');
      const flags = list.readUInt16LE(i + 8), method = list.readUInt16LE(i + 10), crc = list.readUInt32LE(i + 16), packed = list.readUInt32LE(i + 20);
      const nl = list.readUInt16LE(i + 28), xl = list.readUInt16LE(i + 30), cl = list.readUInt16LE(i + 32), attr = list.readUInt32LE(i + 38), at = list.readUInt32LE(i + 42);
      const name = list.subarray(i + 46, i + 46 + nl).toString('utf8'); i += 46 + nl + xl + cl;
      const unix = list.readUInt16LE(rec + 4) >> 8 === 3 ? attr >>> 16 : 0; const kind = unix & 0o170000;
      if (flags & 1) refuse(name, 'is locked with a password');
      if (method !== 0 && method !== 8) refuse(name, 'is packed in a way RoundHouse cannot read');
      if (kind && ![0o100000, 0o040000, 0o120000].includes(kind)) refuse(name, 'is neither a file, a folder nor a link');
      if (name.endsWith('/') || kind === 0o040000) { w.dir(name); continue; }
      const local = read(at, 30); const from = at + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      let sum = 0;
      const body = async function* () {
        if (packed) {
          const raw = fs.createReadStream(file, { start: from, end: from + packed - 1 });
          const src = method ? raw.pipe(zlib.createInflateRaw()) : raw; if (method) raw.on('error', err => src.destroy(err));
          for await (const c of src) { sum = zlib.crc32(c, sum); yield c; }
        }
        if (sum !== crc) throw new Error(`The archive is damaged: ${name} is not what it should be.`);
      };
      if (kind === 0o120000) { const parts = []; for await (const c of body()) parts.push(c); w.symlink(name, Buffer.concat(parts).toString('utf8')); } else await w.file(name, (unix & 0o777) || 0o644, body());
    }
    if (!count) throw new Error('The archive is empty.');
  } finally { fs.closeSync(fd); }
}

// file: the archive; name: its name when the file has another; dir: the folder. Gives the number of files written.
async function unpack(file, dir, { name = file, strip = 0, signal } = {}) {
  const check = () => { if (signal && signal.aborted) throw new Error('cancelled'); };
  if (!isArchive(name)) throw new Error(`${path.basename(name)} is not an archive RoundHouse can unpack.`);
  const w = writer(dir, strip);
  if (/\.zip$/i.test(name)) await unzip(file, w, check);
  else {
    const raw = fs.createReadStream(file, { highWaterMark: 1 << 20 });
    raw.on('error', () => { /* told through src */ });
    const src = /\.(tar\.gz|tgz)$/i.test(name) ? raw.pipe(zlib.createGunzip()) : /\.(tar\.zst|tzst)$/i.test(name) ? raw.pipe(zlib.createZstdDecompress()) : raw;
    if (src !== raw) raw.on('error', e => src.destroy(e));
    try { await untar(src, w, check); } finally { raw.destroy(); src.destroy(); }
  }
  return w.count();
}

// Moves what is in one folder into another, over what is there (a second archive over the first), and removes the first.
function merge(from, to) {
  for (const d of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, d.name), b = path.join(to, d.name); const st = lstat(b);
    if (st && st.isDirectory() && d.isDirectory()) { merge(a, b); continue; }
    if (st) fs.rmSync(b, { recursive: true, force: true });
    fs.renameSync(a, b);
  }
  fs.rmSync(from, { recursive: true, force: true });
}

module.exports = { unpack, isArchive, merge };
