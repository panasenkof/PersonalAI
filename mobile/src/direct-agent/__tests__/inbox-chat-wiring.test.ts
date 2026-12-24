import { DirectChatStore } from "../chat-store";
import { parseConversation, type ConversationRepository, type SavedConversation } from "../conversations";
import { defaultDirectPreferences } from "../settings";
import { onLocalMemorySessionChange, waitForApplicationSession } from "../../local-memory/storage";

jest.mock("../../local-memory/storage",()=>({
  waitForApplicationSession:jest.fn(async()=>{}),
  localMemorySessionUnlocked:jest.fn(()=>true),
  onLocalMemorySessionChange:jest.fn(()=>()=>{}),
  withLocalMemoryDatabase:jest.fn(),
}));
jest.mock("../memory",()=>({
  searchApprovedNotes:jest.fn(async()=>[]),
  proposableMemorySections:jest.fn(async()=>[]),
  saveApprovedNote:jest.fn(),
}));
let mockAsk=true;
jest.mock("../transfer-prompts",()=>({
  loadTransferPrompts:jest.fn(async()=>"all"),
  needsTransferPrompt:()=>mockAsk,
}));
jest.mock("../agent-preferences",()=>({
  loadModelCallLimit:jest.fn(async()=>4),
}));
let mockSequence=0;
jest.mock("expo-crypto",()=>({
  randomUUID:()=> "inbox-ui-"+String(++mockSequence),
}));
const settings={...defaultDirectPreferences,
  model:"test-model",apiKey:"test-key",allowWeb:true,webSearchKey:"test-key"};
const approval={
  conversationId:"",limit:2,label:"Разрешить разбор 2 записей из «Входящих»",
};
function repo() {
  const records=new Map<string,SavedConversation>();
  const storage:ConversationRepository={
    load:jest.fn(async()=>[...records.values()].map(x=>JSON.parse(JSON.stringify(x)))),
    save:jest.fn(async c=>{records.set(c.id,JSON.parse(JSON.stringify(c)));}),
    remove:jest.fn(async id=>{records.delete(id);}),
  };
  return {storage,records};
}

beforeEach(()=>{
  mockSequence=0;mockAsk=true;
  jest.clearAllMocks();
  (waitForApplicationSession as jest.Mock).mockResolvedValue(undefined);
});

test("S9-1b: LLM consent card awaits tap; only following turn can expose private reader",async()=>{
  const {storage,records}=repo();
  const runner=jest.fn(async(opts:any)=>{
    if(runner.mock.calls.length===1){
      expect(opts.listInboxForTriage).toBeUndefined();
      expect(opts.requestInboxTriageApproval).toEqual(expect.any(Function));
      const result=opts.requestInboxTriageApproval(2);
      expect(result).toMatchObject({conversationId:opts.context?.id || expect.any(String),limit:2});
      return {text:"Требуется разрешение",sources:[],requests:1,inboxApproval:result};
    }
    expect(opts.listInboxForTriage).toEqual(expect.any(Function));
    expect(opts.settings.allowWeb).toBe(false);
    return {text:"Найдены записи для предварительного разбора",sources:[],requests:1};
  });
  const store=new DirectChatStore("guest",storage,runner);
  await store.initialize();
  const id=store.getSnapshot().activeId!;
  store.setQuestion("Разбери входящие");
  await store.send(settings);
  expect(runner).toHaveBeenCalledTimes(1);
  const first=store.getSnapshot().conversations[0].rows.find(x=>x.inboxApproval);
  expect(first?.inboxApproval).toMatchObject({conversationId:id,limit:2});
  expect(JSON.stringify(records.get(id))).not.toMatch(/Конфиденциальный текст|secret-key/);
  await store.confirmProposal(first!.id,settings);
  expect(runner).toHaveBeenCalledTimes(2);
  expect(store.getSnapshot().conversations[0].rows.find(x=>x.id===first!.id)?.inboxApproval)
    .toBeUndefined();
  expect(store.getSnapshot().conversations[0].rows.at(-1)?.text)
    .toContain("предварительного разбора");
  expect(store.getSnapshot().conversations[0].rows.at(-1)?.inboxTriageResult).toBe(true);
  expect(parseConversation(JSON.stringify(records.get(id)))?.rows.some(x=>x.inboxApproval))
    .toBe(false);
  store.dispose();
});

