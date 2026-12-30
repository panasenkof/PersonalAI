import React from "react";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { DeviceSettingsScreen } from "../screens/DeviceSettingsScreen";
import { SettingsDetailScreen, PhotoSearchSettingsScreen } from "../screens/SettingsDetailScreen";
import { loadDirectConnections } from "../direct-agent/settings";
import { loadModelCallLimit } from "../direct-agent/agent-preferences";
import { loadPhotoResultCount } from "../media/photo-result-preferences";

jest.mock("expo-speech-recognition", () => ({ useSpeechRecognitionEvent: () => {}, ExpoSpeechRecognitionModule: { abort: jest.fn() } }));
jest.mock("../components/DataCleanupSheet",()=>({DataCleanupSheet:({visible,initial}:any)=>
  visible?require("react").createElement(require("react-native").Text,null,"Очистка: "+(initial||"без выбора")):null}));
jest.mock("../setup/SetupOrb",()=>({SetupOrb:()=>null}));
jest.mock("../setup/status",()=>({configured:(c:any)=>!!c.apiKey,localSearch:()=>({text:"Поиск по словам"})}));
jest.mock("../setup/Trials",()=>({VoiceTrial:()=>null,FileTrial:()=>null}));
jest.mock("../local-memory/storage",()=>({localMemorySessionUnlocked:()=>true}));
jest.mock("../setup/useSetup",()=>({useSetup:()=>({data:{limit:7,states:new Proxy({},{get:()=>({text:"Не проверено"})})}})}));
const mockNavigate = jest.fn();
let mockTopic: string = "voice";
jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mockNavigate,push:mockNavigate }),
  useRoute: () => ({ params: { topic: mockTopic } }),
  useFocusEffect: (cb: () => void | (() => void)) => require("react").useEffect(cb, [cb]),
}));
jest.mock("@react-navigation/elements", () => ({ useHeaderHeight: () => 64 }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 24, left: 0, right: 0 }) }));
jest.mock("../profile/ProfileContext", () => ({ useProfile: () => "guest" }));
jest.mock("../direct-agent/settings", () => ({ loadDirectConnections: jest.fn() }));
jest.mock("../direct-agent/agent-preferences", () => ({ loadModelCallLimit: jest.fn() }));
jest.mock("../media/photo-result-preferences", () => ({ loadPhotoResultCount: jest.fn() }));
jest.mock("../media/voice-engine", () => ({
  useVoiceEngine: () => ({ loaded: true, preference: "system", saving: false, error: "" }),
  resolveVoiceEngine: () => "system",
}));
jest.mock("../components/VoiceModelCard", () => ({
  VoiceModelCard: () => require("react").createElement(require("react-native").Text, null, "Способ диктовки"),
}));
jest.mock("../components/AgentLimitsCard", () => ({
  AgentLimitsCard: ({ defaultOpen }: any) => require("react").createElement(require("react-native").Text, null,
    "Лимит: " + (defaultOpen ? "открыт" : "закрыт")),
}));
jest.mock("../components/OfflineModels", () => ({
  OfflineModels: () => require("react").createElement(require("react-native").Text, null, "Список загрузок"),
}));
jest.mock("../components/TermsCard", () => ({ TermsCard: () => null }));
jest.mock("../components/PhotoResultsSettings", () => ({
  PhotoResultsSettings: ({ defaultOpen }: any) => require("react").createElement(require("react-native").Text, null,
    "Результаты: " + (defaultOpen ? "открыт" : "закрыт")),
}));
jest.mock("../media/MediaSettings", () => ({
  MediaSettings: ({ connections }: any) => require("react").createElement(require("react-native").Text, null,
    "Распознавание: " + connections.connections.length + " подключения"),
}));
beforeEach(() => {
  jest.clearAllMocks();
  mockTopic = "voice";
  (loadDirectConnections as jest.Mock).mockResolvedValue({
    activeId: "one", connections: [{ id: "one", name: "OpenAI", model: "gpt-4.1" }],
  });
  (loadModelCallLimit as jest.Mock).mockResolvedValue(7);
  (loadPhotoResultCount as jest.Mock).mockResolvedValue(6);
});

