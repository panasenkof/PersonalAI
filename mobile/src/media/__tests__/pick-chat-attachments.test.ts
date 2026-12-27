import { Platform } from "react-native";
import { pickChatAttachmentsWithResults, safeChatFileFailure } from '../pickChatAttachments';
import { chatContent } from "../../direct-agent/chat-attachments";
import { extractPdfPages, pdfCoverageMessage } from "../pdf-pages";
import { readFile } from "../extract";
import { GOOGLE_SPEECH, TESSERACT } from "../producers";
import { needsTransferPrompt } from "../../direct-agent/transfer-prompts";
import { getDocumentAsync } from 'expo-document-picker';
import { readAsStringAsync } from 'expo-file-system/legacy';
import { manipulateAsync } from 'expo-image-manipulator';
const mockLargeUtf8Slices=jest.fn();
const mockPdfWindows=jest.fn();
jest.mock('../document-chunks',()=>({readUtf8SourceSlices:(...args:any[])=>mockLargeUtf8Slices(...args)}));
jest.mock('../pdf-window-reader',()=>({readPdfTextWindows:(...args:any[])=>mockPdfWindows(...args)}));
const mockRead=jest.fn();
const mockOpen=jest.fn();
let mockUnlocked=true;let mockSize=100;const mockDelete=jest.fn();
let mockPdfHeader = new Uint8Array([37,80,68,70,45]);
jest.mock('expo-image-manipulator',()=>({manipulateAsync:jest.fn(),SaveFormat:{JPEG:'jpeg'}}));
jest.mock('expo-crypto',()=>({randomUUID:()=> 'file-id'}));
jest.mock('expo-document-picker',()=>({getDocumentAsync:jest.fn()}));
jest.mock('expo-file-system/legacy',()=>({cacheDirectory:'file:///cache/',copyAsync:jest.fn(),EncodingType:{Base64:'base64',UTF8:'utf8'},readAsStringAsync:jest.fn()}));
jest.mock('expo-file-system',()=>({
  FileMode:{ReadOnly:'r'},
  File:class {
    uri:string;exists=true;
    constructor(uri:string){this.uri=uri;}
    get size(){return mockSize;}
    get md5(){return "file-digest";}
    delete(){mockDelete(this.uri);}
    create(){}
    open(){mockOpen(this.uri);let read=false;return {readBytes:()=>{
      if(this.uri.startsWith("content:")){if(mockRead.getMockImplementation())return mockRead();if(read)return new Uint8Array();read=true;}
      return mockPdfHeader;
    },writeBytes:jest.fn(),close:jest.fn()};}
  }
}));
jest.mock('../../local-memory/storage',()=>({localMemorySessionUnlocked:()=>mockUnlocked}));
jest.mock('../extract',()=>({readFile:jest.fn()}));
jest.mock('../../direct-agent/transfer-prompts',()=>({loadTransferPrompts:jest.fn(),needsTransferPrompt:jest.fn()}));
jest.mock('../pdf-pages',()=>({
  extractPdfPages:jest.fn(),
  pdfCoverageMessage:jest.fn(()=> 'Текст PDF: 1 из 1 стр.'),
}));
jest.mock('../../security/native-interaction',()=>({withNativeInteraction:async (work:any)=>work()}));
const asset={uri:'file:///cache/a.txt',name:'a.txt',mimeType:'text/plain',size:100};
beforeEach(()=>{jest.resetAllMocks();
  (pdfCoverageMessage as jest.Mock).mockReturnValue('Текст PDF: 1 из 1 стр.');
  mockUnlocked=true;mockSize=100;
  mockPdfHeader=new Uint8Array([37,80,68,70,45]);
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[asset]});
  (readAsStringAsync as jest.Mock).mockResolvedValue('Text');
  (needsTransferPrompt as jest.Mock).mockReturnValue(true);
  (readFile as jest.Mock).mockResolvedValue({text:'Привет, проверь договор.',producer:GOOGLE_SPEECH});
  (extractPdfPages as jest.Mock).mockResolvedValue({text:"Страница 1:\\nДоговор",totalPageCount:1,
    extractedPageCount:1,missingPages:[],coverage:"partial",segments:[]});
});
test('stages actual text and removes only picker cache copies',async()=>{const {files}=await pickChatAttachmentsWithResults(new AbortController().signal);expect(files[0]).toMatchObject({data:'Text',kind:'text',name:'a.txt'});expect(mockDelete).toHaveBeenCalledWith(asset.uri);});
test('cancellation and oversized files never read content',async()=>{(getDocumentAsync as jest.Mock).mockResolvedValueOnce({canceled:true});expect(await pickChatAttachmentsWithResults(new AbortController().signal)).toEqual({files:[],failures:[]});mockSize=7*1024*1024;expect(await pickChatAttachmentsWithResults(new AbortController().signal)).toMatchObject({files:[],failures:[{name:"a.txt",reason:"Файл превышает 6 МБ."}]});expect(readAsStringAsync).not.toHaveBeenCalled();expect(mockDelete).toHaveBeenCalledWith(asset.uri);});
test('lock during reading rejects late result and clears the plaintext cache',async()=>{(readAsStringAsync as jest.Mock).mockImplementation(async()=>{mockUnlocked=false;return 'Text';});await expect(pickChatAttachmentsWithResults(new AbortController().signal)).rejects.toThrow('прерван');expect(mockDelete).toHaveBeenCalledWith(asset.uri);});
test('abort while picker open discards its result before reading',async()=>{const controller=new AbortController();(getDocumentAsync as jest.Mock).mockImplementation(async()=>{controller.abort();return {canceled:false,assets:[asset]};});await expect(pickChatAttachmentsWithResults(controller.signal)).rejects.toThrow('прерван');expect(readAsStringAsync).not.toHaveBeenCalled();expect(mockDelete).toHaveBeenCalledWith(asset.uri);});
test('unsupported binary is rejected; non-cache source is not deleted',async()=>{
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[{uri:'content://provider/document',name:'x.zip',mimeType:'application/zip'}]});
  expect(await pickChatAttachmentsWithResults(new AbortController().signal)).toMatchObject({
    files:[],failures:[{name:"x.zip",reason:"Формат файла не поддерживается в чате."}],
  });
  expect(mockDelete).not.toHaveBeenCalled();
});

