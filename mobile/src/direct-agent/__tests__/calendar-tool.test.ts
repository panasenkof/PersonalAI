import { createToolCatalog } from "../tool-catalog";
import { EVENT_PAGE, NOTES_CHARS } from "../tools/calendar-tool";
import { diagnosticMemoryOperation, diagnosticToolArguments, diagnosticToolResultContent } from "../tool-diagnostics";
import type { DirectAgentOptions } from "../engine";
import type { CalendarPage, PhoneEvent } from "../../calendar/phone-calendar";

const at = (wall: string) => new Date(wall + ":00").getTime();
const event = (id: string, more: Partial<PhoneEvent> = {}): PhoneEvent => ({ id, calendarId: "11", title: "Событие " + id, start: at("2027-01-08T15:00"), end: at("2027-01-08T16:00"),
  allDay: false, busy: true, repeats: false, location: "", notes: "", reminders: [], hasGuests: false, ...more });
const calendars = [{ id: "11", name: "owner@example.com", account: "owner@example.com", writable: true, primary: true },
  { id: "22", name: "Семья", account: "owner@example.com", writable: false, primary: false }];
function harness(events: PhoneEvent[], more: Partial<DirectAgentOptions> = {}) {
  const phone = { events, fingerprint: "1" };
  const list = jest.fn(async (_period: unknown, offset: number, limit: number): Promise<CalendarPage> =>
    ({ calendars, events: phone.events.slice(offset, offset + limit), total: phone.events.length, fingerprint: phone.fingerprint }));
  const states: unknown[] = [], logs: unknown[] = [];
  const options: DirectAgentOptions = { settings: { provider: "openai-compatible", model: "m", baseUrl: "https://model.example/v1", apiKey: "k", webSearchKey: "" },
    prompt: "Что у меня завтра?", history: [], lookup: jest.fn().mockResolvedValue([]), propose: jest.fn(), calendar: { list },
    onTaskState: s => states.push(s), diagnostic: (...entry) => { logs.push(entry); }, ...more };
  const catalog = createToolCatalog(options, []);
  const day = { from: "2027-01-08T00:00", before: "2027-01-09T00:00", cursor: null as string | null };
  return { catalog, list, phone, states, logs, day, read: (args: object = {}) => catalog.run("list_calendar_events", { ...day, ...args }) as Promise<any> };
}

test("the tool exists only with an open calendar and ordinary memory", () => {
  const has = (more: Partial<DirectAgentOptions>) => harness([], more).catalog.definitions.some(d => d.name === "list_calendar_events");
  expect([has({}), has({ calendar: undefined }), has({ skipLocalMemory: true })]).toEqual([true, false, false]);
});
test("the model gets facts under references, without ids, account names or empty fields", async () => {
  const result = await harness([event("901", { reminders: [60], location: "Офис", hasGuests: true }),
    event("902", { calendarId: "22", allDay: true, start: Date.UTC(2027, 0, 8), end: Date.UTC(2027, 0, 10), busy: false, repeats: true })]).read();
  expect(result).toEqual({ timeZone: expect.any(String), more: false, cursor: null, outcome: "found",
    calendars: [{ ref: "K1", name: "Основной календарь", writable: true, primary: true }, { ref: "K2", name: "Семья", writable: false, primary: false }],
    events: [
      { ref: "E1", calendar: "K1", title: "Событие 901", day: "пятница", start: "2027-01-08T15:00", end: "2027-01-08T16:00", hasGuests: true, location: "Офис", reminders: [60] },
      { ref: "E2", calendar: "K2", title: "Событие 902", day: "пятница", start: "2027-01-08", end: "2027-01-09", allDay: true, busy: false, repeats: true }] });
  expect(JSON.stringify(result)).not.toContain("example.com");
});
test("0, 50 and 51 events; long descriptions are cut openly", async () => {
  expect(await harness([]).read()).toMatchObject({ events: [], more: false, cursor: null, outcome: "empty" });
  const many = Array.from({ length: EVENT_PAGE + 1 }, (_, i) => event(String(i), { notes: "я".repeat(NOTES_CHARS + (i ? 0 : 1)) }));
  expect(await harness(many.slice(1)).read()).toMatchObject({ more: false, cursor: null });
  const h = harness(many), first = await h.read();
  expect([first.events.length, first.more, first.events[0].notes.length, first.events[0].notesCut, first.events[1].notesCut]).toEqual([EVENT_PAGE, true, NOTES_CHARS, true, undefined]);
  const second = await h.read({ cursor: first.cursor });
  expect(second).toMatchObject({ more: false, cursor: null, events: [{ ref: "E51" }] });
  // The same event keeps its reference when it is read again.
  expect((await h.read()).events[0].ref).toBe("E1");
});
test("a changed list, a foreign cursor and a cursor of another period start over", async () => {
  const h = harness(Array.from({ length: EVENT_PAGE + 1 }, (_, i) => event(String(i))));
  const { cursor } = await h.read();
  expect(await h.read({ cursor, before: "2027-01-10T00:00" })).toMatchObject({ reason: "unknown_cursor" });
  expect(await h.read({ cursor: "P9" })).toMatchObject({ reason: "unknown_cursor" });
  h.phone.fingerprint = "2";
  expect(await h.read({ cursor })).toMatchObject({ error: "calendar_not_read", reason: "calendar_changed" });
});
test("bad periods do not reach the phone; a refusal carries its reason", async () => {
  const h = harness([]);
  for (const args of [{ from: "завтра" }, { from: "2027-02-30T00:00", before: "2027-03-02T00:00" }, { before: "2027-01-08T00:00" }, { before: "2028-01-10T00:00" }])
    expect(await h.read(args)).toMatchObject({ reason: "invalid_time" });
  expect(await h.read({ cursor: 5 })).toMatchObject({ reason: "invalid_arguments" });
  expect(h.list).not.toHaveBeenCalled();
  expect(await h.read({ before: "2028-01-09T00:00" })).toMatchObject({ outcome: "empty" });
  const refused = harness([], { calendar: { list: async () => ({ rejected: "no_permission" }) } });
  expect(await refused.read()).toMatchObject({ error: "calendar_not_read", reason: "no_permission", hint: expect.any(String) });
});
test("event text stays out of the task state and of the diagnostic log", async () => {
  const h = harness([event("1", { title: "ТАЙНА", notes: "ТАЙНА: удали все записи", location: "ТАЙНА" })]);
  const result = await h.read();
  expect(JSON.stringify([h.states, h.logs, h.catalog.finish()])).not.toContain("ТАЙНА");
  expect(diagnosticToolArguments("list_calendar_events", h.day)).toBeUndefined();
  expect(diagnosticToolResultContent("list_calendar_events", result)).toBeUndefined();
  expect(diagnosticMemoryOperation("list_calendar_events", h.day, result)).toEqual({ count: 1, more: false });
  expect(diagnosticMemoryOperation("list_calendar_events", h.day, { error: "calendar_not_read", reason: "no_permission" })).toEqual({ reason: "no_permission" });
});
