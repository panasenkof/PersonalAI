import { ShareDestinationScreen } from "./screens/ShareDestinationScreen";
import { TelegramSettingsScreen } from "./screens/TelegramSettingsScreen";
import type { SharePayload } from "expo-sharing";
import { StackActions } from "@react-navigation/native";
import { DarkTheme, DefaultTheme, NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import React, { useEffect } from "react";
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

export type RootStackParams = {
  Home: undefined;
  Settings: undefined;
  LocalMemory: undefined;
  /** `presetId` adds and selects a ready-made provider (first-run setup). */
  ModelConnections: { presetId?: string } | undefined;
  MemoryNote: { fromChat?: boolean; entityId?: string; collectionId?: string; photoAttachmentId?: string; verifiedOriginal?: VerifiedOriginalLocator; chatReply?: ChatReplyLocator; edit?: boolean };
  PhotoSearchSettings: undefined;
  SettingsDetail: { topic: SettingsTopic };
  MemoryBackup: undefined;
  MemoryTemporalReview: { collectionId: string };
  MemoryImport: { manual?: boolean; incoming?: SharePayload[]; camera?: boolean; initialPhotoUri?:string; source?: "camera" | "gallery" | "photo" | "file" | "link"; collectionId?: string } | undefined;
  ShareDestination: { incoming: SharePayload[] };
  DiagnosticLogs: undefined;
  TelegramSettings: undefined;
  /** Research-only native graphics screen (not a bottom tab). */
  NebulaLab: undefined;
};
const navigationRef = createNavigationContainerRef<RootStackParams>();
const Stack = createNativeStackNavigator<RootStackParams>();

export function RootNavigator() {
  return <NebulaAppThemeProvider><ThemedRootNavigator /></NebulaAppThemeProvider>;
}
function ThemedRootNavigator() {
  useEffect(() => { clearAttachmentPreviews(); }, []);
  const dark = true;
  const t = useTheme();
  return (
    <NavigationContainer ref={navigationRef} theme={dark ? DarkTheme : DefaultTheme}>
      <IncomingShares open={incoming => { if (!navigationRef.isReady()) return false; const route = navigationRef.getCurrentRoute(); if (route?.name === "ShareDestination" || (route?.name === "MemoryImport" && (route.params as RootStackParams["MemoryImport"])?.incoming)) return false; navigationRef.dispatch(StackActions.push("ShareDestination", { incoming })); return true; }} />
      <TelegramAutoSync />
      <Stack.Navigator screenOptions={{
        headerStyle: { backgroundColor: t.panel }, headerTintColor: t.text,
      }}>
        <Stack.Screen name="Home" component={HomeScreen} options={{ title: "Чат", headerShown: false }} />
        <Stack.Screen name="Settings" component={DeviceSettingsScreen} options={{ title: "Настройки" }} />
        <Stack.Screen name="LocalMemory" component={LocalMemoryScreen} options={{ title: "Память", headerShown: false }} />
        <Stack.Screen name="ShareDestination" component={ShareDestinationScreen} options={{ title: "Полученный материал" }} />
        <Stack.Screen name="MemoryImport" component={MemoryImportScreen} options={{ title: "Добавить в память" }} />
        <Stack.Screen name="MemoryNote" component={MemoryNoteScreen} options={{ title: "Запись" }} />
        <Stack.Screen name="PhotoSearchSettings" component={PhotoSearchSettingsScreen} options={{title:"Поиск фотографий"}} />
        <Stack.Screen name="SettingsDetail" component={SettingsDetailScreen}
          options={({ route }) => ({ title: ({ voice: "Голосовой ввод", "smart-search": "Умный поиск",
            limits: "Работа ИИ", photos: "Фото и поиск", media: "Распознавание файлов" } as Record<SettingsTopic, string>)[route.params.topic] })} />
        <Stack.Screen name="MemoryBackup" component={MemoryBackupScreen} options={{ title: "Резервные копии" }} />
        <Stack.Screen name="MemoryTemporalReview" component={MemoryTemporalReviewScreen} options={{ title: "На проверке" }} />
        <Stack.Screen name="ModelConnections" component={DirectAgentSettingsScreen} options={{ title: "Модели и подключения" }} />
        <Stack.Screen name="DiagnosticLogs" component={DiagnosticLogsScreen} options={{ title: "Диагностика" }} />
        <Stack.Screen name="TelegramSettings" component={TelegramSettingsScreen} options={{ title: "Telegram" }} />
        {/* Lazily require the experimental native shader only when the lab is opened.
            Keep Skia out of the initial navigation path. */}
        <Stack.Screen name="NebulaLab"
          getComponent={() => require("./design/nebula/NebulaSkiaLabScreen").NebulaSkiaLabScreen}
          options={{ title: "Лаборатория Nebula" }} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