test('oversized photo is resized locally before any base64 read; both copies are cleaned',async()=>{
  mockSize=7*1024*1024;
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[{uri:'file:///cache/pic.jpg',name:'1000042476.jpg',mimeType:'image/jpeg'}]});
  (manipulateAsync as jest.Mock).mockImplementation(async()=>{mockSize=1024;return {uri:'file:///cache/resized.jpg'};});
  (readAsStringAsync as jest.Mock).mockResolvedValue('/9j/2Q==');
  const {files}=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(manipulateAsync).toHaveBeenCalledTimes(1);
  expect(files[0]).toMatchObject({mime:'image/jpeg',kind:'image',size:4,name:'1000042476.jpg'});
  expect(mockDelete).toHaveBeenCalledWith('file:///cache/resized.jpg');
  expect(mockDelete).toHaveBeenCalledWith('file:///cache/pic.jpg');
});

test("H1: a digital PDF becomes explicitly labeled, untrusted text; original PDF bytes are not sent", async()=>{
  const pdf={uri:"file:///cache/invoice.pdf",name:"invoice.pdf",mimeType:"application/pdf"};
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[pdf,asset]});
  const {files}=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(files).toHaveLength(2);
  expect(files[0]).toMatchObject({kind:"text",mime:"text/plain",name:"Текст PDF: invoice.pdf"});
  expect(files[0].data).toContain("Текст PDF: 1 из 1 стр.");
  expect(readFile).not.toHaveBeenCalled();
  expect(files[0].data).toContain("Договор");
  expect(extractPdfPages).toHaveBeenCalledWith({uri:pdf.uri,name:pdf.name,mimeType:"application/pdf"},expect.anything());
  const content=JSON.stringify(chatContent("Сравни",files,"chat"));
  expect(content).toContain("Текст PDF: invoice.pdf");
  expect(content).not.toContain("data:application/pdf;base64");
  expect(readAsStringAsync).toHaveBeenCalledTimes(1); // only the ordinary text attachment
  expect(mockDelete).toHaveBeenCalledWith(pdf.uri);
});

