import { testModel } from "../../test-support/connection";
import * as corrections from "../note-correction";
import { DirectChatStore } from "../chat-store";
import type { ConversationRepository, SavedConversation } from "../conversations";
import { currentNoteSources, saveApprovedNote } from "../memory";
import { waitForApplicationSession } from "../../local-memory/storage";
import { loadModelCallLimit } from "../agent-preferences";
import { saveTransferPrompts } from "../transfer-prompts";
import { planDocumentSynthesis } from "../document-synthesis";
import { planDialogueSummary } from "../dialogue-summary";

jest.mock("../../local-memory/storage", () => ({ localMemorySessionUnlocked: () => true, waitForApplicationSession: jest.fn(async () => {}), withLocalMemoryDatabase: jest.fn(), onLocalMemorySessionChange: jest.fn(() => () => {}) }));
jest.mock("../memory", () => ({ searchApprovedNotes: jest.fn(async () => []), saveApprovedNote: jest.fn(async () => "note"), currentNoteSources: jest.fn() }));
jest.mock("expo-crypto", () => ({ randomUUID: () => "id-" + Math.random().toString(36).slice(2) }));
jest.mock("expo-secure-store", () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => {}) }));
jest.mock("../agent-preferences", () => ({ loadModelCallLimit: jest.fn(async () => 4) }));
const settings = { ...testModel, apiKey: "secret-key", webSearchKey: "search-secret" };
function repository() {
  const records = new Map<string, SavedConversation>();
  const repo: ConversationRepository = {
    load: jest.fn(async () => [...records.values()].map(c => JSON.parse(JSON.stringify(c)))),
    save: jest.fn(async c => { records.set(c.id, JSON.parse(JSON.stringify(c))); }),
    remove: jest.fn(async id => { records.delete(id); }),
  };
  return { records, repo };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
const turn = () => deferred<{ text: string; sources: string[]; requests: number }>();
const started = async (runner: jest.Mock) => { for (let i = 0; i < 20 && !runner.mock.calls.length; i++) await Promise.resolve(); expect(runner).toHaveBeenCalledTimes(1); };
beforeEach(() => { jest.clearAllMocks(); (waitForApplicationSession as jest.Mock).mockResolvedValue(undefined); (loadModelCallLimit as jest.Mock).mockResolvedValue(4); });

test("the saved call limit is captured per message and re-read for the next one", async () => {
  const { repo } = repository(); const answer = turn();
  const runner = jest.fn().mockReturnValueOnce(answer.promise).mockResolvedValue({ text: "Ответ", sources: [], requests: 1 });
  const store = new DirectChatStore("guest", repo, runner); await store.initialize();
  (loadModelCallLimit as jest.Mock).mockResolvedValue(2);
  store.setQuestion("Первый"); const first = store.send(settings); await started(runner);
  expect(runner.mock.calls[0][0].maxRequests).toBe(2);
  (loadModelCallLimit as jest.Mock).mockResolvedValue(7);
  expect(runner.mock.calls[0][0].maxRequests).toBe(2);
  answer.resolve({ text: "Ответ", sources: [], requests: 1 }); await first;
  store.setQuestion("Второй"); await store.send(settings);
  expect(runner.mock.calls[1][0].maxRequests).toBe(7); store.dispose();
});
test("an unreadable limit preserves the draft and spends no model call", async () => {
  const { repo } = repository(); const runner = jest.fn();
  const store = new DirectChatStore("guest", repo, runner); await store.initialize();
  (loadModelCallLimit as jest.Mock).mockRejectedValueOnce(new Error("corrupt_limit"));
  store.setQuestion("Вопрос"); await store.send(settings);
  expect(runner).not.toHaveBeenCalled();
  expect(store.getSnapshot().conversations[0].question).toBe("Вопрос");
  expect(store.getSnapshot().error).toContain("прочитать лимит");
  expect(store.getSnapshot().conversations[0].rows).toEqual([]);
  store.dispose();
});

test("a blank composer is transient across clearing, checkpoints and restored empty chats", async () => {
  const {repo,records}=repository();
  const store=new DirectChatStore("guest",repo,jest.fn());
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setQuestion("Текст");
  await store.checkpoint();
  expect(records.get(id)?.question).toBe("Текст");
  const saved=records.get(id)!;
  store.setQuestion("  ");
  await store.checkpoint();
  expect(records.size).toBe(0);
  store.dispose();
  records.set(id,{...saved,question:""});
  records.set("draft",{...saved,id:"draft"});
  const reopened=new DirectChatStore("guest",repo,jest.fn());
  await reopened.initialize();
  expect(reopened.getSnapshot().conversations.map(c=>c.id)).toEqual(["draft"]);
  reopened.dispose();
});

test("retrying a failed history load clears its error and enables a new conversation and message input", async () => {
  const { repo } = repository();
  (repo.load as jest.Mock).mockRejectedValueOnce(new Error("temporary_storage_failure"));
  const store = new DirectChatStore("guest", repo, jest.fn());
  await store.initialize(); expect(store.getSnapshot().ready).toBe(false);
  expect(store.getSnapshot().error).toContain("открыть историю");
  await store.initialize(); expect(store.getSnapshot()).toMatchObject({ ready: true, error: "" });
  const first=store.getSnapshot().activeId!;
  store.create(); store.create();
  await store.checkpoint();
  expect(store.getSnapshot().activeId).toBe(first);
  expect(repo.save).not.toHaveBeenCalled();
  expect(repo.remove).not.toHaveBeenCalled();
  store.setQuestion("Рабочий ввод");
  store.create();
  const next=store.getSnapshot().activeId!;
  expect(next).not.toBe(first);
  store.select(first);
  store.create();
  expect(store.getSnapshot().conversations).toHaveLength(2);
  await store.checkpoint();
  expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({id:first,question:"Рабочий ввод"}));
  store.dispose();
});

