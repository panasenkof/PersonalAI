import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const source = (file: string) => readFileSync(join(__dirname, "..", file), "utf8");

test("one appearance entry on SettingsDetail, no lab or duplicate diagnostics control", () => {
  const overview = source("screens/DeviceSettingsScreen.tsx");
  expect(overview.match(/open\("appearance"\)/g)).toHaveLength(1);
  expect(source("screens/SettingsDetailScreen.tsx").match(/<ChatAppearanceSettings/g)).toHaveLength(1);
  expect(source("navigation.tsx")).not.toMatch(/NebulaLab|NebulaSkiaLab|Лаборатория/);
  expect(existsSync(join(__dirname, "../design/nebula/NebulaSkiaLabScreen.tsx"))).toBe(false);
  expect(source("screens/DiagnosticLogsScreen.tsx")).not.toMatch(/open-nebula-lab|visualPreference|Анимация|NebulaLab/);
  expect(source("screens/HomeScreen.tsx")).not.toMatch(/changeAppearance|writeAppearance/);
});
