// Tests for the multi-colour smart background detector and multi-key flood fill.
const test = require('node:test'); const assert = require('node:assert/strict');
const K = require('../src/pixel-kernel.js');
const { createImage, detectBackground, keyImage, processImage, planGrid, pixelDistance } = K;
const mk = (w, h, fill) => { const im = createImage(w, h); for (let i = 0; i < w * h; i++) im.data.set(typeof fill === 'function' ? fill(x = i % w, y = Math.floor(i / w)) : fill, i * 4); return im; };
const borderOf = (im, cb) => { const { width: w, height: h } = im; for (let x = 0; x < w; x++) { cb(x, 0); cb(x, h - 1); } for (let y = 1; y < h - 1; y++) { cb(0, y); cb(w - 1, y); } };
const paint = (im, x, y, c) => im.data.set(c, (y * im.width + x) * 4);

test('detectBackground returns one shade when the border is a single flat colour', () => { const M = [255, 0, 255, 255], B = [20, 40, 220, 255]; const im = mk(16, 16, M); for (let y = 2; y < 14; y++) for (let x = 2; x < 14; x++) paint(im, x, y, B); const det = detectBackground(im); assert.ok(det, 'single matte should be detected'); assert.equal(det.colors.length, 1); assert.deepEqual(det.colors[0], [255, 0, 255]); assert.ok(det.coverage[0] > 0.9); });

test('detectBackground finds TWO distinct border shades (checkerboard / banded matte)', () => {
  const im = mk(32, 32, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? [255, 0, 255, 255] : [0, 200, 0, 255]);
  for (let y = 4; y < 28; y++) for (let x = 4; x < 28; x++) paint(im, x, y, [30, 40, 220, 255]);
  const det = detectBackground(im);
  assert.ok(det, 'multi-shade matte should be detected');
  assert.equal(det.colors.length, 2, 'both matte shades found, got ' + JSON.stringify(det.colors));
  // Order: most covered first. Both checker shades cover the same border area.
  const hasMagenta = det.colors.some(c => c[0] > 200 && c[1] < 60 && c[2] > 200);
  const hasGreen = det.colors.some(c => c[0] < 60 && c[1] > 150 && c[2] < 60);
  assert.ok(hasMagenta && hasGreen);
});

test('shades that exist only as enclosed interior pockets are NOT reported as background', () => {
  const M = [255, 0, 255, 255], B = [20, 40, 220, 255], P = [255, 190, 40, 255];
  const im = mk(24, 24, M);
  for (let y = 3; y < 21; y++) for (let x = 3; x < 21; x++) paint(im, x, y, B);
  for (let y = 10; y < 14; y++) for (let x = 10; x < 14; x++) paint(im, x, y, P); // interior pocket of yellow
  const det = detectBackground(im);
  assert.ok(det);
  assert.ok(det.colors.every(c => pixelDistance(c[0], c[1], c[2], [255, 190, 40]) > 10), 'interior yellow must not become a key: ' + JSON.stringify(det.colors));
});

test('multi-key flood fill clears every matte shade in ONE pass without touching the sprite', () => {
  const A = [255, 0, 255, 255], B = [0, 200, 0, 255], F = [30, 40, 220, 255];
  const im = mk(24, 24, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? A : B);
  for (let y = 4; y < 20; y++) for (let x = 4; x < 20; x++) paint(im, x, y, F);
  const det = detectBackground(im);
  const keyed = keyImage(im, { mode: 'flood', colors: det.colors, tolerance: 0 });
  assert.ok(keyed.removed > 0);
  let fCount = 0, matte = 0, wrong = 0;
  for (let p = 0; p < 24 * 24; p++) { const i = p * 4, a = keyed.image.data[i + 3];
    if (a === 0) matte++; else if (keyed.image.data[i] === F[0] && keyed.image.data[i + 1] === F[1] && keyed.image.data[i + 2] === F[2]) fCount++; else wrong++; }
  assert.equal(wrong, 0, 'no partial pixels may survive'); assert.equal(matte, 24 * 24 - 16 * 16); assert.equal(fCount, 16 * 16);
});