test("a detached screen and another conversation never abort work; full history survives a fresh store", async () => {
  const { records, repo } = repository(); const answer = turn();
  const runner = jest.fn((_options: any) => answer.promise); const store = new DirectChatStore("guest", repo, runner);
  await store.initialize(); const firstId = store.getSnapshot().activeId!;
  const unmountScreen = store.subscribe(jest.fn());
  store.setQuestion("Что приготовить?"); const sending = store.send(settings); await started(runner);
  expect(records.get(firstId)?.rows[0].text).toBe("Что приготовить?");
  runner.mock.calls[0][0].propose({ title: "Рецепт", body: "Паста" });
  unmountScreen(); store.create();
  expect(runner.mock.calls[0][0].signal.aborted).toBe(false);
  answer.resolve({ text: "Приготовьте пасту", sources: ["https://example.org/recipe"], requests: 1 }); await sending;
  expect(records.get(firstId)?.rows.at(-1)).toMatchObject({ role: "assistant", text: "Приготовьте пасту", sources: ["https://example.org/recipe"] });
  store.dispose(); const reopened = new DirectChatStore("guest", repo, runner); await reopened.initialize(); reopened.select(firstId);
  expect(reopened.getSnapshot().conversations.find(c => c.id === firstId)?.drafts).toHaveLength(1);
  expect(JSON.stringify([...records.values()])).not.toMatch(/secret-key|search-secret/);
  const note = reopened.getSnapshot().conversations.find(c => c.id === firstId)!.drafts[0];
  await reopened.approve(note); expect(saveApprovedNote).toHaveBeenCalledWith("guest", note,undefined,{conversationId:firstId,draftId:note.id});
  await reopened.checkpoint(); expect(records.get(firstId)?.drafts).toEqual([]); reopened.dispose();
});
test("explicit Stop aborts the transport and stores an interrupted turn without erasing messages", async () => {
  const { repo, records } = repository();
  const runner = jest.fn(options => new Promise<never>((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new Error("aborted")))));
  const store = new DirectChatStore("guest", repo, runner); await store.initialize();
  store.setQuestion("Вопрос"); const sending = store.send(settings); await started(runner); store.stop(); await sending;
  const current = store.getSnapshot().conversations[0];
  expect(current.busy).toBe(false); expect(current.rows.map(r => r.text)).toEqual(["Вопрос", "Запрос остановлен"]);
  expect(records.get(current.id)?.interrupted).toBe(false); store.dispose();
});
test("Stop keeps the answer fragment that already arrived", async () => {
  const { repo } = repository();
  const runner = jest.fn(options => new Promise<never>((_resolve, reject) => {
    options.onText("Первые две мысли.");
    options.signal.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  const store = new DirectChatStore("guest", repo, runner); await store.initialize();
  store.setQuestion("Вопрос"); const sending = store.send(settings); await started(runner); store.stop(); await sending;
  const current = store.getSnapshot().conversations[0];
  expect(current.rows.map(r => r.text)).toEqual(["Вопрос", "Первые две мысли.", "Ответ остановлен"]);
  expect(current.rows[1].role).toBe("assistant");
  store.dispose();
});
test("retry re-runs the same question without duplicating the user bubble", async () => {
  const { repo } = repository();
  const runner: jest.Mock = jest.fn((_options: any) => Promise.reject(new Error("Нет связи с сервером")));
  const store = new DirectChatStore("guest", repo, runner); await store.initialize();
  store.setQuestion("Вопрос"); await store.send(settings);
  for(let i=0;i<2;i++){
    const chat=store.getSnapshot().conversations[0];
    const error=chat.rows.at(-1)!;
    await store.retry(settings,chat.id,error.id);
    expect(store.getSnapshot().conversations[0].rows.map(r=>r.role)).toEqual(["user","info"]);
    expect(store.getSnapshot().conversations[0].rows.at(-1)!.id).not.toBe(error.id);
  }
  runner.mockImplementationOnce(() => Promise.resolve({ text: "Ответ после повтора", sources: [], requests: 1 }));
  const failed=store.getSnapshot().conversations[0];
  expect(failed.rows.at(-1)).toMatchObject({role:"info",error:true});
  await store.retry(settings,failed.id,failed.rows.at(-1)!.id);
  const current = store.getSnapshot().conversations[0];
  expect(current.rows.map(r=>r.role)).toEqual(["user","assistant"]);
  expect(current.rows.at(-1)).toMatchObject({ role: "assistant", text: "Ответ после повтора" });
  store.dispose();
});
test("X016: retry sends only the uncaptioned turn once and leaves the next draft intact", async () => {
  const {repo,records}=repository();
  const runner=jest.fn().mockResolvedValue({text:"Пришлите чек",sources:[],requests:1});
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  const file={id:"receipt",kind:"text" as const,mime:"text/plain",name:"receipt.txt",data:"Итого 840",size:9};
  store.setQuestion("Сейчас пришлю чек");
  await store.send(settings);
  store.setQuestion("  ");
  store.setAttachments(id,[file]);
  runner.mockRejectedValueOnce(new Error("Нет связи"));
  await store.send(settings);
  expect(records.get(id)?.rows.at(-1)).toMatchObject({role:"info",error:true});
  const times=records.get(id)!.rows.slice(0,3).map(row=>row.sentAt);
  for(const time of times) expect(new Date(time!).toISOString()).toBe(time);
  store.setQuestion("Другой вопрос");
  store.setAttachments(id,[{...file,id:"next",data:"Другой документ"}]);
  const errorId=records.get(id)!.rows.at(-1)!.id;
  await Promise.all([store.retry(settings,id,errorId),store.retry(settings,id,errorId)]);
  expect(runner).toHaveBeenCalledTimes(3);
  const retry=runner.mock.calls[2][0];
  expect(retry.prompt).toBe("");
  expect(retry.attachments).toEqual([expect.objectContaining({id:"receipt"})]);
  expect(retry.history.map((turn:any)=>turn.content)).toEqual(["Сейчас пришлю чек","Пришлите чек"]);
  expect(retry.history.map((turn:any)=>turn.sentAt)).toEqual(times.slice(0,2));
  expect(retry.promptSentAt).toBe(times[2]);
  expect(runner.mock.calls[1][0].promptSentAt).toBe(times[2]);
  const saved=records.get(id)!;
  expect(saved.rows.slice(0,3).map(row=>row.sentAt)).toEqual(times);
  expect(saved.rows.filter(row=>row.role==="user").map(row=>row.text)).toEqual(["Сейчас пришлю чек",""]);
  expect(saved.question).toBe("Другой вопрос");
  expect(saved.attachments).toEqual([expect.objectContaining({id:"next"})]);
  store.dispose();
});

test("X016: a stale retry cannot submit a newer file or cross conversations",async()=>{
  const {repo}=repository();
  const runner=jest.fn().mockRejectedValue(new Error("Нет связи"));
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const first=store.getSnapshot().activeId!;
  const fail=async(id:string,name:string)=>{
    store.setAttachments(id,[{id:name,name,kind:"text",mime:"text/plain",data:name,size:name.length}]);
    await store.send(settings);
    return store.getSnapshot().conversations.find(c=>c.id===id)!.rows.at(-1)!.id;
  };
  const old=await fail(first,"old.txt");
  const latest=await fail(first,"current.txt");
  await store.retry(settings,first,old);
  expect(runner).toHaveBeenCalledTimes(2);
  store.create();
  const second=store.getSnapshot().activeId!;
  const unrelated=await fail(second,"unrelated.txt");
  await store.retry(settings,first,latest);
  await store.retry(settings,first,unrelated);
  expect(runner).toHaveBeenCalledTimes(3);
  store.select(first);
  await store.retry(settings,first,latest);
  expect(runner).toHaveBeenCalledTimes(4);
  expect(runner.mock.calls[3][0].attachments[0].name).toBe("current.txt");
  store.dispose();
});

test("X016: an empty send or a rejected file cannot consume the draft",async()=>{
  const {repo}=repository();
  const runner=jest.fn();
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setQuestion("   ");
  await store.send(settings);
  const file={id:"a",name:"a.txt",kind:"text" as const,mime:"text/plain",data:"Текст",size:5};
  store.setQuestion("Моя подпись");
  store.setAttachments(id,[file]);
  expect(()=>store.setAttachments(id,[file,{...file,id:"bad",data:"\0"}])).toThrow();
  expect(()=>store.setAttachments(id,[file,file,file,file])).toThrow(/до 3/);
  expect(store.getSnapshot().conversations[0]).toMatchObject({
    question:"Моя подпись",attachments:[{id:"a",data:"Текст"}],rows:[],
  });
  expect(runner).not.toHaveBeenCalled();
  store.dispose();
});

test("a completed answer remains in memory through expired auth and is saved on unlock", async () => {
  const { repo, records } = repository(); const answer = turn(); const unlocked = deferred<void>();
  const runner = jest.fn((_options: any) => answer.promise); const store = new DirectChatStore("guest", repo, runner); await store.initialize();
  store.setQuestion("Вопрос"); const sending = store.send(settings); await started(runner);
  (waitForApplicationSession as jest.Mock).mockImplementation(() => unlocked.promise);
  answer.resolve({ text: "Ответ", sources: [], requests: 1 });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(store.getSnapshot().conversations[0].rows.at(-1)?.text).toBe("Ответ");
  expect(records.get(store.getSnapshot().activeId!)?.rows.at(-1)?.text).toBe("Вопрос");
  unlocked.resolve(); await sending; expect(records.get(store.getSnapshot().activeId!)?.rows.at(-1)?.text).toBe("Ответ"); store.dispose();
});
test("failure saving a submitted question spends no model request; history can be retried", async () => {
  const { repo, records } = repository(); const runner = jest.fn(); const store = new DirectChatStore("guest", repo, runner); await store.initialize(); await store.checkpoint();
  (repo.save as jest.Mock).mockRejectedValueOnce(new Error("disk_full")); store.setQuestion("Вопрос"); await store.send(settings);
  expect(runner).not.toHaveBeenCalled(); expect(store.getSnapshot().error).toContain("сохранить историю");
  expect(store.getSnapshot().conversations[0].question).toBe("Вопрос");
  expect(JSON.stringify(store.getSnapshot())).not.toContain("disk_full");
  await store.checkpoint();
  const id=store.getSnapshot().activeId!;
  expect(records.get(id)).toMatchObject({rows:[],question:"Вопрос",interrupted:false});
  expect(store.getSnapshot().error).toBe("");
  runner.mockResolvedValue({text:"Ответ",sources:[],requests:1});
  await Promise.all([store.send(settings),store.send(settings)]);
  expect(records.get(id)?.rows.map(x=>x.text)).toEqual(["Вопрос","Ответ"]);
  expect(runner).toHaveBeenCalledTimes(1);
  store.dispose();
});
test("cold start keeps the question and offers retry without silently re-spending an interrupted request", async () => {
  const { repo, records } = repository(); records.set("old", { id: "old", title: "Вопрос", createdAt: "2026-10-13", updatedAt: "2026-10-13", rows: [{ id: "u", role: "user", text: "Вопрос" }], drafts: [], question: "", interrupted: true });
  const runner = jest.fn(); const store = new DirectChatStore("guest", repo, runner); await store.initialize();
  expect(store.getSnapshot().conversations[0].rows.at(-1)?.text).toContain("закрылось"); expect(runner).not.toHaveBeenCalled();
  expect(records.get("old")?.interrupted).toBe(false);
  const retry=store.getSnapshot().conversations[0].rows.at(-1)!;
  runner.mockResolvedValue({text:"Ответ",sources:[],requests:1});
  await store.retry(settings,"old",retry.id);
  expect(records.get("old")?.rows.filter(x=>x.role==="user").map(x=>x.id)).toEqual(["u"]);
  expect(runner).toHaveBeenCalledTimes(1);
  store.dispose();
});
test("profile disposal aborts pending jobs, and repositories do not mix accounts", async () => {
  const a = repository(), b = repository(); const answer = turn(); const runner = jest.fn((_options: any) => answer.promise);
  const guest = new DirectChatStore("guest", a.repo, runner); await guest.initialize(); guest.setQuestion("Личная переписка"); const sending = guest.send(settings); await started(runner);
  guest.dispose(); expect(runner.mock.calls[0][0].signal.aborted).toBe(true);
  const account = new DirectChatStore("other", b.repo, runner); await account.initialize();
  expect(JSON.stringify(account.getSnapshot())).not.toContain("Личная переписка");
  answer.resolve({ text: "Поздний ответ", sources: [], requests: 1 }); await sending;
  expect(JSON.stringify([...b.records.values()])).not.toContain("Поздний ответ"); account.dispose();
});

test("a checkpoint across multiple chats cannot overwrite a reply completed while another chat saves", async () => {
  const { repo, records } = repository(); const firstAnswer = turn(), secondAnswer = turn();
  const runner = jest.fn().mockImplementationOnce(() => firstAnswer.promise).mockImplementationOnce(() => secondAnswer.promise);
  const store = new DirectChatStore("guest", repo, runner); await store.initialize();
  const first = store.getSnapshot().activeId!; store.setQuestion("Первый"); const sendingFirst = store.send(settings); await started(runner);
  store.create(); store.setQuestion("Второй"); const sendingSecond = store.send(settings);
  for (let i = 0; i < 20 && runner.mock.calls.length < 2; i++) await Promise.resolve();
  expect(runner).toHaveBeenCalledTimes(2);
  const gate = deferred<void>();
  (repo.save as jest.Mock).mockImplementationOnce(async c => { await gate.promise; records.set(c.id, JSON.parse(JSON.stringify(c))); });
  const saving = store.checkpoint();
  firstAnswer.resolve({ text: "Первый ответ", sources: [], requests: 1 });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  gate.resolve(); await saving; await sendingFirst;
  secondAnswer.resolve({ text: "Второй ответ", sources: [], requests: 1 }); await sendingSecond;
  expect(records.get(first)?.rows.at(-1)?.text).toBe("Первый ответ"); expect(records.get(first)?.interrupted).toBe(false); store.dispose();
});

test("an overlong pasted note is rejected before sending and the unsent text stays editable", async () => {
  const { repo } = repository(); const runner = jest.fn(); const store = new DirectChatStore("guest", repo, runner);
  await store.initialize();
  const prompt = "Рецепт ".repeat(15_000);
  store.setQuestion(prompt);
  await store.send(settings);
  expect(runner).not.toHaveBeenCalled();
  expect(store.getSnapshot().error).toContain("100 000");
  expect(store.getSnapshot().conversations[0].question).toBe(prompt);
  expect(store.getSnapshot().conversations[0].rows).toHaveLength(0);
  store.dispose();
});

test("confirmation during a model turn survives late state and stale approval", async () => {
  const { beginTask, recordEvidence } = require("../task-state");
  const { repo, records } = repository(); const answer = deferred<any>();
  let pending: any;
  const runner = jest.fn(async (opts: any) => {
    const id = opts.propose({ title: "Ужин", body: "Форель" });
    pending = recordEvidence(beginTask(undefined, "Ужин"), { tool: "draft_memory_fact", outcome: "pending_confirmation", subject: id, excerpt: "Форель" });
    opts.onTaskState(pending); return answer.promise;
  });
  const store = new DirectChatStore("guest", repo, runner); await store.initialize();
  store.setQuestion("Запомни ужин"); const sending = store.send(settings); await started(runner);
  const draft = store.getSnapshot().conversations[0].drafts[0];
  (saveApprovedNote as jest.Mock).mockRejectedValueOnce(new Error("disk"));
  await store.approve(draft);
  expect(store.getSnapshot().conversations[0].draftError?.id).toBe(draft.id);
  expect(store.getSnapshot().error).toBe("");
  expect(store.getSnapshot().conversations[0].taskState?.evidence[0].outcome).toBe("pending_confirmation");
  await Promise.all([store.approve({...draft, section:'documents'}), store.approve(draft)]);
  await store.approve(draft);
  expect(store.getSnapshot().conversations[0].draftError).toBeUndefined();
  expect(saveApprovedNote).toHaveBeenLastCalledWith('guest',draft,undefined,{conversationId:store.getSnapshot().activeId,draftId:draft.id});
  expect(saveApprovedNote).toHaveBeenCalledTimes(2);
  answer.resolve({ text: "Готово", sources: [], requests: 1, taskState: pending, proposalIds: [draft.id] }); await sending;
  const conversation = store.getSnapshot().conversations[0];
  expect(conversation.taskState?.evidence[0].outcome).toBe("saved");
  expect(conversation.rows.some(r => r.text.includes("ещё не сохранена"))).toBe(false);
  expect(records.get(conversation.id)?.taskState?.evidence[0].outcome).toBe("saved"); store.dispose();
});

test("editing a proposal changes only its text and one approval links the actual record", async () => {
  const { repo, records } = repository();
  const runner = jest.fn(async (opts: any) => {
    const id = opts.propose({ title: "Заголовок", body: "Первый текст", section: "documents", kind: "note" });
    return { text: "Проверьте текст.", proposalIds: [id], sources: [], requests: 1 };
  });
  const store = new DirectChatStore("guest", repo, runner);
  await store.initialize();
  store.setQuestion("Запомни"); await store.send(settings);
  const c = store.getSnapshot().conversations[0], original = c.drafts[0];
  store.editDraft(original.id, "Новый текст");
  await store.checkpoint("active");
  expect(records.get(c.id)?.drafts[0]).toMatchObject({body:"Новый текст", section:"documents"});
  expect(saveApprovedNote).not.toHaveBeenCalled();
  await store.approve(original);
  expect(saveApprovedNote).not.toHaveBeenCalled();
  const reviewed=store.getSnapshot().conversations[0].drafts[0];
  await Promise.all([store.approve(reviewed), store.approve(reviewed)]);
  await store.checkpoint();
  expect(saveApprovedNote).toHaveBeenCalledTimes(1);
  expect(saveApprovedNote).toHaveBeenCalledWith("guest", { ...original, body:"Новый текст", titleCheck:true },undefined,{conversationId:c.id,draftId:original.id});
  expect(records.get(c.id)?.rows.at(-1)).toMatchObject({role:"info", memory:[{id:"note", title:"Заголовок"}]});
  expect(records.get(c.id)?.drafts).toEqual([]);
  expect(records.get(c.id)?.taskState?.evidence).toContainEqual(
    expect.objectContaining({subject:original.id,outcome:"saved",excerpt:""}));
  expect(JSON.stringify(records.get(c.id)?.taskState)).not.toMatch(/Новый текст/);
  expect(runner).toHaveBeenCalledTimes(1);
  store.dispose();
});

test("discarding local edits never sends them with a follow-up or stores a note", async () => {
  const { repo } = repository();
  const runner = jest.fn(async (opts: any) => {
    if (opts.prompt === "Ещё") return { text: "Ответ", sources: [], requests: 1 };
    const id = opts.propose({title:"План",body:"Текст"});
    return {text:"Запомнить?",proposalIds:[id],sources:[],requests:1};
  });
  const store = new DirectChatStore("guest", repo, runner);
  await store.initialize(); store.setQuestion("Запомни"); await store.send(settings);
  const original = store.getSnapshot().conversations[0].drafts[0];
  store.editDraft(original.id,"Частная правка");
  store.dismiss(store.getSnapshot().conversations[0].drafts[0]);
  store.setQuestion("Ещё"); await store.send(settings);
  expect(JSON.stringify(runner.mock.calls[1][0])).not.toContain("Частная правка");
  expect(saveApprovedNote).not.toHaveBeenCalled();
  store.dispose();
});

test("reopened chat restores the selection beyond history window", async () => {
  const { beginTask } = require("../task-state"); const { repo, records } = repository();
  records.set("old", { id: "old", title: "Ужин", createdAt: "2026-10-18", updatedAt: "2026-10-18", question: "", drafts: [],
    rows: Array.from({ length: 20 }, (_, i) => ({ id: String(i), role: i % 2 ? "assistant" as const : "user" as const, text: "Обсуждение" })),
    taskState: { ...beginTask(undefined, "Ужин"), selection: "Форель" } });
  const runner = jest.fn(async () => ({ text: "Ответ", sources: [], requests: 1 }));
  const store = new DirectChatStore("guest", repo, runner); await store.initialize();
  expect(store.getSnapshot().conversations[0].taskState?.turnStatus).toBe("interrupted");
  store.setQuestion("На двоих"); await store.send(settings);
  expect((runner.mock.calls as any)[0][0].taskState).toMatchObject({ selection: "Форель" }); store.dispose();
});

test('attachment drafts survive a new store; picking does not call model or save a note; Send carries bytes', async () => {
  const {repo, records}=repository(); const runner=jest.fn().mockResolvedValue({text:'Файл прочитан',sources:[],requests:1});
  const store=new DirectChatStore('guest',repo,runner);await store.initialize(); const id=store.getSnapshot().activeId!;
  const file={id:'file',name:'note.txt',kind:'text' as const,mime:'text/plain',data:'Содержимое файла',size:30};
  store.setAttachments(id,[file]);await store.checkpoint();expect(runner).not.toHaveBeenCalled();expect(saveApprovedNote).not.toHaveBeenCalled();
  const reopened=new DirectChatStore('guest',repo,runner);await reopened.initialize();
  expect(reopened.getSnapshot().conversations[0].attachments?.[0].data).toBe(file.data);
  await reopened.send(settings);expect(runner.mock.calls[0][0].attachments[0].data).toBe(file.data);
  expect(records.get(id)?.rows[0].attachments?.[0].data).toBe(file.data);expect(records.get(id)?.attachments).toEqual([]);
  reopened.setQuestion('Расскажи подробнее');await reopened.send(settings);
  expect(runner.mock.calls[1][0].history[0].attachments[0].data).toBe(file.data);
  store.dispose();reopened.dispose();
});
test("X016: a rejected file turn has no accepted row and keeps the original editable draft",async()=>{
  const {repo,records}=repository();
  const runner=jest.fn(),store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setQuestion("  Вопрос  ");
  store.setAttachments(id,[{id:"f",name:"x.txt",kind:"text",mime:"text/plain",data:"Text",size:4}]);
  (loadModelCallLimit as jest.Mock).mockRejectedValueOnce(new Error("bad limit"));
  await store.send(settings);
  expect(runner).not.toHaveBeenCalled();
  expect(records.get(id)).toMatchObject({question:"  Вопрос  ",rows:[],attachments:[{id:"f"}]});
  store.setAttachments(id,[]);
  expect(store.getSnapshot().conversations[0].attachments).toEqual([]);
  store.dispose();
});

test("X016: Stop while checking the budget keeps the unsent draft and the previous conversation",async()=>{
  const {repo,records}=repository();
  const limit=deferred<number>();
  const runner=jest.fn().mockResolvedValue({text:"Ответ",sources:[],requests:1});
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setQuestion("Первый");
  await store.send(settings);
  (loadModelCallLimit as jest.Mock).mockReturnValueOnce(limit.promise);
  store.setQuestion("Второй");
  const next=store.send(settings);
  store.stop();
  limit.resolve(4);
  await next;
  expect(records.get(id)?.rows.map(x=>x.text)).toEqual(["Первый","Ответ"]);
  expect(records.get(id)).toMatchObject({question:"Второй",interrupted:false});
  expect(runner).toHaveBeenCalledTimes(1);
  store.dispose();
});

test("X016: a checkpoint and new typing during acceptance cannot erase the row or refill the composer",async()=>{
  const {repo,records}=repository();
  const writing=deferred<void>(),release=deferred<void>(),answer=turn();
  const runner=jest.fn(()=>answer.promise);
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  await store.checkpoint();
  (repo.save as jest.Mock).mockImplementationOnce(async c=>{
    writing.resolve(); await release.promise; records.set(id,c);
  });
  store.setQuestion("Сумма");
  const sending=store.send(settings);
  await writing.promise;
  expect(store.getSnapshot().conversations[0]).toMatchObject({rows:[],question:"Сумма"});
  expect(runner).not.toHaveBeenCalled();
  await store.send(settings);
  store.setQuestion("Следующий вопрос");
  const checkpoint=store.checkpoint();
  release.resolve();
  await checkpoint;
  expect(records.get(id)).toMatchObject({question:"Следующий вопрос",rows:[{text:"Сумма"}],interrupted:true});
  expect(records.get(id)).not.toHaveProperty("accepting");
  expect(runner).toHaveBeenCalledTimes(1);
  store.setQuestion("Следующий вопрос с уточнением");
  answer.resolve({text:"Ответ",sources:[],requests:1});
  await sending;
  expect(records.get(id)?.rows.map(x=>x.text)).toEqual(["Сумма","Ответ"]);
  expect(records.get(id)?.question).toBe("Следующий вопрос с уточнением");
  store.dispose();
});

test('external Share appends atomically to the current draft without model invocation or note save',async()=>{
  const {repo,records}=repository(),runner=jest.fn();const store=new DirectChatStore('guest',repo,runner);await store.initialize();const id=store.getSnapshot().activeId!;
  const file={id:'share',name:'x.txt',kind:'text' as const,mime:'text/plain',data:'File',size:12};store.setQuestion('Мой черновик');
  store.sharedDraft(id,'https://example.org',[file]);expect(store.getSnapshot().conversations[0].question).toBe('Мой черновик');
  store.appendSharedDraft(id,'https://example.org',[file]);await store.checkpoint();expect(records.get(id)?.question).toBe('Мой черновик\n\nhttps://example.org');expect(records.get(id)?.attachments).toHaveLength(1);expect(runner).not.toHaveBeenCalled();expect(saveApprovedNote).not.toHaveBeenCalled();
  const before=JSON.stringify(store.getSnapshot());expect(()=>store.appendSharedDraft(id,'x'.repeat(100_000),[])).toThrow("100 000");expect(()=>store.appendSharedDraft(id,'new',Array(3).fill(file))).toThrow('3 файлов');expect(JSON.stringify(store.getSnapshot())).toBe(before);
  store.create();expect(()=>store.appendSharedDraft(id,'late',[])).toThrow('недоступен');store.dispose();
});

const tinyImage={id:"i",name:"bike.png",mime:"image/png" as const,kind:"image" as const,
  data:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVz8AAAAASUVORK5CYII=",size:68};
const deepseekPro={...settings,provider:"openai-compatible" as const,baseUrl:"https://api.deepseek.com",model:"deepseek-v4-pro"};
test.each(["deepseek-v4-pro","deepseek-flash","custom"])("H5: no historical photos go to %s",async model=>{
  const {repo,records}=repository(),runner=jest.fn(async(_opts:any)=>({text:"Без фото ответить нельзя",sources:[],requests:1}));
  records.set("old",{id:"old",title:"Фото",createdAt:"2026-11-02",updatedAt:"2026-11-02",
    rows:[{id:"oldphoto",role:"user",text:"Найди велосипед",attachments:[tinyImage]}],
    drafts:[],question:"",interrupted:false});
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  store.setQuestion("О чём говорили?");await store.send({...deepseekPro,model});
  expect(runner).toHaveBeenCalledTimes(1);
  const history=runner.mock.calls[0][0].history;
  expect(history[0].content).toContain("Изображения из этого старого сообщения не переданы");
  expect(JSON.stringify(history)).not.toContain(tinyImage.data);
  expect(records.get("old")!.rows[0].attachments).toEqual([tinyImage]);
  store.dispose();
});
test("H5: a photo is searched on the phone, viewing it needs permission",async()=>{
  const {repo}=repository(),runner=jest.fn(async(_opts:any)=>({text:"Поиск",sources:[],requests:1}));
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setQuestion("Это у меня уже было?");store.setAttachments(id,[tinyImage]);
  await store.send(deepseekPro);
  expect(runner.mock.calls[0][0]).toMatchObject({localPhotoCount:1,attachments:[]});
  expect(runner.mock.calls[0][0].requestPhotoAccess).toEqual(expect.any(Function));
  store.dispose();
});

test("H-DOC1b2: long documents require an explicit approval key before store/model mutation",async()=>{
  const {repo,records}=repository();
  const runner=jest.fn(async(args:any)=>({text:args.prompt.includes("ПРОВЕРЕННЫЕ МЕТКИ")?"Общий вывод":"Вывод части",sources:[],requests:1}));
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  const id=store.getSnapshot().activeId!;
  const sources=[
    {id:"d1",name:"first.txt",kind:"text" as const,mime:"text/plain",data:"A".repeat(20_000),size:60_000},
    {id:"d2",name:"second.txt",kind:"text" as const,mime:"text/plain",data:"Б".repeat(20_000),size:60_000},
  ];
  store.setQuestion("Перескажи отдельно и вместе");
  store.setAttachments(id,sources);
  await store.send(settings);
  expect(runner).not.toHaveBeenCalled();
  expect(store.getSnapshot().conversations[0].attachments).toEqual(sources);
  expect(store.getSnapshot().conversations[0].rows).toHaveLength(0);
  const plan=planDocumentSynthesis(sources,settings.model)!;
  for(const approval of [plan.approvalKey,{approvalKey:"stale",calls:5},{approvalKey:plan.approvalKey,calls:6}]) {
    (loadModelCallLimit as jest.Mock).mockResolvedValueOnce(2);
    await store.send(settings,approval);
    expect(runner).not.toHaveBeenCalled();
    expect(store.getSnapshot().conversations[0].attachments).toEqual(sources);
    (loadModelCallLimit as jest.Mock).mockReset();
  }
  (loadModelCallLimit as jest.Mock).mockResolvedValueOnce(2);
  await store.send(settings,{approvalKey:plan.approvalKey,calls:5});
  expect(runner).toHaveBeenCalledTimes(5);
  expect(store.getSnapshot().conversations[0].rows.at(-1)).toMatchObject({role:"assistant",text:"Общий вывод"});
  expect(records.get(id)?.rows[0].attachments).toEqual(sources);
  expect(runner.mock.calls[0][0].settings.apiKey).toBe(settings.apiKey);
  (loadModelCallLimit as jest.Mock).mockResolvedValueOnce(2);
  store.setQuestion("Следующий вопрос");
  await store.send(settings);
  expect(runner.mock.calls.at(-1)![0].maxRequests).toBe(2);
  store.dispose();
});

test("H-SAVE1b: confirmed summary is durable in SQLCipher chat, but not a memory note until user saves",async()=>{
  const {repo,records}=repository();
  const original:SavedConversation={id:"summary-chat",title:"Исходный диалог",createdAt:"2026-11-02",
    updatedAt:"2026-11-03",rows:[{id:"u1",role:"user",text:"Выбери из статей главные темы"},
      {id:"a1",role:"assistant",text:"Статьи о машинном обучении"}],question:"",drafts:[]};
  records.set(original.id,original);
  const runner=jest.fn(async(o:any)=>({text:"Кратко: **машинное обучение**.",sources:[],requests:1}));
  const store=new DirectChatStore("guest",repo,runner); await store.initialize();
  const plan=planDialogueSummary(original,"all",settings.model,settings.provider);
  const result=await store.summarizeForNote(original.id,settings,"all",plan.approvalKey);
  const snapshot=records.get(original.id)!;
  expect(result.conversationId).toBe(original.id);
  expect(snapshot.rows.at(-1)).toMatchObject({id:result.rowId,role:"assistant",
    dialogueSummary:{scope:"all",includedRows:2,totalRows:2}});
  expect(snapshot.rows.at(-1)?.text).toContain("2 текстовых сообщений из 2");
  expect(snapshot.interrupted).toBe(false);
  expect(runner).toHaveBeenCalledTimes(1);
  expect(saveApprovedNote).not.toHaveBeenCalled();
  store.dispose();
});
test("a summary includes answers on notes, keeps their basis and leaves out the closed ones",async()=>{
  const {repo,records}=repository();
  const original:SavedConversation={id:"summary-chat",title:"Диалог",createdAt:"2026-11-02",updatedAt:"2026-11-03",question:"",drafts:[],rows:[
    {id:"u1",role:"user",text:"Где палатка?"},
    {id:"a1",role:"assistant",text:"Палатка на балконе",noteSources:[{id:"tent",version:1,originRowId:"gone"}]},
    {id:"a2",role:"assistant",text:"Код 4821",memory:[{id:"closed",title:"Код",via:"assistant"}]},
    {id:"a3",role:"assistant",text:"Из закрытой беседы",historySources:[{conversationId:"missing",rowId:"r",role:"user",version:"a".repeat(64)}]}]};
  records.set(original.id,original);
  const now=async(_profile:string,refs:readonly {id:string}[])=>refs.map(ref=>ref.id==="closed" ? undefined
    : {source:{...ref,version:3},changed:true});
  (currentNoteSources as jest.Mock).mockImplementation(now);
  const runner=jest.fn(async(_options:any)=>({text:"Палатка дома.",sources:[],requests:1}));
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  try {
    const allowed={...settings,allowHistory:true};
    const key=planDialogueSummary(original,"all",settings.model,settings.provider).approvalKey;
    await store.summarizeForNote(original.id,allowed,"all",key);
    const sent=runner.mock.calls[0][0].prompt;
    expect(sent).toContain("Палатка на балконе");
    expect(sent).not.toMatch(/4821|Из закрытой беседы/);
    expect(sent.match(/Ответ скрыт/g)).toHaveLength(2);
    expect(records.get(original.id)!.rows.at(-1)).toMatchObject({dialogueSummary:{scope:"all"},noteSources:[{id:"tent",version:3}]});
    // A note closed while the model was writing: nothing is saved.
    const saved=records.get(original.id)!;
    const again=planDialogueSummary(saved,"all",settings.model,settings.provider).approvalKey;
    runner.mockImplementationOnce(async()=>{
      (currentNoteSources as jest.Mock).mockImplementation(async(_p:string,refs:unknown[])=>refs.map(()=>undefined));
      return {text:"Палатка дома.",sources:[],requests:1};
    });
    await expect(store.summarizeForNote(original.id,allowed,"all",again)).rejects.toThrow("Результат не сохранён");
    expect(records.get(original.id)!.rows).toHaveLength(saved.rows.length);
  } finally {(currentNoteSources as jest.Mock).mockReset();store.dispose();}
});
test("H-SAVE1b: stale approval or explicit Stop never adds a misleading summary",async()=>{
  const {repo,records}=repository();
  const original:SavedConversation={id:"summary-chat",title:"Диалог",createdAt:"2026-11-02",
    updatedAt:"2026-11-03",rows:[{id:"u1",role:"user",text:"Что произошло?"}],question:"",drafts:[]};
  records.set(original.id,original);
  const runner=jest.fn((o:any)=>new Promise<never>((_resolve,reject)=>{
    o.signal.addEventListener("abort",()=>reject(new Error("aborted")));
  }));
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  const plan=planDialogueSummary(original,"all",settings.model,settings.provider);
  await expect(store.summarizeForNote(original.id,settings,"all","stale-approval")).rejects.toThrow("изменились");
  expect(runner).not.toHaveBeenCalled();
  const pending=store.summarizeForNote(original.id,settings,"all",plan.approvalKey);
  await started(runner);
  store.stop(original.id);
  await expect(pending).rejects.toThrow();
  expect(records.get(original.id)?.rows).toHaveLength(1);
  expect(store.getSnapshot().conversations[0].busy).toBe(false);
  store.dispose();
});

test("context: one model turn commits the topic and source answer together in SQLCipher",async()=>{
  const {repo,records}=repository();
  const runner=jest.fn().mockResolvedValue({
    text:"Возьмите аккумулятор",sources:[],requests:2,
    contextCandidate:{topic:"Выбор аккумулятора",sectionSlug:null,reason:"Обсуждение автомобиля"},
  });
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  store.setQuestion("Подскажи аккумулятор");await store.send(settings);
  const c=store.getSnapshot().conversations[0],saved=records.get(c.id)!;
  expect(runner.mock.calls[0][0].context).toBeUndefined();
  expect(c.context).toEqual({topic:"Выбор аккумулятора",sectionSlug:null,pinned:false});
  expect(c.title).toBe("Выбор аккумулятора");
  expect(c.rows.at(-1)).toMatchObject({role:"assistant",text:"Возьмите аккумулятор",
    contextChange:{previousTopic:null,topic:"Выбор аккумулятора",sectionName:null}});
  expect(saved.context).toEqual(c.context);
  expect(saved.rows.at(-1)).toEqual(c.rows.at(-1));
  store.dispose();
});

test("context: a restored pin stays local across a topic switch",async()=>{
  const {repo,records}=repository();
  const runner=jest.fn().mockResolvedValue({text:"Про рецепт",sources:[],requests:2,
    contextCandidate:{topic:"Лазанья",sectionSlug:null,reason:"Смена темы"}});
  const first=new DirectChatStore("guest",repo,runner);await first.initialize();
  const c=first.getSnapshot().conversations[0];
  await first.checkpoint(); first.dispose();
  records.set(c.id,{...c,context:{topic:"Авто",sectionSlug:"old-pin",pinned:true}});
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  store.setQuestion("Теперь рецепт");await store.send(settings);
  const after=records.get(c.id)!;
  expect(runner.mock.calls[0][0].sections).toBeUndefined();
  expect(after.context).toEqual({topic:"Лазанья",sectionSlug:"old-pin",pinned:true});
  expect(after.rows.at(-1)?.contextChange).toMatchObject({previousTopic:"Авто",topic:"Лазанья"});
  store.dispose();
});

test("context: an interrupted/failed model answer never saves a proposed new topic",async()=>{
  const {repo,records}=repository();
  const runner=jest.fn()
    .mockResolvedValueOnce({text:"Готово",sources:[],requests:2,
      contextCandidate:{topic:"Работа",sectionSlug:null,reason:"Проект"}})
    .mockRejectedValueOnce(new Error("network failure"));
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  store.setQuestion("Проект");await store.send(settings);
  store.setQuestion("А теперь отпуск");await store.send(settings);
  const saved=records.get(store.getSnapshot().activeId!)!;
  expect(saved.context).toMatchObject({topic:"Работа",sectionSlug:null});
  expect(saved.rows.filter(r=>r.contextChange)).toHaveLength(1);
  store.dispose();
});

test("context: an invalid/unknown section cannot be committed despite model claim",async()=>{
  const {repo,records}=repository();
  const runner=jest.fn().mockResolvedValue({text:"Рецепт",sources:[],requests:2,
    contextCandidate:{topic:"Рецепты",sectionSlug:"made-up",reason:"Источник"}});
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  store.setQuestion("Готовим");await store.send(settings);
  const saved=records.get(store.getSnapshot().activeId!)!;
  expect(saved.context).toBeUndefined();
  expect(saved.rows.at(-1)?.contextChange).toBeUndefined();
  store.dispose();
});

test("upload in chat is classified in the SAME model dialogue turn, with user attachment retained",async()=>{
  const {repo,records}=repository();
  const runner=jest.fn().mockResolvedValue({
    text:"В файле конспект проекта",sources:[],requests:2,
    contextCandidate:{topic:"Конспект PersAI",sectionSlug:null,reason:"Прочитанное содержимое файла"},
  });
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setAttachments(id,[{id:"file1",name:"notes.txt",kind:"text",mime:"text/plain",
    data:"План проекта PersAI",size:34}]);
  await store.send(settings);
  const saved=records.get(id)!;
  expect(runner.mock.calls[0][0].contextClassificationEnabled).toBe(true);
  expect(runner.mock.calls[0][0].attachments).toEqual([
    expect.objectContaining({id:"file1",name:"notes.txt"})]);
  expect(saved.context).toMatchObject({topic:"Конспект PersAI",sectionSlug:null});
  expect(saved.rows[0].attachments).toEqual([expect.objectContaining({id:"file1"})]);
  expect(saved.rows[1].contextChange?.sectionName).toBeNull();
  store.dispose();
});

test("one allowed model request keeps ordinary answer available and does not offer a two-call context tool",async()=>{
  const {repo,records}=repository();
  (loadModelCallLimit as jest.Mock).mockResolvedValueOnce(1);
  const runner=jest.fn().mockImplementation(async options=>{
    expect(options.maxRequests).toBe(1);
    expect(options.contextClassificationEnabled).toBe(false);
    return {text:"Ответ в одном обращении",sources:[],requests:1};
  });
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  store.setQuestion("Что делать?");
  await store.send(settings);
  const c=records.get(store.getSnapshot().activeId!)!;
  expect(c.rows.at(-1)?.text).toBe("Ответ в одном обращении");
  expect(c.context).toBeUndefined();
  store.dispose();
});

test("an edited draft drops the date, person and name the model took from the old text, even across a restart", async () => {
  jest.useFakeTimers();
  const { repo } = repository();
  const runner = jest.fn(async (opts: any) => {
    const id = opts.propose({ title:"Билет", body:"Встреча 11 декабря", date:"2026-12-11", person:"Полина", personAlias:"Лина" });
    return { text:"Проверьте.", proposalIds:[id], sources:[], requests:1 };
  });
  const store = new DirectChatStore("guest", repo, runner);
  const reopened = new DirectChatStore("guest", repo);
  try {
    await store.initialize();
    store.setQuestion("Запомни"); await store.send(settings);
    const original = store.getSnapshot().conversations[0].drafts[0];
    expect(original.personAlias).toBe("Лина");
    store.editDraft(original.id, "Встреча 18 декабря");
    await jest.advanceTimersByTimeAsync(300);
    store.dispose();
    await reopened.initialize();
    const current = reopened.getSnapshot().conversations[0].drafts[0];
    expect(current).toMatchObject({title:"Билет", body:"Встреча 18 декабря", titleCheck:true});
    for (const field of ["date", "person", "personAlias"] as const) expect(current[field]).toBeUndefined();
    await reopened.approve(current);
    expect(saveApprovedNote).toHaveBeenCalledWith("guest", expect.objectContaining({body:"Встреча 18 декабря",titleCheck:true}),
      undefined,{conversationId:reopened.getSnapshot().activeId,draftId:original.id});
    const saved = (saveApprovedNote as jest.Mock).mock.calls.at(-1)[1];
    expect([saved.person, saved.personAlias, saved.date]).toEqual([undefined, undefined, undefined]);
  } finally { store.dispose(); reopened.dispose(); jest.useRealTimers(); }
});

test("removing the guessed name keeps the draft text and saves no link", async () => {
  const { repo } = repository();
  const store = new DirectChatStore("guest", repo, jest.fn(async (opts: any) => ({ text:"Проверьте.", sources:[], requests:1,
    proposalIds:[opts.propose({ title:"Увлечение", body:"Санёк любит рыбалку", person:"Александр", personAlias:"Санёк" })] })));
  await store.initialize();
  store.setQuestion("Санёк любит рыбалку"); await store.send(settings);
  const chat = () => store.getSnapshot().conversations[0];
  store.dropDraftPerson(chat().drafts[0].id);
  await store.approve(chat().drafts[0]);
  expect(saveApprovedNote).toHaveBeenLastCalledWith("guest", expect.objectContaining({ body:"Санёк любит рыбалку",
    person:undefined, personAlias:undefined }), undefined, expect.anything());
  store.dispose();
});

test("switching flushes the old composer immediately and a pending timer cannot undo Send", async () => {
  jest.useFakeTimers();
  const { repo, records } = repository();
  const runner = jest.fn(async () => ({text:"Ответ", sources:[], requests:1}));
  const store = new DirectChatStore("guest", repo, runner);
  try {
    await store.initialize();
    const first = store.getSnapshot().activeId!;
    store.setQuestion("Не отправлено");
    store.create();
    const second = store.getSnapshot().activeId!;
    store.setQuestion("Отправлено");
    await store.send(settings);
    await jest.advanceTimersByTimeAsync(500);
    expect(records.get(first)?.question).toBe("Не отправлено");
    expect(records.get(second)?.question).toBe("");
    expect(records.get(second)?.rows.at(-1)?.text).toBe("Ответ");
  } finally { store.dispose(); jest.useRealTimers(); }
});

test.each(["switch","stop","lock","allow"])("web approval is scoped to an active, unlocked turn (%s)", async mode => {
  const { repo, records } = repository();
  const requested = deferred<void>();
  let granted: boolean | undefined;
  const runner = jest.fn(async (opts:any) => {
    const approval = opts.confirmWeb({kind:"search",provider:"tavily",value:"тестовый запрос"});
    requested.resolve();
    granted = await approval;
    return {text:"Готово",sources:[],requests:1};
  });
  const store = new DirectChatStore("guest", repo, runner);
  await store.initialize();
  store.setQuestion("Уточни");
  const sending = store.send({...settings});
  await requested.promise;
  const approval = store.getSnapshot().transferApproval!;
  expect(approval.value).toBe("тестовый запрос");
  if (mode === "switch") store.create();
  if (mode === "stop") store.stop();
  if (mode === "lock") require("../../local-memory/storage").onLocalMemorySessionChange.mock.calls.at(-1)[0](false);
  approval.decide(true);
  await sending;
  expect(granted).toBe(mode === "allow");
  expect(store.getSnapshot().transferApproval).toBeUndefined();
  expect(JSON.stringify([...records.values()])).not.toContain("тестовый запрос");
  store.dispose();
});


test("X016: AppLock revokes a photo grant between approval and serialization",async()=>{
  const {repo,records}=repository();
  const runner=jest.fn(async(opts:any)=>{
    const permission=opts.requestPhotoAccess();
    const sheet=store.getSnapshot().transferApproval!;
    sheet.decide(true);
    const take=await permission;
    const session=require("../../local-memory/storage").onLocalMemorySessionChange.mock.calls.at(-1)[0];
    session(false);
    session(true);
    sheet.decide(true);
    expect(take()).toEqual([]);
    return {text:"Без снимка",sources:[],requests:1};
  });
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setAttachments(id,[tinyImage]);
  await store.send({...deepseekPro,model:"deepseek-flash"});
  expect(records.get(id)?.rows.at(-1)?.text).toBe("Без снимка");
  expect(JSON.stringify(records.get(id))).not.toContain(tinyImage.data);
  store.dispose();
});

test("X017: owner opens the original locally, returns to the same draft and ignores late or missing text",async()=>{
  const {records,repo}=repository();
  const link={conversationId:"other",rowId:"u",role:"user" as const,version:"a".repeat(64)};
  const chat={id:"current",title:"Размер",createdAt:"old",updatedAt:"now",question:"Новый черновик",drafts:[],
    rows:[{id:"a",role:"assistant" as const,text:"Из беседы",historySources:[link]}]};
  records.set(chat.id,chat);
  records.set("other",{...chat,id:"other",rows:[{id:"u",role:"user",text:"Старая копия"}]});
  const request=deferred<any>();
  repo.readHistorySource=jest.fn().mockResolvedValueOnce({...link,text:"Оригинал"})
    .mockReturnValueOnce(request.promise).mockResolvedValue(undefined);
  const runner=jest.fn();
  const store=new DirectChatStore("guest",repo,runner);
  await store.initialize();
  const source=store.getSnapshot().conversations[0].rows[0].historySources![0];
  await store.openSource(source);
  expect(store.getSnapshot().sourcePreview?.text).toBe("Оригинал");
  store.closeSource();
  expect(store.getSnapshot().sourcePreview).toBeUndefined();
  const pending=store.openSource(source);
  store.dismissPrivateOverlays();
  request.resolve({...link,text:"Старый ответ"});
  await pending;
  expect(store.getSnapshot().sourcePreview).toBeUndefined();
  await store.openSource(source);
  expect(store.getSnapshot().sourcePreview).toBeUndefined();
  expect(store.getSnapshot().notice).toContain("недоступно");
  const locator={conversationId:"current",rowId:"a"};
  (repo.readHistorySource as jest.Mock).mockResolvedValueOnce({...link,text:"Оригинал"});
  expect((await store.prepareReplyNote(locator)).body).toBe("Из беседы");
  await expect(store.prepareReplyNote(locator)).rejects.toThrow("Исходные сообщения");
  const late=deferred<any>();
  (repo.readHistorySource as jest.Mock).mockReturnValueOnce(late.promise);
  const saving=store.prepareReplyNote(locator);
  store.dismissPrivateOverlays();
  late.resolve({...link,text:"Оригинал"});
  await expect(saving).rejects.toThrow("Исходные сообщения");
  expect(store.getSnapshot().activeId).toBe("current");
  expect(store.getSnapshot().conversations[0].question).toBe(chat.question);
  expect(repo.save).not.toHaveBeenCalled();
  expect(runner).not.toHaveBeenCalled();
  store.dispose();
});

describe("standing transfer choice", () => {
  afterEach(() => saveTransferPrompts("guest", "all"));
  const lock = (open: boolean) => require("../../local-memory/storage").onLocalMemorySessionChange.mock.calls.at(-1)[0](open);
  async function run(runner: (o: any, store: DirectChatStore) => Promise<void>) {
    const {repo,records}=repository();
    const store: DirectChatStore=new DirectChatStore("guest",repo,async (o:any)=>{
      await runner(o,store);
      return {text:"Готово",sources:[],requests:1};
    });
    await store.initialize();
    const id=store.getSnapshot().activeId!;
    store.setAttachments(id,[tinyImage]);
    store.setQuestion("Что это?");
    await store.send({...settings});
    const chat=store.getSnapshot().conversations.find(c=>c.id===id)!;
    expect(chat.rows.at(-1)?.text).toBe("Готово");
    store.dispose();
    return {chat,records};
  }
  const query={kind:"search",provider:"tavily",value:"цена красок"};

  test("«Не спрашивать» sends a photo and a query without a sheet, also after leaving the app", async () => {
    await saveTransferPrompts("guest","none");
    const {chat,records}=await run(async (o,store)=>{
      const take=await o.requestPhotoAccess();
      store.dismissPrivateOverlays();
      expect(take()).toHaveLength(1);
      expect(await o.confirmWeb(query)).toBe(true);
      expect([o.transferAvailable("photo"),o.transferAvailable("web")]).toEqual([true,true]);
      expect(store.getSnapshot().transferApproval).toBeUndefined();
    });
    expect(chat.webSent).toEqual([query]);
    expect(JSON.stringify([...records.values()])).not.toContain("цена красок");
  });
  test("«Только чувствительное» still asks about the photo, and leaving ends that grant alone", async () => {
    await saveTransferPrompts("guest","sensitive");
    await run(async (o,store)=>{
      const permission=o.requestPhotoAccess();
      store.getSnapshot().transferApproval!.decide(true);
      const take=await permission;
      expect(await o.confirmWeb(query)).toBe(true);
      store.dismissPrivateOverlays();
      expect(take()).toEqual([]);
      expect([o.transferAvailable("photo"),o.transferAvailable("web")]).toEqual([false,true]);
    });
  });
  test("a lock ends the standing choice for the running turn, even after unlocking", async () => {
    await saveTransferPrompts("guest","none");
    await run(async o=>{
      const take=await o.requestPhotoAccess();
      lock(false); lock(true);
      expect(take()).toEqual([]);
      expect(await o.confirmWeb(query)).toBe(false);
      expect(o.transferAvailable("web")).toBe(false);
    });
  });
  test("returning to questions applies to the next transfer of the same turn", async () => {
    await saveTransferPrompts("guest","none");
    await run(async (o,store)=>{
      expect(await o.confirmWeb(query)).toBe(true);
      await saveTransferPrompts("guest","all");
      const second=o.confirmWeb(query);
      store.getSnapshot().transferApproval!.decide(false);
      expect(await second).toBe(false);
    });
  });
});

test("every additional public query has a distinct numbered decision within that message",async()=>{
  const {repo}=repository();
  const runner=jest.fn(async(o:any)=>{
    for (const value of ["стоимость красок","цена красок"]) {
      await o.confirmWeb({kind:"search",provider:"tavily",value});
    }
    return {text:"Готово",sources:[],requests:3};
  });
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  const decisions:number[]=[];
  store.subscribe(()=>{
    const request=store.getSnapshot().transferApproval;
    if(request){decisions.push(request.searchNumber!);request.decide(request.searchNumber===1);}
  });
  for (const q of ["Акрил","Гуашь"]){store.setQuestion(q);await store.send(settings);}
  expect(decisions).toEqual([1,2,1,2]);
  store.dispose();
});

test.each([1,2])("retry after failed document part %i requires fresh approval and never borrows the next draft",async failAt=>{
  const {repo,records}=repository();
  let requests=0;
  const runner=jest.fn(async(args:any)=>{
    if(++requests===failAt)throw new Error("offline");
    return {text:"Готовый результат",sources:[],requests:1};
  });
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  const id=store.getSnapshot().activeId!;
  const input={id:"old",name:"contract.txt",kind:"text" as const,mime:"text/plain",data:"A".repeat(25000),size:25000};
  const next={...input,id:"next",name:"other.txt",data:"другая заявка",size:39};
  const plan=planDocumentSynthesis([input],settings.model)!;
  store.setQuestion("Условия аренды");store.setAttachments(id,[input]);
  await store.send(settings,plan.approvalKey);
  const failed=records.get(id)!.rows.at(-1)!;
  expect(failed.error).toBe(true);
  store.setQuestion("Новая тема");store.setAttachments(id,[next]);
  await store.retry(settings,id,failed.id);
  expect(requests).toBe(failAt);
  await Promise.all([store.retry(settings,id,failed.id,plan.approvalKey),store.retry(settings,id,failed.id,plan.approvalKey)]);
  expect(requests).toBe(failAt+plan.calls);
  expect(JSON.stringify(runner.mock.calls.map(([arg])=>arg.prompt))).not.toContain(next.data);
  expect(records.get(id)).toMatchObject({question:"Новая тема",attachments:[next]});
  expect(records.get(id)!.rows).toMatchObject([
    {role:"user",text:"Условия аренды"},{role:"info",text:expect.stringContaining("Обработано")},
    {role:"assistant",text:"Готовый результат"},
  ]);
  expect(records.get(id)!.rows.some(r=>r.error)).toBe(false);
  store.dispose();
});

test.each([0,1])("photo recovery reuses the accepted user input only, image count %i",async count=>{
  const {repo}=repository();
  const runner=jest.fn().mockResolvedValueOnce({text:"Подготовьте фото",sources:[],requests:1,photoAction:"prepare"})
    .mockResolvedValueOnce({text:"Совпадение",sources:[],requests:1});
  const store=new DirectChatStore("guest",repo,runner);await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setQuestion("Найди похожие фото");
  if(count)store.setAttachments(id,[tinyImage]);
  await store.send(settings);
  const recovery=store.getSnapshot().conversations[0].rows.at(-1)!;
  expect(recovery.photoAction).toBe("prepare");
  expect(runner).toHaveBeenCalledTimes(1);
  store.setQuestion("Не отправлять");
  await store.retry(settings,id,recovery.id);
  expect(runner).toHaveBeenCalledTimes(2);
  expect(runner.mock.calls[1][0]).toMatchObject({prompt:"Найди похожие фото",localPhotoCount:count});
  expect(store.getSnapshot().conversations[0].question).toBe("Не отправлять");
  store.dispose();
});

test("a user-entered current-chat prefix is ordinary persisted draft text, even before a first send",async()=>{
  const {repo,records}=repository();
  const store=new DirectChatStore("guest",repo,jest.fn());await store.initialize();
  const question="Только в этом чате. Проверь условия аренды";
  store.setQuestion(question);await store.checkpoint();
  expect(records.get(store.getSnapshot().activeId!)?.question).toBe(question);
  store.dispose();
  const restored=new DirectChatStore("guest",repo,jest.fn());await restored.initialize();
  expect(restored.getSnapshot().conversations[0]).toMatchObject({question,rows:[]});
  restored.dispose();
});

test("example preview never owns the saved draft and cannot cross a chat switch",async()=>{
  const {repo,records}=repository();
  const store=new DirectChatStore("guest",repo);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  expect(store.previewExample(id,"","Напомни, где ключи")).toBe(true);
  await store.checkpoint();
  expect(records.size).toBe(0);
  store.setQuestion("Мой текст");
  expect(store.exampleText()).toBeUndefined();
  expect(store.previewExample(id,"","устарело")).toBe(false);
  expect(store.previewExample(id,"Мой текст","заменить")).toBe(true);
  await store.checkpoint();
  expect(records.get(id)?.question).toBe("Мой текст");
  store.create();
  expect(store.exampleText()).toBeUndefined();
  expect(store.previewExample(id,"Мой текст","устарело")).toBe(false);
  store.dispose();
});

test("X005: approving a correction expires its competitor in another live chat",async()=>{
  const {repo}=repository();
  const proposal=(replacement:string)=>({title:"Время",sources:[{id:"lesson",version:1}],
    change:{id:"lesson",version:1,collectionId:"notes",startChar:0,endChar:2,
      original:"18",replacement,left:"",right:":00"}});
  const first=proposal("19"),second=proposal("17");
  const runner=jest.fn();
  const store=new DirectChatStore("guest",repo,runner);
  const write=jest.spyOn(corrections,"applyCorrection").mockResolvedValue({
    id:"lesson",version:2,collectionId:"notes",undoRevision:"revision"});
  try{
    await store.initialize();
    for(const choice of [first,second]){
      if(choice===second)store.create();
      runner.mockResolvedValueOnce({text:"Проверить",sources:[],requests:1,correctionProposals:[choice]});
      store.setQuestion("Исправь время на "+choice.change.replacement);
      await store.send(settings);
    }
    const rows=()=>store.getSnapshot().conversations.flatMap(c=>c.rows);
    const old=rows().find(r=>r.correctionProposals?.[0]===first)!;
    const winner=rows().find(r=>r.correctionProposals?.[0]===second)!;
    await store.confirmProposal(winner.id,undefined,undefined,second);
    expect(write).toHaveBeenCalledTimes(1);
    expect(rows().find(r=>r.id===old.id)?.text).toContain("истёк");
    expect(rows().some(r=>r.correctionProposals?.[0])).toBe(false);
    expect(rows().find(r=>r.id===winner.id)?.correctionReceipts?.[0]?.version).toBe(2);
  }finally{write.mockRestore();store.dispose();}
});

test("removing all chats waits for no answer, includes unsaved drafts and leaves one blank chat", async () => {
  const { repo, records } = repository(); const answer = turn();
  repo.removeAll = jest.fn(async () => { records.clear(); });
  const runner = jest.fn().mockReturnValueOnce(answer.promise);
  const store = new DirectChatStore("guest", repo, runner); await store.initialize();
  store.setQuestion("Вопрос"); const sending = store.send(settings); await started(runner);
  await expect(store.removeAll()).rejects.toThrow("cleanup_chat_busy");
  expect(repo.removeAll).not.toHaveBeenCalled();
  answer.resolve({ text: "Ответ", sources: [], requests: 1 }); await sending;
  store.create(); store.setQuestion("Черновик");
  await store.removeAll();
  // The debounced draft must not come back after the deletion.
  store.flushDraft(); await store.checkpoint();
  expect(records.size).toBe(0);
  expect(store.getSnapshot().conversations).toHaveLength(1);
  expect(store.getSnapshot().conversations[0]).toMatchObject({ rows: [], question: "" });
  store.dispose();
});
test("a failed removal of all chats keeps them usable", async () => {
  const { repo } = repository();
  repo.removeAll = jest.fn(async () => { throw new Error("disk"); });
  const store = new DirectChatStore("guest", repo, jest.fn()); await store.initialize();
  store.setQuestion("Черновик");
  await expect(store.removeAll()).rejects.toThrow("disk");
  expect(store.cleanupBlocked()).toBe(false);
  expect(store.getSnapshot().conversations[0].question).toBe("Черновик");
  await store.checkpoint();
  expect(repo.save).toHaveBeenCalled();
  store.dispose();
});

test("unlocking never resumes a bulk deletion queued before the lock", async () => {
  const { repo } = repository();
  repo.removeAll = jest.fn(async () => {});
  const store = new DirectChatStore("guest", repo, jest.fn()); await store.initialize();
  store.setQuestion("Оставить черновик");
  const session = require("../../local-memory/storage").onLocalMemorySessionChange.mock.calls.at(-1)[0];
  const pending = store.removeAll();
  session(false);
  session(true);
  await expect(pending).rejects.toThrow("application_locked");
  expect(repo.removeAll).not.toHaveBeenCalled();
  expect(store.getSnapshot().conversations[0].question).toBe("Оставить черновик");
  expect(store.cleanupBlocked()).toBe(false);
  store.dispose();
});
