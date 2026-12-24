import React from "react";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { TransferPromptsCard } from "../components/TransferPromptsCard";
import { saveTransferPrompts, transferPrompts } from "../direct-agent/transfer-prompts";

jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => {}) }));
jest.mock("../profile/ProfileContext", () => ({ useProfile: () => "guest" }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = require("react-native");
  return { SafeAreaProvider: View, SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
beforeEach(() => saveTransferPrompts("guest", "all"));

test("only «Не спрашивать» needs a confirmation, and cancelling keeps the previous mode", async () => {
  const view = render(<TransferPromptsCard />);
  fireEvent.press(view.getByLabelText("Только чувствительное"));
  await waitFor(() => expect(transferPrompts("guest")).toBe("sensitive"));
  await waitFor(() => expect(view.getByLabelText("Только чувствительное").props.accessibilityState).toEqual({ checked: true, disabled: false }));
  fireEvent.press(view.getByRole("radio", { name: "Не спрашивать" }));
  expect(view.getByText(/Вернуть вопросы можно/)).toBeTruthy();
  fireEvent.press(view.getByLabelText("Отмена"));
  expect(transferPrompts("guest")).toBe("sensitive");
  fireEvent.press(view.getByRole("radio", { name: "Не спрашивать" }));
  fireEvent.press(view.getByRole("button", { name: "Не спрашивать" }));
  await waitFor(() => expect(transferPrompts("guest")).toBe("none"));
});
