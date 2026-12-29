import {historyForTurn} from "../history-search";
import {readApprovedHistory} from "../history-sources";
import * as connectionSettings from "../settings";

jest.mock("expo-crypto",()=>({randomUUID:()=>require("node:crypto").randomUUID()}));

async function search(prompt:string,texts:string[]) {
  const rows=texts.map((text,i)=>({text,role:"user" as const,conversationId:"old",rowId:"r"+i,version:String(i).repeat(64)}));
  const settings={allowHistory:true,provider:"openai-compatible",model:"m",baseUrl:"b",apiKey:"k"} as never;
  const history=historyForTurn({profile:"guest",currentId:"now",settings,signal:new AbortController().signal,active:()=>true,
    conversations:()=>[{id:"old",updatedAt:"u",rows:rows.map(r=>({id:r.rowId}))}] as never,
    repository:{async *readHistory(){yield {excerpts:rows,incomplete:false};},
      readHistorySource:async(_:unknown,ref:{rowId:string})=>rows.find(r=>r.rowId===ref.rowId)} as never})!;
  return (await readApprovedHistory({settings,prompt,history:[],approvedHistory:history.approvedHistory,
    transferAvailable:()=>true} as never,24_000))!;
}
beforeEach(()=>{jest.spyOn(connectionSettings,"historyGrantActive").mockResolvedValue(true);});
afterEach(()=>{jest.restoreAllMocks();});

test.each(["котёл","История котла"])("X006: «%s» finds every form of the word in past conversations",async prompt=>{
  const found=await search(prompt,["Котёл барахлит","У котла заменили датчик","В котле снова 1,4","Котлета по-киевски"]);
  expect(found.links.map(l=>l.rowId)).toEqual(["r0","r1","r2"]);
});

test("X006: a wording without matches leaves another one available, a repeated search closes the tool",async()=>{
  const guarded=(await search("котёл",["Котёл барахлит","Протерм шумит"])).protect();
  expect(await guarded.refineHistory!("бойлер",false)).toEqual({incomplete:true});
  expect((await guarded.refineHistory!("Протерм",false)).evidence).toContain("Протерм шумит");
  expect(await guarded.refineHistory!("Протерм",false)).toEqual({incomplete:true});
  expect(guarded.refineHistory).toBeUndefined();
});

test("the user's next message comes with a match in any wording, a message before it does not",async()=>{
  // Newest first, as the repository returns them.
  const found=await search("Когда забрать велосипед?",["Спасибо","Да не, в пятницу же","Велосипед забрать в среду","Полить цветы"]);
  expect(found.links.map(l=>l.rowId)).toEqual(["r1","r2"]);
});