test("H1: forged PDF extension or magic header never reads as UTF-8 or enters chat",async()=>{
  const pdf={uri:"file:///cache/forged.pdf",name:"forged.pdf",mimeType:"text/plain"};
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[pdf]});
  mockPdfHeader=new Uint8Array([60,104,116,109,108]);
  expect(await pickChatAttachmentsWithResults(new AbortController().signal)).toMatchObject({
    files:[],failures:[{name:pdf.name,reason:expect.stringContaining("не является настоящим PDF")}],
  });
  expect(extractPdfPages).not.toHaveBeenCalled();
  expect(readAsStringAsync).not.toHaveBeenCalled();
  expect(mockDelete).toHaveBeenCalledWith(pdf.uri);
});

test("H1: a scan is read like a photo, a partly scanned PDF keeps its text layer when that fails",async()=>{
  const pdf={uri:"file:///cache/scan.pdf",name:"scan.pdf",mimeType:"application/pdf"};
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[pdf]});
  (extractPdfPages as jest.Mock).mockRejectedValueOnce(new Error("В PDF не найден текстовый слой"));
  (readFile as jest.Mock).mockResolvedValueOnce({text:"Страница 1:\nИТОГО 1 240",producer:TESSERACT});
  const scan=await pickChatAttachmentsWithResults(new AbortController().signal,undefined,"all",[],"guest");
  expect(readFile).toHaveBeenCalledWith("guest",{uri:pdf.uri,name:pdf.name,mimeType:pdf.mimeType},expect.anything(),expect.any(Function));
  expect(scan.files[0].data).toContain("ИТОГО 1 240");
  expect(scan.files[0].data).toContain("возможны ошибки");
  expect(mockDelete).toHaveBeenCalledWith(pdf.uri);

  const partial={text:"Страница 1:\nДоговор",totalPageCount:2,extractedPageCount:1,missingPages:[2],coverage:"partial",segments:[]};
  (extractPdfPages as jest.Mock).mockResolvedValueOnce(partial);
  (readFile as jest.Mock).mockRejectedValueOnce(new Error("no reader"));
  const kept=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(kept.files[0].data).toContain("Договор");

  (extractPdfPages as jest.Mock).mockRejectedValueOnce(new Error("В PDF не найден текстовый слой"));
  (readFile as jest.Mock).mockRejectedValueOnce(new Error("Скачайте чтение текста в настройках «Для работы офлайн»."));
  const missing=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(missing.files).toEqual([]);
  expect(missing.failures[0].reason).toContain("Для работы офлайн");
});

test("H1: a long PDF is never truncated, an oversized one is refused",async()=>{
  const pdf={uri:"file:///cache/long.pdf",name:"long.pdf",mimeType:"application/pdf"};
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[pdf]});
  (extractPdfPages as jest.Mock).mockResolvedValueOnce({text:"Л".repeat(24_000),totalPageCount:1,
    extractedPageCount:1,missingPages:[],coverage:"partial",segments:[]});
  const {files:long}=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(long[0].data).toContain("Л".repeat(24_000));
  mockSize=6*1024*1024+1;
  expect(await pickChatAttachmentsWithResults(new AbortController().signal)).toMatchObject({
    files:[],failures:[{name:pdf.name,reason:expect.stringContaining("PDF превышает 6 МБ")}],
  });
});

test("H1: cancelled native PDF read cannot commit a late attachment",async()=>{
  const pdf={uri:"file:///cache/abort.pdf",name:"abort.pdf",mimeType:"application/pdf"};
  const controller=new AbortController();
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[pdf]});
  (extractPdfPages as jest.Mock).mockImplementationOnce(async()=>{controller.abort();return {text:"Договор",totalPageCount:1,
    extractedPageCount:1,missingPages:[],coverage:"partial",segments:[]};});
  await expect(pickChatAttachmentsWithResults(controller.signal)).rejects.toThrow("прерван");
  expect(readAsStringAsync).not.toHaveBeenCalled();
  expect(mockDelete).toHaveBeenCalledWith(pdf.uri);
});

