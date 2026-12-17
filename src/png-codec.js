/* Dependency-free RGBA -> PNG (8-bit, straight alpha). CompressionStream when available, stored-DEFLATE fallback. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.PngCodec = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  let table = null;
  function crc32(bytes, start, end) {
    if (!table) { table = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; } }
    let c = 0xFFFFFFFF; for (let i = start; i < end; i++) c = table[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function adler32(bytes) { let a = 1, b = 0; for (let i = 0; i < bytes.length; i++) { a = (a + bytes[i]) % 65521; b = (b + a) % 65521; } return ((b << 16) | a) >>> 0; }
  function u32(n) { return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]); }
  function concat(parts) { let n = 0; for (const p of parts) n += p.length; const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; }
  function chunk(type, data) { const out = new Uint8Array(12 + data.length); out.set(u32(data.length), 0); for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i); out.set(data, 8); out.set(u32(crc32(out, 4, 8 + data.length)), 8 + data.length); return out; }
  function storedZlib(raw) {
    const chunks = [new Uint8Array([0x78, 0x01])];
    for (let off = 0; ;) { const len = Math.min(65535, raw.length - off); const final = off + len === raw.length; const head = new Uint8Array(5); head[0] = final ? 1 : 0; head[1] = len & 255; head[2] = len >>> 8; head[3] = (~len) & 255; head[4] = ((~len) >>> 8) & 255; chunks.push(head, raw.subarray(off, off + len)); off += len; if (final) break; }
    const ad = new Uint8Array(4); const v = adler32(raw); ad[0] = v >>> 24; ad[1] = (v >>> 16) & 255; ad[2] = (v >>> 8) & 255; ad[3] = v & 255; chunks.push(ad); return concat(chunks);
  }
  async function zlib(raw) {
    if (typeof CompressionStream === 'undefined') return storedZlib(raw);
    try { const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate')); const buf = new Uint8Array(await new Response(stream).arrayBuffer()); return buf; } catch (e) { return storedZlib(raw); }
  }
  /** Encode {width,height,data:RGBA bytes}. Output is an RGBA PNG with no ancillary chunks. */
  async function encodePng(image) {
    const { width: w, height: h, data } = image;
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || data.length !== w * h * 4) throw new RangeError('无法导出：图像数据无效。');
    const stride = w * 4;
    // Sub scanline filter (type 1) compresses flat pixel-art runs well. BPP is 4 for RGBA8.
    const raw = new Uint8Array((stride + 1) * h); const bpp = 4;
    for (let y = 0; y < h; y++) { const row = y * (stride + 1), src = y * stride; raw[row] = y % 21 === 0 ? 0 : 1; if (raw[row] === 0) raw.set(data.subarray(src, src + stride), row + 1); else for (let x = 0; x < stride; x++) raw[row + 1 + x] = (data[src + x] - (x >= bpp ? data[src + x - bpp] : 0)) & 255; }
    const ihdr = new Uint8Array(13); ihdr.set(u32(w), 0); ihdr.set(u32(h), 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = ihdr[11] = ihdr[12] = 0;
    return concat([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', await zlib(raw)), chunk('IEND', new Uint8Array(0))]);
  }
  function bytesToBase64(bytes) { let s = ''; const step = 0x8000; for (let i = 0; i < bytes.length; i += step) s += String.fromCharCode.apply(null, bytes.subarray(i, i + step)); return btoa(s); }
  return { encodePng, crc32, adler32, storedZlib, bytesToBase64 };
});