test("S9-1b: refusing or changing conversation revokes grant and cannot trigger another model turn",async()=>{
  const {storage}=repo();
  const runner=jest.fn(async(opts:any)=>({
    text:"Требуется разрешение",sources:[],requests:1,
    inboxApproval:opts.requestInboxTriageApproval(2),
  }));
  const store=new DirectChatStore("guest",storage,runner);
  await store.initialize();
  store.setQuestion("Разбери записи");
  await store.send(settings);
  const row=store.getSnapshot().conversations[0].rows.find(x=>x.inboxApproval)!;
  store.dismissProposal(row.id);
  await store.confirmProposal(row.id,settings);
  expect(runner).toHaveBeenCalledTimes(1);
  const first=store.getSnapshot().activeId!;
  store.create();
  store.select(first);
  expect(store.getSnapshot().conversations.find(x=>x.id===first)?.rows.find(x=>x.id===row.id)?.inboxApproval)
    .toBeUndefined();
  store.dispose();
});

test("S9-1b: a lock event kills pending approval even after app reopens",async()=>{
  const {storage}=repo();
  const runner=jest.fn(async(opts:any)=>({
    text:"Требуется разрешение",sources:[],requests:1,
    inboxApproval:opts.requestInboxTriageApproval(2),
  }));
  const store=new DirectChatStore("guest",storage,runner);
  await store.initialize();
  store.setQuestion("Разбери записи");
  await store.send(settings);
  const row=store.getSnapshot().conversations[0].rows.find(x=>x.inboxApproval)!;
  const listener=(onLocalMemorySessionChange as jest.Mock).mock.calls[0][0];
  listener(false);
  listener(true);
  await store.confirmProposal(row.id,settings);
  expect(runner).toHaveBeenCalledTimes(1);
  expect(store.getSnapshot().error).toContain("устарело");
  store.dispose();
});

test("with prompts off the inbox is read once without a tap, and saving still waits for one",async()=>{
  mockAsk=false;
  const {storage}=repo();
  // The model asks again even inside the reading turn: that must not loop.
  const runner=jest.fn(async(opts:any)=>({
    text:"Ответ",sources:[],requests:1,inboxApproval:opts.requestInboxTriageApproval?.(2),
  }));
  const store=new DirectChatStore("guest",storage,runner);
  await store.initialize();
  store.setQuestion("Разбери входящие");
  await store.send(settings);
  expect(runner).toHaveBeenCalledTimes(2);
  expect(runner.mock.calls[0][0].listInboxForTriage).toBeUndefined();
  expect(runner.mock.calls[1][0].listInboxForTriage).toEqual(expect.any(Function));
  expect(runner.mock.calls[1][0].settings.allowWeb).toBe(false);
  store.dispose();
});

test("with prompts off a lock during the turn leaves the inbox card waiting",async()=>{
  mockAsk=false;
  const {storage}=repo();
  const runner=jest.fn(async(opts:any)=>{
    const inboxApproval=opts.requestInboxTriageApproval(2);
    const listener=(onLocalMemorySessionChange as jest.Mock).mock.calls[0][0];
    listener(false);
    listener(true);
    return {text:"Требуется разрешение",sources:[],requests:1,inboxApproval};
  });
  const store=new DirectChatStore("guest",storage,runner);
  await store.initialize();
  store.setQuestion("Разбери входящие");
  await store.send(settings);
  expect(runner).toHaveBeenCalledTimes(1);
  store.dispose();
});
