import { localMemorySessionUnlocked } from "../local-memory/storage";
import { createPhoneEvent, eventTimes, fieldsOf, openPhoneCalendars, openPhoneEvent, readCalendarPage, removePhoneEvent, sameFields, updatePhoneEvent,
  type CalendarDifference, type CalendarRejection, type EventFields, type PhoneCalendar, type PhoneEvent, type RepeatRule } from "../calendar/phone-calendar";
import { EXPIRED_PREVIEW } from "./note-correction";
import type { ChatRow } from "./conversations";

export type CalendarAction = "create" | "update" | "delete";
/** A change of the phone calendar that waits for the owner's tap. `open`: PersAI
 * does not change this event itself and shows it in the calendar app. */
export type CalendarProposal = { action: CalendarAction | "open"; calendar: PhoneCalendar; fields: EventFields;
  /** The event as it was read. Absent only for a new one. */
  event?: PhoneEvent;
  /** Busy events at the same time, as the card and the model show them. */
  overlaps: { calendarId: string; title: string; start: string; end: string }[] };
/** What was read back after the write; `before` lets a change be undone. `unknown`:
 * the phone did not say what is stored now. `done`: removed or opened, no way back. */
export type CalendarReceipt =
  { action: "create" | "update"; state: "verified" | "differs"; event: PhoneEvent; before?: EventFields; undone?: true } |
  { action: "create" | "update"; state: "unknown"; title: string } | { action: "delete" | "open"; state: "done"; title: string; when: string };
export type CalendarRequest = { action: "create"; calendarId: string | null; fields: EventFields } |
  { action: "update"; event: PhoneEvent; fields: EventFields } | { action: "delete"; event: PhoneEvent };
export type ChangeRejection = CalendarRejection | "calendar_read_only" | "choose_calendar" | "event_has_guests" | "repeating_event" | "no_changes";
const SHOWN_OVERLAPS = 5;

type Preview = CalendarProposal | { rejected: ChangeRejection; calendars?: PhoneCalendar[]; open?: CalendarProposal };
export async function previewCalendarChange(profile: string, request: CalendarRequest): Promise<Preview> {
  const open = await openPhoneCalendars(profile);
  if ("rejected" in open) return open;
  const event = request.action === "create" ? undefined : request.event;
  const calendarId = request.action === "create" ? request.calendarId : request.event.calendarId;
  const writable = open.filter(c => c.writable), primary = writable.filter(c => c.primary);
  if (calendarId !== null && !open.some(c => c.id === calendarId)) return { rejected: "calendar_changed" };
  if (!writable.length || (calendarId !== null && !writable.some(c => c.id === calendarId))) return { rejected: "calendar_read_only" };
  const calendar = calendarId !== null ? writable.find(c => c.id === calendarId)
    : writable.length === 1 ? writable[0] : primary.length === 1 ? primary[0] : undefined;
  if (!calendar) return { rejected: "choose_calendar", calendars: writable };
  if (event) {
    const elsewhere = (rejected: ChangeRejection): Preview => ({ rejected, open: Object.freeze({ action: "open", calendar, fields: event, event, overlaps: [] }) });
    if (event.hasGuests) return elsewhere("event_has_guests");
    // One occurrence of a series can be removed. One already changed on its own has no rule.
    if (event.repeats && !(request.action === "delete" && event.rule)) return elsewhere("repeating_event");
  }
  if (request.action === "delete") return Object.freeze({ action: "delete", calendar, fields: request.event, event, overlaps: [] });
  const { action, fields } = request;
  if (event && sameFields(event, fields)) return { rejected: "no_changes" };
  const moved = !event || event.start !== fields.start || event.end !== fields.end || event.allDay !== fields.allDay;
  const near = moved ? await overlapping(profile, fields) : [];
  if ("rejected" in near) return near;
  return Object.freeze({ action, calendar, fields, ...(event ? { event } : {}),
    overlaps: near.filter(e => e.busy && !(event && e.id === event.id && e.calendarId === event.calendarId)).slice(0, SHOWN_OVERLAPS)
      .map(e => ({ calendarId: e.calendarId, title: titleText(e), ...eventTimes(e) })) });
}
async function overlapping(profile: string, fields: EventFields) {
  const times = eventTimes(fields);
  const nextDay = () => new Date(fields.end).toISOString().slice(0, 10) + "T00:00";
  const near = await readCalendarPage(profile, fields.allDay ? { from: times.start + "T00:00", before: nextDay() }
    : { from: times.start, before: times.end }, 0, 50);
  return "rejected" in near ? near : near.events;
}