test("H2: invalid PDF in the middle does not discard valid earlier and later text",async()=>{
  const first={uri:"file:///cache/first.txt",name:"first.txt",mimeType:"text/plain"};
  const bad={uri:"file:///cache/broken.pdf",name:"broken.pdf",mimeType:"application/pdf"};
  const last={uri:"file:///cache/last.txt",name:"last.txt",mimeType:"text/plain"};
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[first,bad,last]});
  mockPdfHeader=new Uint8Array([60,104,116,109,108]);
  (readAsStringAsync as jest.Mock).mockResolvedValue("Полезный текст");
  const result=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(result.files.map(f=>f.name)).toEqual(["first.txt","last.txt"]);
  expect(result.failures).toEqual([{name:"broken.pdf",reason:"Файл не является настоящим PDF."}]);
  expect(extractPdfPages).not.toHaveBeenCalled();
  for(const asset of [first,bad,last])expect(mockDelete).toHaveBeenCalledWith(asset.uri);
});

test("H2: exceeding combined text budget rejects only overflowing item, preserves earlier texts",async()=>{
  const files=[{uri:"file:///cache/first.txt",name:"first.txt",mimeType:"text/plain"},
    {uri:"file:///cache/oversize.txt",name:"oversize.txt",mimeType:"text/plain"},
    {uri:"file:///cache/last.txt",name:"last.txt",mimeType:"text/plain"}];
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:files});
  (readAsStringAsync as jest.Mock).mockResolvedValueOnce("А".repeat(200_000))
    .mockResolvedValueOnce("Б".repeat(50_000)).mockResolvedValueOnce("В".repeat(1_000));
  const result=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(result.files.map(f=>f.name)).toEqual(["first.txt","last.txt"]);
  expect(result.failures).toEqual([{name:"oversize.txt",reason:expect.stringContaining("240 000")}]);
  expect(()=>chatContent("Сравни",result.files,"chat")).toThrow("big_document_requires_explicit_synthesis");
});

test("H2: session abort is never treated as an individual failure or partial success",async()=>{
  const controller=new AbortController();
  const files=[{uri:"file:///cache/first.txt",name:"first.txt",mimeType:"text/plain"},
    {uri:"file:///cache/second.txt",name:"second.txt",mimeType:"text/plain"}];
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:files});
  (readAsStringAsync as jest.Mock).mockImplementationOnce(async()=>{controller.abort();return "Первый";});
  await expect(pickChatAttachmentsWithResults(controller.signal)).rejects.toThrow("прерван");
  expect(mockDelete).toHaveBeenCalledWith(files[0].uri);
  expect(mockDelete).toHaveBeenCalledWith(files[1].uri);
});

test("H2: native reader errors cannot leak provider paths into per-file messages",async()=>{
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[asset]});
  (readAsStringAsync as jest.Mock).mockRejectedValue(new Error("failed at content://private/documents/secret"));
  const result=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(result.files).toEqual([]);
  expect(result.failures[0].reason).toMatch(/Проверьте формат и доступ/);
  expect(JSON.stringify(result.failures)).not.toContain("content://");
});

test("UTF-8 decoding errors identify the text file",()=>{
  expect(safeChatFileFailure(new Error('Ошибка текстового файла UTF-8'))).toContain('UTF-8');
});

test("H3b: a chosen MP3 becomes text, no audio bytes in any adapter",async()=>{
  const audio={uri:"file:///cache/meeting.mp3",name:"meeting.mp3",mimeType:"audio/mpeg"};
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[audio]});
  const onPreparing=jest.fn();
  const result=await pickChatAttachmentsWithResults(new AbortController().signal,onPreparing,"all",[],"guest");
  expect(onPreparing).toHaveBeenCalledTimes(1);
  expect(readFile).toHaveBeenCalledWith("guest",audio,expect.anything(),expect.any(Function));
  expect(result.failures).toEqual([]);
  expect(result.files).toHaveLength(1);
  expect(result.files[0]).toMatchObject({kind:'text',mime:'text/plain',name:'Транскрипт аудио: meeting.mp3'});
  expect(result.files[0].data).toContain('Привет, проверь договор.');
  for(const protocol of ['chat','anthropic'] as const){
    const blocks=JSON.stringify(chatContent('Обобщи',result.files,protocol));
    expect(blocks).toContain('Расшифровка речи из аудиофайла');
    expect(blocks).not.toContain('data:audio');
    expect(blocks).not.toContain('file:///cache/');
  }
  expect(readAsStringAsync).not.toHaveBeenCalled();
  expect(mockDelete).toHaveBeenCalledWith(audio.uri);
});

