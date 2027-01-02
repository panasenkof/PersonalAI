import { Linking } from "react-native";
import type { ExpoCalendar, ExpoCalendarEvent } from "expo-calendar";
import { withNativeInteraction } from "../security/native-interaction";
import { calendarAccess, calendarSupported, loadCalendarAccess } from "./access";

/** The only module that talks to expo-calendar. Native objects do not leave it:
 * everything above works with plain values read at one moment. Loaded on first
 * use: iPhone and the browser have no use for it. */
const library = () => require("expo-calendar") as typeof import("expo-calendar");
const DAY = 86_400_000;

export type PhoneCalendar = { id: string; name: string; account: string; writable: boolean; primary: boolean };
/** `until` is the last date on which the series may begin. */
export type RepeatRule = { every: "day" | "week" | "month" | "year"; interval: number; until?: string; count?: number };
/** What a card shows and a write is checked against. `start` and `end` are the
 * stored instants. An all-day event is stored as UTC midnights with an exclusive
 * end; `eventTimes` gives its dates. Reminders are minutes before the start. */
export type EventFields = { title: string; start: number; end: number; allDay: boolean; location: string; notes: string;
  reminders: number[]; rule?: RepeatRule };
export type PhoneEvent = EventFields & {
  id: string; calendarId: string; busy: boolean;
  /** Part of a series, or one occurrence changed on its own. */
  repeats: boolean; hasGuests: boolean;
};
export type CalendarRejection = "no_permission" | "no_open_calendar" | "calendar_changed";
export type CalendarPage = { calendars: PhoneCalendar[]; events: PhoneEvent[]; total: number; fingerprint: string };
/** Local wall time, `before` is not included. */
export type CalendarPeriod = { from: string; before: string };

