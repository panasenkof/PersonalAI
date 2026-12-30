import { useFocusEffect, useNavigation, useRoute } from "@react-navigation/native";
import type { RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useHeaderHeight } from "@react-navigation/elements";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import React, { useCallback, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Switch, Text, View } from "react-native";
import type { RootStackParams } from "../navigation";
import { SEARCH_PAGE_SIZE } from "../direct-agent/search-window";
import { localMemorySessionUnlocked } from "../local-memory/storage";
import { useProfile } from "../profile/ProfileContext";
import { useTheme } from "../theme";
import { loadDirectConnections, loadHistoryRecipients, saveHistoryGrant, type HistoryRecipients, type DirectConnections } from "../direct-agent/settings";
import { MediaSettings } from "../media/MediaSettings";
import { ChatAppearanceSettings } from "../components/ChatAppearanceSettings";
import { VoiceModelCard } from "../components/VoiceModelCard";
import {VoiceTrial,FileTrial} from "../setup/Trials";
import {Card,Copy,Link} from "../setup/Surface";
import {NebulaConfirmSheet} from "../components/NebulaConfirmSheet";
import {updateFlags} from "../setup/preferences";
import {openSetup} from "../setup/features";
import {localSearch} from "../setup/status";
import { TermsCard } from "../components/TermsCard";
import { OfflineModels } from "../components/OfflineModels";
import { AgentLimitsCard } from "../components/AgentLimitsCard";
import { YandexDiskCard } from "../yandex-disk/YandexDiskCard";
import { CalendarSettings } from "../components/CalendarSettings";
import { ProfileTextsSettings } from "../components/ProfileTextsSettings";
import { PhotoResultsSettings } from "../components/PhotoResultsSettings";
import { NebulaAction, NebulaSection } from "../design/nebula/components";
import { nebulaSpacing, nebulaTypography } from "../design/nebula/tokens";

export type SettingsTopic = "profile" | "appearance" | "voice" | "smart-search" | "limits" | "photos" | "media" | "offline" | "calendar" | "disk";

export function SettingsDetailScreen() {
  const route = useRoute<RouteProp<RootStackParams, "SettingsDetail">>();
  return <SettingsDetailContent {...route.params} />;
}

/** Historical camera/photo-search route uses the SAME owner, not a duplicate model editor. */
export function PhotoSearchSettingsScreen() {
  return <SettingsDetailContent topic="photos" />;
}

function SettingsDetailContent({topic,step,single}:RootStackParams["SettingsDetail"]) {
  const profile = useProfile();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParams>>();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const header = useHeaderHeight();
  const [connections, setConnections] = useState<DirectConnections>();
  const [mediaState, setMediaState] = useState<"loading" | "ready" | "error">("loading");

  useFocusEffect(useCallback(() => {
    if (topic !== "media") return;
    let active = true;
    setConnections(undefined);
    setMediaState("loading");
    if (!profile) { setMediaState("error"); return; }
    void loadDirectConnections(profile).then(saved => {
      if (active) { setConnections(saved); setMediaState("ready"); }
    }).catch(() => { if (active) setMediaState("error"); });
    return () => { active = false; };
  }, [profile, topic]));

  const offline = <Link label="Загрузки для работы офлайн" onPress={()=>navigation.push("SettingsDetail",{topic:"offline"})}/>;
  return <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }}
    behavior={Platform.OS === "ios" ? "padding" : "height"} keyboardVerticalOffset={Platform.OS === "ios" ? header : 0}>
    <ScrollView testID="settings-detail" style={{ flex: 1 }}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      contentContainerStyle={{ padding: nebulaSpacing.md, gap: 16,width:"100%",maxWidth:720,alignSelf:"center",
        paddingBottom: insets.bottom + nebulaSpacing.xl }}>
      {topic === "profile" ? <ProfileTextsSettings key={profile} /> : null}
      {topic === "appearance" ? <ChatAppearanceSettings /> : null}
      {topic === "disk" && profile ? <YandexDiskCard key={profile} profile={profile}/> : null}
      {topic === "calendar" ? <CalendarSettings key={profile} /> : null}
      {topic === "offline" ? <OfflineModels/> : null}
      {topic === "voice" ? <><VoiceTrial/><VoiceModelCard />{offline}</> : null}
      {topic === "smart-search" ? <>
        {!step && <Card hero title="Где искать ответы">
          <Copy>Вы решаете, какие данные помощник может использовать.</Copy>
          <Copy prominent>{localSearch().text}</Copy>
          <NebulaAction variant="primary" label="Настроить пошагово" onPress={()=>navigation.push("SettingsDetail",{topic,step:"history"})}/>
        </Card>}
        {step && !single && <Copy>Вы решаете, чем делиться. Любой пункт можно оставить выключенным.</Copy>}
        {(!step||step==="history") && profile ? <HistoryAccess key={profile} profile={profile} onConnect={()=>openSetup(navigation,"connect")} /> : null}
        {step==="semantic" ? <OfflineModels/> : !step ? offline : null}
        {(!step||step==="terms") && <TermsCard onConnect={()=>openSetup(navigation,"connect")}/>}
        {step && !single && <>
          <NebulaAction variant="primary" label={step==="terms"?"Готово":"Далее"} onPress={()=>{
            if(step==="terms")navigation.pop(3);
            else navigation.push("SettingsDetail",{topic,step:step==="history"?"semantic":"terms"});
          }}/>
          <Link label="Позже" onPress={()=>navigation.pop(step==="history"?1:step==="semantic"?2:3)}/>
        </>}
      </> : null}
      {topic === "limits" ? <><Card icon="bar-chart-2" title="Как считаются расходы"><Copy>Лимит ограничивает обращения к модели на одно сообщение. Модель, интернет-поиск и распознавание могут оплачиваться разным сервисам. Расходы смотрите у каждого сервиса.</Copy></Card><AgentLimitsCard key={profile} defaultOpen title="Лимит обращений" /></> : null}
      {topic === "photos" ? <>
        <Card title="Ищите сохранённые фотографии" hero icon="image">
          <Copy>Ищите снимки в чате по описанию или другому фото. Поиск работает на телефоне, новые фото готовятся к нему сами.</Copy>
          <NebulaAction label="Попробовать поиск в чате" onPress={()=>navigation.popToTop()}/>
        </Card>
        {offline}
        <PhotoResultsSettings key={profile} />
      </> : null}
      {topic === "media" ? <><Card hero icon="file-text" title="Как читать фото, аудио и сканы">
        {mediaState === "ready" && profile && connections
          ? <MediaSettings profile={profile} connections={connections} />
          : <Copy>{mediaState === "loading" ? "Загружаю подключения…" : "Не удалось прочитать подключения."}</Copy>}
      </Card><FileTrial/>{offline}</> : null}
    </ScrollView>
  </KeyboardAvoidingView>;
}


