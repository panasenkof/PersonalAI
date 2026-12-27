const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');
const { buildApprovedBrand, ORIGINAL_SHA } = require('./generate-brand.cjs');
const asset = name => fs.readFileSync(path.join(__dirname, '../assets', name));

// Inspect the artwork itself, including the edges INSIDE adaptive padding.
// The approved crop has small blue-white highlights near the corners.
function checkEdges(image, inset) {
  const end = image.width - 1 - inset;
  for (const side of ['top', 'bottom', 'left', 'right']) {
    let white = 0;
    for (let i = inset; i <= end; i++) {
      const x = side === 'left' ? inset : side === 'right' ? end : i;
      const y = side === 'top' ? inset : side === 'bottom' ? end : i;
      const p = (y * image.width + x) * 4;
      assert.equal(image.data[p + 3], 255, `missing artwork on ${side}`);
      if (Math.min(image.data[p], image.data[p + 1], image.data[p + 2]) >= 235) white++;
    }
    assert.ok(white < (end - inset + 1) * .02, `white border on ${side}`);
  }
  // The bright rim of REF-ICON-A spans ~76% of the approved 124% crop.
  const rim = [];
  for (let x = inset; x <= end; x++) {
    const green = image.data[(image.height / 2 * image.width + x) * 4 + 1];
    if (green > 225) rim.push((x - inset) / (end - inset));
  }
  assert.ok(Math.abs(rim[0] - .12) < .01 && Math.abs(rim.at(-1) - .88) < .01, 'orb size and alignment');
}

function checkSplash(icon, splash) {
  const radius = icon.width * .2; // FloatingBrand uses the same corner radius.
  for (let y = 0; y < icon.height; y++) {
    for (let x = 0; x < icon.width; x++) {
      const alpha = (y * icon.width + x) * 4 + 3;
      assert.equal(icon.data[alpha], 255, 'iOS icon must be opaque');
      const dx = Math.max(0, Math.abs(x + .5 - icon.width / 2) - (icon.width / 2 - radius));
      const dy = Math.max(0, Math.abs(y + .5 - icon.height / 2) - (icon.height / 2 - radius));
      const distance = Math.hypot(dx, dy);
      if (distance < radius - 1) assert.equal(splash.data[alpha], 255);
      if (distance > radius + 1) assert.equal(splash.data[alpha], 0);
      splash.data[alpha] = 255; // Compare every colour channel under the mask.
    }
  }
  assert.ok(icon.data.equals(splash.data), 'splash has the exact launcher crop under the mask');
}

test('launcher, splash, adaptive, and Android themed icons derive from owner-approved REF-ICON-A', () => {
  const out = buildApprovedBrand();
  assert.equal(out.sourceSha256, ORIGINAL_SHA);
  assert.equal(out.files.length, 4);
  const a = PNG.sync.read(asset('icon.png'));
  const s = PNG.sync.read(asset('splash.png'));
  const f = PNG.sync.read(asset('adaptive-icon.png'));
  const m = PNG.sync.read(asset('monochrome-icon.png'));
  for (const image of [a, s, f, m]) assert.deepEqual([image.width, image.height], [1024, 1024]);
  checkEdges(a, 0);
  checkEdges(f, 170); // central 72 dp of the 108 dp foreground
  checkSplash(a, s);
  assert.deepEqual([...f.data.subarray(0, 4)], [0, 0, 0, 0], 'safe-zone must be transparent');
  assert.equal(m.data[3], 0, 'themed icon must not show a dark square');
  const alphaAt = y => m.data[(y * m.width + m.width / 2) * 4 + 3];
  assert.ok(alphaAt(512) > 220 && alphaAt(375) < 100, 'themed orb retains a bright core and darker interior');
  assert.ok(f.data[(512 * 1024 + 512) * 4 + 3] > 0, 'adapted foreground must contain center artwork');
  const again = buildApprovedBrand();
  assert.deepEqual(again, out, 'deterministic outputs on repeated generation');
});
