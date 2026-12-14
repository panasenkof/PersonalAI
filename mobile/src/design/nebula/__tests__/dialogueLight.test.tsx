import React from "react";
import { render } from "@testing-library/react-native";
import { DialogueLight } from "../DialogueLight.native";
import { NebulaOrb } from "../NebulaOrb.native";
import { defaultAppearance } from "../visualMode";

const mockActive = new Set<object>();
let mockImage = true;
jest.mock("@shopify/react-native-skia", () => {
  const { View } = require("react-native");
  return {
    Canvas: View, Fill: View, Group: View, ColorMatrix: View, Shader: View, ImageShader: View,
    Mask: View, Circle: View, RadialGradient: View, Image: View, vec: jest.fn(),
    Rect: (props: any) => <View {...props} testID="band" />,
    useImage: () => mockImage ? {} : null, useClock: jest.fn(() => ({ value: 100 })),
    Skia: { RuntimeEffect: { Make: () => ({}) } },
  };
});
jest.mock("react-native-reanimated", () => {
  const { useRef } = require("react");
  return {
    __esModule: true, default: { View: require("react-native").View },
    useFrameCallback: () => {
      const id = useRef({}).current;
      return useRef({ setActive: (enabled: boolean) => {
        if (enabled) mockActive.add(id); else mockActive.delete(id);
      }}).current;
    },
    useSharedValue: (value: number) => useRef({ value }).current,
    withTiming: (value: number) => value, useAnimatedStyle: (fn: () => any) => fn(),
    useDerivedValue: (fn: () => any) => ({ value: fn() }),
  };
});

test("only visible active layers own frame callbacks, answer stops the sphere, idle removes the edge", () => {
  const props = {width: 390, height: 610, appearance: defaultAppearance};
  const ui = render(<DialogueLight {...props} phase="thinking" />);
  expect(ui.getByTestId("chat-light", {includeHiddenElements:true}).props.pointerEvents).toBe("none");
  expect(ui.getAllByTestId("band", {includeHiddenElements:true})).toHaveLength(4);
  expect(mockActive.size).toBe(2);
  ui.rerender(<DialogueLight {...props} phase="responding" />);
  expect(mockActive.size).toBe(1);
  ui.rerender(<DialogueLight {...props} phase="idle" />);
  expect(mockActive.size).toBe(0);
  ui.rerender(<DialogueLight {...props} phase="listening" appearance={{...defaultAppearance, variant:"orb", moving:false}} />);
  expect(mockActive.size).toBe(0);
  ui.rerender(<DialogueLight {...props} phase="transcribing" appearance={{...defaultAppearance, variant:"edge"}} />);
  expect(mockActive.size).toBe(1);
  ui.unmount();
  expect(mockActive.size).toBe(0);
});

test("loading the image and the static surface never start a shader clock", () => {
  const { useClock } = require("@shopify/react-native-skia");
  mockImage = false;
  const ui = render(<NebulaOrb size={44} phase="thinking" animate />);
  expect(ui.toJSON()).toBeNull();
  mockImage = true;
  ui.rerender(<NebulaOrb size={44} phase="thinking" animate={false} />);
  expect(ui.getByTestId("nebula-skia-static-canvas")).toBeTruthy();
  expect(useClock).not.toHaveBeenCalled();
  ui.rerender(<NebulaOrb size={44} phase="thinking" animate />);
  expect(ui.getByTestId("nebula-skia-canvas")).toBeTruthy();
  expect(useClock).toHaveBeenCalledTimes(1);
});
