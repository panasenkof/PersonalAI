import React from "react";
import { AccessibilityInfo, AppState, Text } from "react-native";
import { act, render, waitFor } from "@testing-library/react-native";
import { NebulaHomeArtwork } from "../NebulaHomeArtwork.native";
import { ArtworkVisibility, useHomeVisuals } from "../homeVisuals";
import { changeAppearance } from "../useChatAppearance";
import type { NebulaPhase } from "../motion";

let mockVisible = true;
let mockPower: (x: { lowPowerMode: boolean }) => void;
let mockPowerRemoved = jest.fn();
jest.mock("../../../security/visibility", () => ({ useApplicationVisible: () => mockVisible }));
jest.mock("expo-battery", () => ({
  isLowPowerModeEnabledAsync: async () => false,
  addLowPowerModeListener: (fn: typeof mockPower) => { mockPower = fn; return { remove: mockPowerRemoved }; },
}));
jest.mock("../visualPreference", () => ({
  readAppearance: async () => require("../visualMode").defaultAppearance,
  writeAppearance: async () => {},
}));
jest.mock("../NebulaOrb.native", () => ({ NebulaOrb: (props: any) => {
  const { View } = require("react-native");
  return <View testID="native-scene" {...props} />;
} }));

function Scene({ phase = "thinking", focused = true, reading = false, empty = false }: {
  phase?: NebulaPhase; focused?: boolean; reading?: boolean; empty?: boolean;
}) {
  const value = useHomeVisuals(phase, focused, reading, !empty);
  return <ArtworkVisibility.Provider value={value}>
    <NebulaHomeArtwork size={44} phase={phase} backdrop="#191C39" />
    {value.light ? <Text testID="effects">{value.light.variant}</Text> : null}
  </ArtworkVisibility.Provider>;
}

test("system restrictions, lock, background, settings, reading and empty chat control the same scene", async () => {
  const previous = AppState.currentState;
  Object.defineProperty(AppState, "currentState", { value: "active", configurable: true, writable: true });
  let motion!: (x: boolean) => void, app!: (state: string) => void;
  let finish!: (x: boolean) => void;
  const first = new Promise<boolean>(resolve => { finish = resolve; });
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false).mockReturnValueOnce(first);
  jest.spyOn(AccessibilityInfo, "addEventListener").mockImplementation(((_: string, listener: any) => {
    motion = listener; return { remove: jest.fn() };
  }) as unknown as typeof AccessibilityInfo.addEventListener);
  jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, listener: any) => {
    app = listener; return { remove: jest.fn() };
  }) as typeof AppState.addEventListener);
  const v = render(<Scene />);
  const animated = () => v.getByTestId("native-scene", { includeHiddenElements: true }).props.animate;
  await waitFor(() => expect(motion).toBeDefined());
  expect(animated()).toBe(false);
  await act(async () => { motion(true); finish(false); await first; });
  expect(animated()).toBe(false);
  act(() => motion(false));
  await waitFor(() => expect(animated()).toBe(true));
  expect(v.getByTestId("effects").props.children).toBe("both");
  act(() => mockPower({lowPowerMode:true}));
  expect(animated()).toBe(false);
  expect(v.queryByTestId("effects")).toBeNull();
  act(() => mockPower({lowPowerMode:false}));
  v.rerender(<Scene reading />);
  expect(v.queryByTestId("effects")).toBeNull();
  v.rerender(<Scene empty />);
  expect(v.queryByTestId("effects")).toBeNull();
  v.rerender(<Scene phase="error" />);
  expect(animated()).toBe(false);
  v.rerender(<Scene phase="offline" />);
  expect(animated()).toBe(false);
  v.rerender(<Scene />);
  act(() => app("background"));
  expect(v.queryByTestId("native-scene", { includeHiddenElements: true })).toBeNull();
  expect(mockPowerRemoved).toHaveBeenCalled();
  act(() => app("active"));
  await waitFor(() => expect(animated()).toBe(true));
  mockVisible = false;
  v.rerender(<Scene />);
  expect(v.queryByTestId("native-scene", { includeHiddenElements: true })).toBeNull();
  mockVisible = true;
  v.rerender(<Scene focused={false} />);
  expect(v.queryByTestId("native-scene", { includeHiddenElements: true })).toBeNull();
  await act(async () => { await changeAppearance({ mode: "static" }); });
  v.rerender(<Scene />);
  expect(animated()).toBe(false);
  expect(v.queryByTestId("effects")).toBeNull();
  await act(async () => { await changeAppearance({mode:"live", variant:"base"}); });
  await waitFor(() => expect(animated()).toBe(true));
  expect(v.queryByTestId("effects")).toBeNull();
  v.unmount();
  jest.restoreAllMocks();
  AppState.currentState = previous;
});
