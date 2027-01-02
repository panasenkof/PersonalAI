import { DirectChatStore } from "../chat-store";
import { parseConversation, type ChatRow, type ConversationRepository, type SavedConversation } from "../conversations";
import { confirmMove, undoMove, type ChatMoveProposal, type ChatMoveReceipt } from "../move-proposal";
import { confirmSectionAction, type ChatSectionProposal, type ChatSectionReceipt } from "../section-actions";
import { saveExport, type ExportProposal } from "../knowledge-export";
import { applyCalendarChange, undoCalendarChange, type CalendarProposal, type CalendarReceipt } from "../calendar-change";
import { testModel } from "../../test-support/connection";
import { CalendarWriteError } from "../../calendar/phone-calendar";
import * as diagnostics from "../diagnostics";
import { waitForApplicationSession } from "../../local-memory/storage";

jest.mock("../../local-memory/storage", () => ({
  waitForApplicationSession: jest.fn(async () => {}),
  withLocalMemoryDatabase: jest.fn(),
  localMemorySessionUnlocked: jest.fn(() => true),
}));
jest.mock("../move-proposal", () => ({
  ...jest.requireActual("../move-proposal"),
  previewMove: jest.fn(), confirmMove: jest.fn(), undoMove: jest.fn(),
}));
jest.mock("../section-actions", () => ({
  ...jest.requireActual("../section-actions"),
  previewSectionAction: jest.fn(), confirmSectionAction: jest.fn(),
}));
jest.mock("../knowledge-export", () => ({...jest.requireActual("../knowledge-export"), saveExport: jest.fn()}));
const mockSave = jest.fn();
jest.mock("../save-file", () => ({...jest.requireActual("../save-file"), confirmSaveFile: (...a: unknown[]) => mockSave(...a)}));
jest.mock("../calendar-change", () => ({...jest.requireActual("../calendar-change"), applyCalendarChange: jest.fn(), undoCalendarChange: jest.fn()}));
jest.mock("../memory", () => ({
  searchApprovedNotes: jest.fn(async () => []), saveApprovedNote: jest.fn(),
  proposableMemorySections: jest.fn(async () => []),
}));
jest.mock("expo-crypto", () => ({ randomUUID: () => "info-" + Math.random().toString(36).slice(2) }));

const move: ChatMoveProposal = {
  noteId: "note-one", expectedVersion: 1, title: "Перемещаемая запись",
  fromCollectionId: "col-old", fromName: "Заметки",
  toCollectionId: "col-new", toName: "Рецепты",
  reason: "Пользователь попросил перенести",
  attachmentCount: 1, hasSource: false,
};
const moveReceipt: ChatMoveReceipt = {
  noteId: move.noteId, title: move.title,
  fromCollectionId: move.fromCollectionId, fromName: move.fromName,
  toCollectionId: move.toCollectionId, toName: move.toName,
  batch: "notes:move:abcdef1234", verified: true,
};
const section: ChatSectionProposal = {
  kind: "delete", id: "section-id", slug: "section-test", name: "Тестовый",
  parentId: "parent", parentName: "Обучение",
  createdAt: "2026-11-13T12:00:00.000Z",
  recordCount: 0, childCount: 0, reason: "Убрать пустой раздел",
};
const sectionReceipt: ChatSectionReceipt = {
  kind: "delete", id: "section-id", slug: "section-test", name: "Тестовый",
  parentName: "Обучение", verified: true,
};

function fixture() {
  const initial: SavedConversation = {
    id: "c1", title: "Тест", createdAt: "2026-11-13T10:00:00.000Z",
    updatedAt: "2026-11-13T10:00:00.000Z", question: "", drafts: [],
    context: { topic: "Тест", sectionSlug: "section-test", pinned: true },
    rows: [
      { id: "m1", role: "assistant", text: "Перенести?", moveProposal: move },
      { id: "s1", role: "assistant", text: "Удалить?", sectionProposal: section },
    ],
  };
  const records = new Map<string, SavedConversation>([[initial.id, initial]]);
  const repo: ConversationRepository = {
    load: jest.fn(async () => [...records.values()].map(r => JSON.parse(JSON.stringify(r)))),
    save: jest.fn(async r => { records.set(r.id, JSON.parse(JSON.stringify(r))); }),
    remove: jest.fn(async id => { records.delete(id); }),
  };
  return { repo, records };
}
async function setup() {
  const { repo, records } = fixture();
  const store = new DirectChatStore("guest", repo, jest.fn());
  await store.initialize();
  return { store, records, repo };
}
const find = (store: DirectChatStore, id: string): ChatRow | undefined =>
  store.getSnapshot().conversations[0].rows.find(x => x.id === id);
