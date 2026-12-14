import Storage from "expo-sqlite/kv-store";
import { defaultAppearance, NEBULA_VISUAL_MODE_KEY, parseAppearance } from "../visualMode";
import { readAppearance, writeAppearance } from "../visualPreference.native";
import { echoActive, lightSettings, orbAlpha, phaseGrade, rects, BAND } from "../dialogueLightEffects";

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true, default: { getItem: jest.fn(), setItem: jest.fn() },
}));

test("the original device key preserves legacy OFF and the new settings round-trip", async () => {
  expect(NEBULA_VISUAL_MODE_KEY).toBe("persai.nebula.home-render-mode.v1");
  (Storage.getItem as jest.Mock).mockResolvedValueOnce("static");
  const old = await readAppearance();
  expect(old.mode).toBe("static");
  const updated = { ...old, variant: "orb" as const, moving: false, brightness: 40 };
  await writeAppearance(updated);
  expect(Storage.setItem).toHaveBeenCalledWith(NEBULA_VISUAL_MODE_KEY, JSON.stringify(updated));
  (Storage.getItem as jest.Mock).mockResolvedValueOnce((Storage.setItem as jest.Mock).mock.calls[0][1]);
  expect(await readAppearance()).toEqual(updated);
  expect(parseAppearance(null)).toEqual(defaultAppearance);
  expect(parseAppearance("live")).toMatchObject({ mode: "live", variant: "both", brightness: 70 });
  expect(parseAppearance('{"mode":"static","variant":"bad","brightness":1000}')).toEqual(old);
  expect(parseAppearance("corrupt")).toEqual(old);
});

test("phase-specific color grades and waves, dim stationary background while reading", () => {
  const phases = ["listening","transcribing","thinking","responding"] as const;
  expect(phases.map(p => lightSettings(p).action)).toEqual([1,2,3,4]);
  expect(new Set(phases.map(p => JSON.stringify(phaseGrade(p)))).size).toBe(4);
  expect(phases.map(echoActive)).toEqual([true, true, true, false]);
  expect(orbAlpha("responding", 1)).toBeLessThan(orbAlpha("thinking", 1));
  for (const p of ["idle", "offline", "error"] as const) {
    expect(lightSettings(p).power).toBe(0);
    expect(phaseGrade(p)).toBeNull();
    expect(echoActive(p)).toBe(false);
  }
});

test("frame is four non-overlapping strips even during keyboard resize", () => {
  for (const width of [1, 320, 360, 390, 430, 768]) for (const height of [1, 32, 90, 487]) {
    const bands = rects(width, height);
    const b = Math.min(BAND, width/2, height/2);
    expect(bands.every(([x,y,w,h]) => x >= 0 && y >= 0 && w >= 0 && h >= 0 && x+w <= width && y+h <= height)).toBe(true);
    expect(bands.reduce((sum,[,,w,h]) => sum+w*h, 0)).toBe(width*height - (width-2*b)*(height-2*b));
  }
});
