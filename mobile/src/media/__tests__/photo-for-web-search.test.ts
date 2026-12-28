import { manipulateAsync } from "expo-image-manipulator";
import { localMemorySessionUnlocked } from "../../local-memory/storage";
import { photoForWebSearch } from "../photo-copy";

const mockDelete=jest.fn();
const mockWrite=jest.fn();
jest.mock("expo-crypto",()=>({randomUUID:()=>"temporary"}));
jest.mock("expo-image-manipulator",()=>({manipulateAsync:jest.fn(),SaveFormat:{JPEG:"jpeg"}}));
jest.mock("expo-file-system",()=>({
  Paths:{cache:"file:///cache"},
  Directory:jest.fn().mockImplementation(()=>({create:jest.fn()})),
  File:jest.fn().mockImplementation((uri:unknown,name?:string)=>{
    const path=name ? "file:///cache/"+name : String(uri);
    return {uri:path,exists:true,write:(bytes:Uint8Array)=>mockWrite(path,bytes),
      base64:async()=>"encoded:"+path,delete:()=>mockDelete(path)};
  }),
}));
jest.mock("../../local-memory/storage",()=>({localMemorySessionUnlocked:jest.fn()}));
const convert=manipulateAsync as jest.Mock;
const photo={id:"p",name:"p.jpg",kind:"image" as const,mime:"image/jpeg",size:6,
  data:Buffer.from([255,216,255,1,2,3]).toString("base64")};
const live=()=>new AbortController().signal;
beforeEach(()=>{
  jest.clearAllMocks();
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(true);
});

test("even a small photo is re-encoded, so its shooting data never leaves",async()=>{
  convert.mockResolvedValueOnce({uri:"file:///cache/copy.jpg",width:800,height:600});
  expect(await photoForWebSearch(photo,live())).toBe("encoded:file:///cache/copy.jpg");
  expect(convert).toHaveBeenCalledWith("file:///cache/temporary.jpg",[],{compress:0.8,format:"jpeg"});
  expect(mockDelete.mock.calls.flat()).toEqual(["file:///cache/temporary.jpg","file:///cache/copy.jpg"]);
});

test("a large photo is reduced by its longer side",async()=>{
  convert.mockResolvedValueOnce({uri:"file:///cache/full.jpg",width:3000,height:4000})
    .mockResolvedValueOnce({uri:"file:///cache/small.jpg",width:960,height:1280});
  expect(await photoForWebSearch(photo,live())).toBe("encoded:file:///cache/small.jpg");
  expect(convert.mock.calls[1][1]).toEqual([{resize:{height:1280}}]);
  expect(mockDelete).toHaveBeenCalledTimes(3);
});

test("a lock or a stop leaves no copy behind and sends nothing",async()=>{
  convert.mockImplementationOnce(async()=>{(localMemorySessionUnlocked as jest.Mock).mockReturnValue(false);
    return {uri:"file:///cache/copy.jpg",width:800,height:600};});
  await expect(photoForWebSearch(photo,live())).rejects.toThrow("прерван");
  expect(mockDelete).toHaveBeenCalledTimes(2);
  (localMemorySessionUnlocked as jest.Mock).mockReturnValue(true);
  const stopped=new AbortController();stopped.abort();
  await expect(photoForWebSearch(photo,stopped.signal)).rejects.toThrow("прерван");
  expect(mockWrite).toHaveBeenCalledTimes(1);
});