test("H3b: before Send a service may read the file only when the owner turned the questions off",async()=>{
  const audio={uri:"file:///cache/meeting.mp3",name:"meeting.mp3",mimeType:"audio/mpeg"};
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[audio]});
  await pickChatAttachmentsWithResults(new AbortController().signal,undefined,"all",[],"guest");
  const maySend=(readFile as jest.Mock).mock.calls[0][3];
  await expect(maySend()).resolves.toBe(false);
  expect(needsTransferPrompt).toHaveBeenCalledWith("guest","audio");
  (needsTransferPrompt as jest.Mock).mockReturnValue(false);
  await expect(maySend()).resolves.toBe(true);
  mockUnlocked=false;
  await expect(maySend()).resolves.toBe(false);
});

test("H3b: a phone without speech reading leaves other files ready and says what to download",async()=>{
  const audio={uri:"file:///cache/meeting.m4a",name:"meeting.m4a",mimeType:"audio/mp4"};
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[audio,asset]});
  (readFile as jest.Mock).mockRejectedValueOnce(new Error('Скачайте распознавание речи в настройках «Для работы офлайн».'));
  const result=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(result.files.map(x=>x.name)).toEqual(['a.txt']);
  expect(result.failures).toMatchObject([{name:'meeting.m4a',reason:expect.stringContaining('Для работы офлайн')}]);
  expect(mockDelete).toHaveBeenCalledWith(audio.uri);
});

test("H3b: a transcript over the chat limit is refused whole, not cut",async()=>{
  const audio={uri:"file:///cache/long.wav",name:"long.wav",mimeType:"audio/wav"};
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[audio]});
  (readFile as jest.Mock).mockResolvedValueOnce({text:'а'.repeat(240_000),producer:GOOGLE_SPEECH});
  const big=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(big.files).toEqual([]);
  expect(big.failures[0].reason).toContain('240 000');
});

test("H3b: abort or profile lock while decoding stops late result and clears picker copy",async()=>{
  const audio={uri:"file:///cache/late.ogg",name:"late.ogg",mimeType:"audio/ogg"};
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[audio]});
  const controller=new AbortController();
  (readFile as jest.Mock).mockImplementationOnce(async()=>{controller.abort();return {text:'Поздний текст',producer:GOOGLE_SPEECH};});
  await expect(pickChatAttachmentsWithResults(controller.signal)).rejects.toThrow('прерван');
  expect(mockDelete).toHaveBeenCalledWith(audio.uri);
  (readFile as jest.Mock).mockImplementationOnce(async()=>{mockUnlocked=false;return {text:'Поздний текст',producer:GOOGLE_SPEECH};});
  await expect(pickChatAttachmentsWithResults(new AbortController().signal)).rejects.toThrow('прерван');
});

test("H-DOC1a: four selected valid files keep three attached and report fourth separately",async()=>{
  const selected=Array.from({length:4},(_,i)=>({
    uri:"file:///cache/file"+i+".txt",name:"file"+i+".txt",mimeType:"text/plain",
  }));
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:selected});
  (readAsStringAsync as jest.Mock).mockResolvedValue("Короткий текст");
  const result=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(result.files.map(x=>x.name)).toEqual(["file0.txt","file1.txt","file2.txt"]);
  expect(result.failures).toEqual([{name:"file3.txt",reason:expect.stringContaining("до 3 файлов")}]);
  expect(readAsStringAsync).toHaveBeenCalledTimes(3);
  for(const file of selected)expect(mockDelete).toHaveBeenCalledWith(file.uri);
});

