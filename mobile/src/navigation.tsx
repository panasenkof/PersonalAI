import { ShareDestinationScreen } from "./screens/ShareDestinationScreen";
import { TelegramSettingsScreen } from "./screens/TelegramSettingsScreen";
import type { SharePayload } from "expo-sharing";
import { StackActions } from "@react-navigation/native";
import { DarkTheme, DefaultTheme, NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import {SetupScreen} from "./screens/SetupScreen";
import {useProfile} from "./profile/ProfileContext";
import {WriteGate} from "./setup/WriteGate";
import {BeforeSections,useBeforeWrite} from "./setup/FirstWrite";
import {pageTitles,type SetupNav} from "./setup/features";
import {Link} from "./setup/Surface";
import {setupFlags,updateFlags,inFirstRun} from "./setup/preferences";
import {getSharedPayloads} from "expo-sharing";
import {SafeAreaView} from "react-native-safe-area-context";
import {Platform} from "react-native";
import React, { useEffect,useState } from "react";
import { createNavigationContainerRef } from "@react-navigation/native";
import { IncomingShares } from "./media/IncomingShares";
import { TelegramAutoSync } from "./telegram/TelegramAutoSync";
import { SettingsDetailScreen, PhotoSearchSettingsScreen, type SettingsTopic } from "./screens/SettingsDetailScreen";
import { clearAttachmentPreviews } from "./media/attachments";
import type { VerifiedOriginalLocator } from "./local-memory/types";
import type { ChatReplyLocator } from "./direct-agent/chat-response-note";

import { HomeScreen } from "./screens/HomeScreen";
import { DirectAgentSettingsScreen } from "./screens/DirectAgentSettingsScreen";
import { MemoryImportScreen } from "./screens/MemoryImportScreen";
import { LocalMemoryScreen } from "./screens/LocalMemoryScreen";
import { MemoryNoteScreen } from "./screens/MemoryNoteScreen";
import { MemoryTemporalReviewScreen } from "./screens/MemoryTemporalReviewScreen";
import { MemoryBackupScreen } from "./screens/MemoryBackupScreen";
import { DeviceSettingsScreen } from "./screens/DeviceSettingsScreen";
import { DiagnosticLogsScreen } from "./screens/DiagnosticLogsScreen";
import { NebulaAppThemeProvider, useTheme } from "./theme";
import {useAppScheme} from "./design/nebula/scheme";

const SETTINGS_TITLES: Record<SettingsTopic, string> = {
  appearance: "Оформление чата", voice: "Голосовой ввод", "smart-search": "Настройки работы с памятью",
  limits: "Лимиты и расходы", photos: "Фотографии и поиск", media: "Фото, аудио и сканы", offline: "Для работы офлайн",
};
export type RootStackParams = {
  Home: {history?:boolean}|undefined;
  Setup:{page:import("./setup/features").SetupPage;help?:boolean};
  Settings: undefined;
  LocalMemory: undefined;
  /** `presetId` adds and selects a ready-made provider (first-run setup). */
  ModelConnections: { presetId?: string;web?:boolean;guided?:boolean;help?:boolean } | undefined;
  MemoryNote: { eventSource?:import("./local-memory/types").NoteSource; fromChat?: boolean; entityId?: string; collectionId?: string; photoAttachmentId?: string; verifiedOriginal?: VerifiedOriginalLocator; chatReply?: ChatReplyLocator; edit?: boolean };
  PhotoSearchSettings: undefined;
  SettingsDetail: { topic: SettingsTopic; step?:"history"|"semantic"|"terms"; single?:boolean };
  MemoryBackup: {restore?:boolean}|undefined;
  MemoryTemporalReview: { collectionId: string };
  MemoryImport: { manual?: boolean; incoming?: SharePayload[]; camera?: boolean; source?: "camera" | "gallery" | "photo" | "file" | "link"; collectionId?: string } | undefined;
  ShareDestination: { incoming: SharePayload[] };
  DiagnosticLogs: undefined;
  TelegramSettings: undefined;
};
const navigationRef = createNavigationContainerRef<RootStackParams>();
const Stack = createNativeStackNavigator<RootStackParams>();

export function RootNavigator() {
  return <NebulaAppThemeProvider><ThemedRootNavigator /></NebulaAppThemeProvider>;
}
function TelegramEntry(){
  const {guard,sheet}=useBeforeWrite();
  return <WriteGate.Provider value={guard}><TelegramSettingsScreen/>{sheet}</WriteGate.Provider>;
}
function MemoryHome(){return <BeforeSections><LocalMemoryScreen/></BeforeSections>;}
function MemoryNote(){return <BeforeSections><MemoryNoteScreen/></BeforeSections>;}
function wizardAction(n:Pick<SetupNav,"getState"|"pop"|"popToTop">,key:string){
  const routes=n.getState().routes;
  const index=routes.findIndex(r=>r.key===key);
  if(index<0)return null;
  if(inFirstRun(n))return <Link label="Пропустить" onPress={()=>n.popToTop()}/>;
  const start=routes.findIndex(r=>r.name==="Setup" && ["overview","connect","examples","options"].includes((r.params as {page:string}).page));
  if(start>=0 && index>=start)return <Link label="Закрыть" onPress={()=>n.pop(index-start+1)}/>;
  return null;
}
function ThemedRootNavigator() {
  const profile=useProfile();
  const dismissed=React.useRef(false);
  const [welcome,setWelcome]=useState<boolean>();
  useEffect(()=>{
    let active=true;
    void setupFlags(profile).then(f=>{
      if(active)setWelcome(f.intro==="new" && !(Platform.OS==="android" && getSharedPayloads().length));
    }).catch(()=>{if(active)setWelcome(false);});
    return ()=>{active=false;};
  },[profile]);
  useEffect(() => { clearAttachmentPreviews(); }, []);
  const dark = useAppScheme()==="dark";
  const t = useTheme();
  if(welcome===undefined)return null;
  return (
    <NavigationContainer onStateChange={state=>{
      // A dirty editor can veto popToTop. Persist dismissal only after the actual transition.
      if(welcome && state && !dismissed.current && !state.routes.some(r=>r.name==="Setup" && (r.params as {page?:string})?.page==="welcome")){
        dismissed.current=true;
        void updateFlags(profile,f=>({...f,intro:"done"})).catch(()=>{dismissed.current=false;});
      }
    }} initialState={welcome?{index:1,routes:[{name:"Home"},{name:"Setup",params:{page:"welcome"}}]}:undefined} ref={navigationRef} theme={dark ? DarkTheme : DefaultTheme}>
      <IncomingShares open={incoming => { if (!navigationRef.isReady()) return false; const route = navigationRef.getCurrentRoute(); if (route?.name === "ShareDestination" || (route?.name === "MemoryImport" && (route.params as RootStackParams["MemoryImport"])?.incoming)) return false; navigationRef.dispatch(StackActions.push("ShareDestination", { incoming })); return true; }} />
      <TelegramAutoSync />
      <Stack.Navigator initialRouteName="Home" screenLayout={({route,navigation,children})=>{
        const routes=navigation.getState().routes;
        const parent=routes[routes.findIndex(r=>r.key===route.key)-1];
        // Voice owns its explicit return from the microphone test.
        if(parent?.name!=="Setup" || (parent.params as {page:string}).page!=="options" ||
            (route.params as {topic?:string}|undefined)?.topic==="voice")return children;
        if(!["TelegramSettings","ModelConnections","SettingsDetail"].includes(route.name))return children;
        return <>{children}<SafeAreaView edges={["bottom"]} style={{backgroundColor:t.panel}}>
          <Link label="Готово" onPress={()=>navigation.goBack()}/>
        </SafeAreaView></>;
      }} screenOptions={({navigation,route})=>({
        headerTitleStyle:{fontSize:inFirstRun(navigation)?14:17},
        headerRight:()=>wizardAction(navigation,route.key),
        headerStyle: { backgroundColor: t.panel }, headerTintColor: t.text,
      })}>
        <Stack.Screen name="Setup" component={SetupScreen} options={({route})=>({
          title:pageTitles[route.params.page],...(route.params.page==="welcome"?{headerLeft:()=>null}:{}),headerBackVisible:route.params.page!=="welcome",
          gestureEnabled:route.params.page!=="welcome",headerShadowVisible:route.params.page!=="welcome",
          headerStyle:{backgroundColor:t.bg}
        })}/>
        <Stack.Screen name="Home" component={HomeScreen} options={{ title: "Чат", headerShown: false }} />
        <Stack.Screen name="Settings" component={DeviceSettingsScreen} options={{ title: "Настройки" }} />
        <Stack.Screen name="LocalMemory" component={MemoryHome} options={{ title: "Память", headerShown: false }} />
        <Stack.Screen name="ShareDestination" component={ShareDestinationScreen} options={{ title: "Полученный материал" }} />
        <Stack.Screen name="MemoryImport" component={MemoryImportScreen} options={{ title: "Добавить в память" }} />
        <Stack.Screen name="MemoryNote" component={MemoryNote} options={{ title: "Запись" }} />
        <Stack.Screen name="PhotoSearchSettings" component={PhotoSearchSettingsScreen} options={{title:"Поиск фотографий"}} />
        <Stack.Screen name="SettingsDetail" component={SettingsDetailScreen}
          options={({ route }) => ({
            ...(route.params.topic==="smart-search" ? {headerTitleStyle:{fontSize:16}} : {}),
            title: SETTINGS_TITLES[route.params.topic] })} />
        <Stack.Screen name="MemoryBackup" component={MemoryBackupScreen} options={({route})=>({ title:route.params?.restore?"Вернуть данные":"Резервные копии" })} />
        <Stack.Screen name="MemoryTemporalReview" component={MemoryTemporalReviewScreen} options={{ title: "На проверке" }} />
        <Stack.Screen name="ModelConnections" component={DirectAgentSettingsScreen} options={({route})=>({title:route.params?.web?"Интернет-поиск":route.params?.guided?"Подключение":"Модели и подключения"})} />
        <Stack.Screen name="DiagnosticLogs" component={DiagnosticLogsScreen} options={{ title: "Диагностика" }} />
        <Stack.Screen name="TelegramSettings" component={TelegramEntry} options={{ title: "Telegram" }} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