beforeEach(() => {
  jest.clearAllMocks();
  (waitForApplicationSession as jest.Mock).mockResolvedValue(undefined);
  (confirmMove as jest.Mock).mockResolvedValue(moveReceipt);
  (undoMove as jest.Mock).mockResolvedValue(undefined);
  (confirmSectionAction as jest.Mock).mockResolvedValue(sectionReceipt);
});

test("ARCH-4b: unified confirm/undo preserves move receipt, immutable history and old wrappers", async () => {
  const { store, records } = await setup();
  await store.confirmProposal("m1");
  expect(confirmMove).toHaveBeenCalledTimes(1);
  expect(confirmMove).toHaveBeenCalledWith("guest", move);
  expect(find(store, "m1")?.moveProposal).toBeUndefined();
  expect(find(store, "m1")?.moveReceipt).toEqual(moveReceipt);
  expect(store.getSnapshot().conversations[0].rows.at(-1)?.text).toContain("Доступна отмена");
  await store.undoProposal("m1");
  expect(undoMove).toHaveBeenCalledWith("guest", moveReceipt);
  expect(find(store, "m1")?.moveReceipt?.undone).toBe(true);
  await store.undoProposal("m1");
  expect(undoMove).toHaveBeenCalledTimes(1);
  await store.checkpoint();
  expect(parseConversation(JSON.stringify(records.get("c1")))?.rows.find(x => x.id === "m1")?.moveReceipt?.undone)
    .toBe(true);
  store.dispose();
});

test("ARCH-4b: section confirmation uses the same handler, clears pinned deleted context", async () => {
  const { store, records } = await setup();
  await store.confirmProposal("s1");
  expect(confirmSectionAction).toHaveBeenCalledWith("guest", section);
  expect(find(store, "s1")?.sectionProposal).toBeUndefined();
  expect(find(store, "s1")?.sectionReceipt).toEqual(sectionReceipt);
  expect(store.getSnapshot().conversations[0].context).toMatchObject({
    topic: "Тест", sectionSlug: null, pinned: false,
  });
  expect(store.getSnapshot().conversations[0].rows.at(-1)?.text).toContain("удалён");
  await store.undoProposal("s1");
  expect(undoMove).not.toHaveBeenCalled();
  await store.checkpoint();
  expect(parseConversation(JSON.stringify(records.get("c1")))?.rows.find(x => x.id === "s1")?.sectionReceipt)
    .toEqual(sectionReceipt);
  store.dispose();
});

test("ARCH-4b: dismiss routes both types without writing the actual note or section", async () => {
  const { store, records } = await setup();
  store.dismissProposal("m1");
  store.dismissProposal("s1");
  await store.checkpoint();
  expect(find(store, "m1")?.moveProposal).toBeUndefined();
  expect(find(store, "s1")?.sectionProposal).toBeUndefined();
  expect(confirmMove).not.toHaveBeenCalled();
  expect(confirmSectionAction).not.toHaveBeenCalled();
  const rows = records.get("c1")!.rows;
  expect(rows.map(r => r.text)).toContain("Предложение переноса отменено. Запись не изменена.");
  expect(rows.map(r => r.text)).toContain("Изменение раздела отменено. Память не изменена.");
  store.dispose();
});

test("ARCH-4b: rejection from the canonical writer leaves pending proposal, reports stale version", async () => {
  const { store } = await setup();
  (confirmMove as jest.Mock).mockRejectedValueOnce(new Error("stale_memory_version"));
  await store.confirmProposal("m1");
  expect(find(store, "m1")?.moveProposal).toEqual(move);
  expect(find(store, "m1")?.moveReceipt).toBeUndefined();
  expect(store.getSnapshot().error).toContain("верс");
  expect(store.getSnapshot().conversations[0].movingRowId).toBeUndefined();
  store.dispose();
});

test("ARCH-4b: failed undo keeps the receipt actionable and does not fabricate completion", async () => {
  const { store } = await setup();
  await store.confirmProposal("m1");
  (undoMove as jest.Mock).mockRejectedValueOnce(new Error("stale_memory_version"));
  await store.undoProposal("m1");
  expect(find(store, "m1")?.moveReceipt?.undone).toBeUndefined();
  expect(store.getSnapshot().error).toContain("Отмена не выполнена");
  store.dispose();
});

test("ARCH-4b: busy, moving and disposed store refuse all confirmation paths", async () => {
  const { store } = await setup();
  const current = store.getSnapshot().conversations[0];
  current.busy = true;
  await store.confirmProposal("m1");
  store.dismissProposal("s1");
  expect(confirmMove).not.toHaveBeenCalled();
  expect(find(store, "s1")?.sectionProposal).toEqual(section);
  current.busy = false;
  current.movingRowId = "another";
  await store.confirmProposal("s1");
  expect(confirmSectionAction).not.toHaveBeenCalled();
  current.movingRowId = undefined;
  store.dispose();
  await store.confirmProposal("m1");
  await store.undoProposal("m1");
  expect(confirmMove).not.toHaveBeenCalled();
});