function allowed(current?: () => boolean) {
  const active = () => Boolean(current?.() && localMemorySessionUnlocked());
  if (!active()) throw new Error("Действие устарело. Ничего не изменено.");
  return active;
}
export async function applyCalendarChange(profile: string, { action, calendar, fields, event: was }: CalendarProposal, current?: () => boolean): Promise<CalendarReceipt> {
  const active = allowed(current), title = titleText(fields), done = { state: "done", title, when: whenText(fields) } as const;
  if (action === "open") { await openPhoneEvent(was!); return { action, ...done }; }
  if (action === "delete") { await removePhoneEvent(profile, was!, active, was!.repeats); return { action, ...done }; }
  const event = action === "update" ? await updatePhoneEvent(profile, was!, fields, active) : await createPhoneEvent(profile, calendar.id, fields, active);
  return event ? { action, state: sameFields(event, fields) ? "verified" : "differs", event, ...(was ? { before: fieldsOf(was) } : {}) }
    : { action, state: "unknown", title };
}
export type CalendarUndoReview = { heading: string; confirmLabel: string; body: string; changes: readonly CalendarDifference[] };
export async function undoCalendarChange(profile: string, receipt: CalendarReceipt, current?: () => boolean,
  review?: (info: CalendarUndoReview) => Promise<boolean>): Promise<CalendarReceipt> {
  const active = allowed(current);
  if (!("event" in receipt) || receipt.undone || !validCalendarReceipt(receipt)) throw new Error("Отмена недоступна.");
  if (receipt.action === "create") {
    const was = receipt.event;
    await removePhoneEvent(profile, was, active, false,
      review && receipt.state === "verified" && (!was.repeats || was.rule) ? async (calendar, now, changes) =>
        active() && await review(undoReview(calendar, was, now, changes)) && active() : undefined);
  } else {
    const now = await updatePhoneEvent(profile, receipt.event, receipt.before!, active);
    if (!now || !sameFields(now, receipt.before!)) throw new Error("Не удалось проверить, вернулось ли событие. Откройте календарь.");
  }
  return { ...receipt, undone: true };
}

const text = (v: unknown) => typeof v === "string";
const validFields = (f: any) => Boolean(f) && [f.title, f.location, f.notes].every(text) && [f.start, f.end].every(Number.isSafeInteger) &&
  typeof f.allDay === "boolean" && Array.isArray(f.reminders) && f.reminders.every(Number.isSafeInteger) && (f.rule === undefined || typeof f.rule?.every === "string");
/** A receipt restored from the encrypted history or a backup. On another phone the
 * same id may belong to another event: the fields are compared before any undo. */
export function validCalendarReceipt(value: unknown): value is CalendarReceipt {
  const r = value as any, e = r?.event;
  if (r?.state === "done") return (r.action === "delete" || r.action === "open") && text(r.title) && text(r.when);
  if (r?.action !== "create" && r?.action !== "update") return false;
  if (r.state === "unknown") return text(r.title);
  return (r.state === "verified" || r.state === "differs") && (r.undone === undefined || r.undone === true) && validFields(e) &&
    [e.id, e.calendarId].every(text) && [e.busy, e.repeats, e.hasGuests].every((v: unknown) => typeof v === "boolean") &&
    (r.action === "create" ? r.before === undefined : validFields(r.before));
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

export const titleText = ({ title }: { title: string }) => title || "Без названия";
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
const reminders = (f: EventFields) => f.reminders.length ? f.reminders.map(reminderText).join(", ") : "нет";
function undoReview(calendar: PhoneCalendar, was: PhoneEvent, now: PhoneEvent, changes: CalendarDifference[]): CalendarUndoReview {
  const confirmLabel = now.repeats ? "Удалить всю серию" : "Удалить событие";
  const busy = (f: PhoneEvent) => f.busy ? "занят" : "свободен";
  const body = [
    "«" + titleText(now) + "»", whenText(now), ...(now.rule ? [repeatText(now.rule)] : []),
    "Календарь — " + calendarName(calendar), "",
    "После создания изменились настройки.",
    ...(changes.includes("reminders") ? ["Напоминания — " + reminders(was) + " → " + reminders(now)] : []),
    ...(changes.includes("busy") ? ["Занятость — " + busy(was) + " → " + busy(now)] : []), "",
    now.repeats ? "Будут удалены все повторения. Вернуть их из PersAI не получится." : "Вернуть событие из PersAI не получится.",
  ].join("\n");
  return { heading: confirmLabel + "?", confirmLabel, body, changes };
}
/** Only the changed fields, in pairs. */
export function changeLines(was: EventFields, now: EventFields): string[] {
  return ([["Название", titleText], ["Время", whenText], ["Место", f => f.location || "нет"], ["Описание", f => f.notes || "нет"], ["Напоминание", reminders]] as
    [string, (f: EventFields) => string][]).flatMap(([name, show]) => show(was) === show(now) ? [] : [name + ". Было — " + show(was), name + ". Станет — " + show(now)]);
}