const pad = (n: number, size = 2) => String(n).padStart(size, "0");
const date = (year: number, month: number, day: number) => pad(year, 4) + "-" + pad(month + 1) + "-" + pad(day);
export function localTime(ms: number): string {
  const d = new Date(ms);
  return date(d.getFullYear(), d.getMonth(), d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
}
const utcDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** What the owner sees in the calendar app: local times, or first and last dates. */
export function eventTimes({ start, end, allDay }: Pick<PhoneEvent, "start" | "end" | "allDay">): { start: string; end: string } {
  return allDay ? { start: utcDate(start), end: utcDate(Math.max(start, end - 1)) }
    : { start: localTime(start), end: localTime(end) };
}
/** Milliseconds of the wall time as if it were UTC, or undefined for a date that does not exist. */
export function wallTime(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return;
  const ms = Date.parse(value + ":00.000Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 16) === value ? ms : undefined;
}
/** A local time as an instant. Undefined for a time skipped by a clock change. */
export function localInstant(value: unknown): number | undefined {
  if (wallTime(value) === undefined) return;
  const ms = instant(value as string);
  return localTime(ms) === value ? ms : undefined;
}
const instant = (wall: string) => new Date(wall + ":00").getTime();

export async function calendarPermission(): Promise<boolean> {
  return calendarSupported() && (await library().getCalendarPermissions()).granted;
}
/** Android asks for reading and writing in one window. */
export async function requestCalendarPermission(): Promise<boolean> {
  if (!calendarSupported()) return false;
  const { requestCalendarPermissions } = library();
  return (await withNativeInteraction(() => requestCalendarPermissions(), { permissionPrompt: true })).granted;
}
/** Whether this turn may offer the calendar at all. Any doubt means no. */
export async function calendarReady(profile: string): Promise<boolean> {
  try {
    return calendarSupported() && (await loadCalendarAccess(profile)).enabled && await calendarPermission();
  } catch { return false; }
}

const plainCalendar = (c: ExpoCalendar): PhoneCalendar => ({ id: String(c.id), name: c.title || c.name || "Без названия",
  account: c.source?.name || c.ownerAccount || "", writable: c.allowsModifications === true, primary: c.isPrimary === true });
async function visibleCalendars() {
  // The system returns events only of the calendars shown in the calendar app.
  return (await library().getCalendars()).filter(c => c.isVisible !== false);
}
export const listPhoneCalendars = async (): Promise<PhoneCalendar[]> => (await visibleCalendars()).map(plainCalendar);

const EVERY = { daily: "day", weekly: "week", monthly: "month", yearly: "year" } as const;
const FREQUENCY = { day: "daily", week: "weekly", month: "monthly", year: "yearly" } as const;
function plainRule(rule: ExpoCalendarEvent["recurrenceRule"], allDay: boolean): RepeatRule | undefined {
  if (!rule) return;
  const until = rule.endDate ? new Date(rule.endDate).getTime() : undefined;
  return { every: EVERY[rule.frequency as keyof typeof EVERY], interval: rule.interval ?? 1,
    ...(until !== undefined ? { until: allDay ? utcDate(until) : localTime(until).slice(0, 10) } : {}),
    ...(rule.occurrence ? { count: rule.occurrence } : {}) };
}
function plainEvent(e: ExpoCalendarEvent): Omit<PhoneEvent, "hasGuests"> {
  const start = new Date(e.startDate).getTime(), end = new Date(e.endDate).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error("invalid_calendar_event");
  return { id: String(e.id), calendarId: String(e.calendarId), title: e.title || "", start, end, allDay: e.allDay === true,
    busy: e.availability !== "free", repeats: Boolean(e.recurrenceRule || e.originalId), location: e.location || "", notes: e.notes || "",
    // The library counts from the start: an hour before is -60.
    reminders: (e.alarms || []).flatMap(a => typeof a.relativeOffset === "number" && a.relativeOffset <= 0 ? [0 - a.relativeOffset] : [])
      .sort((a, b) => a - b),
    ...(e.recurrenceRule ? { rule: plainRule(e.recurrenceRule, e.allDay === true) } : {}) };
}
/** Someone besides the owner of the calendar takes part. Unreadable counts as yes. */
async function guests(event: ExpoCalendarEvent, owner?: string): Promise<boolean> {
  try {
    return (await event.getAttendees()).some(a => !owner || a.email?.toLowerCase() !== owner.toLowerCase());
  } catch { return true; }
}
/** An event that only touches a border of the period is outside it. */
function inside(e: Pick<PhoneEvent, "start" | "end" | "allDay">, { from, before }: CalendarPeriod): boolean {
  if (e.allDay) {
    const days = eventTimes(e);
    return days.end >= from.slice(0, 10) && days.start <= new Date(wallTime(before)! - 1).toISOString().slice(0, 10);
  }
  return e.start < instant(before) && (e.end > instant(from) || e.start >= instant(from));
}

type Open = { access: ReturnType<typeof calendarAccess>; calendars: ExpoCalendar[] } | { rejected: CalendarRejection };
async function openCalendars(profile: string): Promise<Open> {
  if (!await calendarReady(profile)) return { rejected: "no_permission" };
  const access = calendarAccess(profile);
  const calendars = (await visibleCalendars()).filter(c => !access.closedCalendarIds.includes(String(c.id)));
  return calendars.length ? { access, calendars } : { rejected: "no_open_calendar" };
}
export async function openPhoneCalendars(profile: string): Promise<PhoneCalendar[] | { rejected: CalendarRejection }> {
  const open = await openCalendars(profile);
  return "rejected" in open ? open : open.calendars.map(plainCalendar);
}

/** One page of events of the open calendars, in order of time. */
export async function readCalendarPage(profile: string, period: CalendarPeriod, offset: number, limit: number):
  Promise<CalendarPage | { rejected: CalendarRejection }> {
  const opened = await openCalendars(profile);
  // An empty list would mean every calendar to the library.
  if ("rejected" in opened) return opened;
  const { access, calendars: open } = opened;
  const { listEvents } = library();
  // All-day events live in UTC, up to 14 hours away from the local day.
  const found = (await listEvents(open.map(c => String(c.id)),
    new Date(instant(period.from) - DAY), new Date(instant(period.before) + DAY)))
    .filter(e => e.status !== "canceled").map(native => ({ native, event: plainEvent(native) }))
    .filter(({ event }) => inside(event, period))
    .sort((a, b) => a.event.start - b.event.start || (a.event.id < b.event.id ? -1 : a.event.id > b.event.id ? 1 : 0));
  const owners = new Map(open.map(c => [String(c.id), c.ownerAccount]));
  const events = await Promise.all(found.slice(offset, offset + limit).map(async ({ native, event }) =>
    ({ ...event, hasGuests: await guests(native, owners.get(event.calendarId)) })));
  // Access closed while the phone was reading must win.
  if (calendarAccess(profile) !== access) return { rejected: "calendar_changed" };
  return { calendars: open.map(plainCalendar), events, total: found.length,
    fingerprint: JSON.stringify(found.map(({ event: e }) => [e.calendarId, e.id, e.start, e.end, e.title])) };
}

export const fieldsOf = (e: EventFields): EventFields => ({ title: e.title, start: e.start, end: e.end, allDay: e.allDay,
  location: e.location, notes: e.notes, reminders: e.reminders, ...(e.rule ? { rule: e.rule } : {}) });
const fieldNames = { title: "название", start: "начало", end: "окончание", allDay: "режим «весь день»",
  location: "место", notes: "описание", reminders: "напоминания", repeat: "повтор", busy: "занятость" } as const;
export type CalendarDifference = keyof typeof fieldNames;
function differentFields(a: EventFields, b: EventFields): CalendarDifference[] {
  const changed: CalendarDifference[] = [];
  for (const key of ["title", "start", "end", "allDay", "location", "notes"] as const)
    if (a[key] !== b[key]) changed.push(key);
  if (a.reminders.length !== b.reminders.length || a.reminders.some((n, i) => n !== b.reminders[i])) changed.push("reminders");
  if (Boolean(a.rule) !== Boolean(b.rule) || a.rule?.every !== b.rule?.every || a.rule?.interval !== b.rule?.interval ||
      a.rule?.until !== b.rule?.until || a.rule?.count !== b.rule?.count) changed.push("repeat");
  return changed;
}
export const sameFields = (a: EventFields, b: EventFields) => !differentFields(a, b).length;
/** The calendar a confirmed action works with, checked again at the tap. */
async function writableCalendar(profile: string, id: string): Promise<ExpoCalendar> {
  const open = await openCalendars(profile);
  const calendar = "rejected" in open ? undefined : open.calendars.find(c => String(c.id) === id);
  if (!calendar) throw new Error("Доступ к этому календарю закрыт. Ничего не изменено.");
  if (!calendar.allowsModifications) throw new Error("Этот календарь доступен только для чтения. Ничего не изменено.");
  return calendar;
}
/** Events of one calendar as they stand now. An occurrence is found by its
 * start: a stored endless series has no end of its own. */
async function around(calendar: ExpoCalendar, { start, end }: Pick<EventFields, "start" | "end">) {
  return (await library().listEvents([String(calendar.id)], new Date(start - DAY), new Date(end + DAY)))
    .filter(e => e.status !== "canceled").map(native => ({ native, event: plainEvent(native) }));
}
const alarms = (reminders: number[]) => reminders.map(minutes => ({ relativeOffset: 0 - minutes, method: library().AlarmMethod.ALERT }));
const EXPIRED = "Действие устарело. Ничего не изменено.";
const writeFailures = {
  event_missing: "Событие не найдено на прежнюю дату и время. Проверьте синхронизацию календаря и поиск по названию.",
  event_changed: "Событие уже изменено. Проверьте его в календаре.",
  review_cancelled: "Событие оставлено в календаре.",
  guests_not_excluded: "Не удалось подтвердить, что у события нет других участников. Проверьте его в календаре.",
  update_not_applied: "Календарь не изменил событие. Проверьте его в календаре.",
  delete_not_applied: "Календарь не удалил событие. Проверьте его в календаре.",
};
/** Only the reason and field codes, never native errors or values, can enter diagnostics. */
export class CalendarWriteError extends Error {
  constructor(readonly reason: keyof typeof writeFailures, readonly changes: readonly CalendarDifference[] = []) {
    super(reason === "event_changed" && changes.length
      ? "Событие уже изменено. Проверьте в календаре " + changes.map(key => fieldNames[key]).join(", ") + "."
      : writeFailures[reason]);
  }
}

/** Creates one event and reads it back. The library reports the entered values,
 * and an error may come after the event is already stored. Undefined means that
 * the result is unknown: nothing is ever created a second time. */
export async function createPhoneEvent(profile: string, calendarId: string, fields: EventFields, active: () => boolean):
  Promise<PhoneEvent | undefined> {
  const calendar = await writableCalendar(profile, calendarId);
  const before = new Set((await around(calendar, fields)).map(({ event }) => event.id));
  if (!active()) throw new Error(EXPIRED);
  const { rule } = fields;
  const zone = fields.allDay ? "UTC" : Intl.DateTimeFormat().resolvedOptions().timeZone;
  let id: string | undefined;
  try {
    id = String((await calendar.createEvent({ title: fields.title, startDate: new Date(fields.start), endDate: new Date(fields.end),
      allDay: fields.allDay, timeZone: zone, endTimeZone: zone,
      ...(fields.location ? { location: fields.location } : {}), ...(fields.notes ? { notes: fields.notes } : {}),
      alarms: alarms(fields.reminders),
      ...(rule ? { recurrenceRule: { frequency: FREQUENCY[rule.every] as never, interval: rule.interval,
        ...(rule.count ? { occurrence: rule.count } : {}),
        // The last day is included: its end for timed events, its date for all-day ones.
        ...(rule.until ? { endDate: new Date(fields.allDay ? wallTime(rule.until + "T00:00")! : instant(rule.until + "T23:59")) } : {}) } } : {}),
    })).id);
  } catch { /* Look for it below. */ }
  try {
    const found = (await around(calendar, fields)).filter(({ event: e }) => e.start === fields.start && (id !== undefined ? e.id === id
      : !before.has(e.id) && e.title === fields.title && e.end === fields.end && e.allDay === fields.allDay));
    return found.length === 1 ? { ...found[0].event, hasGuests: false } : undefined;
  } catch { return undefined; }
}

type ReviewSettings = (calendar: PhoneCalendar, event: PhoneEvent, changes: CalendarDifference[]) => Promise<boolean>;
/** A new decision may cover changed settings when undoing creation. Never
 * write from the first read in that case, even if the owner agrees. */
async function unchanged(profile: string, expected: PhoneEvent, review?: ReviewSettings):
  Promise<{ calendar: ExpoCalendar; native: ExpoCalendarEvent }> {
  const calendar = await writableCalendar(profile, expected.calendarId);
  const found = (await around(calendar, expected)).find(({ event }) =>
    event.calendarId === expected.calendarId && event.id === expected.id && event.start === expected.start);
  if (!found) throw new CalendarWriteError("event_missing");
  const changes = differentFields(found.event, expected);
  if (found.event.repeats !== expected.repeats && !changes.includes("repeat")) changes.push("repeat");
  if (found.event.busy !== expected.busy) changes.push("busy");
  if (changes.length && (!review || changes.some(key => key !== "reminders" && key !== "busy")))
    throw new CalendarWriteError("event_changed", changes);
  if (expected.hasGuests || await guests(found.native, calendar.ownerAccount))
    throw new CalendarWriteError("guests_not_excluded");
  if (review && changes.length) {
    const now = { ...found.event, hasGuests: false };
    if (!await review(plainCalendar(calendar), now, changes)) throw new CalendarWriteError("review_cancelled");
    // Recheck identity, fields, guests and permissions. No second review on this tap.
    return unchanged(profile, now);
  }
  return { calendar, native: found.native };
}

/** Writes only the changed fields and reads the event back. Undefined: the result
 * is unknown. The library changes a whole series and is silent about a failure. */
export async function updatePhoneEvent(profile: string, expected: PhoneEvent, fields: EventFields, active: () => boolean):
  Promise<PhoneEvent | undefined> {
  if (expected.repeats || fields.rule) throw new Error("Повторяющееся событие меняется в приложении календаря.");
  const { calendar, native } = await unchanged(profile, expected);
  if (!active()) throw new Error(EXPIRED);
  const zone = fields.allDay ? "UTC" : Intl.DateTimeFormat().resolvedOptions().timeZone;
  // Expo 57's global listEvents returns raw Android objects. Use Expo's JS
  // wrapper to send ISO dates and the required list of explicitly cleared keys.
  await library().ExpoCalendarEvent.prototype.update.call(native, {
    ...(fields.title !== expected.title ? { title: fields.title } : {}),
    ...(fields.start !== expected.start || fields.end !== expected.end ? { startDate: new Date(fields.start), endDate: new Date(fields.end) } : {}),
    // Otherwise the event keeps its own zone.
    ...(fields.allDay !== expected.allDay ? { allDay: fields.allDay, timeZone: zone, endTimeZone: zone } : {}),
    ...(fields.location !== expected.location ? { location: fields.location || null } : {}),
    ...(fields.notes !== expected.notes ? { notes: fields.notes || (null as never) } : {}),
    ...(JSON.stringify(fields.reminders) !== JSON.stringify(expected.reminders) ? { alarms: alarms(fields.reminders) } : {}),
  }).catch(() => {});
  let now: PhoneEvent | undefined;
  try {
    const range = { start: Math.min(fields.start, expected.start), end: Math.max(fields.end, expected.end) };
    const found = (await around(calendar, range)).find(({ event }) => event.id === expected.id);
    if (found) now = { ...found.event, hasGuests: expected.hasGuests };
  } catch { return undefined; }
  if (now && sameFields(now, expected)) throw new CalendarWriteError("update_not_applied");
  return now;
}

/** Removes the event, or one occurrence of a series, then checks that it is gone.
 * Without an occurrence the library would remove the whole series. */
export async function removePhoneEvent(profile: string, expected: PhoneEvent, active: () => boolean, occurrence = false,
  review?: ReviewSettings): Promise<void> {
  const { calendar, native } = await unchanged(profile, expected, occurrence ? undefined : review);
  if (!active()) throw new Error(EXPIRED);
  // Android reads the start only as milliseconds in a string; a Date becomes ISO text.
  const target = occurrence ? native.getOccurrenceSync({ instanceStartDate: String(expected.start) }) : native;
  await target.delete().catch(() => {});
  if ((await around(calendar, expected)).some(({ event }) => event.id === expected.id && event.start === expected.start))
    throw new CalendarWriteError("delete_not_applied");
}

/** Shows the event in the calendar app. An occurrence is shown by its day: the
 * link to a series leads to its first event. */
export async function openPhoneEvent({ id, start, allDay, repeats }: PhoneEvent): Promise<void> {
  const day = allDay ? instant(utcDate(start) + "T12:00") : start;
  await Linking.openURL("content://com.android.calendar/" + (repeats ? "time/" + day : "events/" + id))
    .catch(() => { throw new Error("Не удалось открыть приложение календаря."); });
}
