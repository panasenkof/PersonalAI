/** The card, the write and its check against a fake phone that keeps events. */
import { Platform } from "react-native";
import { saveCalendarAccess } from "../../calendar/access";
import type { EventFields } from "../../calendar/phone-calendar";
import { localMemorySessionUnlocked } from "../../local-memory/storage";
import { applyCalendarChange, expireCalendarCards, previewCalendarChange, reminderText, repeatText, undoCalendarChange, validCalendarReceipt, whenText,
  type CalendarProposal, type CalendarReceipt } from "../calendar-change";
import { parseConversation, type ChatRow } from "../conversations";
import { rowProposals, rowReceipts } from "../proposals";

jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => {}), deleteItemAsync: jest.fn(async () => {}) }));
jest.mock("../../local-memory/storage", () => ({ localMemorySessionUnlocked: jest.fn(() => true), withLocalMemoryDatabase: jest.fn() }));
type Mode = "ok" | "lost" | "afterInsert" | "noReminders" | "silent";
const mockPhone = { granted: true, events: [] as any[], next: 1, mode: "ok" as Mode, created: [] as any[], deletes: true, calendars: [] as any[] };
const mockStore = (calendarId: string, d: any) => {
  const event: any = { id: String(mockPhone.next++), calendarId, status: "confirmed", availability: "busy", location: null, notes: null, recurrenceRule: null,
    getAttendees: async () => [], delete: async () => { if (mockPhone.deletes) mockPhone.events = mockPhone.events.filter(e => e !== event); }, ...d };
  mockPhone.events.push(event);
  return event;
};
jest.mock("expo-calendar", () => ({
  AlarmMethod: { ALERT: "alert" },
  getCalendarPermissions: async () => ({ granted: mockPhone.granted }),
  getCalendars: async () => mockPhone.calendars.map(c => ({ ...c, createEvent: async (d: any) => {
    mockPhone.created.push(d);
    if (mockPhone.mode === "lost") throw new Error("provider");
    const event = mockStore(c.id, mockPhone.mode === "noReminders" ? { ...d, alarms: [] } : d);
    if (mockPhone.mode === "afterInsert" || mockPhone.mode === "noReminders") throw new Error("reminder");
    return event;
  } })),
  listEvents: async (ids: string[], from: Date, before: Date) => mockPhone.events.filter(e => ids.includes(e.calendarId) &&
    new Date(e.startDate) <= before && new Date(e.endDate) >= from),
}));
const at = (wall: string) => new Date(wall + ":00").getTime();
const fields = (more: Partial<EventFields> = {}): EventFields => ({ title: "Стоматолог", start: at("2027-01-08T15:00"), end: at("2027-01-08T16:00"),
  allDay: false, location: "", notes: "", reminders: [60], ...more });
const propose = async (more: Partial<EventFields> = {}, calendarId: string | null = null) => {
  const p = await previewCalendarChange("guest", { calendarId, fields: fields(more) });
  if ("rejected" in p) throw new Error(p.rejected);
  return p;
};
const yes = () => true;
const os = Platform.OS;
beforeEach(async () => {
  Platform.OS = "android";
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(true);
  Object.assign(mockPhone, { granted: true, events: [], next: 1, mode: "ok", created: [], deletes: true, calendars: [
    { id: "1", title: "Личный", allowsModifications: true, isPrimary: true, source: { name: "me@example.com" } },
    { id: "2", title: "Семья", allowsModifications: true }, { id: "3", title: "Праздники", allowsModifications: false }] });
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: [] });
});
afterAll(() => { Platform.OS = os; });