test("H-DOC1b2: >96KB TXT uses incremental UTF-8 reader, not a giant legacy read",async()=>{
  mockSize=110_000;
  const source="Русский текст ".repeat(10_000);
  mockLargeUtf8Slices.mockImplementationOnce(async function*(){
    yield {text:source.slice(0,65_000),startChar:0,endChar:65_000};
    yield {text:source.slice(65_000),startChar:65_000,endChar:source.length};
  });
  const result=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(result.failures).toEqual([]);
  expect(result.files[0].data).toBe(source);
  expect(readAsStringAsync).not.toHaveBeenCalled();
  expect(mockLargeUtf8Slices).toHaveBeenCalledTimes(1);
  expect(mockDelete).toHaveBeenCalledWith(asset.uri);
});

test("H-DOC1b2: 130-page PDF falls back to exact native windows and reports scan gaps",async()=>{
  const pdf={uri:"file:///cache/large.pdf",name:"large.pdf",mimeType:"application/pdf"};
  (getDocumentAsync as jest.Mock).mockResolvedValue({canceled:false,assets:[pdf]});
  (extractPdfPages as jest.Mock).mockRejectedValueOnce(new Error("В PDF больше 128 страниц."));
  mockPdfWindows.mockImplementationOnce(async function*(){
    yield {pageCount:130,firstPage:1,processedPageCount:16,pages:[{page:1,text:"Начало"}],missingPages:[2,3]};
    yield {pageCount:130,firstPage:17,processedPageCount:16,pages:[{page:129,text:"Конец"}],missingPages:[17]};
  });
  const result=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(result.failures).toEqual([]);
  expect(result.files[0].data).toContain("Страница 129:\nКонец");
  expect(result.files[0].data).toContain("OCR не проводился");
  expect(result.files[0].data).toContain("из 130 стр.");
  expect(mockPdfWindows).toHaveBeenCalledTimes(1);
  expect(mockDelete).toHaveBeenCalledWith(pdf.uri);
});

test("H-DOC1b2: source > memory safety budget is rejected without a partial attachment",async()=>{
  mockSize=110_000;
  mockLargeUtf8Slices.mockImplementationOnce(async function*(){
    yield {text:"Я".repeat(240_001),startChar:0,endChar:240_001};
  });
  const result=await pickChatAttachmentsWithResults(new AbortController().signal);
  expect(result.files).toEqual([]);
  expect(result.failures).toHaveLength(1);
  expect(result.failures[0].reason).toContain("240 000");
  expect(mockDelete).toHaveBeenCalledWith(asset.uri);
});

test('Android documents filter and ephemeral original do not leak paths or retain the private read copy',async()=>{
  const platform=jest.replaceProperty(Platform,"OS","android");
  try {
    const uri="content://provider/document/volume%3AFolderA%2F08.txt";
    (getDocumentAsync as jest.Mock).mockResolvedValueOnce({canceled:false,assets:[{uri,name:"08.txt",mimeType:"text/plain"}]});
    const result=await pickChatAttachmentsWithResults(new AbortController().signal,undefined,"document");
    expect(getDocumentAsync).toHaveBeenCalledWith(expect.objectContaining({
      type:["application/pdf","text/*","application/json"],copyToCacheDirectory:false,
    }));
    expect(result.originals).toMatchObject([{uri,md5:"file-digest",name:"08.txt",id:result.files[0].id}]);
    expect(JSON.stringify(result.files)).not.toMatch(/FolderA|provider|file-digest/);
    expect(mockDelete).toHaveBeenCalledWith("file:///cache/chat-file-id.txt");
    expect(mockDelete).not.toHaveBeenCalledWith(uri);
  } finally {platform.restore();}
});

test("the four transient filters share one supported union and a wrong category does not read",async()=>{
  const filters:string[][]=[];
  for(const category of ["photo","audio","document","all"] as const){
    const result=await pickChatAttachmentsWithResults(new AbortController().signal,undefined,category);
    filters.push((getDocumentAsync as jest.Mock).mock.calls.at(-1)![0].type);
    expect(result.files).toHaveLength(category==="document" || category==="all" ? 1 : 0);
  }
  expect(filters[0].every(t=>t.startsWith("image/"))).toBe(true);
  expect(filters[1].every(t=>t.startsWith("audio/"))).toBe(true);
  expect(new Set(filters[3])).toEqual(new Set(filters.slice(0,3).flat()));
  expect(readAsStringAsync).toHaveBeenCalledTimes(2);
});