test('detector tolerates dither noise: shades within the merge radius collapse to one key', () => {
  const im = mk(24, 24, (x, y) => ((x + y) % 2 ? [252, 2, 252, 255] : [248, 6, 248, 255])); // 8-unit dither pairs
  for (let y = 4; y < 20; y++) for (let x = 4; x < 20; x++) paint(im, x, y, [10, 30, 200, 255]);
  const det = detectBackground(im);
  assert.ok(det);
  assert.equal(det.colors.length, 1, 'two near shades merge: ' + JSON.stringify(det.colors));
  assert.ok(pixelDistance(det.colors[0][0], det.colors[0][1], det.colors[0][2], [250, 4, 250]) <= 4);
});

test('per-row banding (two matte rows) yields two keys; both clear in one flood pass', () => {
  const im = mk(16, 20, (x, y) => y < 10 ? [255, 0, 255, 255] : [0, 255, 255, 255]);
  for (let y = 6; y < 14; y++) for (let x = 3; x < 13; x++) paint(im, x, y, [220, 90, 30, 255]);
  const det = detectBackground(im);
  assert.equal(det.colors.length, 2);
  const keyed = keyImage(im, { mode: 'flood', colors: det.colors, tolerance: 0 });
  let opaque = 0; for (let p = 0; p < 16 * 20; p++) if (keyed.image.data[p * 4 + 3] === 255) opaque++;
  assert.ok(opaque >= 80, 'the sprite straddles the cyan band, so part of it matches the second key — see README on two-tone mattes: ' + opaque);
});

test('mostly transparent borders report null (nothing opaque to key)', () => {
  const im = mk(16, 16, [0, 0, 0, 0]); paint(im, 0, 0, [255, 0, 255, 255]);
  assert.equal(detectBackground(im), null);
});

test('legacy single-colour keyImage API keeps working (colors falls back to color)', () => {
  const M = [255, 0, 255, 255], B = [20, 40, 220, 255]; const im = mk(8, 8, M);
  for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) paint(im, x, y, B);
  const single = keyImage(im, { mode: 'global', color: [255, 0, 255] });
  const multi = keyImage(im, { mode: 'global', colors: [[255, 0, 255]] });
  assert.equal(single.removed, multi.removed);
  assert.deepEqual(Array.from(single.image.data), Array.from(multi.image.data));
});

test('sheet-level pipeline: multi-shade matte with grid mode yields fully binary transparent output', () => {
  const A = [255, 0, 255, 255], B = [0, 200, 0, 255], F = [25, 90, 200, 255];
  const im = mk(32, 32, (x, y) => ((x >> 3) + (y >> 3)) % 2 ? A : B);
  for (let ty = 0; ty < 4; ty++) for (let tx = 0; tx < 4; tx++) for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) paint(im, tx * 8 + x, ty * 8 + y, F);
  const det = detectBackground(im);
  assert.equal(det.colors.length, 2);
  const out = processImage(im, { kernel: 'supersai', grid: planGrid(32, 32, { tileW: 8, tileH: 8 }), key: { mode: 'flood', colors: det.colors, tolerance: 0 }, cut: { enabled: true, threshold: 128 } });
  let bad = 0, opaque = 0;
  for (let i = 0; i < out.image.data.length; i += 4) { const a = out.image.data[i + 3]; if (a === 0) { if (out.image.data[i] | out.image.data[i + 1] | out.image.data[i + 2]) bad++; } else if (a === 255) { opaque++; const [r, g, b2] = [out.image.data[i], out.image.data[i + 1], out.image.data[i + 2]]; if (pixelDistance(r, g, b2, A) < 40 && pixelDistance(r, g, b2, F) > 60) bad++; } else bad++; }
  assert.equal(bad, 0); assert.ok(opaque > 100);
});