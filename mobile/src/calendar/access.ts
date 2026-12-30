import { useEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

/** Whether the assistant may read the phone calendar, and which calendars the
 * owner closed to it. A device-profile preference like transfer-prompts: it is
 * not in the backup, and until it is read the calendar is closed. */
export type CalendarAccess = Readonly<{ enabled: boolean; closedCalendarIds: readonly string[] }>;
export const calendarSupported = () => Platform.OS === "android";
export const CALENDAR_OFF: CalendarAccess = Object.freeze({ enabled: false, closedCalendarIds: Object.freeze([]) as readonly string[] });

const key = (profile: string) => {
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(profile)) throw new Error("invalid_local_profile");
  return "pia.calendar.access.v1." + profile;
};
const current = new Map<string, CalendarAccess>();
const listeners = new Set<() => void>();
const publish = (profile: string, access: CalendarAccess) => {
  current.set(profile, access);
  listeners.forEach(listener => listener());
};
function parsed(saved: string | null): CalendarAccess {
  if (saved === null) return CALENDAR_OFF;
  const value = JSON.parse(saved) as Partial<CalendarAccess> | null;
  if (typeof value?.enabled !== "boolean" || !Array.isArray(value.closedCalendarIds) ||
      !value.closedCalendarIds.every(id => typeof id === "string")) throw new Error("invalid_calendar_access");
  return { enabled: value.enabled, closedCalendarIds: value.closedCalendarIds };
}

/** The choice in force now. A change applies to the very next read. */
export const calendarAccess = (profile: string): CalendarAccess => current.get(profile) ?? CALENDAR_OFF;
/** A calendar behind an earlier answer. The origin is the message it was inherited
 * from, as with the notes behind an answer. */
export type CalendarSource = { id: string; originRowId?: string };
/** An answer on a calendar that is closed now is not sent to the model again. */
export function calendarsClosed(profile: string, sources: readonly CalendarSource[]): boolean {
  const { enabled, closedCalendarIds } = calendarAccess(profile);
  return !enabled || !sources.length || sources.some(({ id }) => closedCalendarIds.includes(id));
}
/** Saved sources. A damaged list counts as an unknown calendar and is never sent. */
export function parseCalendarSources(raw: unknown): CalendarSource[] | undefined {
  if (raw === undefined) return;
  const text = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 128;
  if (!Array.isArray(raw) || !raw.length || !raw.every(s => text(s?.id) && (s.originRowId === undefined || text(s.originRowId)))) return [];
  return raw.map(({ id, originRowId }) => ({ id, ...(originRowId ? { originRowId } : {}) }));
}
/** Throws when the saved choice cannot be read: the caller must not replace a
 * list of closed calendars it has never seen. */
export async function loadCalendarAccess(profile: string): Promise<CalendarAccess> {
  if (!current.has(profile)) {
    const saved = parsed(await SecureStore.getItemAsync(key(profile)));
    if (!current.has(profile)) publish(profile, saved);
  }
  return calendarAccess(profile);
}
/** A failed write leaves the calendar closed for this session. */
export async function saveCalendarAccess(profile: string, access: CalendarAccess): Promise<void> {
  publish(profile, { ...access, enabled: false });
  await SecureStore.setItemAsync(key(profile), JSON.stringify(access));
  publish(profile, access);
}
export async function resetCalendarAccess(profile: string): Promise<void> {
  publish(profile, CALENDAR_OFF);
  await SecureStore.deleteItemAsync(key(profile));
}
export function useCalendarAccess(profile: string): CalendarAccess {
  useEffect(() => { void loadCalendarAccess(profile).catch(() => {}); }, [profile]);
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => calendarAccess(profile), () => calendarAccess(profile));
}
