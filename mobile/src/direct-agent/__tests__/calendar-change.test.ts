/** Keep the actual expo-calendar JS bridge. Only the Android module is a fake phone. */
import { Linking, Platform } from "react-native";
import { saveCalendarAccess } from "../../calendar/access";
import { readCalendarPage, type EventFields, type PhoneEvent } from "../../calendar/phone-calendar";
import { localMemorySessionUnlocked } from "../../local-memory/storage";
import { applyCalendarChange, expireCalendarCards, previewCalendarChange, reminderText, repeatText, undoCalendarChange, validCalendarReceipt, whenText,
  type CalendarProposal, type CalendarReceipt } from "../calendar-change";
import { parseConversation, type ChatRow } from "../conversations";
import { rowProposals, rowReceipts } from "../proposals";

jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => {}), deleteItemAsync: jest.fn(async () => {}) }));
jest.mock("../../local-memory/storage", () => ({ localMemorySessionUnlocked: jest.fn(() => true), withLocalMemoryDatabase: jest.fn() }));
type Mode = "ok" | "lost" | "afterInsert" | "noReminders" | "silent";
const mockPhone = { granted: true, events: [] as any[], next: 1, mode: "ok" as Mode, created: [] as any[], updates: [] as any[], occurrences: [] as any[], deletes: true, calendars: [] as any[] };
const mockStore = (calendarId: string, d: any) => {
  const event: any = { id: String(mockPhone.next++), calendarId, status: "confirmed", availability: "busy", location: null, notes: null, recurrenceRule: null,
    getAttendees: async () => [], delete: async () => { if (mockPhone.deletes) mockPhone.events = mockPhone.events.filter(e => e.id !== event.id); },
    getOccurrenceSync: (options: any) => ({ delete: async () => { mockPhone.occurrences.push(options);
      mockPhone.events = mockPhone.events.filter(e => e.id !== event.id || String(new Date(e.startDate).getTime()) !== options.instanceStartDate); } }),
    ...d };
  Object.setPrototypeOf(event, mockCalendarNext.ExpoCalendarEvent.prototype);
  mockPhone.events.push(event);
  return event;
};
const mockCalendarNext = {
  ExpoCalendarAttendee: class {},
  ExpoCalendarReminder: class {},
  ExpoCalendarEvent: class {
    async update(details: any, nullableFields: string[]) {
      // CalendarNextModule.update requires two arguments, and dates as ISO strings.
      if (!Array.isArray(nullableFields) || details.startDate instanceof Date) throw new Error("bridge");
      mockPhone.updates.push({ details, nullableFields });
      if (mockPhone.mode === "lost") throw new Error("provider");
      if (mockPhone.mode !== "silent") Object.assign(this, details);
    }
  },
  getCalendarPermissions: async () => ({ granted: mockPhone.granted }),
  getCalendars: async () => mockPhone.calendars.map(c => ({ ...c })),
  ExpoCalendar: class {
    id!: string;
    async createEvent(d: any) {
      mockPhone.created.push(d);
      if (mockPhone.mode === "lost") throw new Error("provider");
      const event = mockStore(this.id, mockPhone.mode === "noReminders" ? { ...d, alarms: [] } : d);
      if (mockPhone.mode === "afterInsert" || mockPhone.mode === "noReminders") throw new Error("reminder");
      return event;
    }
  },
  listEvents: async (ids: string[], from: string, before: string) => mockPhone.events.filter(e => ids.includes(e.calendarId) &&
    new Date(e.startDate) <= new Date(before) && new Date(e.endDate) >= new Date(from)),
};
jest.mock("expo", () => ({ ...jest.requireActual("expo"), isRunningInExpoGo: () => false }));
Object.assign(globalThis.expo.modules, { CalendarNext: mockCalendarNext });
const at = (wall: string) => new Date(wall + ":00").getTime();
const fields = (more: Partial<EventFields> = {}): EventFields => ({ title: "Стоматолог", start: at("2027-01-08T15:00"), end: at("2027-01-08T16:00"),
  allDay: false, location: "", notes: "", reminders: [60], ...more });
