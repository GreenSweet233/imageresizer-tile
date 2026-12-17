// New filter conformance: uniform invariance, uniformity on flat fields, reference comparisons.
const test = require('node:test'); const assert = require('node:assert/strict');
const K = require('../src/pixel-kernel.js');
const mk = (w, h, c) => { const im = K.createImage(w, h); for (let i = 0; i < w * h; i++) im.data.set(c, i * 4); return im; };
const pixel = (r, g, b, a = 255) => [r, g, b, a];
const get = (im, x, y) => Array.from(im.data.slice((y * im.width + x) * 4, (y * im.width + x) * 4 + 4));
const FILTERS = ['epx', 'epxb', 'epxc', 'eagle', 'scale2x'];

test('all new 2x filters keep a uniform frame perfectly uniform', () => {
  for (const kernel of FILTERS) for (const c of [pixel(12, 34, 56), pixel(250, 4, 250)]) {
    const im = mk(9, 7, c); const r = K.processImage(im, { kernel, bounds: 'clamp' });
    assert.equal(r.image.width, 18); assert.equal(r.image.height, 14);
    for (let i = 0; i < r.image.data.length; i += 4) assert.deepEqual(Array.from(r.image.data.slice(i, i + 4)), c, kernel);
  }
});

test('3x filters triple the size and keep uniform frames uniform', () => {
  for (const kernel of ['eagle3', 'scale3x']) {
    const im = mk(8, 8, pixel(40, 120, 200)); const r = K.processImage(im, { kernel, bounds: 'clamp' });
    assert.equal(r.image.width, 24); assert.equal(r.image.height, 24); assert.equal(r.stats.factor, 3);
    for (let i = 0; i < r.image.data.length; i += 4) assert.deepEqual(Array.from(r.image.data.slice(i, i + 4)), [40, 120, 200, 255]);
  }
});

test('Scale2x matches its published rules on a synthetic diagonal (reference conformance)', () => {
  // A single diagonal stripe: B==D and B==F conditions exercise each output quadrant.
  const W = 8, H = 8; const im = K.createImage(W, H);
  const A = pixel(255, 0, 0), Bc = pixel(0, 0, 255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) im.data.set(x === y ? A : Bc, (y * W + x) * 4);
  // Independent reference implementation of the Scale2x spec, computed inline.
  const at = (x, y) => { const sx = Math.max(0, Math.min(W - 1, x)), sy = Math.max(0, Math.min(H - 1, y)); return im.data.slice((sy * W + sx) * 4, (sy * W + sx) * 4 + 4); };
  const eq = (p, q) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2] && p[3] === q[3];
  const out = K.processImage(im, { kernel: 'scale2x', bounds: 'clamp' }).image;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const B2 = at(x, y - 1), D = at(x - 1, y), E = at(x, y), F = at(x + 1, y), H2 = at(x, y + 1);
    const e00 = eq(D, B2) && !eq(B2, F) && !eq(D, H2) ? B2 : E;
    const e01 = eq(B2, F) && !eq(B2, D) && !eq(F, H2) ? F : E;
    const e10 = eq(D, H2) && !eq(D, B2) && !eq(H2, F) ? D : E;
    const e11 = eq(H2, F) && !eq(H2, B2) && !eq(F, D) ? F : E;
    assert.deepEqual(get(out, x * 2, y * 2), Array.from(e00)); assert.deepEqual(get(out, x * 2 + 1, y * 2), Array.from(e01));
    assert.deepEqual(get(out, x * 2, y * 2 + 1), Array.from(e10)); assert.deepEqual(get(out, x * 2 + 1, y * 2 + 1), Array.from(e11));
  }
});

test('EPX matches its published rule on the same diagonal', () => {
  const W = 8, H = 8; const im = K.createImage(W, H);
  const A = pixel(255, 0, 0), Bc = pixel(0, 0, 255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) im.data.set(x === y ? A : Bc, (y * W + x) * 4);
  const at = (x, y) => { const sx = Math.max(0, Math.min(W - 1, x)), sy = Math.max(0, Math.min(H - 1, y)); return im.data.slice((sy * W + sx) * 4, (sy * W + sx) * 4 + 4); };
  const eq = (p, q) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2] && p[3] === q[3];
  const out = K.processImage(im, { kernel: 'epx', bounds: 'clamp' }).image;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const B2 = at(x, y - 1), D = at(x - 1, y), E = at(x, y), F = at(x + 1, y), H2 = at(x, y + 1);
    let q = [E, E, E, E];
    if (!eq(B2, H2) && !eq(D, F)) { if (eq(D, B2)) q[0] = D; if (eq(B2, F)) q[1] = B2; if (eq(D, H2)) q[2] = D; if (eq(H2, F)) q[3] = H2; }
    assert.deepEqual(get(out, x * 2, y * 2), Array.from(q[0])); assert.deepEqual(get(out, x * 2 + 1, y * 2), Array.from(q[1]));
    assert.deepEqual(get(out, x * 2, y * 2 + 1), Array.from(q[2])); assert.deepEqual(get(out, x * 2 + 1, y * 2 + 1), Array.from(q[3]));
  }
});

test('grid mode works with every new filter and tiles stay independent', () => {
  const M = pixel(255, 0, 255);
  const cells = [pixel(200, 30, 90), pixel(30, 170, 220), pixel(240, 200, 60), pixel(90, 60, 200)];
  const im = mk(16, 16, (x, y) => x < 8 && y < 8 ? cells[0] : x >= 8 && y < 8 ? cells[1] : x < 8 && y >= 8 ? cells[2] : cells[3]);
  // outline each tile with magenta so grid keying sees per-tile borders
  for (let t = 0; t < 4; t++) { const ox = (t % 2) * 8, oy = Math.floor(t / 2) * 8; for (let k = 0; k < 8; k++) { im.data.set(M, ((oy) * 16 + ox + k) * 4); im.data.set(M, ((oy + 7) * 16 + ox + k) * 4); im.data.set(M, ((oy + k) * 16 + ox) * 4); im.data.set(M, ((oy + k) * 16 + ox + 7) * 4); } }
  for (const kernel of FILTERS.concat(['eagle3', 'scale3x'])) {
    const r = K.processImage(im, { kernel, bounds: 'isolated', grid: K.planGrid(16, 16, { tileW: 8, tileH: 8 }), key: { mode: 'flood', colors: [[255, 0, 255]] }, cut: { enabled: true, threshold: 128 } });
    const factor = K.factorOf(kernel); assert.equal(r.image.width, 16 * factor); assert.equal(r.image.height, 16 * factor); assert.equal(r.stats.tiles, 4);
    let semi = 0; for (let i = 3; i < r.image.data.length; i += 4) if (r.image.data[i] > 0 && r.image.data[i] < 255) semi++;
    assert.equal(semi, 0, kernel);
  }
});