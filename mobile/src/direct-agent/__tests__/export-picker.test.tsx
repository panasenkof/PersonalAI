/** The save window of Android sends the app to the background. The real provider,
 * store and card handler run here; only the window and the file are imitated. */
let mockDuring=()=>{};
const mockWrite=jest.fn();
jest.mock("expo-crypto",()=>({randomUUID:()=>"id-"+Math.random()}));
jest.mock("expo-modules-core",()=>({
  ...jest.requireActual("expo-modules-core"),
  requireNativeModule:(name:string)=>{
    if(name!=="PersaiExport")return jest.requireActual("expo-modules-core").requireNativeModule(name);
    return {createDocumentAsync:async()=>{mockDuring();return "content://docs/document/1";}};
  },
}));
jest.mock("expo-file-system",()=>({File:class {
  size=0;text="";
  write(t:string){this.text=t;mockWrite(t);}
  textSync(){return this.text;}
  delete(){}
}}));
jest.mock("../../local-memory/transaction",()=>({withUnlockedTransaction:(db:unknown,run:(tx:unknown)=>unknown)=>run(db)}));
jest.mock("../../local-memory/storage",()=>({...jest.requireActual("../../local-memory/storage"),
  waitForApplicationSession:async()=>{},withLocalMemoryDatabase:(_p:string,run:(db:unknown)=>unknown)=>run({})}));
jest.mock("../../local-memory/agent-catalog",()=>({readAllowedRecord:async()=>({title:"Теплица",section:"Дом",version:1,
  createdAt:"2026-10-01T09:00:00.000Z",payload:JSON.stringify({body:"Полив утром"}),attachments:0})}));
jest.mock("../../profile/ProfileContext",()=>({useProfile:()=>"guest"}));
jest.mock("../enrich-runner",()=>({scheduleIndexTerms:()=>{}}));
jest.mock("../../media/photo-index-runner",()=>({schedulePhotoIndex:()=>{}}));
jest.mock("../../media/vector-runner",()=>({scheduleVectors:()=>{}}));
jest.mock("../../setup/status",()=>({setupReport:()=>{}}));
const mockLoad=jest.fn();
jest.mock("../conversations",()=>({...jest.requireActual("../conversations"),conversationRepository:()=>({load:mockLoad,save:async()=>{}})}));
import React from "react";
import {AppState} from "react-native";
import {render,waitFor} from "@testing-library/react-native";
import {DirectChatProvider,useOptionalChatStore} from "../ChatContext";
import type {DirectChatStore} from "../chat-store";
import {authorizeLocalMemorySession,revokeLocalMemorySession} from "../../local-memory/storage";

test.each(["return","lock and unlock","another chat"])("system save window: %s",async mode=>{
  mockWrite.mockClear();
  const chat=(id:string,row:object)=>({id,title:id,createdAt:"2026-12-29T20:00:00Z",updatedAt:"2026-12-29T20:00:00Z",question:"",drafts:[],
    rows:[{id:"r"+id,role:"assistant",text:"Сохранить?",...row}]});
  const exportProposal={title:"Теплица",summary:"",texts:true,selection:{notes:[{id:"A",version:1}]},
    members:[{id:"A",version:1}],titles:["Теплица"],attachments:0,summaryRead:0};
  mockLoad.mockResolvedValue([chat("c",{exportProposal}),chat("d",{})]);
  const listeners=new Set<(s:string)=>void>();
  const on=jest.spyOn(AppState,"addEventListener").mockImplementation(((kind:string,fn:(s:string)=>void)=>{
    if(kind==="change")listeners.add(fn);
    return {remove:()=>listeners.delete(fn)};
  }) as never);
  const go=(state:"active"|"background")=>{AppState.currentState=state;for(const fn of [...listeners])fn(state);};
  go("active");authorizeLocalMemorySession();
  let found:DirectChatStore|null=null;
  const Child=()=>{found=useOptionalChatStore();return null;};
  const tree=render(<DirectChatProvider><Child/></DirectChatProvider>);
  try {
    const store=found as unknown as DirectChatStore;
    await waitFor(()=>expect(store.getSnapshot().ready).toBe(true));
    store.select("c");
    mockDuring=()=>{
      go("background");
      if(mode==="lock and unlock"){revokeLocalMemorySession();authorizeLocalMemorySession();}
      if(mode==="another chat")store.select("d");
      go("active");
    };
    await store.confirmProposal("rc");
    if(mode==="return"){
      expect(store.getSnapshot().error).toBe("");
      expect(mockWrite).toHaveBeenCalledWith(expect.stringContaining("Полив утром"));
    } else {
      expect(mockWrite).not.toHaveBeenCalled();
      expect(store.getSnapshot().error).toBe("Действие устарело. Файл не записан.");
    }
  } finally {tree.unmount();on.mockRestore();revokeLocalMemorySession();}
});
