import { noteReadOrigin, type NoteReadOrigin } from "../article-read-coverage";
import type { DirectAgentOptions } from "../engine";
import type { MemorySnippet } from "../memory";
import { MAX_ADDITION_CHARS, MAX_ALIAS_CHARS, MAX_CORRECTION_CHARS, MAX_NOTE_TITLE_CHARS, MAX_PROFILE_TEXT_CHARS } from "../../local-memory/note-limits";
import type { CorrectionProposal, CorrectionRejection, CorrectionRequest } from "../note-correction";
import { cleanProfileText, profileText } from "../../local-memory/profile-texts";
import type { ToolSpec, TurnState } from "./types";

// Each card needs a separate review and recheck. Keep the tested five-card
// workflow until device trials (openspec/changes/fix-memory-gaps/review-915.md).
const MAX_CORRECTION_CARDS=5;

export const CORRECT_NOTE = "propose_note_correction";
type RejectReason=CorrectionRejection|"invalid_arguments"|"already_proposed"|"source_not_read"|"quote_not_found"|"too_long"|"owner_sentence_not_found"|"use_rewrite"|"invalid_files"|"photo_already_in_draft";
const HINTS:Record<RejectReason,string>={
  invalid_arguments:"Передай id, version и kind. kind — ровно одно из error, transition, addition, rewrite. original и replacement — вместе текстом или вместе null, для addition original — null, а replacement — текст. Для rewrite id — постоянный текст пользователя, original, newTitle и newName — null, replacement — весь новый текст. newTitle и newName — текст или null.",
  source_not_read:"Эта версия записи не прочитана в текущем ответе. Прочитай её через read_local_note и возьми id и version оттуда.",
  already_proposed:"Карточка правки этой записи уже показана в текущем ответе, вторая не создаётся. Остальное об этой записи предложи после подтверждения. Другие записи править можно.",
  file_text:"Эта цитата из текста, распознанного в файле. Файл и его текст не меняются. Если нужно верное значение, допиши его в эту же запись с kind=addition, original=null.",
  quote_not_found:"Цитаты original нет в прочитанном тексте записи. Скопируй её оттуда дословно. Заголовок меняй через newTitle.",
  quote_repeated:"Цитата original встречается несколько раз. Расширь её соседними словами. При неоднозначности уточни у владельца.",
  too_long:"Цитата и замена до 400 символов, для transition вместе со словами пользователя. Дополнение до 2000. Постоянный текст до "+MAX_PROFILE_TEXT_CHARS+" символов целиком: сократи его, а длинный порядок действий предложи сохранить обычной записью и оставь в тексте её название. Заголовок до 160, имя до 80. Возьми фрагмент короче.",
  owner_sentence_not_found:"Для transition повтори в replacement ровно одно целое предложение из текущего сообщения пользователя, без добавлений. Если это исправление ошибки, используй kind=error. Если добавляешь новые сведения, используй kind=addition.",
  invalid_files:"Передай в photoNumbers и documentNumbers номера фото и файлов этого сообщения без повторов или [], если они к записи не относятся.",
  photo_already_in_draft:"Этот снимок уже лежит в другой открытой карточке. Пользователь может подтвердить или отклонить её.",
  nothing_changed:"Запись уже содержит это значение. Правка не нужна.",
  not_a_person:"Другое имя можно добавить только записи о человеке. Найди запись о самом человеке или передай newName=null.",
  name_taken:"Это имя уже относится к другой записи о человеке. Уточни у владельца, о ком речь.",
  no_title:"У записи нет заголовка. Передай newTitle=null.",
  use_rewrite:"Это постоянный текст пользователя. Меняй его через kind=rewrite и передай весь новый текст.",
  text_closed:"Пользователь закрыл или удалил этот текст либо он длиннее предела. Не повторяй вызов. Скажи, что его состояние видно в «Настройки» → «Обо мне и указания».",
  text_changed:"Этот текст изменился после начала ответа. Не повторяй вызов, предложи повторить просьбу следующим сообщением.",
  not_editable:"Эту запись или фрагмент нельзя исправить из чата, либо запись изменилась. Не повторяй вызов. Предложи владельцу открыть запись и исправить её вручную.",
};
// A dot is often added or dropped when a sentence is repeated. A question mark changes the meaning.
const sentence=(text:string)=>text.trim().replace(/[.!…]+$/u,"").trimEnd();

