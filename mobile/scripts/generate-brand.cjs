// Deterministic build assets from the owner's immutable REF-ICON-A; no image generation.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { PNG } = require('pngjs');
const root = path.resolve(__dirname, '../..');
const assets = path.join(root, 'mobile/assets');
const archive = path.join(root, 'docs/design/references/PersAI_Nebula_Approved_References.zip');
const ORIGINAL_SHA = 'eca4233fdb6ab8e3d5287fd1979242151f52a12753aca1fd0d568550291f88ee';
const ZIP_SHA = '3939d2ccd2b1f814addc4e51802fb5e3875a94f2e456895f8abd82af501b2b2f';
const REVISION = 'approved-icon-a-crop-b-v2';
const ICON_SIZE = 1024;
// Android shows the middle 72 dp of a 108 dp adaptive layer. Round outwards
// symmetrically so even a square mask is covered and the orb stays inside 66 dp.
const ADAPTIVE_INSET = Math.floor(ICON_SIZE * 18 / 108);
const digest = b => crypto.createHash('sha256').update(b).digest('hex');
function approvedPngFromZip(zip) {
  if (digest(zip) !== ZIP_SHA) throw new Error('Approved design references ZIP does not match immutable SHA-256');
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Invalid reference ZIP: missing central directory');
  let at = zip.readUInt32LE(eocd + 16);
  const count = zip.readUInt16LE(eocd + 10);
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('Invalid central directory');
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const compressed = zip.readUInt32LE(at + 20);
    const method = zip.readUInt16LE(at + 10);
    const local = zip.readUInt32LE(at + 42);
    if (name === 'REF-ICON-A.png' || name.endsWith('/REF-ICON-A.png')) {
      if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error('Invalid local ZIP header');
      const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const buffer = zip.subarray(data, data + compressed);
      const result = method === 0 ? buffer : method === 8 ? zlib.inflateRawSync(buffer) : null;
      if (!result || digest(result) !== ORIGINAL_SHA) throw new Error('REF-ICON-A original SHA-256 mismatch');
      return result;
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error('REF-ICON-A missing from approved archive');
}
function renderIcon(source, inset = 0, monochrome = false) {
  const dest = new PNG({ width: ICON_SIZE, height: ICON_SIZE, fill: true });
  const size = ICON_SIZE - 2 * inset;
  // Approved variant Б: 124% zoom, optical centre (50%, 49.5%). Sample the
  // original once at each output size so its white surround is never included.
  const step = source.width / (1.24 * size);
  const centreX = source.width * .5 - .5;
  const centreY = source.height * .495 - .5;
  for (let y = 0; y < size; y++) {
    const sy = centreY + (y + .5 - size / 2) * step;
    const ya = Math.floor(sy), yb = Math.min(source.height - 1, ya + 1), fy = sy - ya;
    for (let x = 0; x < size; x++) {
      const sx = centreX + (x + .5 - size / 2) * step;
      const xa = Math.floor(sx), xb = Math.min(source.width - 1, xa + 1), fx = sx - xa;
      const target = ((inset + y) * dest.width + inset + x) * 4;
      const sample = c => {
        const a = source.data[(ya * source.width + xa) * 4 + c] * (1 - fx)
                + source.data[(ya * source.width + xb) * 4 + c] * fx;
        const b = source.data[(yb * source.width + xa) * 4 + c] * (1 - fx)
                + source.data[(yb * source.width + xb) * 4 + c] * fx;
        return a * (1 - fy) + b * fy;
      };
      if (monochrome) {
        // Use luma: the blue channel alone saturates across the enlarged orb.
        const r = sample(0), g = sample(1), b = sample(2);
        const brightness = .2126 * r + .7152 * g + .0722 * b;
        const radial = Math.hypot((x + .5) / size - .5, (y + .5) / size - .5);
        const edge = Math.max(0, Math.min(1, (.49 - radial) / .09));
        const alpha = Math.max(0, Math.min(255, (brightness - 24) * 1.5)) * edge;
        dest.data[target] = dest.data[target + 1] = dest.data[target + 2] = 255;
        dest.data[target + 3] = Math.round(alpha);
      } else {
        for (let c = 0; c < 4; c++) dest.data[target + c] = Math.round(sample(c));
      }
    }
  }
  return dest;
}
function roundedSplash(icon) {
  // Match FloatingBrand's 20% radius without adding any background colour.
  const splash = new PNG({ width: icon.width, height: icon.height });
  icon.data.copy(splash.data);
  const radius = icon.width * .2;
  for (let y = 0; y < icon.height; y++) {
    const dy = Math.max(0, radius - Math.min(y, icon.height - 1 - y) - .5);
    if (!dy) continue;
    for (let x = 0; x < icon.width; x++) {
      const dx = Math.max(0, radius - Math.min(x, icon.width - 1 - x) - .5);
      const coverage = Math.max(0, Math.min(1, radius + .5 - Math.hypot(dx, dy)));
      splash.data[(y * icon.width + x) * 4 + 3] = Math.round(255 * coverage);
    }
  }
  return splash;
}
function replaceIfChanged(name, bytes) {
  const file = path.join(assets, name);
  if (!fs.existsSync(file) || !fs.readFileSync(file).equals(bytes)) fs.writeFileSync(file, bytes);
  return { name, sha256: digest(bytes), bytes: bytes.length };
}
function buildApprovedBrand() {
  const original = approvedPngFromZip(fs.readFileSync(archive));
  const source = PNG.sync.read(original);
  if (source.width !== source.height || source.width < ICON_SIZE) throw new Error('Approved icon must be a high-resolution square PNG');
  fs.mkdirSync(assets, { recursive: true });
  const normal = renderIcon(source);
  const files = [
    replaceIfChanged('icon.png', PNG.sync.write(normal)),
    replaceIfChanged('splash.png', PNG.sync.write(roundedSplash(normal))),
    replaceIfChanged('adaptive-icon.png', PNG.sync.write(renderIcon(source, ADAPTIVE_INSET))),
    replaceIfChanged('monochrome-icon.png', PNG.sync.write(renderIcon(source, ADAPTIVE_INSET, true))),
  ];
  return { revision: REVISION, sourceSha256: ORIGINAL_SHA, files };
}
if (require.main === module) console.log(JSON.stringify(buildApprovedBrand(), null, 2));
module.exports = { buildApprovedBrand, approvedPngFromZip, ORIGINAL_SHA, ZIP_SHA };