function HistoryAccess({profile,onConnect}:{profile:string;onConnect:()=>void}) {
  const t=useTheme();
  const n=useNavigation<NativeStackNavigationProp<RootStackParams>>();
  const [allow,ask]=useState<{id:string;name:string}|null>(null);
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
      if(current()){
        setView(result);
        if(!allow)void updateFlags(profile,f=>({...f,seen:[...new Set([...(f.seen||[]),"history" as const])]})).catch(()=>{});
      }
    } catch {
      if(current()){
        setView(undefined);
        try {
          const result=await loadHistoryRecipients(profile);
          if(current()){
        setView(result);
        if(!allow)void updateFlags(profile,f=>({...f,seen:[...new Set([...(f.seen||[]),"history" as const])]})).catch(()=>{});
      }
        } catch {}
        if(current())setError("Изменение не подтверждено. Проверьте состояние и повторите действие.");
      }
    } finally {saving.current=false;if(current())setBusy(false);}
  }
  return <Card icon="message-square" title="Прошлые беседы">
    <Copy>Помощник сможет вспомнить, что вы обсуждали раньше.</Copy>
    <Copy>Модель сможет читать подходящие сообщения из других чатов по {SEARCH_PAGE_SIZE} за раз и запрашивать следующие страницы. Это может увеличить стоимость ответа.</Copy>
    {view?.recipients.map(c=>{
      const recipient=c.name+" · "+c.model+" · "+c.host;
      return <View key={c.id} style={{gap:6,paddingVertical:8}}>
        <View style={{borderTopWidth:1,borderTopColor:t.line,paddingTop:12,gap:5}}>
          <Copy prominent>{c.name}</Copy>
          <Copy>{view.activeId===c.id?"Активно · ":""}{c.model} · {c.host}</Copy>
        </View>
        <View style={{flexDirection:"row",alignItems:"center",gap:8,minHeight:48}}>
          <Text style={{flex:1,color:t.text}}>Учитывать прошлые беседы</Text>
          <Switch accessibilityLabel={"Учитывать прошлые беседы · "+recipient} hitSlop={{top:10,bottom:10,left:4,right:4}}
            disabled={busy} value={c.allowed} onValueChange={next=>next?ask({id:c.id,name:recipient}):void change(c.id,false)}/>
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
    <Link label="Исключить чат в «Моих диалогах»" onPress={()=>n.popTo("Home",{history:true})}/>
    <NebulaConfirmSheet visible={!!allow} title="Разрешить доступ к беседам?"
      message={`${allow?.name||""} сможет получать до ${SEARCH_PAGE_SIZE} подходящих сообщений из других чатов за раз и запрашивать следующие страницы. Это может увеличить стоимость ответа.`}
      confirmLabel="Разрешить" cancelLabel="Отмена" onCancel={()=>ask(null)}
      onConfirm={()=>{if(allow)void change(allow.id,true);ask(null);}}/>
    <Text style={{color:t.muted,lineHeight:21}}>Для одного вопроса скажите или напишите «Ответь только по этому чату». Тогда другие чаты, записи памяти и интернет использоваться не будут.</Text>
  </Card>;
}