test("settings overview navigates to the right owner and shows saved values without expansion", async () => {
  const ui = render(<DeviceSettingsScreen />);
  expect(ui.getAllByRole("button")).toHaveLength(20);
  fireEvent.press(ui.getByLabelText("Оформление"));
  expect(mockNavigate).toHaveBeenLastCalledWith("SettingsDetail",{topic:"appearance"});
  await waitFor(()=>ui.getByText("До 7 обращений на сообщение"));
  fireEvent.press(ui.getByLabelText("Интернет-поиск"));
  expect(mockNavigate).toHaveBeenLastCalledWith("ModelConnections",{web:true});
  fireEvent.press(ui.getByLabelText("Управление памятью"));
  expect(mockNavigate).toHaveBeenLastCalledWith("LocalMemory");
  fireEvent.press(ui.getByLabelText("Резервное копирование и восстановление"));
  expect(mockNavigate).toHaveBeenLastCalledWith("MemoryBackup");
  expect(ui.queryByText("Очистка: без выбора")).toBeNull();
  fireEvent.press(ui.getByLabelText("Очистить данные"));
  expect(ui.getByText("Очистка: без выбора")).toBeTruthy();
  fireEvent.press(ui.getByLabelText("Голосовой ввод"));
  expect(mockNavigate).toHaveBeenLastCalledWith("SettingsDetail", { topic: "voice" });
  fireEvent.press(ui.getByLabelText("Лимиты и расходы"));
  expect(mockNavigate).toHaveBeenLastCalledWith("SettingsDetail", { topic: "limits" });
  fireEvent.press(ui.getByLabelText("Чтение фото, аудио и сканов"));
  expect(mockNavigate).toHaveBeenLastCalledWith("SettingsDetail", { topic: "media" });
  fireEvent.press(ui.getByLabelText("Для работы офлайн"));
  expect(mockNavigate).toHaveBeenLastCalledWith("SettingsDetail", { topic: "offline" });
  fireEvent.press(ui.getByLabelText("Фотографии и поиск"));
  expect(mockNavigate).toHaveBeenLastCalledWith("SettingsDetail", { topic: "photos" });
  fireEvent.press(ui.getByLabelText("Telegram"));
  expect(mockNavigate).toHaveBeenLastCalledWith("TelegramSettings");
  fireEvent.press(ui.getByLabelText("Яндекс Диск"));
  expect(mockNavigate).toHaveBeenLastCalledWith("SettingsDetail",{topic:"disk"});
  fireEvent.press(ui.getByLabelText("Модели и подключения"));
  expect(mockNavigate).toHaveBeenLastCalledWith("ModelConnections");
  expect(loadDirectConnections).not.toHaveBeenCalled();
});

test("each detail opens only its canonical editor; legacy photo route shares the same owner", async () => {
  mockTopic = "voice";
  const voice = render(<SettingsDetailScreen />);
  expect(voice.getByText("Способ диктовки")).toBeTruthy();
  voice.unmount();

  mockTopic = "limits";
  const limits = render(<SettingsDetailScreen />);
  expect(limits.getByText("Лимит: открыт")).toBeTruthy();
  expect(limits.queryByText("Способ диктовки")).toBeNull();
  limits.unmount();

  mockTopic = "media";
  const media = render(<SettingsDetailScreen />);
  await waitFor(() => media.getByText("Распознавание: 1 подключения"));
  media.unmount();

  mockTopic = "offline";
  const offline = render(<SettingsDetailScreen />);
  expect(offline.getByText("Список загрузок")).toBeTruthy();
  offline.unmount();

  mockTopic = "photos";
  for (const Screen of [SettingsDetailScreen, PhotoSearchSettingsScreen]) {
    const photos = render(<Screen />);
    expect(photos.getByText("Результаты: закрыт")).toBeTruthy();
    expect(photos.queryByText("Список загрузок")).toBeNull();
    fireEvent.press(photos.getByLabelText("Загрузки для работы офлайн"));
    expect(mockNavigate).toHaveBeenLastCalledWith("SettingsDetail", { topic: "offline" });
    photos.unmount();
  }
});
