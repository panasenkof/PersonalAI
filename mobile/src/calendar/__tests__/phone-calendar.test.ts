/** The library is a fake phone: it keeps instants in UTC and, like Android,
 * returns everything that touches the requested range. */
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { calendarAccess, saveCalendarAccess } from "../access";
import { calendarReady, eventTimes, localTime, readCalendarPage, wallTime, type CalendarPage } from "../phone-calendar";

const mockVault = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (key: string) => mockVault.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => { mockVault.set(key, value); }),
  deleteItemAsync: jest.fn(async (key: string) => { mockVault.delete(key); }),
}));
const mockPhone = { granted: true, calendars: [] as any[], events: [] as any[], listed: [] as string[][], during: () => {} };
jest.mock("expo-calendar", () => ({
  getCalendarPermissions: async () => ({ granted: mockPhone.granted }),
  requestCalendarPermissions: async () => ({ granted: mockPhone.granted }),
  getCalendars: async () => mockPhone.calendars,
  listEvents: async (ids: string[], from: Date, before: Date) => {
    mockPhone.listed.push(ids); mockPhone.during();
    return mockPhone.events.filter(e => ids.includes(e.calendarId) &&
      new Date(e.startDate) <= before && new Date(e.endDate) >= from);
  },
}));
const os = Platform.OS;
const event = (id: string, startDate: string, endDate: string, more: object = {}) => ({ id, calendarId: "1", title: id, startDate, endDate,
  allDay: false, availability: "busy", status: "confirmed", location: null, notes: null, alarms: [], recurrenceRule: null, getAttendees: async () => [], ...more });
const local = (wall: string) => new Date(wall + ":00").toISOString();
const page = async (from: string, before: string, offset = 0, limit = 50) => {
  const read = await readCalendarPage("guest", { from, before }, offset, limit);
  if ("rejected" in read) throw new Error(read.rejected);
  return read;
};
const ids = (read: CalendarPage) => read.events.map(e => e.id);
beforeEach(async () => {
  Platform.OS = "android"; mockVault.clear();
  Object.assign(mockPhone, { granted: true, events: [], listed: [], during: () => {}, calendars: [
    { id: "1", title: "Личный", allowsModifications: true, isPrimary: true, ownerAccount: "me@example.com", source: { name: "me@example.com" } },
    { id: "2", title: "Работа", allowsModifications: false, ownerAccount: "work@example.com" },
    { id: "3", title: "Скрытый", isVisible: false }] });
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: [] });
});
afterAll(() => { Platform.OS = os; });

