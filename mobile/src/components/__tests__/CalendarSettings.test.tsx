import React from "react";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { CalendarSettings } from "../CalendarSettings";
import { calendarAccess, resetCalendarAccess, saveCalendarAccess } from "../../calendar/access";

const mockPhone = { granted: false, answer: true };
jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => {}), deleteItemAsync: jest.fn(async () => {}) }));
jest.mock("../../profile/ProfileContext", () => ({ useProfile: () => "guest" }));
jest.mock("../../local-memory/storage", () => ({ localMemorySessionUnlocked: () => true }));
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("@react-navigation/native", () => ({ useFocusEffect: (cb: () => void | (() => void)) => require("react").useEffect(cb, [cb]) }));
jest.mock("../../calendar/phone-calendar", () => ({
  calendarPermission: async () => mockPhone.granted,
  requestCalendarPermission: async () => (mockPhone.granted = mockPhone.answer),
  listPhoneCalendars: async () => [{ id: "1", name: "Личный", account: "me@example.com" }, { id: "2", name: "Работа", account: "Работа" }],
}));
beforeEach(async () => { Object.assign(mockPhone, { granted: false, answer: true }); await resetCalendarAccess("guest"); });

test("switching access on asks Android and then lists the calendars, all open", async () => {
  const view = render(<CalendarSettings />);
  const access = () => view.getByLabelText("Доступ к календарю");
  await waitFor(() => expect(access().props.disabled).toBeFalsy());
  expect(view.queryByText("Работа")).toBeNull();
  fireEvent(access(), "valueChange", true);
  await waitFor(() => expect(view.getByLabelText("Личный · me@example.com").props.value).toBe(true));
  expect(calendarAccess("guest")).toEqual({ enabled: true, closedCalendarIds: [] });
  fireEvent(view.getByLabelText("Работа"), "valueChange", false);
  await waitFor(() => expect(calendarAccess("guest")).toEqual({ enabled: true, closedCalendarIds: ["2"] }));
  // Turning access off and on again keeps the closed calendar closed.
  await waitFor(() => expect(access().props.disabled).toBeFalsy());
  fireEvent(access(), "valueChange", false);
  await waitFor(() => expect(calendarAccess("guest")).toEqual({ enabled: false, closedCalendarIds: ["2"] }));
});
test("a refusal by Android leaves access off and shows the way to the phone settings", async () => {
  mockPhone.answer = false;
  const view = render(<CalendarSettings />);
  await waitFor(() => expect(view.getByLabelText("Доступ к календарю").props.disabled).toBeFalsy());
  fireEvent(view.getByLabelText("Доступ к календарю"), "valueChange", true);
  await waitFor(() => view.getByText(/Android не разрешил/));
  expect(calendarAccess("guest").enabled).toBe(false);
});
test("a permission taken back later is visible", async () => {
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: [] });
  const view = render(<CalendarSettings />);
  await waitFor(() => view.getByText(/Android не разрешил/));
  expect(view.getByLabelText("Открыть настройки телефона")).toBeTruthy();
});