test.each([true,false])("a rejected third file frees a slot, accepted %s does not trigger fourth-file ASR",async accepted=>{
  const existing=["1","2"].map(id=>({id,name:id+".txt",kind:"text" as const,mime:"text/plain",data:"A",size:3}));
  const audio={uri:"file:///cache/voice.mp3",name:"lecture.mp3",mimeType:"audio/mpeg"};
  (getDocumentAsync as jest.Mock).mockResolvedValueOnce({canceled:false,assets:[
    accepted?asset:{...asset,name:"photo.bmp",mimeType:"image/bmp"},audio]});
  const result=await pickChatAttachmentsWithResults(new AbortController().signal,undefined,"all",existing);
  expect(result.files).toHaveLength(1);
  expect(result.failures).toHaveLength(1);
  expect(readFile).toHaveBeenCalledTimes(accepted?0:1);
});

test("known oversize audio from Android is rejected before caching or recognition",async()=>{
  const platform=jest.replaceProperty(Platform,"OS","android");
  try{
    (getDocumentAsync as jest.Mock).mockResolvedValueOnce({canceled:false,assets:[
      {uri:"content://private/777",name:"123456789012.mp3",mimeType:"audio/mpeg",size:21*1024*1024}]});
    const result=await pickChatAttachmentsWithResults(new AbortController().signal,undefined,"audio");
    expect(result.failures[0]).toMatchObject({name:"123456789012.mp3",reason:expect.stringContaining("20 МБ")});
    expect(mockOpen).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
  }finally{platform.restore();}
});

test.each([["photo",true],["photo",false],["audio",true],["audio",false]] as const)(
  "a mixed %s selection keeps file order, first %s, with or without a caption",async(kind,first)=>{
    const image={uri:"file:///cache/camera.png",name:"camera.png",mimeType:"image/png"};
    const voice={uri:"file:///cache/talk.mp3",name:"talk.mp3",mimeType:"audio/mpeg"};
    const note={...asset,name:kind==="photo"?"estimate.txt":"outline.txt"};
    const assets=[kind==="photo"?image:voice,note];
    if(!first)assets.reverse();
    (readAsStringAsync as jest.Mock).mockImplementation(async uri=>uri===image.uri?"iVBORw0KGgo=":"План поездки");
    (getDocumentAsync as jest.Mock).mockResolvedValueOnce({canceled:false,assets});
    const result=await pickChatAttachmentsWithResults(new AbortController().signal,undefined,"all");
    expect(result.failures).toEqual([]);
    expect(result.files.map(f=>f.name.replace("Транскрипт аудио: ",""))).toEqual(assets.map(f=>f.name));
    for(const caption of ["","Сравни материалы"]){
      const parts=JSON.stringify(chatContent(caption,result.files,"chat"));
      expect(parts.indexOf(assets[0].name)).toBeLessThan(parts.indexOf(assets[1].name));
      expect(parts).not.toContain("file://");
      if(caption)expect(parts.indexOf(caption)).toBeGreaterThan(parts.indexOf(assets[1].name));
    }
  });

test.each(["size","locked","denied"])("Android staging bounds and cleans a provider with unknown size — %s",async cause=>{
  const platform=jest.replaceProperty(Platform,"OS","android");
  try{
    (getDocumentAsync as jest.Mock).mockResolvedValueOnce({canceled:false,assets:[
      {uri:"content://private/untrusted",name:"secret.txt",mimeType:"text/plain"}]});
    mockRead.mockImplementation(()=>{
      if(cause==="denied")throw new Error("content://private/untrusted");
      if(cause==="locked")mockUnlocked=false;
      return new Uint8Array(128*1024);
    });
    const selection=pickChatAttachmentsWithResults(new AbortController().signal);
    if(cause==="locked")await expect(selection).rejects.toThrow("прерван");
    else {
      const result=await selection;
      expect(result.files).toHaveLength(0);
      expect(JSON.stringify(result.failures)).not.toContain("private");
      expect(mockRead).toHaveBeenCalledTimes(cause==="size"?49:1);
    }
    expect(readAsStringAsync).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledWith("file:///cache/chat-file-id.txt");
  }finally{platform.restore();}
});