test("the calendar: named, the only one, the main one, otherwise the owner chooses", async () => {
  expect((await propose()).calendar.id).toBe("1");
  expect((await propose({}, "2")).calendar.id).toBe("2");
  await expect(propose({}, "3")).rejects.toThrow("calendar_read_only");
  mockPhone.calendars[0].isPrimary = false;
  expect(await previewCalendarChange("guest", { calendarId: null, fields: fields() })).toMatchObject({ rejected: "choose_calendar", calendars: [{ id: "1" }, { id: "2" }] });
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: ["1"] });
  expect((await propose()).calendar.id).toBe("2");
  await expect(propose({}, "1")).rejects.toThrow("calendar_changed");
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: ["1", "2"] });
  await expect(propose()).rejects.toThrow("calendar_read_only");
});
test("only busy events of the same time are named", async () => {
  const put = (title: string, from: string, to: string, more = {}) => mockStore("2", { title, startDate: new Date(at(from)).toISOString(), endDate: new Date(at(to)).toISOString(), ...more });
  put("Созвон", "2027-01-08T15:30", "2027-01-08T17:00"); put("Рядом", "2027-01-08T16:00", "2027-01-08T17:00"); put("Свободно", "2027-01-08T15:00", "2027-01-08T16:00", { availability: "free" });
  expect((await propose()).overlaps).toEqual([{ title: "Созвон", start: "2027-01-08T15:30", end: "2027-01-08T17:00" }]);
  expect(mockPhone.created).toEqual([]);
});
test("a confirmed event is written once, read back, and undone only while unchanged", async () => {
  const receipt = await applyCalendarChange("guest", await propose({ location: "Садовая, 12" }), yes) as Extract<CalendarReceipt, { event: unknown }>;
  expect(receipt).toMatchObject({ state: "verified", event: { id: "1", calendarId: "1", title: "Стоматолог", reminders: [60], location: "Садовая, 12" } });
  expect(mockPhone.created).toHaveLength(1);
  expect(mockPhone.created[0]).toMatchObject({ allDay: false, alarms: [{ relativeOffset: -60, method: "alert" }], timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  expect(validCalendarReceipt(JSON.parse(JSON.stringify(receipt)))).toBe(true);
  mockPhone.events[0].title = "Другой врач";
  await expect(undoCalendarChange("guest", receipt, yes)).rejects.toThrow("уже изменено");
  mockPhone.events[0].title = "Стоматолог";
  mockPhone.events[0].getAttendees = async () => [{ email: "guest@example.com" }];
  await expect(undoCalendarChange("guest", receipt, yes)).rejects.toThrow("уже изменено");
  mockPhone.events[0].getAttendees = async () => [];
  mockPhone.deletes = false;
  await expect(undoCalendarChange("guest", receipt, yes)).rejects.toThrow("не удалил");
  mockPhone.deletes = true;
  const undone = await undoCalendarChange("guest", receipt, yes);
  expect([undone, mockPhone.events]).toMatchObject([{ undone: true }, []]);
  await expect(undoCalendarChange("guest", undone, yes)).rejects.toThrow("Отмена недоступна");
});
test("whole days are stored as UTC dates; a series carries its last day", async () => {
  const receipt = await applyCalendarChange("guest", await propose({ allDay: true, start: Date.UTC(2027, 0, 8), end: Date.UTC(2027, 0, 9), reminders: [],
    rule: { every: "week", interval: 2, until: "2027-03-01" } }), yes);
  expect(receipt).toMatchObject({ state: "verified", event: { allDay: true, repeats: true } });
  expect(mockPhone.created[0]).toMatchObject({ timeZone: "UTC", endTimeZone: "UTC", recurrenceRule: { frequency: "weekly", interval: 2, endDate: new Date("2027-03-01T00:00:00Z") } });
  expect(await applyCalendarChange("guest", await propose({ rule: { every: "day", interval: 1, until: "2027-01-20" } }), yes)).toMatchObject({ state: "verified" });
  expect(mockPhone.created[1].recurrenceRule.endDate).toEqual(new Date("2027-01-20T23:59:00"));
});
test("an error after the event was stored finds that event and never creates another", async () => {
  mockPhone.mode = "afterInsert";
  expect(await applyCalendarChange("guest", await propose(), yes)).toMatchObject({ state: "verified", event: { id: "1" } });
  // The same event asked for again on purpose is told apart from the earlier one.
  mockPhone.mode = "noReminders";
  expect(await applyCalendarChange("guest", await propose(), yes)).toMatchObject({ state: "differs", event: { id: "2", reminders: [] } });
  mockPhone.mode = "lost";
  expect(await applyCalendarChange("guest", await propose(), yes)).toEqual({ state: "unknown", title: "Стоматолог" });
  expect(mockPhone.created).toHaveLength(3);
});
test("nothing is written after a lock, a closed calendar, a lost permission or an outdated tap", async () => {
  const proposal = await propose();
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(false);
  await expect(applyCalendarChange("guest", proposal, yes)).rejects.toThrow("устарело");
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(true);
  let taps = 0;
  await expect(applyCalendarChange("guest", proposal, () => !taps++)).rejects.toThrow("устарело");
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: ["1"] });
  await expect(applyCalendarChange("guest", proposal, yes)).rejects.toThrow("закрыт");
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: [] });
  mockPhone.granted = false;
  await expect(applyCalendarChange("guest", proposal, yes)).rejects.toThrow("закрыт");
  mockPhone.granted = true; mockPhone.calendars[0].allowsModifications = false;
  await expect(applyCalendarChange("guest", proposal, yes)).rejects.toThrow("только для чтения");
  expect(mockPhone.created).toEqual([]);
});
test("the card and the receipt in the owner's words", async () => {
  const proposal: CalendarProposal = { calendar: { id: "1", name: "Личный", account: "me@example.com", writable: true, primary: true },
    fields: fields({ start: at("2020-01-08T15:00"), end: at("2020-01-08T16:30"), notes: "Взять полис" }), overlaps: [{ title: "Созвон", start: "2020-01-08T15:30", end: "2020-01-08T17:00" }] };
  const row: ChatRow = { id: "a", role: "assistant", text: "Проверьте", calendarProposals: [proposal] };
  const [{ handler }] = rowProposals(row);
  expect(handler.present(proposal)).toMatchObject({ heading: "Добавить в календарь?", confirmLabel: "Добавить", lines: ["Стоматолог", "среда, 8 января 2020 г., 15:00–16:30", "Дата уже прошла",
    "Напоминание — за 1 ч", "Описание — Взять полис", "Календарь — Личный · me@example.com", "В это время уже есть «Созвон», 15:30–17:00"] });
  const receipt = await applyCalendarChange("guest", await propose(), yes);
  const done = handler.withReceipt(row, receipt, proposal);
  expect(done.calendarProposals).toBeUndefined();
  expect(rowReceipts(done)[0].handler.presentReceipt(receipt)).toEqual({ undoable: true, undone: false, text: "Добавлено в календарь\n«Стоматолог»\nпятница, 8 января 2027 г., 15:00–16:00" });
  expect(handler.presentReceipt({ state: "unknown", title: "Стоматолог" })).toMatchObject({ undoable: false });
  // A restart keeps the receipt and says that the card is gone.
  const chat = (r: ChatRow) => parseConversation(JSON.stringify({ id: "c", title: "Т", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:00:00.000Z", question: "", drafts: [], rows: [r] }))!.rows[0];
  expect(chat(done).calendarReceipts).toEqual([receipt]);
  expect(chat({ ...done, calendarReceipts: [{ state: "verified" } as never] }).calendarReceipts).toBeUndefined();
  expect(expireCalendarCards(row).text).toContain("истёк");
  expect(chat(row)).not.toHaveProperty("calendarProposals");
});
test("times in words", () => {
  expect([0, 30, 90, 1440, 1500].map(reminderText)).toEqual(["в момент начала", "за 30 мин", "за 1 ч 30 мин", "за 1 дн.", "за 1 дн. 1 ч"]);
  expect(whenText({ start: Date.UTC(2027, 0, 8), end: Date.UTC(2027, 0, 9), allDay: true })).toBe("пятница, 8 января 2027 г., весь день");
  expect(whenText({ start: at("2027-01-08T23:00"), end: at("2027-01-09T01:00"), allDay: false })).toBe("пятница, 8 января 2027 г., 23:00 — суббота, 9 января 2027 г., 01:00");
  expect(repeatText({ every: "week", interval: 1 })).toBe("каждую неделю, без даты окончания");
  expect(repeatText({ every: "month", interval: 3, until: "2027-12-31" })).toBe("раз в 3 мес., до 31 декабря 2027 г. включительно");
});