test("closed access, a revoked permission and another system all refuse before reading", async () => {
  const read = () => readCalendarPage("guest", { from: "2027-01-08T00:00", before: "2027-01-09T00:00" }, 0, 50);
  mockPhone.granted = false;
  expect(await read()).toEqual({ rejected: "no_permission" });
  mockPhone.granted = true;
  await saveCalendarAccess("guest", { enabled: false, closedCalendarIds: [] });
  expect(await read()).toEqual({ rejected: "no_permission" });
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: [] });
  Platform.OS = "ios";
  expect(await calendarReady("guest")).toBe(false);
  expect(mockPhone.listed).toEqual([]);
});
test("no open calendar never becomes the library's empty list, which means all", async () => {
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: ["1", "2"] });
  const read = () => readCalendarPage("guest", { from: "2027-01-08T00:00", before: "2027-01-09T00:00" }, 0, 50);
  expect(await read()).toEqual({ rejected: "no_open_calendar" });
  mockPhone.calendars = [];
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: [] });
  expect(await read()).toEqual({ rejected: "no_open_calendar" });
  expect(mockPhone.listed).toEqual([]);
});
test("a closed calendar and one hidden on the phone are neither read nor named", async () => {
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: ["2"] });
  mockPhone.events = [event("a", local("2027-01-08T10:00"), local("2027-01-08T11:00")), event("b", local("2027-01-08T10:00"), local("2027-01-08T11:00"), { calendarId: "2" })];
  const read = await page("2027-01-08T00:00", "2027-01-09T00:00");
  expect(ids(read)).toEqual(["a"]);
  expect(read.calendars.map(c => c.name)).toEqual(["Личный"]);
  expect(mockPhone.listed).toEqual([["1"]]);
});
test("a day has exactly its own events: borders, midnight, a moment without length, canceled", async () => {
  mockPhone.events = [
    event("night", local("2027-01-07T23:00"), local("2027-01-08T01:00")),
    event("touchesStart", local("2027-01-07T22:00"), local("2027-01-08T00:00")),
    event("moment", local("2027-01-08T00:00"), local("2027-01-08T00:00")),
    event("late", local("2027-01-08T23:30"), local("2027-01-09T00:30")),
    event("nextDay", local("2027-01-09T00:00"), local("2027-01-09T01:00")),
    event("canceled", local("2027-01-08T12:00"), local("2027-01-08T13:00"), { status: "canceled" })];
  expect(ids(await page("2027-01-08T00:00", "2027-01-09T00:00"))).toEqual(["night", "moment", "late"]);
});
test("an all-day event belongs to its dates and not to the neighbours", async () => {
  mockPhone.events = [event("day", "2027-01-08T00:00:00.000Z", "2027-01-09T00:00:00.000Z", { allDay: true }),
    event("trip", "2027-01-10T00:00:00.000Z", "2027-01-13T00:00:00.000Z", { allDay: true })];
  expect(ids(await page("2027-01-07T00:00", "2027-01-08T00:00"))).toEqual([]);
  expect(ids(await page("2027-01-08T00:00", "2027-01-09T00:00"))).toEqual(["day"]);
  expect(ids(await page("2027-01-08T21:00", "2027-01-08T22:00"))).toEqual(["day"]);
  expect(ids(await page("2027-01-09T00:00", "2027-01-10T00:00"))).toEqual([]);
  const [trip] = (await page("2027-01-12T00:00", "2027-01-13T00:00")).events;
  expect(eventTimes(trip)).toEqual({ start: "2027-01-10", end: "2027-01-12" });
});
test("plain fields: guests without the owner, unreadable guests, reminders before the start, series", async () => {
  const at = [local("2027-01-08T10:00"), local("2027-01-08T11:00")] as const;
  mockPhone.events = [
    event("a", ...at, { getAttendees: async () => [{ email: "ME@example.com" }], alarms: [{ relativeOffset: -60 }, { relativeOffset: 0 }, { relativeOffset: 1 }], availability: "free" }),
    event("b", ...at, { getAttendees: async () => [{ email: "me@example.com" }, { email: "other@example.com" }], recurrenceRule: { frequency: "weekly" } }),
    event("c", ...at, { getAttendees: async () => { throw new Error("provider"); }, originalId: "7" })];
  expect((await page("2027-01-08T00:00", "2027-01-09T00:00")).events).toMatchObject([
    { id: "a", hasGuests: false, reminders: [0, 60], busy: false, repeats: false, location: "", notes: "" },
    { id: "b", hasGuests: true, busy: true, repeats: true }, { id: "c", hasGuests: true, repeats: true }]);
});
test("pages follow time order and the fingerprint changes with the list", async () => {
  mockPhone.events = Array.from({ length: 51 }, (_, i) => event("e" + i, local("2027-01-08T10:" + String(59 - i).padStart(2, "0")), local("2027-01-08T12:00")));
  const first = await page("2027-01-08T00:00", "2027-01-09T00:00");
  expect([first.events.length, first.total, first.events[0].id]).toEqual([50, 51, "e50"]);
  const second = await page("2027-01-08T00:00", "2027-01-09T00:00", 50);
  expect([ids(second), second.fingerprint === first.fingerprint]).toEqual([["e0"], true]);
  mockPhone.events[3].title = "Другое";
  expect((await page("2027-01-08T00:00", "2027-01-09T00:00", 50)).fingerprint).not.toBe(first.fingerprint);
});
test("access closed while the phone is reading discards the events", async () => {
  mockPhone.events = [event("a", local("2027-01-08T10:00"), local("2027-01-08T11:00"))];
  mockPhone.during = () => { void saveCalendarAccess("guest", { enabled: false, closedCalendarIds: [] }); };
  expect(await readCalendarPage("guest", { from: "2027-01-08T00:00", before: "2027-01-09T00:00" }, 0, 50)).toEqual({ rejected: "calendar_changed" });
});
test("wall time refuses dates that do not exist", () => {
  expect(wallTime("2027-02-28T23:59")).toBe(Date.UTC(2027, 1, 28, 23, 59));
  for (const bad of ["2027-02-29T10:00", "2027-01-08T24:00", "2027-01-08", "2027-01-08T10:00Z", null]) expect(wallTime(bad)).toBeUndefined();
  expect(localTime(new Date("2027-01-08T09:05:00").getTime())).toBe("2027-01-08T09:05");
});
test("a failed write closes the calendar and keeps the list of closed ones; unreadable is closed", async () => {
  (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error("full"));
  await expect(saveCalendarAccess("guest", { enabled: true, closedCalendarIds: ["2"] })).rejects.toThrow("full");
  expect(calendarAccess("guest")).toEqual({ enabled: false, closedCalendarIds: ["2"] });
  mockVault.set("pia.calendar.access.v1.other", "{\"enabled\":1}");
  expect(await calendarReady("other")).toBe(false);
  (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error("keystore"));
  expect(await calendarReady("third")).toBe(false);
});
