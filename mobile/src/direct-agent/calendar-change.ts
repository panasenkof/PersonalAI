import { localMemorySessionUnlocked } from "../local-memory/storage";
import { createPhoneEvent, eventTimes, openPhoneCalendars, readCalendarPage, removePhoneEvent, sameFields,
  type CalendarRejection, type EventFields, type PhoneCalendar, type PhoneEvent, type RepeatRule } from "../calendar/phone-calendar";
import { EXPIRED_PREVIEW } from "./note-correction";
import type { ChatRow } from "./conversations";

/** A change of the phone calendar that waits for the owner's tap. */
export type CalendarProposal = { calendar: PhoneCalendar; fields: EventFields;
  /** Busy events at the same time, as the card and the model show them. */
  overlaps: { title: string; start: string; end: string }[] };
/** What was read back after the write. `unknown`: the phone did not say whether the event exists. */
export type CalendarReceipt = { state: "verified" | "differs"; event: PhoneEvent; undone?: true } |
  { state: "unknown"; title: string };
export type CalendarRequest = { calendarId: string | null; fields: EventFields };
export type ChangeRejection = CalendarRejection | "calendar_read_only" | "choose_calendar";
const SHOWN_OVERLAPS = 5;

export async function previewCalendarChange(profile: string, { calendarId, fields }: CalendarRequest):
  Promise<CalendarProposal | { rejected: ChangeRejection; calendars?: PhoneCalendar[] }> {
  const open = await openPhoneCalendars(profile);
  if ("rejected" in open) return open;
  const writable = open.filter(c => c.writable), primary = writable.filter(c => c.primary);
  if (calendarId !== null && !open.some(c => c.id === calendarId)) return { rejected: "calendar_changed" };
  if (!writable.length || (calendarId !== null && !writable.some(c => c.id === calendarId))) return { rejected: "calendar_read_only" };
  const calendar = calendarId !== null ? writable.find(c => c.id === calendarId)
    : writable.length === 1 ? writable[0] : primary.length === 1 ? primary[0] : undefined;
  if (!calendar) return { rejected: "choose_calendar", calendars: writable };
  const times = eventTimes(fields);
  const nextDay = () => new Date(fields.end).toISOString().slice(0, 10) + "T00:00";
  const near = await readCalendarPage(profile, fields.allDay ? { from: times.start + "T00:00", before: nextDay() }
    : { from: times.start, before: times.end }, 0, 50);
  if ("rejected" in near) return near;
  return Object.freeze({ calendar, fields, overlaps: near.events.filter(e => e.busy).slice(0, SHOWN_OVERLAPS)
    .map(e => ({ title: e.title, ...eventTimes(e) })) });
}

function allowed(current?: () => boolean) {
  const active = () => Boolean(current?.() && localMemorySessionUnlocked());
  if (!active()) throw new Error("Действие устарело. Ничего не изменено.");
  return active;
}
export async function applyCalendarChange(profile: string, { calendar, fields }: CalendarProposal, current?: () => boolean): Promise<CalendarReceipt> {
  const event = await createPhoneEvent(profile, calendar.id, fields, allowed(current));
  return event ? { state: sameFields(event, fields) ? "verified" : "differs", event } : { state: "unknown", title: fields.title };
}
export async function undoCalendarChange(profile: string, receipt: CalendarReceipt, current?: () => boolean): Promise<CalendarReceipt> {
  const active = allowed(current);
  if (receipt.state === "unknown" || receipt.undone || !validCalendarReceipt(receipt)) throw new Error("Отмена недоступна.");
  await removePhoneEvent(profile, receipt.event, active);
  return { ...receipt, undone: true };
}

const text = (v: unknown) => typeof v === "string";
/** A receipt restored from the encrypted history or a backup. On another phone the
 * same id may belong to another event: the fields are compared before any undo. */
export function validCalendarReceipt(value: unknown): value is CalendarReceipt {
  const r = value as any, e = r?.event;
  if (r?.state === "unknown") return text(r.title);
  return (r?.state === "verified" || r?.state === "differs") && (r.undone === undefined || r.undone === true) && Boolean(e) &&
    [e.id, e.calendarId, e.title, e.location, e.notes].every(text) && [e.start, e.end].every(Number.isSafeInteger) &&
    [e.allDay, e.busy, e.repeats, e.hasGuests].every(v => typeof v === "boolean") &&
    Array.isArray(e.reminders) && e.reminders.every(Number.isSafeInteger) && (e.rule === undefined || typeof e.rule?.every === "string");
}

/** A card is never restored: after a restart the owner asks again. */
export function withoutCalendarCard(row: ChatRow, proposal?: CalendarProposal): ChatRow {
  const { calendarProposals, ...rest } = row;
  const left = proposal ? calendarProposals?.filter(p => p !== proposal) : [];
  return left?.length ? { ...rest, calendarProposals: left } : rest;
}
export function expireCalendarCards(row: ChatRow): ChatRow {
  if (!row.calendarProposals?.length) return row;
  const rest = withoutCalendarCard(row);
  return rest.text.endsWith(EXPIRED_PREVIEW) ? rest : { ...rest, text: rest.text + EXPIRED_PREVIEW };
}

const day = (ms: number, allDay: boolean) => new Date(ms).toLocaleDateString("ru-RU",
  { weekday: "long", day: "numeric", month: "long", year: "numeric", ...(allDay ? { timeZone: "UTC" } : {}) });
export function whenText({ start, end, allDay }: Pick<EventFields, "start" | "end" | "allDay">): string {
  const last = allDay ? Math.max(start, end - 1) : end, times = eventTimes({ start, end, allDay });
  const first = day(start, allDay), until = day(last, allDay);
  if (allDay) return first === until ? first + ", весь день" : first + " — " + until + ", целые дни";
  const [from, to] = [times.start.slice(11), times.end.slice(11)];
  return first === until ? first + ", " + from + "–" + to : first + ", " + from + " — " + until + ", " + to;
}
export function reminderText(minutes: number): string {
  if (!minutes) return "в момент начала";
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60), rest = minutes % 60;
  return "за " + [days && days + " дн.", hours && hours + " ч", rest && rest + " мин"].filter(Boolean).join(" ");
}
const EVERY = { day: ["каждый день", "дн."], week: ["каждую неделю", "нед."], month: ["каждый месяц", "мес."], year: ["каждый год", "г."] } as const;
export function repeatText({ every, interval, until, count }: RepeatRule): string {
  return (interval === 1 ? EVERY[every][0] : "раз в " + interval + " " + EVERY[every][1]) +
    (until ? ", до " + new Date(until + "T00:00:00Z").toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) + " включительно"
      : count ? ", всего " + count : ", без даты окончания");
}
export const calendarName = ({ name, account }: PhoneCalendar) => name + (account && account !== name ? " · " + account : "");
