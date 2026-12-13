import React from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { ChatDraftFooter } from "../components/chat/ChatListExtras";
import { nebulaHomeColors } from "../theme";
import type { ChatDraft } from "../direct-agent/conversations";
import { draftSectionName } from "../direct-agent/fact-tool";

jest.mock("@expo/vector-icons/Feather", () => () => null);
jest.mock("../design/nebula/NebulaHomeArtwork", () => ({ NebulaHomeArtwork: () => null }));
jest.mock("../direct-agent/settings", () => ({ PROVIDER_PRESETS: [] }));
jest.mock("../security/visibility", () => ({ useApplicationVisible: () => true,
  registerApplicationModal: () => () => {} }));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 24, bottom: 24, left: 0, right: 0 }),
}));

const sections = [
  {slug: "notes", name: "Заметки"},
  {slug: "a", name: "Ключи", path: "Дом / Ключи"},
  {slug: "b", name: "Ключи", path: "Машина / Ключи"},
];
const draft: ChatDraft = { id: "d", title: "Ключи", body: "В синей коробке", section: "a" };
const props = () => ({ sections, drafts: [draft], t: nebulaHomeColors,
  onSetDraftSection: jest.fn(), onApprove: jest.fn(), onDismiss: jest.fn() });

test("one tap accepts the suggestion, without opening a list of sections", () => {
  const handlers = props();
  const ui = render(<ChatDraftFooter {...handlers}/>);
  expect(ui.getByText("Дом / Ключи")).toBeTruthy();
  expect(ui.queryByText("Машина / Ключи")).toBeNull();
  expect(handlers.onApprove).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Сохранить"));
  expect(handlers.onApprove).toHaveBeenCalledWith(draft);
  expect(handlers.onSetDraftSection).not.toHaveBeenCalled();
});

test("dismissing the picker is inert, choosing the other branch only changes the draft", () => {
  const handlers = props();
  const ui = render(<ChatDraftFooter {...handlers}/>);
  fireEvent.press(ui.getByLabelText("Раздел Дом / Ключи"));
  fireEvent.press(ui.getByLabelText("Закрыть панель Куда сохранить"));
  expect(handlers.onSetDraftSection).not.toHaveBeenCalled();
  fireEvent.press(ui.getByLabelText("Раздел Дом / Ключи"));
  fireEvent.press(ui.getByLabelText("Машина / Ключи"));
  expect(handlers.onSetDraftSection).toHaveBeenCalledWith(draft, "b");
  expect(ui.queryByText("Куда сохранить")).toBeNull();
  expect(handlers.onApprove).not.toHaveBeenCalled();
  expect(handlers.onDismiss).not.toHaveBeenCalled();
});

test("new section is visible before a write, dismiss and busy states remain safe", () => {
  const handlers = props();
  const fresh = {...draft, section: undefined, newSection:"Ремонт"};
  const ui = render(<ChatDraftFooter {...handlers} drafts={[fresh]} />);
  expect(ui.getByText("Создать раздел «Ремонт»")).toBeTruthy();
  fireEvent.press(ui.getByLabelText("Отклонить"));
  expect(handlers.onDismiss).toHaveBeenCalledWith(fresh);
  ui.rerender(<ChatDraftFooter {...handlers} savingDraft="d" />);
  fireEvent.press(ui.getByLabelText("Раздел Дом / Ключи"));
  fireEvent.press(ui.getByLabelText("Сохранение…"));
  expect(ui.queryByText("Куда сохранить")).toBeNull();
  expect(handlers.onApprove).not.toHaveBeenCalled();
  expect(draftSectionName({...draft,section:undefined},sections)).toBe("Заметки");
});
