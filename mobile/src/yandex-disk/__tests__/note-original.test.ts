import { fetch as nativeFetch } from "expo/fetch";
import { inspectDisk } from "../account";
import { diskNoteDocument } from "../read";
import { ChatNotePhotos } from "../../media/chat-note-photos";
import { saveMediaNote } from "../../media/attachments";

const mockCache = new Map<string, number[]>();
jest.mock("expo-file-system", () => ({
  Paths:{cache:"file:///cache"}, FileMode:{WriteOnly:"w"},
  Directory:class { uri:string; constructor(...parts:string[]) { this.uri=parts.join("/"); } create() {} },
  File:class {
    uri:string;
    constructor(dir:string|{uri:string},name:string) { this.uri=typeof dir==="string" ? dir : dir.uri+"/"+name; }
    create() { mockCache.set(this.uri,[]); }
    get exists() { return mockCache.has(this.uri); }
    delete() { mockCache.delete(this.uri); }
    get size() { return mockCache.get(this.uri)?.length; }
    get md5() { return mockCache.get(this.uri)?.join("")==="123" ? "abc" : "different"; }
    open() { return {writeBytes:(b:Uint8Array)=>mockCache.get(this.uri)!.push(...b),close:()=>{}}; }
  },
}));
jest.mock("expo/fetch",()=>({fetch:jest.fn()}));
jest.mock("expo-crypto",()=>({randomUUID:jest.fn(()=> "opaque-id")}));
jest.mock("../account",()=>({diskToken:async()=>"token",inspectDisk:jest.fn()}));
jest.mock("../../media/attachments",()=>({saveMediaNote:jest.fn(),MAX_TOTAL_ORIGINAL_BYTES:80*1024*1024}));
jest.mock("../../media/vision-chat-camera",()=>({}));

const http=nativeFetch as unknown as jest.Mock;
const source={type:"file" as const,path:"disk:/Фото/снимок.jpg",name:"снимок.jpg",mime:"image/jpeg",size:3,md5:"abc"};
const draft={id:"draft",title:"Осень",body:"Описание",private:true as const};
function respond(bytes:number[],duringRead?:()=>void) {
  const queue=[new Uint8Array(bytes)];
  http.mockResolvedValueOnce({ok:true,status:200,json:async()=>({href:"https://downloader.disk.yandex.ru/x"})})
    .mockResolvedValueOnce({ok:true,status:200,body:{getReader:()=>({
      read:async()=>{ duringRead?.(); return queue.length ? {done:false,value:queue.shift()} : {done:true}; },
      cancel:async()=>{},
    })}});
}
beforeEach(()=>{
  http.mockReset();
  (saveMediaNote as jest.Mock).mockReset();
  (inspectDisk as jest.Mock).mockResolvedValue({connected:true});
});
afterEach(()=>expect(mockCache.size).toBe(0));

test("the total note limit is checked before any download",async()=>{
  const files=["one","two"].map(name=>diskNoteDocument("guest",{...source,name:name+".jpg",size:41*1024*1024}));
  await expect(new ChatNotePhotos().save("guest","chat",draft,files)).rejects.toThrow("80 МБ");
  expect(http).not.toHaveBeenCalled();
});

test("the approved note receives the unmodified bytes in the existing writer, then loses the temporary copy",async()=>{
  const file=diskNoteDocument("guest",source);
  expect(http).not.toHaveBeenCalled();
  respond([1,2,3]);
  (saveMediaNote as jest.Mock).mockImplementationOnce(async(profile,input)=>{
    expect(profile).toBe("guest");
    expect(input).toMatchObject({title:draft.title,body:draft.body,sensitivity:"sensitive",
      files:[{name:source.name,mimeType:source.mime}]});
    expect(mockCache.get(input.files[0].uri)).toEqual([1,2,3]);
    return "note";
  });
  const id=await new ChatNotePhotos().save("guest","chat",draft,[file]);
  expect(id).toBe("note");
  expect(new URL(http.mock.calls[0][0]).searchParams.get("path")).toBe(source.path);
  expect(saveMediaNote).toHaveBeenCalledTimes(1);
});
test("a protected source is checked again after download and before the write",async()=>{
  respond([1,2,3]);
  const file=diskNoteDocument("guest",source);
  const verify=async()=>{
    expect(mockCache.size).toBe(1);
    throw new Error("stale");
  };
  await expect(new ChatNotePhotos().save("guest","chat",draft,[file],verify)).rejects.toThrow("stale");
  expect(saveMediaNote).not.toHaveBeenCalled();
});
test.each(["changed","lock","disconnect","write failure"])("no leftover copy or fallback on %s",async cause=>{
  const materials=new ChatNotePhotos();
  const file=diskNoteDocument("guest",source);
  respond(cause==="changed" ? [3,2,1] : [1,2,3],()=>{ if(cause==="lock") materials.release(); });
  if(cause==="disconnect") (inspectDisk as jest.Mock).mockResolvedValueOnce({connected:false});
  (saveMediaNote as jest.Mock).mockRejectedValueOnce(new Error("storage"));
  const result=materials.save("guest","chat",draft,[file]);
  if(cause==="changed") await expect(result).rejects.toMatchObject({code:"file_changed"});
  else if(cause==="disconnect") await expect(result).rejects.toMatchObject({code:"sign_in_again"});
  else await expect(result).rejects.toThrow();
  expect(saveMediaNote).toHaveBeenCalledTimes(cause==="write failure" ? 1 : 0);
});
