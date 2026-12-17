/*
 * Pixel Foundry — pixel-art resampling and sheet cleanup.
 * Pure, dependency-free RGBA kernels (no DOM). Alpha is straight alpha.
 *
 * Filter lineage (GPL-3.0, see LICENSE and README):
 *  - Super2xSaI: Kreed / Derek Liauw Kie Fa; JS reference: Kitsune Gadget jsPixelFilter.
 *  - xBR 2x: Hyllian's XBR2Xv5 kernel; reference: Hawkynt 2dImageFilter, Kitsune Gadget.
 *  - Flood key, tile geometry, alpha policy and stitcher are original to this project.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PixelKernel = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MAX_SIDE = 32768;
  const MAX_AREA = 64 * 1024 * 1024;
  const clamp = (n, a, z) => Math.max(a, Math.min(z, n));
  const fail = (message) => { throw new RangeError(message); };
  const KERNELS = ['nearest', 'supersai', 'xbr', 'epx', 'epxb', 'epxc', 'eagle', 'eagle3', 'scale2x', 'scale3x'];
  const AUTODETECT_MAX = 40 * 1024 * 1024; // pixels; skip auto sampling on very large rasters

  function pack(r, g, b, a) { return ((r & 255) | ((g & 255) << 8) | ((b & 255) << 16) | ((a & 255) << 24)) >>> 0; }
  function rgba(d, i) { return pack(d[i], d[i + 1], d[i + 2], d[i + 3]); }
  function toRgba(words, w, h) {
    const data = new Uint8ClampedArray(words.length * 4);
    for (let i = 0, j = 0; i < words.length; i++, j += 4) { const c = words[i]; data[j] = c & 255; data[j + 1] = (c >>> 8) & 255; data[j + 2] = (c >>> 16) & 255; data[j + 3] = c >>> 24; }
    return { width: w, height: h, data };
  }
  function cloneImage(im) { return { width: im.width, height: im.height, data: new Uint8ClampedArray(im.data) }; }
  function createImage(w, h) {
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) fail('图片尺寸必须是正整数。');
    if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_AREA) fail('图片过大：单边上限 32768 px，总像素上限 67,108,864。');
    return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  }
  function crop(im, x, y, w, h) {
    const out = createImage(w, h);
    for (let row = 0; row < h; row++) { const from = ((y + row) * im.width + x) * 4; out.data.set(im.data.subarray(from, from + w * 4), row * w * 4); }
    return out;
  }
  const hex = (r, g, b) => '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
  function parseHex(s) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(s).trim()); if (!m) return null;
    let x = m[1]; if (x.length === 3) x = x.split('').map(c => c + c).join('');
    return [parseInt(x.slice(0, 2), 16), parseInt(x.slice(2, 4), 16), parseInt(x.slice(4, 6), 16)];
  }

  /** 0..255, RGB only. Redmean weighting is a closer match to how matte edges separate from a vivid key. */
  function pixelDistance(r, g, b, k) {
    const rmean = (r + k[0]) * 0.5, dr = r - k[0], dg = g - k[1], db = b - k[2];
    return clamp(Math.sqrt(Math.max(0, (2 + rmean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rmean) / 256) * db * db) / 5), 0, 255);
  }
  // ------------------------------------------------------------------
  // Smart multi-colour background detection.
  //
  // A sprite sheet background is rarely one flat colour: JPEG artefacts, dithered
  // checkerboards, two-tone corner labels and per-row banding all produce several
  // distinct matte shades. We therefore collect candidate colours from the OUTER
  // RING of the image (frame border plus 1-2 px inward), cluster them in a coarse
  // RGB histogram, merge near-identical shades, and keep every cluster that
  //   1) is actually reachable from the frame border by flood fill, and
  //   2) covers at least BG_MIN_BORDER_SHARE of the border pixels.
  // Reachability is what stops enclosed foreground regions from being reported
  // as background, no matter how many pixels they cover.
  // ------------------------------------------------------------------
  const BG_RING = 2;                // inward sampling depth (the common matte band)
  const BG_MERGE_RADIUS = 24;       // clusters closer than this in RGB are one shade
  const BG_ENCLOSED_MIN = 512;      // enclosed flat region must be at least this many px to count
  const BG_HUE_TOLERANCE = 25;      // enclosed region must share the matte's hue family (degrees)
  const BG_GRAY_SAT = 0.12;         // below this saturation a colour counts as the gray family
  const BG_MIN_BORDER_SHARE = 0.04; // at least 4% of border pixels for a real matte

  /** Coarse 15-bit key: 5 bits per channel. */
  const bgKey = (r, g, b) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);

  /** Opaque border pixels (frame + inward ring), as pixel indices. */
  function bgBorderPixels(image) {
    const { width: w, height: h, data: d } = image;
    if (w < 3 || h < 3) return [];
    const ring = Math.min(BG_RING, Math.floor(Math.min(w, h) / 2));
    const out = [];
    for (let depth = 0; depth < ring; depth++) {
      for (let x = depth; x < w - depth; x++) { out.push(depth * w + x); out.push((h - 1 - depth) * w + x); }
      for (let y = depth + 1; y < h - 1 - depth; y++) { out.push(y * w + depth); out.push(y * w + w - 1 - depth); }
    }
    const opaque = [];
    for (const p of out) { const i = p * 4; if (d[i + 3] === 255) opaque.push(p); }
    return opaque;
  }

  /** Flood from the border over pixels whose colour bucket is in `allowed`; returns per-bucket reach counts. */
  function bgReachable(image, allowed) {
    const { width: w, height: h, data: d } = image;
    const seen = new Uint8Array(w * h), counts = new Map(), stack = new Int32Array(w * h); let top = 0;
    const push = (p) => { const i = p * 4; if (d[i + 3] !== 255) return; const k = bgKey(d[i], d[i + 1], d[i + 2]); if (!allowed.has(k)) return; if (seen[p]) return; seen[p] = 1; counts.set(k, (counts.get(k) || 0) + 1); stack[top++] = p; };
    for (let x = 0; x < w; x++) { push(x); if (h > 1) push((h - 1) * w + x); }
    for (let y = 1; y < h - 1; y++) { push(y * w); if (w > 1) push(y * w + w - 1); }
    while (top) { const p = stack[--top], x = p % w, y = (p - x) / w; if (x > 0) push(p - 1); if (x + 1 < w) push(p + 1); if (y > 0) push(p - w); if (y + 1 < h) push(p + w); }
    return { counts, seen };
  }
  const rgbDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  /** RGB -> HSV (h in degrees, s/v in 0..1). */
  function bgHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d > 0) { if (max === r) h = 60 * (((g - b) / d) % 6); else if (max === g) h = 60 * ((b - r) / d + 2); else h = 60 * ((r - g) / d + 4); }
    if (h < 0) h += 360;
    return { h, s: max === 0 ? 0 : d / max, v: max };
  }

  /** Same hue family: tint/shade bands of one matte colour, or both neutral gray. */
  function bgIsSameFamily(a, b) {
    const ha = bgHsv(a[0], a[1], a[2]), hb = bgHsv(b[0], b[1], b[2]);
    if (ha.s < BG_GRAY_SAT && hb.s < BG_GRAY_SAT) return Math.abs(ha.v - hb.v) < 0.45;
    if (ha.s < BG_GRAY_SAT || hb.s < BG_GRAY_SAT) return false;
    let dh = Math.abs(ha.h - hb.h); if (dh > 180) dh = 360 - dh;
    return dh <= BG_HUE_TOLERANCE;
  }

  /**
   * Second detection pass: large ENCLOSED flat regions whose colour belongs to the hue family of
   * a border matte are highlight/shadow bands of the same background (e.g. the lighter panel
   * inside a 'STEP' label box). They never touch the border, so the reachability filter skips
   * them — but at this size they are layout background, not sprite art. Small pockets stay
   * protected, and foreground hues never match the matte's hue family.
   */
  function bgEnclosedShades(image, baseShades) {
    const { width: w, height: h, data: d } = image;
    const keyOf = (p) => bgKey(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]);
    const sums = new Map();
    for (let p = 0; p < w * h; p++) { const i = p * 4; if (d[i + 3] !== 255) continue; const k = keyOf(p); let e = sums.get(k); if (!e) { e = [0, 0, 0, 0]; sums.set(k, e); } e[0] += d[i]; e[1] += d[i + 1]; e[2] += d[i + 2]; e[3]++; }
    const isBase = new Set();
    for (const [k, e] of sums) { const c = [e[0] / e[3], e[1] / e[3], e[2] / e[3]]; if (baseShades.some(s => rgbDist(c, s) <= BG_MERGE_RADIUS)) isBase.add(k); }
    const labels = new Int32Array(w * h).fill(-1), stack = new Int32Array(w * h);
    const found = [];
    for (let seed = 0; seed < w * h; seed++) {
      const si = seed * 4;
      if (d[si + 3] !== 255 || isBase.has(keyOf(seed)) || labels[seed] >= 0) continue;
      let top = 0; stack[top++] = seed; labels[seed] = found.length;
      let size = 0, r = 0, g = 0, b = 0;
      while (top) {
        const q = stack[--top], qi = q * 4; size++; r += d[qi]; g += d[qi + 1]; b += d[qi + 2];
        const x = q % w;
        const tryN = (nq) => { const ni = nq * 4; if (d[ni + 3] !== 255) return; if (isBase.has(keyOf(nq)) || labels[nq] >= 0) return; if (keyOf(nq) !== keyOf(seed)) return; labels[nq] = found.length; stack[top++] = nq; };
        if (x > 0) tryN(q - 1); if (x < w - 1) tryN(q + 1); if (q >= w) tryN(q - w); if (q < w * (h - 1)) tryN(q + w);
      }
      if (size >= BG_ENCLOSED_MIN) found.push({ rgb: [Math.round(r / size), Math.round(g / size), Math.round(b / size)], size });
    }
    return found;
  }

  /**
   * Detect one or more background colours on the image border, plus large enclosed bands of the
   * same hue family. Returns { colors: [[r,g,b],…], coverage, borderPixels } ordered by coverage,
   * or null when the border is mostly transparent or no matte shade can be identified.
   * Options: { enclosed: false } disables the enclosed-band pass.
   */
  function detectBackground(image, options) {
    const { width: w, height: h, data: d } = image;
    if (w * h > AUTODETECT_MAX || w < 3 || h < 3) return null;
    const wantEnclosed = !options || options.enclosed !== false;
    const border = bgBorderPixels(image);
    if (border.length < Math.max(8, 2 * (w + h) * 0.15)) return null; // border mostly transparent
    const hist = new Map();
    for (const p of border) { const i = p * 4; const k = bgKey(d[i], d[i + 1], d[i + 2]); const e = hist.get(k); if (e) { e.n++; e.r += d[i]; e.g += d[i + 1]; e.b += d[i + 2]; } else hist.set(k, { n: 1, r: d[i], g: d[i + 1], b: d[i + 2] }); }
    const clusters = [];
    for (const [k, v] of hist) if (v.n >= border.length * BG_MIN_BORDER_SHARE) clusters.push({ key: k, n: v.n, rgb: [Math.round(v.r / v.n), Math.round(v.g / v.n), Math.round(v.b / v.n)] });
    if (!clusters.length) return null;
    clusters.sort((a, b) => b.n - a.n);
    const merged = [];
    for (const c of clusters) { const near = merged.find(m => rgbDist(m.rgb, c.rgb) <= BG_MERGE_RADIUS); if (near) { const t = near.n + c.n; near.rgb = [Math.round((near.rgb[0] * near.n + c.rgb[0] * c.n) / t), Math.round((near.rgb[1] * near.n + c.rgb[1] * c.n) / t), Math.round((near.rgb[2] * near.n + c.rgb[2] * c.n) / t)]; near.n = t; near.keys.push(c.key); } else merged.push({ n: c.n, rgb: c.rgb, keys: [c.key] }); }
    // Reachability from the frame kills shades that only exist as enclosed interior specks.
    const allow = new Set(); for (const m of merged) for (const k of m.keys) allow.add(k);
    const reach = bgReachable(image, allow);
    const colors = [], coverage = [];
    for (const m of merged) {
      let reached = 0; for (const k of m.keys) reached += reach.counts.get(k) || 0;
      if (reached < m.n * 0.25) continue;
      colors.push(m.rgb); coverage.push(Math.min(1, reached / border.length));
    }
    if (!colors.length) return null;
    // Second pass: large enclosed regions in the matte's hue family are background bands too.
    if (wantEnclosed) {
      const extra = bgEnclosedShades(image, colors)
        .filter(s => colors.some(bs => bgIsSameFamily(s.rgb, bs)))
        .map(s => s.rgb);
      for (const c of extra) if (!colors.some(k => rgbDist(k, c) <= BG_MERGE_RADIUS)) { colors.push(c); coverage.push(0); }
    }
    return { colors, coverage, borderPixels: border.length };
  }

  function keyImage(image, options) {
    const cfg = Object.assign({ mode: 'flood', color: [255, 0, 255], colors: null, tolerance: 0, alphaFloor: 0, includeAlpha: false }, options);
    const keys = (cfg.colors && cfg.colors.length ? cfg.colors : [cfg.color]).map(c => Array.isArray(c) ? c : [c, c, c]);
    if (!keys.length || keys.some(k => k.length !== 3)) fail('背景色必须是 [r,g,b] 数组。');
    const { width: w, height: h } = image, out = cloneImage(image), d = out.data;
    if (cfg.mode === 'none') return { image: out, removed: 0, changed: false };
    const tol = clamp(Number(cfg.tolerance) || 0, 0, 255), floor = clamp(Math.round(Number(cfg.alphaFloor) || 0), 0, 255);
    const distToNearestKey = (r, g, b) => {
      let best = Infinity;
      for (const k of keys) { const dist = pixelDistance(r, g, b, k); if (dist < best) best = dist; }
      return best;
    };
    const isCandidate = (p) => {
      const i = p * 4, a = d[i + 3];
      if (a === 0) return true;
      if (cfg.includeAlpha && a <= floor) return true;
      if (a < 255) return false; // RGB of a translucent pixel isn't representative; leave it for the alpha policy
      return distToNearestKey(d[i], d[i + 1], d[i + 2]) <= tol + 1e-9;
    };
    const marked = new Uint8Array(w * h);
    if (cfg.mode === 'flood') {
      const stack = new Int32Array(w * h); let top = 0;
      const seed = (p) => { if (!marked[p] && isCandidate(p)) { marked[p] = 1; stack[top++] = p; } };
      for (let x = 0; x < w; x++) { seed(x); if (h > 1) seed((h - 1) * w + x); }
      for (let y = 1; y < h - 1; y++) { seed(y * w); if (w > 1) seed(y * w + w - 1); }
      while (top) { const p = stack[--top], x = p % w, y = (p - x) / w; if (x > 0) seed(p - 1); if (x + 1 < w) seed(p + 1); if (y > 0) seed(p - w); if (y + 1 < h) seed(p + w); }
    } else {
      for (let p = 0; p < w * h; p++) if (isCandidate(p)) marked[p] = 1;
    }
    let removed = 0;
    for (let p = 0; p < w * h; p++) if (marked[p]) { const i = p * 4; if (d[i] | d[i + 1] | d[i + 2] | d[i + 3]) removed++; d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0; }
    return { image: out, removed, changed: removed > 0 };
  }
  /** Pad a rectangular tile for its neighbourhood filter. 'isolated' uses a transparent apron. */
  function extendTile(tile, pad, mode) {
    const w = tile.width, h = tile.height, ew = w + pad * 2, eh = h + pad * 2, out = createImage(ew, eh), s = tile.data, d = out.data;
    for (let y = 0; y < eh; y++) for (let x = 0; x < ew; x++) {
      let sx = x - pad, sy = y - pad;
      if (mode === 'isolated') { if (sx < 0 || sx >= w || sy < 0 || sy >= h) continue; }
      else if (mode === 'wrap') { sx = ((sx % w) + w) % w; sy = ((sy % h) + h) % h; }
      else if (mode === 'mirror') { sx = reflect(sx, w); sy = reflect(sy, h); }
      else { sx = clamp(sx, 0, w - 1); sy = clamp(sy, 0, h - 1); }
      const a = (sy * w + sx) * 4, b = (y * ew + x) * 4; d[b] = s[a]; d[b + 1] = s[a + 1]; d[b + 2] = s[a + 2]; d[b + 3] = s[a + 3];
    }
    return out;
  }
  /** Half-sample symmetric: 012 -> 210123210321... interior stays unchanged. */
  function reflect(i, n) { while (i < 0 || i >= n) { if (i < 0) i = -1 - i; else i = 2 * n - 1 - i; } return i; }

  // Reference filters average all four channels independently. That darkens edges when a
  // straight-alpha tile meets transparency (0,0,0,0). Our alpha-aware variant interpolates
  // premultiplied colour and alpha, then un-premultiplies; for fully opaque pixels the results
  // are identical to the reference weights and integer division. Transparent pixels stay zero.
  // All-opaque inputs (including opaque edges into 0-alpha after keying): the canonical reference
  // arithmetic is exact per-channel integer interpolation. For genuinely mixed alpha, interpolate
  // premultiplied colour and alpha, then un-premultiply so transparent RGB never darkens art.
  function weighted2(a, b, wa, wb, wtotal) {
    const aa = a >>> 24, ab = b >>> 24, tot = wa + wb;
    if (aa === 255 && ab === 255) {
      return pack((((a & 255) * wa + (b & 255) * wb) / tot) | 0, ((((a >>> 8) & 255) * wa + ((b >>> 8) & 255) * wb) / tot) | 0, ((((a >>> 16) & 255) * wa + ((b >>> 16) & 255) * wb) / tot) | 0, 255);
    }
    if (aa === 0 && ab === 0) return 0;
    const w = wtotal === undefined ? tot : wtotal;
    const A = Math.round((aa * wa + ab * wb) / w); if (A === 0) return 0;
    return pack(Math.round((((a & 255) * aa * wa + (b & 255) * ab * wb)) / (w * A)), Math.round(((((a >>> 8) & 255) * aa * wa + ((b >>> 8) & 255) * ab * wb)) / (w * A)), Math.round(((((a >>> 16) & 255) * aa * wa + ((b >>> 16) & 255) * ab * wb)) / (w * A)), A);
  }
  function blend(a, b, wa, wb) { return weighted2(a, b, wa, wb, wa + wb); }
  function average(a, b) { return weighted2(a, b, 1, 1, 2); }
  // Super2xSaI's three-of-colour-A plus one-of-colour-C average.
  function quadWeighted3(a, b, c) {
    const aa = a >>> 24, ac = c >>> 24;
    if (aa === 255 && ac === 255) return pack((((a & 255) * 3 + (c & 255)) / 4) | 0, ((((a >>> 8) & 255) * 3 + ((c >>> 8) & 255)) / 4) | 0, ((((a >>> 16) & 255) * 3 + ((c >>> 16) & 255)) / 4) | 0, 255);
    if (aa === 0 && ac === 0) return 0;
    const A = Math.round((aa * 3 + ac) / 4); if (A === 0) return 0;
    return pack(Math.round((((a & 255) * aa * 3) + ((c & 255) * ac)) / (4 * A)), Math.round(((((a >>> 8) & 255) * aa * 3) + (((c >>> 8) & 255) * ac)) / (4 * A)), Math.round(((((a >>> 16) & 255) * aa * 3) + (((c >>> 16) & 255) * ac)) / (4 * A)), A);
  }

  // Super2xSaI's three-of-colour-A plus one-of-colour-C average.
  /** Hyllian XBR2Xv5 kernel, adapted for multi-shade keys. pad must be >= 2. */
  function xbr2xWords(src, sw, sh, pad, smooth) {
    const ow = sw * 2, oh = sh * 2, out = new Uint32Array(ow * oh), stride = sw + pad + pad;
    const at = (x, y) => src[(y + pad) * stride + x + pad];
    const lut = new Map();
    function yuv(c) { const r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255; const yv = (r * 299 + g * 587 + b * 114) / 1000; return [yv > 255 ? 255 : yv, (127500000 + r * 500000 - g * 418688 - b * 81312) / 1000000, (127500000 - r * 168736 - g * 331264 + b * 500000) / 1000000]; }
    function diff(a, b) {
      if (a === b) return 0;
      let p = lut.get(a), q = lut.get(b); if (!p) { p = yuv(a); lut.set(a, p); } if (!q) { q = yuv(b); lut.set(b, q); }
      return 48 * Math.abs(p[0] - q[0]) + 6 * Math.abs(p[1] - q[1]) + 7 * Math.abs(p[2] - q[2]);
    }
    const hard = !smooth;
    const b64 = (dst, px) => hard ? dst : blend(dst, px, 3, 1);
    const b128 = (dst, px) => hard ? dst : average(dst, px);
    const b192 = (dst, px) => hard ? px : blend(dst, px, 1, 3);
    function kernel(e, i, h, f, g, c, d, b, f4, i4, h5, i5, n1, n2, n3) {
      if (e === h || e === f) return [n1, n2, n3];
      // Exact identity includes alpha. A solid colour next to a fully transparent apron is still an edge.
      const ee = diff(e, c) + diff(e, g) + diff(i, h5) + diff(i, f4) + (diff(h, f) << 2);
      const ii = diff(h, d) + diff(h, i5) + diff(f, i4) + diff(f, b) + (diff(e, i) << 2);
      const px = diff(e, f) <= diff(e, h) ? f : h;
      if (ee < ii && ((f !== b && f !== c) || (h !== d && h !== g) || (e === i && ((f !== f4 && f !== i4) || (h !== h5 && h !== i5))) || e === g || e === c)) {
        const ke = diff(f, g), ki = diff(h, c), ex2 = e !== c && b !== c, ex3 = e !== g && d !== g;
        if ((ke << 1) <= ki && ex3 || ke >= ki << 1 && ex2) {
          if ((ke << 1) <= ki && ex3) { n3 = b192(n3, px); n2 = b64(n2, px); }
          if (ke >= ki << 1 && ex2) { n3 = b192(n3, px); n1 = b64(n1, px); }
        } else n3 = b128(n3, px);
      } else if (ee <= ii) n3 = b64(n3, px);
      return [n1, n2, n3];
    }
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const E = at(x, y), I = at(x + 1, y + 1), H = at(x, y + 1), F = at(x + 1, y), G = at(x - 1, y + 1), C = at(x + 1, y - 1), D = at(x - 1, y), B = at(x, y - 1);
      const A1 = at(x - 2, y - 1), B1 = at(x - 2, y), C1 = at(x - 2, y + 1), A0 = at(x - 1, y - 2), A = at(x - 1, y - 1), C4 = at(x - 1, y + 2);
      const D0 = at(x, y - 2), F4 = at(x, y + 2), G0 = at(x + 1, y - 2), I4 = at(x + 1, y + 2), G5 = at(x + 2, y - 1), H5 = at(x + 2, y), I5 = at(x + 2, y + 1);
      // Hyllian's four rotations, in the same order as upstream jsPixelFilter / Hawkynt Xbr2X.
      let e0 = E, e1 = E, e2 = E, e3 = E;
      { const r = kernel(E, I, H, F, G, C, D, B, F4, I4, H5, I5, e1, e2, e3); e1 = r[0]; e2 = r[1]; e3 = r[2]; }
      { const r = kernel(E, C, F, B, I, A, H, D, B1, C1, F4, C4, e0, e3, e1); e0 = r[0]; e3 = r[1]; e1 = r[2]; }
      { const r = kernel(E, A, B, D, C, G, F, H, D0, A0, B1, A1, e2, e1, e0); e2 = r[0]; e1 = r[1]; e0 = r[2]; }
      { const r = kernel(E, G, D, H, A, I, B, F, H5, G5, D0, G0, e3, e0, e2); e3 = r[0]; e0 = r[1]; e2 = r[2]; }
      const j = y * 2 * ow + x * 2; out[j] = e0; out[j + 1] = e1; out[j + ow] = e2; out[j + ow + 1] = e3;
    }
    return out;
  }

  // ---- Family of simple neighbour-vote filters: EPX/EPXB/EPXC/Eagle/EagleB/Scale2x/Scale3x. ----
  // All use exact RGBA identity matching, straight-alpha averages, pad >= 1 (these kernels only
  // sample the 3×3 window, except EPX3/Scale3x which need corners too — pad 2 covers all).

  /** Eric's Pixel Expansion, 2x. */
  function epx2Words(src, sw, sh, pad) {
    const ow = sw * 2, oh = sh * 2, out = new Uint32Array(ow * oh), stride = sw + pad + pad;
    const at = (x, y) => src[(y + pad) * stride + x + pad];
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const B = at(x, y - 1), D = at(x - 1, y), E = at(x, y), F = at(x + 1, y), H = at(x, y + 1);
      let e00 = E, e01 = E, e10 = E, e11 = E;
      if (B !== H && D !== F) {
        if (D === B) e00 = D;
        if (B === F) e01 = B;
        if (D === H) e10 = D;
        if (H === F) e11 = H;
      }
      const j = y * 2 * ow + x * 2; out[j] = e00; out[j + 1] = e01; out[j + ow] = e10; out[j + ow + 1] = e11;
    }
    return out;
  }

  /** Scale2x (Andrea Mazzoleni, MAME). Different vote geometry than EPX. */
  function scale2xWords(src, sw, sh, pad) {
    const ow = sw * 2, oh = sh * 2, out = new Uint32Array(ow * oh), stride = sw + pad + pad;
    const at = (x, y) => src[(y + pad) * stride + x + pad];
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const B = at(x, y - 1), D = at(x - 1, y), E = at(x, y), F = at(x + 1, y), H = at(x, y + 1);
      let e00 = E, e01 = E, e10 = E, e11 = E;
      if (D === B && B !== F && D !== H) e00 = B;
      if (B === F && B !== D && F !== H) e01 = F;
      if (D === H && D !== B && H !== F) e10 = D;
      if (H === F && H !== B && F !== D) e11 = H;
      const j = y * 2 * ow + x * 2; out[j] = e00; out[j + 1] = e01; out[j + ow] = e10; out[j + ow + 1] = e11;
    }
    return out;
  }

  /** Eagle 2x: corners vote when both adjacent edges agree. */
  function eagle2Words(src, sw, sh, pad) {
    const ow = sw * 2, oh = sh * 2, out = new Uint32Array(ow * oh), stride = sw + pad + pad;
    const at = (x, y) => src[(y + pad) * stride + x + pad];
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const A = at(x - 1, y - 1), B = at(x, y - 1), C = at(x + 1, y - 1), D = at(x - 1, y), E = at(x, y), F = at(x + 1, y), G = at(x - 1, y + 1), H = at(x, y + 1), I = at(x + 1, y + 1);
      let e00 = E, e01 = E, e10 = E, e11 = E;
      if (A === B && A === D) e00 = A;
      if (C === B && C === F) e01 = C;
      if (G === D && G === H) e10 = G;
      if (I === F && I === H) e11 = I;
      const j = y * 2 * ow + x * 2; out[j] = e00; out[j + 1] = e01; out[j + ow] = e10; out[j + ow + 1] = e11;
    }
    return out;
  }

  /** SNES9x EPXB: more aggressive corner voting than EPX. */
  function epxbWords(src, sw, sh, pad) {
    const ow = sw * 2, oh = sh * 2, out = new Uint32Array(ow * oh), stride = sw + pad + pad;
    const at = (x, y) => src[(y + pad) * stride + x + pad];
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const a = at(x - 1, y - 1), b = at(x, y - 1), c = at(x + 1, y - 1), d = at(x - 1, y), e = at(x, y), f = at(x + 1, y), g = at(x - 1, y + 1), h = at(x, y + 1), i2 = at(x + 1, y + 1);
      let e00 = e, e01 = e, e10 = e, e11 = e;
      if (d !== f && b !== h) {
        if (e === d || e === h || e === f || e === b || ((a !== i2 || e === g || e === c) && (g !== c || e === a || e === i2))) {
          if (b === d && (e !== a || e !== i2 || b !== c || d !== g)) e00 = b;
          if (f === b && (e !== c || e !== g || f !== i2 || b !== a)) e01 = f;
          if (d === h && (e !== g || e !== c || d !== a || h !== i2)) e10 = d;
          if (h === f && (e !== i2 || e !== a || h !== g || f !== c)) e11 = h;
        }
      }
      const j = y * 2 * ow + x * 2; out[j] = e00; out[j + 1] = e01; out[j + ow] = e10; out[j + ow + 1] = e11;
    }
    return out;
  }

  /** SNES9x EPXC: EPXB votes plus a diagonal-fill refinement pass. */
  function epxcWords(src, sw, sh, pad) {
    const ow = sw * 2, oh = sh * 2, out = new Uint32Array(ow * oh), stride = sw + pad + pad;
    const at = (x, y) => src[(y + pad) * stride + x + pad];
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const a = at(x - 1, y - 1), b = at(x, y - 1), c = at(x + 1, y - 1), d = at(x - 1, y), e = at(x, y), f = at(x + 1, y), g = at(x - 1, y + 1), h = at(x, y + 1), i2 = at(x + 1, y + 1);
      let e00 = e, e01 = e, e10 = e, e11 = e;
      if (d !== f && b !== h) {
        const eqBD = b === d && (e !== a || e !== i2 || b !== c || d !== g);
        const eqDH = d === h && (e !== g || e !== c || d !== a || h !== i2);
        const eqHF = h === f && (e !== i2 || e !== a || h !== g || f !== c);
        const eqFB = f === b && (e !== c || e !== g || f !== i2 || b !== a);
        if (eqBD) e00 = b; if (eqFB) e01 = f; if (eqDH) e10 = d; if (eqHF) e11 = h;
        const anyEq = e === a || e === b || e === c || e === d || e === f || e === g || e === h || e === i2;
        if (anyEq) {
          if (eqBD && e !== g && eqDH && e !== a) e00 = d; else if (eqBD && e !== g) e00 = d; else if (eqDH && e !== a) e00 = d;
          if (eqDH && e !== c && eqHF && e !== i2) e10 = h; else if (eqDH && e !== c) e10 = h; else if (eqHF && e !== i2) e10 = h;
          if (eqHF && e !== a && eqFB && e !== b) e11 = f; else if (eqHF && e !== a) e11 = f; else if (eqFB && e !== b) e11 = f;
          if (eqFB && e !== c && eqBD && e !== i2) e01 = b; else if (eqFB && e !== c) e01 = b; else if (eqBD && e !== i2) e01 = b;
        }
      }
      const j = y * 2 * ow + x * 2; out[j] = e00; out[j + 1] = e01; out[j + ow] = e10; out[j + ow + 1] = e11;
    }
    return out;
  }

  /** Eagle 3x (Hawkynt variant): corner votes, edges only when both neighbours agree. */
  function eagle3Words(src, sw, sh, pad) {
    const ow = sw * 3, oh = sh * 3, out = new Uint32Array(ow * oh), stride = sw + pad + pad;
    const at = (x, y) => src[(y + pad) * stride + x + pad];
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const A = at(x - 1, y - 1), B = at(x, y - 1), C = at(x + 1, y - 1), D = at(x - 1, y), E = at(x, y), F = at(x + 1, y), G = at(x - 1, y + 1), H = at(x, y + 1), I = at(x + 1, y + 1);
      let e00 = E, e01 = E, e02 = E, e10 = E, e11 = E, e12 = E, e20 = E, e21 = E, e22 = E;
      if (A === B && A === D) e00 = A;
      if (C === B && C === F) e02 = C;
      if (G === D && G === H) e20 = G;
      if (I === F && I === H) e22 = I;
      if (A === B && A === D && C === B && C === F) e01 = B;
      if (C === B && C === F && I === F && I === H) e12 = F;
      if (G === D && G === H && I === F && I === H) e21 = H;
      if (A === B && A === D && G === D && G === H) e10 = D;
      const j = y * 3 * ow + x * 3;
      out[j] = e00; out[j + 1] = e01; out[j + 2] = e02;
      out[j + ow] = e10; out[j + ow + 1] = e11; out[j + ow + 2] = e12;
      out[j + ow * 2] = e20; out[j + ow * 2 + 1] = e21; out[j + ow * 2 + 2] = e22;
    }
    return out;
  }

  /** Scale3x (Andrea Mazzoleni): extends Scale2x with corner-conditioned edges. */
  function scale3xWords(src, sw, sh, pad) {
    const ow = sw * 3, oh = sh * 3, out = new Uint32Array(ow * oh), stride = sw + pad + pad;
    const at = (x, y) => src[(y + pad) * stride + x + pad];
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const A = at(x - 1, y - 1), B = at(x, y - 1), C = at(x + 1, y - 1), D = at(x - 1, y), E = at(x, y), F = at(x + 1, y), G = at(x - 1, y + 1), H = at(x, y + 1), I = at(x + 1, y + 1);
      let e00 = E, e01 = E, e02 = E, e10 = E, e11 = E, e12 = E, e20 = E, e21 = E, e22 = E;
      if (B !== H && D !== F) {
        e00 = D === B ? D : E;
        e01 = (D === B && E !== C) || (B === F && E !== A) ? B : E;
        e02 = B === F ? F : E;
        e10 = (D === B && E !== G) || (D === H && E !== A) ? D : E;
        e12 = (B === F && E !== I) || (H === F && E !== C) ? F : E;
        e20 = D === H ? D : E;
        e21 = (D === H && E !== I) || (H === F && E !== G) ? H : E;
        e22 = H === F ? F : E;
      }
      const j = y * 3 * ow + x * 3;
      out[j] = e00; out[j + 1] = e01; out[j + 2] = e02;
      out[j + ow] = e10; out[j + ow + 1] = e11; out[j + ow + 2] = e12;
      out[j + ow * 2] = e20; out[j + ow * 2 + 1] = e21; out[j + ow * 2 + 2] = e22;
    }
    return out;
  }

  /** Super2xSaI (Kreed), RGBA-exact matching, straight-alpha integer averages. pad must be >= 2. */
  function superSaiWords(src, sw, sh, pad) {
    const ow = sw * 2, oh = sh * 2, out = new Uint32Array(ow * oh), stride = sw + pad + pad;
    const at = (x, y) => src[(y + pad) * stride + x + pad];
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      // c0 c1 c2 d3 / c3 c4 c5 d4 / c6 c7 c8 d5 / d0 d1 d2 d6
      const c0 = at(x - 1, y - 1), c1 = at(x, y - 1), c2 = at(x + 1, y - 1), d3 = at(x + 2, y - 1);
      const c3 = at(x - 1, y), c4 = at(x, y), c5 = at(x + 1, y), d4 = at(x + 2, y);
      const c6 = at(x - 1, y + 1), c7 = at(x, y + 1), c8 = at(x + 1, y + 1), d5 = at(x + 2, y + 1);
      const d0 = at(x - 1, y + 2), d1 = at(x, y + 2), d2 = at(x + 1, y + 2), d6 = at(x + 2, y + 2);
      let e00, e01, e10, e11;
      if (c7 === c5 && c4 !== c8) { e11 = c7; e01 = c7; }
      else if (c4 === c8 && c7 !== c5) { e11 = c4; e01 = c4; }
      else if (c4 === c8 && c7 === c5) {
        let r = 0;
        r += saiResult(c5, c4, c6, d1); r += saiResult(c5, c4, c3, c1); r += saiResult(c5, c4, d2, d5); r += saiResult(c5, c4, c2, d4);
        if (r > 0) { e11 = c5; e01 = c5; } else if (r < 0) { e11 = c4; e01 = c4; } else { e11 = average(c4, c5); e01 = e11; }
      } else {
        if (c5 === c8 && c8 === d1 && c7 !== d2 && c8 !== d0) e11 = quadWeighted3(c8, c8, c7);
        else if (c4 === c7 && c7 === d2 && d1 !== c8 && c7 !== d6) e11 = quadWeighted3(c7, c7, c8);
        else e11 = average(c7, c8);
        if (c5 === c8 && c5 === c1 && c4 !== c2 && c5 !== c0) e01 = quadWeighted3(c5, c5, c4);
        else if (c4 === c7 && c4 === c2 && c1 !== c5 && c4 !== d3) e01 = quadWeighted3(c4, c4, c5);
        else e01 = average(c4, c5);
      }
      if (c4 === c8 && c7 !== c5 && c3 === c4 && c4 !== d2) e10 = average(c7, c4);
      else if (c4 === c6 && c5 === c4 && c3 !== c7 && c4 !== d0) e10 = average(c7, c4);
      else e10 = c7;
      if (c7 === c5 && c4 !== c8 && c6 === c7 && c7 !== c2) e00 = average(c7, c4);
      else if (c3 === c7 && c8 === c7 && c6 !== c4 && c7 !== c0) e00 = average(c7, c4);
      else e00 = c4;
      const j = y * 2 * ow + x * 2; out[j] = e00; out[j + 1] = e01; out[j + ow] = e10; out[j + ow + 1] = e11;
    }
    return out;
  }
  function saiResult(c00, c01, c10, c11) {
    let x = 0, y = 0, r = 0;
    if (c00 === c10) x++; else if (c01 === c10) y++;
    if (c00 === c11) x++; else if (c01 === c11) y++;
    if (x <= 1) r++; if (y <= 1) r--;
    return r;
  }

  const factorOf = (kernel) => kernel === 'nearest' ? 1 : kernel === 'eagle3' || kernel === 'scale3x' ? 3 : 2;

  /** Integer grid geometry. No image resampling happens here. */
  function planGrid(width, height, options) {
    const o = options || {};
    const int = (v) => typeof v === 'number' && Number.isInteger(v);
    if (!int(o.tileW) || !int(o.tileH) || o.tileW < 1 || o.tileH < 1) fail('图块宽高必须是正整数。');
    if (o.tileW > width || o.tileH > height) fail(`图块 ${o.tileW} × ${o.tileH} px 大于原图 ${width} × ${height} px。`);
    const marginX = o.marginX || 0, marginY = o.marginY || 0, gapX = o.gapX || 0, gapY = o.gapY || 0;
    for (const v of [marginX, marginY, gapX, gapY]) if (!int(v) || v < 0) fail('边距和间距必须是非负整数。');
    for (const v of [o.cols, o.rows]) if (v !== null && v !== undefined && (!int(v) || v < 1)) fail('行列数必须是正整数或留空自动。');
    const availW = width - marginX * 2, availH = height - marginY * 2;
    if (availW < o.tileW || availH < o.tileH) fail('边距占据了全部可用空间，图块放不下。');
    const fitCols = Math.floor((availW + gapX) / (o.tileW + gapX)), fitRows = Math.floor((availH + gapY) / (o.tileH + gapY));
    const cols = o.cols || fitCols, rows = o.rows || fitRows;
    if (cols > fitCols || rows > fitRows) fail(`网格超出图片范围：当前图块与间距最多容纳 ${fitCols} 列 × ${fitRows} 行，不能设为 ${cols} × ${rows}。`);
    const usedW = cols * o.tileW + (cols - 1) * gapX, usedH = rows * o.tileH + (rows - 1) * gapY;
    if (cols * rows > 65536) fail('网格过于密集（超过 65,536 格），请增大图块尺寸或减少行列。');
    return { cols, rows, tileW: o.tileW, tileH: o.tileH, marginX, marginY, gapX, gapY, startX: marginX, startY: marginY, usedW, usedH, remainderRight: availW - usedW, remainderBottom: availH - usedH, fitCols, fitRows };
  }
  function tileRects(plan) { const rects = []; for (let row = 0; row < plan.rows; row++) for (let col = 0; col < plan.cols; col++) rects.push({ index: rects.length, col, row, x: plan.startX + col * (plan.tileW + plan.gapX), y: plan.startY + row * (plan.tileH + plan.gapY), width: plan.tileW, height: plan.tileH }); return rects; }

  /** Filter one already-keyed straight-RGBA tile. */
  function runKernel(stage, w, h, cfg) {
    const factor = factorOf(cfg.kernel);
    if (cfg.kernel === 'nearest') return { width: w, height: h, data: new Uint8ClampedArray(stage.data) };
    const ext = extendTile(stage, 2, cfg.bounds || 'clamp');
    const words = new Uint32Array(ext.width * ext.height); for (let i = 0; i < words.length; i++) words[i] = rgba(ext.data, i * 4);
    let words2;
    switch (cfg.kernel) {
      case 'xbr': words2 = xbr2xWords(words, w, h, 2, cfg.smooth !== false); break;
      case 'supersai': words2 = superSaiWords(words, w, h, 2); break;
      case 'epx': words2 = epx2Words(words, w, h, 2); break;
      case 'epxb': words2 = epxbWords(words, w, h, 2); break;
      case 'epxc': words2 = epxcWords(words, w, h, 2); break;
      case 'eagle': words2 = eagle2Words(words, w, h, 2); break;
      case 'eagle3': words2 = eagle3Words(words, w, h, 2); break;
      case 'scale2x': words2 = scale2xWords(words, w, h, 2); break;
      case 'scale3x': words2 = scale3xWords(words, w, h, 2); break;
      default: fail('未知滤镜：' + cfg.kernel);
    }
    return toRgba(words2, w * factor, h * factor);
  }

  /** Alpha policy after filtering. Threshold is 1..254 inclusive: low side disappears, high side becomes 255. */
  function resolveAlpha(scaled, cfg) {
    const d = scaled.data, cut = cfg.cut || {};
    const enabled = !!cut.enabled, t = clamp(Math.round(cut.threshold == null ? 128 : cut.threshold), 1, 254);
    let semiBefore = 0, semiCleared = 0, semiHardened = 0, opaque = 0;
    for (let i = 0; i < d.length; i += 4) {
      let a = d[i + 3];
      if (a === 0) { d[i] = d[i + 1] = d[i + 2] = 0; continue; }
      if (a < 255) { semiBefore++; if (enabled) { if (a <= t) { d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0; semiCleared++; continue; } a = 255; d[i + 3] = 255; semiHardened++; } }
      opaque++;
    }
    return { semiBefore, semiCleared, semiHardened, opaque, semiAfter: enabled ? 0 : semiBefore, enabled, threshold: t };
  }

  /**
  * Main entry point. Every tile is keyed on its CLEAN input rectangle (no apron), then filtered
  * with its own apron, then alpha-resolved and blitted at factor * its original coordinates.
   * For one large image pass grid=null: the entire image is one filtered frame, not strips.
   */
  function processImage(image, options, hooks) {
    const cfg = Object.assign({ kernel: 'supersai', smooth: true, bounds: 'clamp', grid: null, key: { mode: 'none' }, cut: { enabled: false, threshold: 128 } }, options || {});
    if (!KERNELS.includes(cfg.kernel)) fail('未知滤镜：' + cfg.kernel);
    if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width < 1 || image.height < 1 || image.data.length !== image.width * image.height * 4) fail('无效的图像数据。');
    if (!cfg.grid && image.width > MAX_SIDE / 2 || !cfg.grid && image.height > MAX_SIDE / 2 || !cfg.grid && image.width * image.height > MAX_AREA / 4) fail('原图过大，无法安全地放大 2×。');
    const factor = factorOf(cfg.kernel), grid = cfg.grid;
    const plan = grid ? (grid.cols && grid.rows ? grid : planGrid(image.width, image.height, grid)) : null;
    const ow = image.width * factor, oh = image.height * factor;
    if (ow > MAX_SIDE || oh > MAX_SIDE || ow * oh > MAX_AREA) fail(`输出 ${ow} × ${oh} px 超出安全上限（单边 32768 px，总像素 67,108,864）。`);
    const output = createImage(ow, oh), outWords = new Uint32Array(output.data.buffer);
    const stats = { inputWidth: image.width, inputHeight: image.height, outputWidth: ow, outputHeight: oh, factor, kernel: cfg.kernel, tiles: plan ? plan.cols * plan.rows : 1, activeTiles: 0, emptyTiles: 0, keyedInput: 0, opaqueOutput: 0, transparentOutput: 0, semiBeforeCut: 0, semiCleared: 0, semiHardened: 0, semiAfter: 0, opaqueInput: 0 };
    for (let i = 0, n = image.width * image.height; i < n; i++) if (image.data[i * 4 + 3] === 255) stats.opaqueInput++;
    const rects = plan ? tileRects(plan) : [{ index: 0, col: 0, row: 0, x: 0, y: 0, width: image.width, height: image.height }];
    for (const rect of rects) {
      const raw = crop(image, rect.x, rect.y, rect.width, rect.height);
      const keyed = keyImage(raw, cfg.key); stats.keyedInput += keyed.removed;
      const scaled = runKernel(keyed.image, rect.width, rect.height, cfg), alpha = resolveAlpha(scaled, cfg);
      stats.semiBeforeCut += alpha.semiBefore; stats.semiCleared += alpha.semiCleared; stats.semiHardened += alpha.semiHardened; stats.semiAfter += alpha.semiAfter; stats.opaqueOutput += alpha.opaque;
      if (alpha.opaque > 0) stats.activeTiles++; else stats.emptyTiles++;
      const tw = rect.width * factor, th = rect.height * factor, d = scaled.data, ox = rect.x * factor, oy = rect.y * factor;
      for (let yy = 0; yy < th; yy++) { let dst = (oy + yy) * ow + ox; for (let xx = 0, si = yy * tw * 4; xx < tw; xx++, si += 4, dst++) { const a = d[si + 3]; if (a !== 0) outWords[dst] = pack(d[si], d[si + 1], d[si + 2], a); } }
      if (hooks && hooks.onTile) hooks.onTile(rect.index, rects.length, stats);
    }
    stats.transparentOutput = ow * oh - stats.opaqueOutput - stats.semiAfter;
    return { image: output, stats, plan };
  }

  return { MAX_SIDE, MAX_AREA, KERNELS, pack, rgba, toRgba, cloneImage, createImage, crop, hex, parseHex, pixelDistance, detectBackground, keyImage, extendTile, xbr2xWords, superSaiWords, epx2Words, epxbWords, epxcWords, eagle2Words, eagle3Words, scale2xWords, scale3xWords, factorOf, planGrid, tileRects, runKernel, resolveAlpha, processImage };
});
