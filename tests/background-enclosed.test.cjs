// Tests for the enclosed matte-band second detection pass.
const test = require('node:test'); const assert = require('node:assert/strict');
const K = require('../src/pixel-kernel.js');
const mk = (w, h, fill) => { const im = K.createImage(w, h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) im.data.set(typeof fill === 'function' ? fill(x, y) : fill, (y * w + x) * 4); return im; };
const paint = (im, x, y, c) => im.data.set(c, (y * im.width + x) * 4);

test('large enclosed lighter band of the matte hue is detected and keyed (STEP panel case)', () => {
  // 64×64: dark teal border matte, big lighter teal panels in the middle (the 130605.png case).
  const im = mk(64, 64, [56, 179, 184, 255]);
  for (let y = 8; y < 56; y++) for (let x = 16; x < 48; x++) paint(im, x, y, [121, 230, 234, 255]);
  for (let y = 28; y < 36; y++) for (let x = 16; x < 48; x++) paint(im, x, y, [220, 90, 30, 255]); // sprite strip inside
  const det = K.detectBackground(im);
  const hasLight = det.colors.some(c => c[0] === 121 && c[1] === 230 && c[2] === 234);
  assert.ok(hasLight, 'enclosed highlight band must be detected: ' + JSON.stringify(det.colors));
  const keyed = K.keyImage(im, { mode: 'flood', colors: det.colors, tolerance: 0 });
  let left = 0, sprite = 0;
  for (let p = 0; p < 64 * 64; p++) { const i = p * 4, c = keyed.image.data; if (c[i + 3] === 0) continue;
    if (c[i] === 220 && c[i + 1] === 90 && c[i + 2] === 30) sprite++; else left++; }
  assert.equal(left, 0, 'highlight band fully removed'); assert.equal(sprite, 8 * 32, 'sprite strip untouched');
});

test('small enclosed pockets of the same hue family are NOT keyed (foreground protection)', () => {
  const im = mk(64, 64, [56, 179, 184, 255]);
  for (let y = 20; y < 44; y++) for (let x = 20; x < 44; x++) paint(im, x, y, [121, 230, 234, 255]);
  // tiny 3×3 highlight pocket INSIDE a sprite rectangle (surrounded by sprite colour, not matte)
  for (let y = 4; y < 40; y++) for (let x = 4; x < 40; x++) paint(im, x, y, [220, 90, 30, 255]); // sprite block
  for (let y = 10; y < 13; y++) for (let x = 10; x < 13; x++) paint(im, x, y, [121, 230, 234, 255]); // small highlight pocket inside the sprite
  const det = K.detectBackground(im);
  const keyed = K.keyImage(im, { mode: 'flood', colors: det.colors, tolerance: 0 });
  let pocket = 0;
  for (let y = 10; y < 13; y++) for (let x = 10; x < 13; x++) { const i = (y * 64 + x) * 4; if (keyed.image.data[i + 3] === 255) pocket++; }
  assert.equal(pocket, 9, 'small same-hue pocket inside sprite must survive as foreground');
});

test('enclosed region of a foreign hue (sprite-coloured) is never keyed', () => {
  const im = mk(64, 64, [255, 0, 255, 255]);
  for (let y = 16; y < 48; y++) for (let x = 16; x < 48; x++) paint(im, x, y, [30, 190, 80, 255]); // big green interior
  const det = K.detectBackground(im);
  assert.ok(det.colors.every(c => !(c[0] < 80 && c[1] > 140 && c[2] < 120)), 'green must not appear in keys: ' + JSON.stringify(det.colors));
  const keyed = K.keyImage(im, { mode: 'global', colors: det.colors, tolerance: 0 });
  let green = 0; for (let p = 0; p < 64 * 64; p++) { const i = p * 4; if (keyed.image.data[i + 3] === 255 && keyed.image.data[i + 1] > 140) green++; }
  assert.equal(green, 32 * 32, 'all green interior survives global keying');
});

test('enclosed:{false} disables the second pass (compat escape hatch)', () => {
  const im = mk(64, 64, [56, 179, 184, 255]);
  for (let y = 8; y < 56; y++) for (let x = 16; x < 48; x++) paint(im, x, y, [121, 230, 234, 255]);
  const det = K.detectBackground(im, { enclosed: false });
  assert.equal(det.colors.length, 1, 'only border shade detected');
});

test('gray-family mattes: enclosed gray band around a gray matte is keyed', () => {
  const im = mk(64, 64, [86, 86, 86, 255]);
  for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) paint(im, x, y, [174, 174, 174, 255]);
  const det = K.detectBackground(im);
  assert.ok(det.colors.some(c => c[0] === 174 && c[1] === 174), 'lighter gray band detected: ' + JSON.stringify(det.colors));
});