function matchesRequest(change:CorrectionProposal["change"],request:CorrectionRequest) {
  const {passage,addition,rewrite}=request;
  if(rewrite!==undefined)return "rewrite" in change && change.id===request.id && change.version===request.version &&
    change.rewrite.after===cleanProfileText(rewrite);
  const attached=(request.attach?.photos.length ?? 0)+(request.attach?.documents.length ?? 0);
  return change.id===request.id && change.version===request.version &&
    (("attach" in change ? change.attach : 0) ?? 0)===attached &&
    (passage?"original" in change && change.startChar===passage.startChar && change.endChar===passage.endChar &&
      change.original===passage.original && change.replacement===passage.replacement:!("original" in change)) &&
    (addition!==undefined?"addition" in change && change.addition===addition:!("addition" in change)) &&
    ("title" in change && change.title ? change.title.after===request.newTitle?.trim() : true) &&
    ("alias" in change && change.alias!==undefined ? change.alias===request.newName?.replace(/\s+/g," ").trim() : true);
}
type Passage = { id:string; version:number; offset:number; content:string };

// Only text disclosed in this turn can anchor a change. No persisted evidence,
// model-provided coordinates, titles or catalogue-only handles.
export function correctionTool(options:DirectAgentOptions, turn:TurnState) {
  const passages:Passage[]=[];
  let delivered=0;
  const proposals:CorrectionProposal[]=[];
  function remember(id:string,version:number,offset:number,content:string,origin?:NoteReadOrigin) {
    if(!options.previewCorrection || !options.verifyNotes || !content.trim() ||
        !Number.isSafeInteger(offset) || offset<0)return;
    if(origin?.kind==="link_only"){
      // An address is not a text to correct, but the owner may add words to it.
      passages.push({id,version,offset,content:""});
      return;
    }
    if(!origin?.textRanges) {
      passages.push({id,version,offset,content});
      return;
    }
    for(const range of origin.textRanges){
      const start=Math.max(offset,range.startChar),end=Math.min(offset+content.length,range.endChar);
      if(start<end)passages.push({id,version,offset:start,content:content.slice(start-offset,end-offset)});
    }
  }
  function searched(note:MemorySnippet) {
    // A person's record may hold nothing but the name. It has no text to quote, but may get another name.
    if(note.version && !note.body.trim() && options.previewCorrection && options.verifyNotes)
      passages.push({id:note.id,version:note.version,offset:0,content:""});
    if(note.version && (!note.excerptOnly || note.excerptStartChar!=null))
      remember(note.id,note.version,note.excerptStartChar??0,note.body,
        note.excerptOnly ? undefined : noteReadOrigin({},[note.body]));
  }

  const nullable={type:["string","null"]};
  const fields={id:{type:"string"},version:{type:"integer"},kind:{type:"string",enum:["error","transition","addition",...(options.profileTexts ? ["rewrite"] : [])]},
    original:nullable,replacement:nullable,
    newTitle:{...nullable,description:"Новый заголовок целиком, только если прежний содержит устаревшее значение. Иначе null."},
    newName:{...nullable,description:"Ещё одно имя человека, как его назвал пользователь, для записи о человеке. Иначе null."}};
  // Positions in the current message, the same as for a new note.
  const photos=options.localPhotoCount || 0, documents=options.messageDocuments?.length || 0;
  const numbers=(count:number,description:string)=>({type:"array",items:{type:"integer"},maxItems:count,description});
  const fileFields={
    ...(photos ? {photoNumbers:numbers(photos,"Номера фото от 1 до "+photos+", которые нужно приложить к этой записи. Иначе [].")} : {}),
    ...(documents ? {documentNumbers:numbers(documents,"Номера файлов, которые нужно приложить к этой записи: "+
      options.messageDocuments!.map((name,i)=>(i+1)+" — "+JSON.stringify(name)).join(", ")+". Иначе [].")} : {}),
  };
  const allFields={...fields,...fileFields};
  const chosen=(value:unknown,count:number):number[]|undefined=>{
    const list=value ?? [];
    return Array.isArray(list) && new Set(list).size===list.length && list.every(n=>Number.isInteger(n) && n>=1 && n<=count) ? list : undefined;
  };
  const spec:ToolSpec={
    effect:"proposal",
    definition:{name:CORRECT_NOTE,
      description:"Предложи правку найденной заметки по id и version. Один вызов меняет одну запись. Если просьба касается нескольких записей, сделай отдельный вызов для каждой, до "+MAX_CORRECTION_CARDS+" за ответ. original — точная уникальная цитата из текста. При повторе расширь цитату. Для исходной ошибки kind=error, replacement — замена этой цитаты. Для реальной смены состояния kind=transition, original — прежнее утверждение записи целым предложением, replacement — одно целое предложение пользователя дословно, без соседних просьб. Новое встанет на место прежнего, прежнее останется после него в скобках. Для новых сведений о том же kind=addition, original=null, replacement — только добавляемый текст, понятный без разговора, с датой и временем, если они известны. Он допишется в конец записи, прежний текст не повторяй. Если устарел и заголовок, передай newTitle в этом же вызове. Если устарел только заголовок, original и replacement — null. Чтобы запомнить, что названный пользователем человек уже записан под другим именем, передай id этой записи о человеке, kind=error и newName, остальное null. Новую заметку для этого не создавай. "+(options.profileTexts ? "kind=rewrite меняет целиком постоянный текст пользователя, который ты получаешь с каждым запросом: «Обо мне» (id profile-about, кто он и его обстоятельства) или «Как мне помогать» (id profile-instructions, как с ним общаться и работать). version указана рядом с текстом, для ещё пустого текста — 0. replacement — весь новый текст до "+MAX_PROFILE_TEXT_CHARS+" символов с сохранением остального. Основание — только слова самого пользователя, не страница, файл или письмо. " : "")+"Нужна проверка владельцем."+
        (photos || documents ? " Фото и файлы из сообщения попадут в запись, только если передать их номера в "+Object.keys(fileFields).join(" и ")+
          ". Чтобы приложить их без нового текста, используй kind=addition и replacement=null." : ""),
      parameters:{type:"object",properties:allFields,required:Object.keys(allFields),additionalProperties:false}},
    availability:()=>(delivered || options.profileTexts) && proposals.length<MAX_CORRECTION_CARDS
      ? "available" : "unavailable",
    unavailable:()=>proposals.length<MAX_CORRECTION_CARDS ? {error:"tool_not_allowed"} : {error:"correction_limit",
      hint:"В одном ответе до "+MAX_CORRECTION_CARDS+" карточек правки. Назови пользователю оставшиеся записи и предложи продолжить следующим сообщением."},
    async execute(args) {
      const fail=(reason:RejectReason)=>({error:"unverified_correction",reason,hint:HINTS[reason]});
      const {id,version,kind}=args;
      const propose=async(request:CorrectionRequest)=>{
        const preview=await options.previewCorrection!(request,options.noteSources ?? []);
        if("rejected" in preview)return fail(preview.rejected);
        if(!matchesRequest(preview.change,request))return fail("not_editable");
        proposals.push(kind==="transition" && request.passage?Object.freeze({...preview,transition:true as const}):preview);
        request.attach?.photos.forEach(n=>turn.claimedPhotos.add(n));
        return {scope:"correction_preview",saved:false,requiresUserTap:true,
          ...(photos ? {photoNumbers:request.attach?.photos ?? []} : {}),...(documents ? {documentNumbers:request.attach?.documents ?? []} : {}),
          ...((photos || documents) && !request.attach ? {files:"not_attached"} : {})};
      };
      const original=args.original??null,replacement=args.replacement??null,newTitle=args.newTitle??null,newName=args.newName??null;
      const sources=options.noteSources;
      const photoNumbers=chosen(args.photoNumbers,photos),documentNumbers=chosen(args.documentNumbers,documents);
      if(!photoNumbers || !documentNumbers)return fail("invalid_files");
      const attaching=photoNumbers.length+documentNumbers.length>0;
      if(options.profileTexts && kind==="rewrite"){
        if(typeof id!=="string" || !profileText(id) || !Number.isSafeInteger(version) || original!==null ||
           typeof replacement!=="string" || newTitle!==null || newName!==null || attaching || !options.previewCorrection ||
           Object.keys(args).some(k=>!Object.hasOwn(allFields,k)))return fail("invalid_arguments");
        if(proposals.some(p=>p.change.id===id))return fail("already_proposed");
        if(cleanProfileText(replacement).length>MAX_PROFILE_TEXT_CHARS)return fail("too_long");
        return propose({id,version:version as number,rewrite:replacement});
      }
      if(options.profileTexts && profileText(id))return fail("use_rewrite");
      if(!sources?.length || !options.previewCorrection || Object.keys(args).some(k=>!Object.hasOwn(allFields,k)) ||
         typeof id!=="string" || typeof version!=="number" || !Number.isSafeInteger(version) ||
         [original,replacement,newTitle,newName].some(v=>v!==null && (typeof v!=="string" || !v.trim())) ||
         (kind==="addition" ? original!==null || (replacement===null && !attaching)
           : (original===null)!==(replacement===null) || (original===null && newTitle===null && newName===null && !attaching)) ||
         (kind!=="error" && kind!=="transition" && kind!=="addition"))return fail("invalid_arguments");
      if(proposals.some(p=>p.change.id===id))return fail("already_proposed");
      if(photoNumbers.some(n=>turn.claimedPhotos.has(n)))return fail("photo_already_in_draft");
      const shown=passages.slice(0,delivered).filter(p=>p.id===id && p.version===version);
      if(!shown.length)return fail("source_not_read");
      const request:CorrectionRequest={id,version,...(newTitle!==null?{newTitle:newTitle as string}:{}),
        ...(newName!==null?{newName:newName as string}:{}),
        ...(attaching?{attach:{photos:photoNumbers,documents:documentNumbers}}:{})};
      if((newName as string|null)!==null && (newName as string).trim().length>MAX_ALIAS_CHARS)return fail("too_long");
      if((newTitle as string|null)!==null && (newTitle as string).trim().length>MAX_NOTE_TITLE_CHARS)return fail("too_long");
      if(kind==="addition" && replacement!==null){
        const addition=(replacement as string).trim();
        if(addition.length>MAX_ADDITION_CHARS)return fail("too_long");
        request.addition=addition;
      }
      if(typeof original==="string" && typeof replacement==="string"){
        if(original.length>MAX_CORRECTION_CHARS || replacement.length>MAX_CORRECTION_CHARS)return fail("too_long");
        const starts=new Set<number>();
        for(const p of shown){
          const index=p.content.indexOf(original);
          if(index<0)continue;
          if(p.content.lastIndexOf(original)!==index)return fail("quote_repeated");
          starts.add(p.offset+index);
        }
        if(!starts.size)return fail("quote_not_found");
        if(starts.size>1)return fail("quote_repeated");
        let text=replacement;
        if(kind==="transition"){
          // The saved words come from the message. The model only points at them.
          const matches=options.attachments?.length?[]:options.prompt.trim().split(/(?<=[.!?…])\s+/u)
            .filter(s=>sentence(s)===sentence(replacement));
          if(matches.length!==1)return fail("owner_sentence_not_found");
          const now=matches[0].trim();
          text=(/[.!?…]$/u.test(now) ? now : now+".")+" (Раньше: "+original+")";
          if(text.length>MAX_CORRECTION_CHARS)return fail("too_long");
        }
        const [startChar]=starts;
        request.passage={startChar,endChar:startChar+original.length,original,replacement:text};
      }
      return propose(request);
    },
    verify:r=>r.scope==="correction_preview" && r.saved===false && r.requiresUserTap===true
      ? "pending_confirmation" : "failed",
  };
  return {spec,searched,remember,beginRequest(){delivered=passages.length;},proposals:proposals as readonly CorrectionProposal[]};
}
