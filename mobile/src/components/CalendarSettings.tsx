import React, { useCallback, useRef, useState } from "react";
import { Linking, Switch, Text, View } from "react-native";
import { loadCalendarAccess, saveCalendarAccess, useCalendarAccess, type CalendarAccess } from "../calendar/access";
import { calendarPermission, listPhoneCalendars, requestCalendarPermission } from "../calendar/phone-calendar";
import { NebulaAction } from "../design/nebula/components";
import { useProfile } from "../profile/ProfileContext";
import { Card, Copy } from "../setup/Surface";
import { useLocalRead } from "../setup/useLocalRead";
import { useTheme } from "../theme";

/** The phone side of the calendar: what is saved, what Android allows, what there is. */
async function readCalendars(profile: string) {
  await loadCalendarAccess(profile);
  const granted = await calendarPermission();
  return { granted, calendars: granted ? await listPhoneCalendars() : [] };
}

export function CalendarSettings() {
  const profile = useProfile(), access = useCalendarAccess(profile);
  const { data, failed, refresh } = useLocalRead(readCalendars);
  const [saving, setSaving] = useState<"access" | "selection">();
  const busy = !!saving;
  // The assistant temporarily loses access during a write. Keep the list mounted
  // when changing one calendar so the parent ScrollView keeps its position.
  const showEnabled = access.enabled || saving === "selection";
  const [problem, setProblem] = useState<"denied" | "unsaved">();
  const working = useRef(false);
  const change = useCallback(async (next: CalendarAccess) => {
    if (working.current) return;
    working.current = true;
    setSaving(access.enabled && next.enabled ? "selection" : "access");
    setProblem(undefined);
    try {
      if (next.enabled && !access.enabled && !await requestCalendarPermission()) { setProblem("denied"); return; }
      await saveCalendarAccess(profile, next);
      if (!data?.granted) refresh();
    } catch { setProblem("unsaved"); }
    finally { working.current = false; setSaving(undefined); }
  }, [profile, access.enabled, data?.granted, refresh]);
  const blocked = problem === "denied" || (access.enabled && data?.granted === false);
  return <>
    <Card hero icon="calendar" title="Доступ помощника">
      <Copy>Помощник сможет читать события. Названия, время, место и описание уйдут выбранному сервису ИИ, когда они нужны для ответа. Список участников не передаётся.</Copy>
      <Toggle label="Доступ к календарю" value={showEnabled} disabled={busy || !data}
        onChange={enabled => void change({ ...access, enabled })} />
      {failed && <><Copy alert>Не удалось проверить доступ к календарю.</Copy><NebulaAction label="Повторить проверку" onPress={refresh} /></>}
      {problem === "unsaved" && <Copy alert>Не удалось сохранить выбор. Пока календарь закрыт для помощника.</Copy>}
      {blocked && <><Copy alert>Android не разрешил доступ к календарю. Разрешите «Календарь» в настройках телефона.</Copy>
        <NebulaAction label="Открыть настройки телефона" onPress={() => void Linking.openSettings().catch(() => {})} /></>}
    </Card>
    {showEnabled && data?.granted && <Card icon="list" title="Какие календари открыты">
      {data.calendars.length ? <Copy>Закрытый календарь помощник не видит. В самом телефоне ничего не меняется.</Copy>
        : <Copy>В приложении календаря не показан ни один календарь.</Copy>}
      {data.calendars.map(c => {
        const others = access.closedCalendarIds.filter(id => id !== c.id);
        return <Toggle key={c.id} label={c.name} detail={c.account === c.name ? undefined : c.account} disabled={busy} value={others.length === access.closedCalendarIds.length}
          onChange={open => void change({ enabled: true, closedCalendarIds: open ? others : [...others, c.id] })} />;
      })}
    </Card>}
  </>;
}

function Toggle({ label, detail, value, disabled, onChange }: { label: string; detail?: string; value: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  const t = useTheme();
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 48 }}>
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={{ color: t.text, fontSize: 16 }}>{label}</Text>
      {detail ? <Text style={{ color: t.muted, fontSize: 14 }}>{detail}</Text> : null}
    </View>
    <Switch accessibilityLabel={detail ? label + " · " + detail : label} hitSlop={{ top: 10, bottom: 10, left: 4, right: 4 }}
      disabled={disabled} value={value} onValueChange={onChange} />
  </View>;
}