const propose = async (more: Partial<EventFields> = {}, calendarId: string | null = null) => {
  const p = await previewCalendarChange("guest", { action: "create", calendarId, fields: fields(more) });
  if ("rejected" in p) throw new Error(p.rejected);
  return p;
};
const yes = () => true;
const os = Platform.OS;
beforeEach(async () => {
  Platform.OS = "android";
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(true);
  Object.assign(mockPhone, { granted: true, events: [], next: 1, mode: "ok", created: [], updates: [], occurrences: [], deletes: true, calendars: [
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
  expect(await previewCalendarChange("guest", { action: "create", calendarId: null, fields: fields() })).toMatchObject({ rejected: "choose_calendar", calendars: [{ id: "1" }, { id: "2" }] });
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: ["1"] });
  expect((await propose()).calendar.id).toBe("2");
  await expect(propose({}, "1")).rejects.toThrow("calendar_changed");
  await saveCalendarAccess("guest", { enabled: true, closedCalendarIds: ["1", "2"] });
  await expect(propose()).rejects.toThrow("calendar_read_only");
});
test("only busy events of the same time are named", async () => {
  const put = (title: string, from: string, to: string, more = {}) => mockStore("2", { title, startDate: new Date(at(from)).toISOString(), endDate: new Date(at(to)).toISOString(), ...more });
  put("Созвон", "2027-01-08T15:30", "2027-01-08T17:00"); put("Рядом", "2027-01-08T16:00", "2027-01-08T17:00"); put("Свободно", "2027-01-08T15:00", "2027-01-08T16:00", { availability: "free" });
  expect((await propose()).overlaps).toEqual([{ calendarId: "2", title: "Созвон", start: "2027-01-08T15:30", end: "2027-01-08T17:00" }]);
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
  mockPhone.events[0].availability = "free";
  await expect(undoCalendarChange("guest", receipt, yes)).rejects.toMatchObject({ reason: "event_changed" });
  mockPhone.events[0].availability = "busy";
  mockPhone.events[0].getAttendees = async () => [{ email: "guest@example.com" }];
  await expect(undoCalendarChange("guest", receipt, yes)).rejects.toThrow("участников");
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
  expect(mockPhone.created[0]).toMatchObject({ timeZone: "UTC", endTimeZone: "UTC", recurrenceRule: { frequency: "weekly", interval: 2, endDate: "2027-03-01T00:00:00.000Z" } });
  expect(await applyCalendarChange("guest", await propose({ rule: { every: "day", interval: 1, until: "2027-01-20" } }), yes)).toMatchObject({ state: "verified" });
  expect(mockPhone.created[1].recurrenceRule.endDate).toEqual(new Date("2027-01-20T23:59:00").toISOString());
});
test("a yearly all-day series can be undone after sync, without removing a replacement by name", async () => {
  const proposal = await propose({ title: "Годовщина", allDay: true, start: Date.UTC(2027, 0, 2), end: Date.UTC(2027, 0, 3),
    reminders: [], rule: { every: "year", interval: 1 } });
  const receipt = await applyCalendarChange("guest", proposal, yes);
  expect(receipt).toMatchObject({ state: "verified", event: { repeats: true, rule: { every: "year", interval: 1 } } });
  const [{ handler }] = rowReceipts({ id: "a", role: "assistant", text: "", calendarReceipts: [receipt] });
  expect(handler.presentReceipt(receipt)).toMatchObject({ undoable: true, undoLabel: "Отменить создание серии" });
  expect(mockPhone.created[0]).toMatchObject({ startDate: "2027-01-02T00:00:00.000Z", endDate: "2027-01-03T00:00:00.000Z", allDay: true });
  expect(mockPhone.created[0].recurrenceRule).toEqual({ frequency: "yearly", interval: 1 });
  const original = mockPhone.events.pop();
  const replacement = mockStore("1", mockPhone.created[0]);
  await expect(undoCalendarChange("guest", receipt, yes)).rejects.toThrow("не найдено");
  expect(mockPhone.events).toEqual([replacement]);
  // Calendar servers may omit the default interval of 1 after syncing.
  original.recurrenceRule = { frequency: "yearly" };
  mockPhone.events.push(original);
  await expect(undoCalendarChange("guest", receipt, yes)).resolves.toMatchObject({ undone: true });
  expect(mockPhone.events).toEqual([replacement]);
});
const yearly = async () => {
  const receipt = await applyCalendarChange("guest", await propose({ title: "Годовщина", allDay: true,
    start: Date.UTC(2027, 4, 15), end: Date.UTC(2027, 4, 16), reminders: [], rule: { every: "year", interval: 1 } }), yes);
  return JSON.parse(JSON.stringify(receipt)) as Extract<CalendarReceipt, { event: unknown }>;
};

test("after a round trip, settings alone require a fresh decision on the exact series", async () => {
  const receipt = await yearly(), original = mockPhone.events[0];
  const other = mockStore("1", mockPhone.created[0]);
  original.availability = "free";
  original.alarms = [{relativeOffset:-1440}];
  original.recurrenceRule = {frequency:"yearly"};
  const review = jest.fn(async () => false);
  await expect(undoCalendarChange("guest", receipt, yes, review)).rejects.toMatchObject({reason:"review_cancelled"});
  expect(review).toHaveBeenCalledWith(expect.objectContaining({
    heading:"Удалить всю серию?", confirmLabel:"Удалить всю серию",
    changes:["reminders","busy"], body:expect.stringMatching(/Годовщина[\s\S]*15 мая[\s\S]*каждый год/),
  }));
  expect(JSON.stringify(review.mock.calls)).toMatch(/нет → за 1 дн\.[\s\S]*занят → свободен/);
  expect(mockPhone.events).toEqual([original,other]);
  expect(receipt.event).toMatchObject({busy:true,reminders:[]});
  review.mockResolvedValueOnce(true);
  await expect(undoCalendarChange("guest", receipt, yes, review)).resolves.toMatchObject({undone:true});
  expect(mockPhone.events).toEqual([other]);
});

test("only undo of a verified creation can ask again, with the right scope", async () => {
  const receipt = await applyCalendarChange("guest", await propose(), yes);
  if (!("event" in receipt)) throw new Error("Missing test event");
  mockPhone.events[0].availability = "free";
  const review = jest.fn(async () => true);
  await expect(undoCalendarChange("guest", receipt, yes)).rejects.toMatchObject({reason:"event_changed",changes:["busy"]});
  await expect(undoCalendarChange("guest", {...receipt, state:"differs"}, yes, review)).rejects.toMatchObject({reason:"event_changed"});
  await expect(undoCalendarChange("guest", {...receipt, action:"update", before:fields()}, yes, review)).rejects.toMatchObject({reason:"event_changed"});
  expect(review).not.toHaveBeenCalled();
  expect(mockPhone.events).toHaveLength(1);
  await expect(undoCalendarChange("guest", receipt, yes, review)).resolves.toMatchObject({undone:true});
  expect(review).toHaveBeenCalledWith(expect.objectContaining({heading:"Удалить событие?", changes:["busy"]}));
  expect(mockPhone.events).toHaveLength(0);
});

test.each(["edit","second reminder","guest","permission","closed","lock","replacement"])(
  "an approval never authorizes a second change during review (%s)", async mode=>{
    const receipt=await yearly(), event=mockPhone.events[0];
    event.alarms=[{relativeOffset:-30}];
    const review=jest.fn(async()=>{
      if(mode==="edit") event.title="Важная встреча";
      if(mode==="second reminder") event.alarms=[{relativeOffset:-45}];
      if(mode==="guest") event.getAttendees=async()=>[{email:"visitor@example.com"}];
      if(mode==="permission") mockPhone.granted=false;
      if(mode==="closed") await saveCalendarAccess("guest", {enabled:true,closedCalendarIds:["1"]});
      if(mode==="lock") (localMemorySessionUnlocked as jest.Mock).mockReturnValue(false);
      if(mode==="replacement") {mockPhone.events=[];mockStore("1",mockPhone.created[0]);}
      return true;
    });
    await expect(undoCalendarChange("guest",receipt,yes,review)).rejects.toThrow();
    expect(review).toHaveBeenCalledTimes(1);
    expect(mockPhone.events).toHaveLength(1);
  });

test("a real edit or a guest blocks the settings review, and names only the fields that changed",async()=>{
  const receipt=await yearly(), event=mockPhone.events[0];
  const review=jest.fn(async()=>true);
  event.availability="free";
  event.recurrenceRule={frequency:"monthly"};
  await expect(undoCalendarChange("guest",receipt,yes,review)).rejects.toMatchObject({
    reason:"event_changed",changes:["repeat","busy"],message:expect.stringContaining("повтор"),
  });
  event.recurrenceRule={frequency:"yearly"};
  event.getAttendees=async()=>[{email:"guest@example.com"}];
  await expect(undoCalendarChange("guest",receipt,yes,review)).rejects.toMatchObject({reason:"guests_not_excluded"});
  expect(review).not.toHaveBeenCalled();
  expect(mockPhone.events).toEqual([event]);
});

test("an error after the event was stored finds that event and never creates another", async () => {
  mockPhone.mode = "afterInsert";
  expect(await applyCalendarChange("guest", await propose(), yes)).toMatchObject({ state: "verified", event: { id: "1" } });
  // The same event asked for again on purpose is told apart from the earlier one.
  mockPhone.mode = "noReminders";
  expect(await applyCalendarChange("guest", await propose(), yes)).toMatchObject({ state: "differs", event: { id: "2", reminders: [] } });
  mockPhone.mode = "lost";
  expect(await applyCalendarChange("guest", await propose(), yes)).toEqual({ action: "create", state: "unknown", title: "Стоматолог" });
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
  const proposal: CalendarProposal = { action: "create", calendar: { id: "1", name: "Личный", account: "me@example.com", writable: true, primary: true },
    fields: fields({ start: at("2020-01-08T15:00"), end: at("2020-01-08T16:30"), notes: "Взять полис" }), overlaps: [{ calendarId: "1", title: "Созвон", start: "2020-01-08T15:30", end: "2020-01-08T17:00" }] };
  const row: ChatRow = { id: "a", role: "assistant", text: "Проверьте", calendarProposals: [proposal] };
  const [{ handler }] = rowProposals(row);
  expect(handler.present(proposal)).toMatchObject({ heading: "Добавить в календарь?", confirmLabel: "Добавить", lines: ["Стоматолог", "среда, 8 января 2020 г., 15:00–16:30", "Дата уже прошла",
    "Напоминание — за 1 ч", "Описание — Взять полис", "Календарь — Личный · me@example.com", "В это время уже есть «Созвон», 15:30–17:00"] });
  const receipt = await applyCalendarChange("guest", await propose(), yes);
  const done = handler.withReceipt(row, receipt, proposal);
  expect(done.calendarProposals).toBeUndefined();
  expect(rowReceipts(done)[0].handler.presentReceipt(receipt)).toEqual({ undoable: true, undone: false, undoLabel: "Убрать из календаря", text: "Добавлено в календарь\n«Стоматолог»\nпятница, 8 января 2027 г., 15:00–16:00" });
  expect(handler.presentReceipt({ action: "create", state: "unknown", title: "Стоматолог" })).toMatchObject({ undoable: false });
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

const seen = async (n = 0): Promise<PhoneEvent> => {
  const page = await readCalendarPage("guest", { from: "2027-01-01T00:00", before: "2027-02-01T00:00" }, 0, 50);
  if ("rejected" in page) throw new Error(page.rejected);
  return page.events[n];
};
const stored = (more: object = {}) => mockStore("1", { title: "Стоматолог", startDate: new Date(at("2027-01-08T15:00")), endDate: new Date(at("2027-01-08T16:00")), allDay: false, alarms: [{ relativeOffset: -60 }], ...more });
const change = async (more: Partial<EventFields>, event?: PhoneEvent) => {
  const was = event ?? await seen();
  const p = await previewCalendarChange("guest", { action: "update", event: was, fields: { ...fields(), ...more } });
  if ("rejected" in p) throw new Error(p.rejected);
  return p;
};
test("a move writes only what changed, and undo returns the earlier fields", async () => {
  stored({ location: "Садовая, 12" }); stored({ title: "Созвон", startDate: new Date(at("2027-01-08T16:30")), endDate: new Date(at("2027-01-08T18:00")) });
  const moved = { start: at("2027-01-08T16:00"), end: at("2027-01-08T17:00"), location: "Садовая, 12" };
  const p = await change(moved);
  expect(p.overlaps).toEqual([{ calendarId: "1", title: "Созвон", start: "2027-01-08T16:30", end: "2027-01-08T18:00" }]);
  const [{ handler }] = rowProposals({ id: "a", role: "assistant", text: "", calendarProposals: [p] });
  expect(handler.present(p)).toMatchObject({ heading: "Изменить событие?", confirmLabel: "Изменить", lines: ["Стоматолог", "Время. Было — пятница, 8 января 2027 г., 15:00–16:00",
    "Время. Станет — пятница, 8 января 2027 г., 16:00–17:00", "Календарь — Личный · me@example.com", "В это время уже есть «Созвон», 16:30–18:00"] });
  const receipt = await applyCalendarChange("guest", p, yes);
  expect(receipt).toMatchObject({ action: "update", state: "verified", event: moved, before: { start: at("2027-01-08T15:00"), reminders: [60] } });
  expect(mockPhone.updates).toEqual([{ details: { startDate: new Date(moved.start).toISOString(), endDate: new Date(moved.end).toISOString() }, nullableFields: [] }]);
  expect(validCalendarReceipt(JSON.parse(JSON.stringify(receipt)))).toBe(true);
  expect(handler.presentReceipt(receipt)).toMatchObject({ undoable: true, undoLabel: "Вернуть как было", text: "Событие изменено\n«Стоматолог»\nпятница, 8 января 2027 г., 16:00–17:00" });
  mockPhone.events[0].notes = "Новое";
  await expect(undoCalendarChange("guest", receipt, yes)).rejects.toThrow("уже изменено");
  mockPhone.events[0].notes = null;
  const undone = await undoCalendarChange("guest", receipt, yes);
  expect(await seen()).toMatchObject({ start: at("2027-01-08T15:00"), end: at("2027-01-08T16:00") });
  expect(handler.presentReceipt(undone)).toMatchObject({ undoable: false, text: "Прежнее событие возвращено\n«Стоматолог»\nпятница, 8 января 2027 г., 15:00–16:00" });
});
test("cleared fields, reminders and a whole day reach the library in its own form", async () => {
  stored({ location: "Садовая", notes: "Полис" });
  await applyCalendarChange("guest", await change({ reminders: [], allDay: true, start: Date.UTC(2027, 0, 9), end: Date.UTC(2027, 0, 10) }), yes);
  expect(mockPhone.updates[0]).toEqual({ details: { startDate: "2027-01-09T00:00:00.000Z", endDate: "2027-01-10T00:00:00.000Z", allDay: true, timeZone: "UTC", endTimeZone: "UTC", location: null, notes: null, alarms: [] }, nullableFields: ["location", "notes"] });
  await expect(change({ location: "", reminders: [], allDay: true, start: Date.UTC(2027, 0, 9), end: Date.UTC(2027, 0, 10) })).rejects.toThrow("no_changes");
});
test("an event changed after the card, a silent failure and an error leave it as it is", async () => {
  const event = stored();
  const p = await change({ title: "Врач" });
  event.location = "Другое место";
  await expect(applyCalendarChange("guest", p, yes)).rejects.toThrow("уже изменено");
  event.location = null;
  for (const mode of ["silent", "lost"] as const) {
    mockPhone.mode = mode;
    await expect(applyCalendarChange("guest", p, yes)).rejects.toThrow("не изменил");
  }
  mockPhone.mode = "ok"; mockPhone.events = [];
  await expect(applyCalendarChange("guest", p, yes)).rejects.toThrow("не найдено");
});
test("one occurrence is removed by its start in milliseconds, the others stay; there is no way back", async () => {
  const series = { recurrenceRule: { frequency: "weekly" }, id: "7" };
  stored(series); stored({ ...series, startDate: new Date(at("2027-01-15T15:00")), endDate: new Date(at("2027-01-15T16:00")) });
  const event = await seen(1);
  const p = await previewCalendarChange("guest", { action: "delete", event }) as CalendarProposal;
  const [{ handler }] = rowProposals({ id: "a", role: "assistant", text: "", calendarProposals: [p] });
  expect(handler.present(p)).toMatchObject({ heading: "Удалить одно занятие?", danger: true, note: "Вернуть событие из PersAI не получится.",
    lines: ["Стоматолог", "пятница, 15 января 2027 г., 15:00–16:00", "Остальные занятия серии останутся", "Календарь — Личный · me@example.com"] });
  const receipt = await applyCalendarChange("guest", p, yes);
  expect(mockPhone.occurrences).toEqual([{ instanceStartDate: String(at("2027-01-15T15:00")) }]);
  expect(mockPhone.events.map(e => e.startDate)).toEqual([new Date(at("2027-01-08T15:00"))]);
  expect([validCalendarReceipt(receipt), handler.presentReceipt(receipt).undoable]).toEqual([true, false]);
  await expect(undoCalendarChange("guest", receipt, yes)).rejects.toThrow("Отмена недоступна");
  // A single event has no occurrences to choose from.
  mockPhone.events = []; stored();
  await applyCalendarChange("guest", await previewCalendarChange("guest", { action: "delete", event: await seen() }) as CalendarProposal, yes);
  expect([mockPhone.events, mockPhone.occurrences.length]).toEqual([[], 1]);
});
test("guests, a series and a changed occurrence are left to the calendar app", async () => {
  const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined as never);
  const refused = async (action: "update" | "delete") => { const event = await seen();
    const p = await previewCalendarChange("guest", action === "delete" ? { action, event } : { action, event, fields: { ...fields(), title: "Врач" } });
    return "rejected" in p ? p : undefined; };
  const event = stored({ getAttendees: async () => [{ email: "guest@example.com" }] });
  const guests = await refused("delete");
  expect(guests).toMatchObject({ rejected: "event_has_guests", open: { action: "open" } });
  expect(await applyCalendarChange("guest", guests!.open!, yes)).toMatchObject({ action: "open", state: "done" });
  expect(open).toHaveBeenLastCalledWith("content://com.android.calendar/events/1");
  Object.assign(event, { getAttendees: async () => [], recurrenceRule: { frequency: "weekly" } });
  const series = await refused("update");
  expect(series).toMatchObject({ rejected: "repeating_event" });
  await applyCalendarChange("guest", series!.open!, yes);
  expect(open).toHaveBeenLastCalledWith("content://com.android.calendar/time/" + at("2027-01-08T15:00"));
  Object.assign(event, { recurrenceRule: null, originalId: "5" });
  expect(await refused("delete")).toMatchObject({ rejected: "repeating_event" });
  mockPhone.calendars[0].allowsModifications = false;
  expect(await refused("delete")).toEqual({ rejected: "calendar_read_only" });
  open.mockRejectedValueOnce(new Error("no app"));
  await expect(applyCalendarChange("guest", series!.open!, yes)).rejects.toThrow("Не удалось открыть");
  expect(mockPhone.updates).toEqual([]);
  open.mockRestore();
});