test("a new file card replaces the unsaved one, a failed save keeps the card, a saved one leaves a mark", async () => {
  const { repo, records } = fixture();
  const runner = jest.fn();
  const store = new DirectChatStore("guest", repo, runner);
  await store.initialize();
  const card = (title: string): ExportProposal => ({ title, summary: "", texts: true, selection: { notes: [] },
    members: [{ id: "n", version: 1 }], titles: ["З"], attachments: 0, summaryRead: 0 });
  const [first, second] = [card("первый"), card("второй")];
  const settings = { ...testModel, apiKey: "k", webSearchKey: "" };
  for (const exportProposal of [first, second]) {
    runner.mockResolvedValueOnce({ text: "Готово", requests: 1, sources: [], exportProposal });
    store.setQuestion("В файл");
    await store.send(settings);
  }
  const cards = store.getSnapshot().conversations[0].rows.filter(r => r.exportProposal);
  expect(cards.map(r => r.exportProposal)).toEqual([second]);
  (saveExport as jest.Mock).mockRejectedValueOnce(new Error("Место не выбрано. Файл не создан."));
  await store.confirmProposal(cards[0].id);
  expect(store.getSnapshot().error).toBe("Место не выбрано. Файл не создан.");
  // The history is safe, so saving it again is not offered; the message can be closed.
  expect(store.getSnapshot().historyUnsaved).toBeFalsy();
  store.dismissError();
  expect(store.getSnapshot().error).toBe("");
  expect(find(store, cards[0].id)?.exportProposal).toBe(second);
  let live = false;
  (saveExport as jest.Mock).mockImplementationOnce(async (_p, _card, active) => { live = active(); return { exported: 1 }; });
  await store.confirmProposal(cards[0].id);
  expect(live).toBe(true);
  expect(find(store, cards[0].id)).toMatchObject({ exportReceipt: { exported: 1 } });
  expect(find(store, cards[0].id)?.exportProposal).toBeUndefined();
  await store.checkpoint();
  expect(parseConversation(JSON.stringify(records.get("c1")))?.rows.find(r => r.id === cards[0].id)?.exportReceipt).toEqual({ exported: 1 });
  store.dispose();
});

test("two file cards of one answer are saved separately, each to the chosen place", async () => {
  const { repo, records } = fixture();
  const runner = jest.fn(), store = new DirectChatStore("guest", repo, runner);
  await store.initialize();
  const card = (name: string) => ({ name, mime: "application/pdf", size: 3, origin: { kind: "message" as const, key: name } });
  const [a, b] = [card("а.pdf"), card("б.pdf")];
  runner.mockResolvedValueOnce({ text: "Готово", requests: 1, sources: [], saveProposals: [a, b] });
  store.setQuestion("Сохрани файлы");
  await store.send({ ...testModel, apiKey: "k", webSearchKey: "" });
  const id = store.getSnapshot().conversations[0].rows.find(r => r.saveProposals)!.id;
  mockSave.mockRejectedValueOnce(new Error("На Яндекс Диске не хватает места."));
  await store.confirmProposal(id, undefined, undefined, b, "disk");
  expect(store.getSnapshot().error).toBe("На Яндекс Диске не хватает места.");
  expect(find(store, id)?.saveProposals).toEqual([a, b]);
  mockSave.mockImplementation(async (_p, p, place) => ({ name: p.name, place }));
  await store.confirmProposal(id, undefined, undefined, b, "disk");
  expect(find(store, id)).toMatchObject({ saveProposals: [a], saveReceipts: [{ name: "б.pdf", place: "disk" }] });
  // The original was never kept for this chat: a lost file is said to be lost.
  await expect(mockSave.mock.calls.at(-1)![1].stage()).rejects.toThrow("Прикрепите его заново");
  store.dismissProposal(id, a);
  expect(find(store, id)?.saveProposals).toBeUndefined();
  await store.checkpoint();
  expect(parseConversation(JSON.stringify(records.get("c1")))?.rows.find(r => r.id === id)?.saveReceipts).toEqual([{ name: "б.pdf", place: "disk" }]);
  store.dispose();
});

