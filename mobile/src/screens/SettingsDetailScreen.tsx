import { useFocusEffect, useNavigation, useRoute } from "@react-navigation/native";
import type { RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useHeaderHeight } from "@react-navigation/elements";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import React, { useCallback, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Switch, Text, View } from "react-native";
import type { RootStackParams } from "../navigation";
import { localMemorySessionUnlocked } from "../local-memory/storage";
import { useProfile } from "../profile/ProfileContext";
import { useTheme } from "../theme";
import { loadDirectConnections, loadHistoryRecipients, saveHistoryGrant, type HistoryRecipients, type DirectConnection } from "../direct-agent/settings";
import { MediaSettings } from "../media/MediaSettings";
import { ChatAppearanceSettings } from "../components/ChatAppearanceSettings";
import { VoiceModelCard } from "../components/VoiceModelCard";
import { SmartSearchCard } from "../components/SmartSearchCard";
import { AgentLimitsCard } from "../components/AgentLimitsCard";
import { VisionModelCard } from "../components/VisionModelCard";
import { PhotoResultsSettings } from "../components/PhotoResultsSettings";
import { NebulaAction, NebulaSection } from "../design/nebula/components";
import { nebulaSpacing, nebulaTypography } from "../design/nebula/tokens";

export type SettingsTopic = "appearance" | "voice" | "smart-search" | "limits" | "photos" | "media";

export function SettingsDetailScreen() {
  const route = useRoute<RouteProp<RootStackParams, "SettingsDetail">>();
  return <SettingsDetailContent topic={route.params.topic} />;
}

/** Historical camera/photo-search route uses the SAME owner, not a duplicate model editor. */
export function PhotoSearchSettingsScreen() {
  return <SettingsDetailContent topic="photos" />;
}

function SettingsDetailContent({ topic }: { topic: SettingsTopic }) {
  const profile = useProfile();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParams>>();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const header = useHeaderHeight();
  const [connections, setConnections] = useState<DirectConnection[]>([]);
  const [mediaState, setMediaState] = useState<"loading" | "ready" | "error">("loading");

  useFocusEffect(useCallback(() => {
    if (topic !== "media") return;
    let active = true;
    setConnections([]);
    setMediaState("loading");
    if (!profile) { setMediaState("error"); return; }
    void loadDirectConnections(profile).then(saved => {
      if (active) { setConnections(saved.connections); setMediaState("ready"); }
    }).catch(() => { if (active) setMediaState("error"); });
    return () => { active = false; };
  }, [profile, topic]));

  return <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }}
    behavior={Platform.OS === "ios" ? "padding" : "height"} keyboardVerticalOffset={Platform.OS === "ios" ? header : 0}>
    <ScrollView testID="settings-detail" style={{ flex: 1 }}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      contentContainerStyle={{ padding: nebulaSpacing.md, gap: nebulaSpacing.sm,
        paddingBottom: insets.bottom + nebulaSpacing.xl }}>
      {topic === "appearance" ? <ChatAppearanceSettings /> : null}
      {topic === "voice" ? <VoiceModelCard /> : null}
      {topic === "smart-search" ? <>
        {profile ? <HistoryAccess key={profile} profile={profile} onConnect={()=>navigation.navigate("ModelConnections")} /> : null}
        <SmartSearchCard defaultOpen />
      </> : null}
      {topic === "limits" ? <AgentLimitsCard key={profile} defaultOpen title="Лимит обращений" /> : null}
      {topic === "photos" ? <>
        <VisionModelCard defaultOpen />
        <PhotoResultsSettings key={profile} defaultOpen />
      </> : null}
      {topic === "media" ? <NebulaSection title="Распознавание файлов">
        {mediaState === "ready" && profile && connections.length > 0
          ? <MediaSettings profile={profile} connections={connections} />
          : <Text accessibilityLiveRegion="polite"
              style={{ color: t.muted, ...nebulaTypography.label }}>
              {mediaState === "loading" ? "Загружаю подключения…" :
                mediaState === "error" ? "Не удалось прочитать подключения." :
                "Сначала настройте хотя бы одно подключение модели."}
            </Text>}
        {(mediaState === "error" || (mediaState === "ready" && !connections.length))
          ? <NebulaAction icon="cpu" label="Открыть модели и подключения"
              onPress={() => navigation.navigate("ModelConnections")} />
          : null}
      </NebulaSection> : null}
    </ScrollView>
  </KeyboardAvoidingView>;
}


