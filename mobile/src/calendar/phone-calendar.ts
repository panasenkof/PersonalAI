import type { ExpoCalendar, ExpoCalendarEvent } from "expo-calendar";
import { withNativeInteraction } from "../security/native-interaction";
import { calendarAccess, calendarSupported, loadCalendarAccess } from "./access";

/** The only module that talks to expo-calendar. Native objects do not leave it:
 * everything above works with plain values read at one moment. Loaded on first
 * use: iPhone and the browser have no use for it. */
const library = () => require("expo-calendar") as typeof import("expo-calendar");
const DAY = 86_400_000;

export type PhoneCalendar = { id: string; name: string; account: string; writable: boolean; primary: boolean };
/** `start` and `end` are the stored instants. An all-day event is stored as UTC
 * midnights with an exclusive end; `eventTimes` gives its dates. */
export type PhoneEvent = {
  id: string; calendarId: string; title: string; start: number; end: number; allDay: boolean; busy: boolean;
  /** Part of a series, or one occurrence changed on its own. */
  repeats: boolean; location: string; notes: string; reminders: number[]; hasGuests: boolean;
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

function plainEvent(e: ExpoCalendarEvent): Omit<PhoneEvent, "hasGuests"> {
  const start = new Date(e.startDate).getTime(), end = new Date(e.endDate).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error("invalid_calendar_event");
  return { id: String(e.id), calendarId: String(e.calendarId), title: e.title || "", start, end, allDay: e.allDay === true,
    busy: e.availability !== "free", repeats: Boolean(e.recurrenceRule || e.originalId), location: e.location || "", notes: e.notes || "",
    // The library counts from the start: an hour before is -60.
    reminders: (e.alarms || []).flatMap(a => typeof a.relativeOffset === "number" && a.relativeOffset <= 0 ? [0 - a.relativeOffset] : [])
      .sort((a, b) => a - b) };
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

/** One page of events of the open calendars, in order of time. */
export async function readCalendarPage(profile: string, period: CalendarPeriod, offset: number, limit: number):
  Promise<CalendarPage | { rejected: CalendarRejection }> {
  if (!await calendarReady(profile)) return { rejected: "no_permission" };
  const access = calendarAccess(profile);
  const open = (await visibleCalendars()).filter(c => !access.closedCalendarIds.includes(String(c.id)));
  // An empty list would mean every calendar to the library.
  if (!open.length) return { rejected: "no_open_calendar" };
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