test("calendar cards of one answer are decided one by one; a double tap writes once and a refusal keeps the card", async () => {
  const { repo, records } = fixture();
  const card = (title: string): CalendarProposal => ({ action: "create", calendar: { id: "1", name: "Личный", account: "", writable: true, primary: true }, overlaps: [],
    fields: { title, start: 0, end: 3_600_000, allDay: false, location: "", notes: "", reminders: [] } });
  const [first, second] = [card("Первое"), card("Второе")];
  const receipt = (p: CalendarProposal): CalendarReceipt => ({ action: "create", state: "verified", event: { ...p.fields, id: "7", calendarId: "1", busy: true, repeats: false, hasGuests: false } });
  const store = new DirectChatStore("guest", repo, jest.fn().mockResolvedValue({ text: "Проверьте", requests: 1, sources: [], calendarProposals: [first, second] }));
  await store.initialize();
  store.setQuestion("Запиши оба");
  await store.send({ ...testModel, apiKey: "k", webSearchKey: "" });
  const id = store.getSnapshot().conversations[0].rows.at(-1)!.id;
  const row = () => find(store, id)!;
  let live = false, finish = (_: CalendarReceipt) => {};
  (applyCalendarChange as jest.Mock).mockImplementationOnce((_p, _card, active) => { live = active(); return new Promise(resolve => { finish = resolve; }); });
  const tap = store.confirmProposal(id, undefined, undefined, first);
  await store.confirmProposal(id, undefined, undefined, first);
  finish(receipt(first)); await tap;
  expect([live, (applyCalendarChange as jest.Mock).mock.calls.length]).toEqual([true, 1]);
  expect(row()).toMatchObject({ calendarProposals: [second], calendarReceipts: [receipt(first)] });
  (applyCalendarChange as jest.Mock).mockRejectedValueOnce(new Error("Доступ к этому календарю закрыт. Ничего не изменено."));
  await store.confirmProposal(id, undefined, undefined, second);
  expect(store.getSnapshot().error).toBe("Доступ к этому календарю закрыт. Ничего не изменено.");
  expect(row().calendarProposals).toEqual([second]);
  store.dismissProposal(id, second);
  expect(row().calendarProposals).toBeUndefined();
  const saved = row().calendarReceipts![0];
  const trace = jest.fn();
  const diagnostic = jest.spyOn(diagnostics, "diagnosticTrace").mockReturnValue(trace);
  (undoCalendarChange as jest.Mock).mockRejectedValueOnce(new CalendarWriteError("event_missing"));
  await store.undoProposal(id, saved);
  expect(trace).toHaveBeenCalledWith("memory.decision", { action: "undo", outcome: "rejected", reason: "event_missing" });
  expect(row().calendarReceipts).toEqual([saved]);
  (undoCalendarChange as jest.Mock).mockRejectedValueOnce(new CalendarWriteError("event_changed", ["notes", "repeat"]));
  await store.undoProposal(id, saved);
  expect(trace).toHaveBeenCalledWith("memory.decision", { action: "undo", outcome: "rejected", reason: "event_changed", changes: "notes,repeat" });
  expect(store.getSnapshot().error).toContain("описание, повтор");
  const prompt = { heading: "Удалить событие?", confirmLabel: "Удалить событие", changes: ["busy"], body: "Личное событие" };
  const ask = jest.fn(async (_profile, _receipt, active, review) => {
    if (!await review(prompt)) throw new CalendarWriteError("review_cancelled");
    expect(active()).toBe(true);
    return { ...saved, undone: true };
  });
  (undoCalendarChange as jest.Mock).mockImplementationOnce(ask).mockImplementationOnce(ask);
  const checking = store.undoProposal(id, saved);
  const pending = store.getSnapshot().calendarReview!;
  expect(pending).toMatchObject(prompt);
  await store.undoProposal(id, saved);
  expect(ask).toHaveBeenCalledTimes(1);
  store.dismissPrivateOverlays();
  await checking;
  expect(store.getSnapshot().calendarReview).toBeUndefined();
  expect(store.getSnapshot().error).toBe("");
  expect(row().calendarReceipts).toEqual([saved]);
  expect(trace).toHaveBeenCalledWith("calendar.undo_review", { changes: "busy" });
  expect(trace).toHaveBeenCalledWith("memory.decision", { action: "undo", outcome: "dismissed" });
  expect(JSON.stringify(trace.mock.calls)).not.toContain(prompt.body);
  const confirmed = store.undoProposal(id, saved);
  pending.decide(true);
  expect(store.getSnapshot().calendarReview).toMatchObject(prompt);
  store.getSnapshot().calendarReview!.decide(true);
  await confirmed;
  expect(store.getSnapshot().calendarReview).toBeUndefined();
  diagnostic.mockRestore();
  await store.checkpoint();
  expect(parseConversation(JSON.stringify(records.get("c1")))!.rows.find(r => r.id === id)!.calendarReceipts).toEqual([{ ...receipt(first), undone: true }]);
  store.dispose();
});