function HistoryAccess({profile,onConnect}:{profile:string;onConnect:()=>void}) {
  const t=useTheme();
  const [view,setView]=useState<HistoryRecipients>();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const request=useRef(0);
  const saving=useRef(false);
  const refresh=useCallback(async()=>{
    const version=++request.current;
    setError(""); setView(undefined); setBusy(true);
    try {
      const result=await loadHistoryRecipients(profile);
      if(version===request.current)setView(result);
    } catch {
      if(version===request.current)setError("Не удалось проверить доступ к беседам.");
    } finally {if(version===request.current)setBusy(false);}
  },[profile]);
  useFocusEffect(useCallback(()=>{
    void refresh();
    return ()=>{++request.current;};
  },[refresh]));
  async function change(id:string,allow:boolean){
    if(!view || busy || saving.current)return;
    saving.current=true;
    const version=request.current;
    const current=()=>version===request.current && localMemorySessionUnlocked();
    setBusy(true);setError("");
    try {
      const result=await saveHistoryGrant(profile,view,id,allow,current);
      if(current())setView(result);
    } catch {
      if(current()){
        setView(undefined);
        try {
          const result=await loadHistoryRecipients(profile);
          if(current())setView(result);
        } catch {}
        if(current())setError("Изменение не подтверждено. Проверьте состояние и повторите действие.");
      }
    } finally {saving.current=false;if(current())setBusy(false);}
  }
  return <NebulaSection title="Прошлые беседы">
    <Text style={{color:t.secondary,lineHeight:21}}>Разрешённая модель может получить до пяти подходящих фрагментов других чатов. Исключить отдельный чат можно в «Моих диалогах». Изменения сохраняются сразу.</Text>
    {view?.recipients.slice().sort((a,b)=>Number(b.id===view.activeId)-Number(a.id===view.activeId)).map(c=>{
      const recipient=c.name+" · "+c.model+" · "+c.host;
      return <View key={c.id} style={{gap:6,paddingVertical:8}}>
        <Text style={{color:t.text,fontWeight:"700"}}>{recipient}{view.activeId===c.id ? " · активно" : ""}</Text>
        <View style={{flexDirection:"row",alignItems:"center",gap:8,minHeight:48}}>
          <Text style={{flex:1,color:t.text}}>Учитывать прошлые беседы</Text>
          <Switch accessibilityLabel={"Учитывать прошлые беседы · "+recipient} style={{minWidth:48,minHeight:48}}
            disabled={busy} value={c.allowed} onValueChange={allow=>void change(c.id,allow)}/>
        </View>
      </View>;
    })}
    {busy ? <Text accessibilityLiveRegion="polite" style={{color:t.secondary}}>Проверяю доступ…</Text> : null}
    {error ? <Text accessibilityRole="alert" style={{color:t.err}}>{error}</Text> : null}
    {!view && !busy ? <NebulaAction label="Повторить проверку" onPress={()=>void refresh()}/> : null}
    {view && !view.recipients.length ? <>
      <Text style={{color:t.secondary}}>Нет подключённой модели. Поиск на телефоне доступен и без неё.</Text>
      <NebulaAction label="Настроить подключение модели" onPress={onConnect}/>
    </> : null}
    <Text style={{color:t.secondary,lineHeight:21}}>Для одного вопроса скажите или напишите «Ответь только по этому чату». Тогда другие чаты, записи памяти и интернет использоваться не будут.</Text>
  </NebulaSection>;
}
