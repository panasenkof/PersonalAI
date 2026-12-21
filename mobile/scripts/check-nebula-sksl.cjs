/**
 * Compile the exact production SkSL using CanvasKit WASM shipped with Skia 2.6.2.
 * The Android APK build does not compile runtime shaders: without this guard
 * RuntimeEffect.Make may silently return null and render only the static poster.
 *
 * Run after npm ci: node scripts/check-nebula-sksl.cjs
 */
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const file = path.resolve(__dirname, "../src/design/nebula/hybridShader.ts");
const code = fs.readFileSync(file, "utf8");
const match = code.match(/export const NEBULA_HYBRID_SKSL = `([\s\S]*?)`;/);
assert.ok(match, "SkSL template source not found in hybridShader.ts");

const initFile = require.resolve("canvaskit-wasm/bin/canvaskit.js");
const CanvasKitInit = require(initFile);
const wasmDir = path.dirname(initFile);
const errors = [];

// Exercise the real compiled shader, including its image child. A successful
// compile alone would miss a fixed dark rectangle on light or elevated hosts.
function checkSurface(CK, effect, image, size, rgb, time) {
  const uniforms = new Float32Array(effect.getUniformFloatCount());
  const values = {
    uSize: [size], uHomeCanvas: [1], uBackdrop: rgb.map(c => c / 255),
    uTime: [time], uEnergy: [1], uThinking: [time > 0 ? 1 : 0],
  };
  for (let i = 0; i < effect.getUniformCount(); i++) {
    const value = values[effect.getUniformName(i)];
    if (value) uniforms.set(value, effect.getUniform(i).slot);
  }
  const child = image.makeShaderOptions(CK.TileMode.Clamp, CK.TileMode.Clamp,
    CK.FilterMode.Linear, CK.MipmapMode.None, CK.Matrix.scaled(size / image.width(), size / image.height()));
  const shader = effect.makeShaderWithChildren(uniforms, [child]);
  const surface = CK.MakeSurface(size, size);
  const paint = new CK.Paint();
  try {
    paint.setShader(shader);
    const canvas = surface.getCanvas();
    canvas.drawPaint(paint);
    surface.flush();
    const pixels = canvas.readPixels(0, 0, {
      width: size, height: size, colorSpace: CK.ColorSpace.SRGB,
      colorType: CK.ColorType.RGBA_8888, alphaType: CK.AlphaType.Unpremul,
    });
    assert.ok(pixels);
    const last = size - 1, mid = Math.floor(size / 2);
    const distance = (x, y) => {
      const offset = (y * size + x) * 4;
      assert.equal(pixels[offset + 3], 255, 'Canvas must remain opaque on Android');
      return Math.max(...rgb.map((v, i) => Math.abs(pixels[offset + i] - v)));
    };
    for (let i = 0; i < size; i++) {
      assert.ok(Math.max(distance(i, 0), distance(i, last), distance(0, i), distance(last, i)) <= 2,
        `Wrong orb edge at ${i} of ${size} on ${rgb}`);
    }
    assert.ok(distance(mid, mid) > 30, 'Orb must be drawn over the host');
  } finally {
    paint.delete();
    surface.dispose();
    shader.delete();
    child.delete();
  }
}

async function verify() {
  const CanvasKit = await CanvasKitInit({ locateFile: filename => path.join(wasmDir, filename) });
  const baseline = CanvasKit.RuntimeEffect.Make(
    "half4 main(float2 xy) { return half4(0.2, 0.4, 0.7, 1.0); }",
    msg => errors.push(String(msg)),
  );
  assert.ok(baseline, "CanvasKit baseline cannot compile: " + errors.join("; "));
  const effect = CanvasKit.RuntimeEffect.Make(match[1], msg => errors.push(String(msg)));
  if (!effect) {
    console.error("Nebula hybrid shader failed SkSL compilation:\n" + errors.join("\n"));
    process.exitCode = 1;
    return;
  }
  const uniforms = Array.from({ length: effect.getUniformCount() },
    (_, index) => effect.getUniformName(index));
  const light = fs.readFileSync(path.resolve(__dirname, "../src/design/nebula/dialogueLightEffects.ts"), "utf8")
    .match(/export const LIGHT_SKSL = `([\s\S]*?)`;/);
  assert.ok(light, "Chat light shader not found");
  const frame = CanvasKit.RuntimeEffect.Make(light[1], msg => errors.push(String(msg)));
  assert.ok(frame, "Chat light failed to compile: " + errors.join("\n"));
  assert.deepEqual(Array.from({ length: frame.getUniformCount() }, (_, i) => frame.getUniformName(i)),
    ["w", "h", "time", "action", "power", "amount"]);
  console.log("PASS Chat light shader compiles in CanvasKit WASM");
  console.log("PASS Nebula shader compiles in CanvasKit WASM");
  console.log("Compiled uniforms:", uniforms.join(", "));
  for (const name of ["uTime", "uSize", "uEnergy", "uOffline", "uBackdrop"]) {
    assert.ok(uniforms.includes(name), "Required animated shader uniform missing: " + name);
  }
  const image = CanvasKit.MakeImageFromEncoded(fs.readFileSync(path.join(path.dirname(file), "assets/nebula-orb-ref-b.png")));
  assert.ok(image, "Cannot decode REF-ORB-B");
  checkSurface(CanvasKit, effect, image, 44, [25, 28, 57], 5);
  checkSurface(CanvasKit, effect, image, 44, [29, 46, 81], 0);
  checkSurface(CanvasKit, effect, image, 28, [255, 255, 255], 0);
  checkSurface(CanvasKit, effect, image, 206, [247, 248, 253], 10);
  checkSurface(CanvasKit, effect, image, 320, [14, 16, 36], 0);
  image.delete();
  console.log("PASS opaque Nebula pixels match five host surfaces");
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
