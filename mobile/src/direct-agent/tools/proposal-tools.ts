import type { DirectAgentOptions } from "../engine";
import { MAX_CHAT_FILES } from "../chat-attachments";
import type { DiskOriginal } from "../../yandex-disk/api";
import { FACT_TOOL_NAME, FACT_TOOL_DESCRIPTION, FACT_TOOL_PARAMETERS, copiedBody, factProposal } from "../fact-tool";
import { validMoveProposal } from "../move-proposal";
import { verifyDuplicateMergeRequest } from "../duplicate-merge-gate";
import { validSectionProposal, type ChatSectionProposal } from "../section-actions";
import { limited, photoKey, sectionToolError } from "./helpers";
import type { ToolSpec, TurnState } from "./types";

/** ARCH-2: all memory mutations remain proposals, never direct device writes. */
export function proposalTools(options:DirectAgentOptions,turn:TurnState,
  diskOriginals?:(paths:unknown)=>DiskOriginal[]|undefined):{move:ToolSpec[];section:ToolSpec[];duplicates:ToolSpec[];draft:ToolSpec}{
  const move:ToolSpec[]=[
    ...(options.previewMove && !options.skipLocalMemory ? [{
      definition: {name:"propose_move_local_note",
        description:"9T2: ТОЛЬКО предпросмотр переноса ОДНОЙ найденной активной заметки между двумя существующими стандартными разделами. Сначала search_local_notes/list_local_notes, возьми точный ID и record version. Пользователь отдельно подтверждает карточку. Не создавать копию заметки, не выполнять запись/merge, не трогать Документы и закрытые разделы.",
        parameters:{type:"object",properties:{
          noteId:{type:"string",minLength:1,maxLength:128},
          expectedVersion:{type:"integer",minimum:1},
          targetSectionSlug:{type:"string",minLength:1,maxLength:80},
          reason:{type:"string",minLength:5,maxLength:240},
        },required:["noteId","expectedVersion","targetSectionSlug","reason"],
          additionalProperties:false},
      },effect:"proposal" as const,
      ...limited(()=>Boolean(turn.movePreview),"move_preview_already_proposed_this_turn"),
      execute:async(args:Record<string,unknown>)=>{
        const id=args.noteId, version=args.expectedVersion, to=args.targetSectionSlug, reason=args.reason;
        if(Object.keys(args).length!==4 ||
           typeof id!=="string"||!/^[A-Za-z0-9:_-]{1,128}$/.test(id) ||
           !Number.isSafeInteger(version)||(version as number)<1 ||
           typeof to!=="string"|| !/^[a-z0-9_-]{1,80}$/.test(to) ||
           typeof reason!=="string"||reason.trim().length<5||reason.length>240)
          return {error:"invalid_move_arguments"};
        if(turn.noteHandles.get(id)!==version)
          return {error:"note_not_selected_for_move"};
        if(options.signal?.aborted)throw new Error("Запрос остановлен");
        options.status?.("Проверяю предложение переноса");
        const proposed=await options.previewMove!({
          noteId:id,expectedVersion:version as number,targetSectionSlug:to,reason:reason.trim(),
        });
        if(options.signal?.aborted)throw new Error("Запрос остановлен");
        if(!validMoveProposal(proposed)||proposed.noteId!==id||
           proposed.expectedVersion!==version)
          return {error:"invalid_move_preview"};
        (turn.movePreview=proposed);
        return {status:"awaiting_user_confirmation",saved:false,
          noteId:proposed.noteId,version:proposed.expectedVersion,
          title:proposed.title,fromSection:proposed.fromName,toSection:proposed.toName,
          attachmentsPreserved:proposed.attachmentCount,sourceLinksPreserved:proposed.hasSource,
          reason:proposed.reason,requiresUserTap:true};
      },
      verify:(r:Record<string,unknown>)=>r.status==="awaiting_user_confirmation" &&
        r.saved===false && r.requiresUserTap===true ? "pending_confirmation" as const : "failed" as const,
    }] : []),
  ];
  const section:ToolSpec[]=[
    ...(options.previewSectionAction && !options.skipLocalMemory ? [{
      definition:{name:"propose_create_memory_section",
        description:"Предложить создание нового раздела или подраздела памяти. parentSlug = slug существующего обычного родителя либо null для корня. Называй только последний уровень, не путь. После вызова появится карточка подтверждения; не утверждай, что раздел создан.",
        parameters:{type:"object",properties:{
          name:{type:"string",minLength:1,maxLength:80},
          parentSlug:{type:["string","null"],description:"Точный slug родительского раздела либо null."},
          reason:{type:"string",minLength:5,maxLength:240},
        },required:["name","parentSlug","reason"],additionalProperties:false}},
      effect:"proposal" as const,
      ...limited(()=>Boolean(turn.sectionPreview),"section_action_already_proposed_this_turn"),
      execute:async(args:Record<string,unknown>)=>{
        const request={kind:"create",...args};
        if(Object.keys(args).sort().join(",")!=="name,parentSlug,reason" ||
           typeof args.name!=="string"||!args.name.trim()||args.name.length>80 ||
           /[\/\r\n]/.test(args.name) ||
           !(args.parentSlug===null || (typeof args.parentSlug==="string" && /^[a-z][a-z0-9_-]{0,63}$/.test(args.parentSlug))) ||
           typeof args.reason!=="string"||args.reason.trim().length<5||args.reason.length>240)
          return {error:"invalid_section_action_args"};
        let proposed:ChatSectionProposal;
        try {
          proposed=await options.previewSectionAction!(
            request as Parameters<NonNullable<DirectAgentOptions["previewSectionAction"]>>[0]);
        }catch(error){return {error:sectionToolError(error)};}
        if(!validSectionProposal(proposed)||proposed.kind!=="create"||proposed.name!==args.name.trim())
          return {error:"invalid_section_preview"};
        (turn.sectionPreview=proposed);
        return {status:"awaiting_user_confirmation",saved:false,requiresUserTap:true,
          action:"create",name:proposed.name,parent:proposed.parentName};
      },
      verify:(v:Record<string,unknown>)=>v.status==="awaiting_user_confirmation"&&v.saved===false&&
        v.requiresUserTap===true?"pending_confirmation" as const:"failed" as const,
    },{
      definition:{name:"propose_delete_memory_section",
        description:"Предложить удаление существующего ПУСТОГО пользовательского обычного раздела. Только точный sectionSlug; удаление заблокировано для системных, защищённых разделов, разделов с записями (включая архив/корзину) или вложенными разделами. Не вызывай для очистки содержимого. Никогда не удаляй без отдельного подтверждения пользователя.",
        parameters:{type:"object",properties:{
          sectionSlug:{type:"string",minLength:1,maxLength:64,description:"Точный slug раздела."},
          reason:{type:"string",minLength:5,maxLength:240},
        },required:["sectionSlug","reason"],additionalProperties:false}},
      effect:"proposal" as const,
      ...limited(()=>Boolean(turn.sectionPreview),"section_action_already_proposed_this_turn"),
      execute:async(args:Record<string,unknown>)=>{
        if(Object.keys(args).sort().join(",")!=="reason,sectionSlug" ||
           typeof args.sectionSlug!=="string"||!/^[a-z][a-z0-9_-]{0,63}$/.test(args.sectionSlug) ||
           typeof args.reason!=="string"||args.reason.trim().length<5||args.reason.length>240)
          return {error:"invalid_section_action_args"};
        let proposed:ChatSectionProposal;
        try {
          proposed=await options.previewSectionAction!(
            {kind:"delete",sectionSlug:args.sectionSlug,reason:args.reason});
        }catch(error){return {error:sectionToolError(error)};}
        if(!validSectionProposal(proposed)||proposed.kind!=="delete"||proposed.slug!==args.sectionSlug)
          return {error:"invalid_section_preview"};
        (turn.sectionPreview=proposed);
        return {status:"awaiting_user_confirmation",saved:false,requiresUserTap:true,
          action:"delete",name:proposed.name,parent:proposed.parentName,
          recordCount:0,childCount:0};
      },
      verify:(v:Record<string,unknown>)=>v.status==="awaiting_user_confirmation"&&v.saved===false&&
        v.requiresUserTap===true?"pending_confirmation" as const:"failed" as const,
    }] : []),
  ];
  /** S9-2b: a no-write proposal staged from ONE complete exact group in the
   * same model turn; never merge here, never trust an invented candidate ID. */
  const duplicates:ToolSpec[]=options.findDuplicates && !options.skipLocalMemory ? [{
    definition:{
      name:"propose_merge_notes",
      description:"Предложить объединение только одной ПОЛНОЙ группы из find_duplicate_candidates этого же хода. Передай все ID и record versions группы; keepNoteId — какую запись сохранить. После вызова требуется отдельное подтверждение пользователя; объединять самостоятельно запрещено.",
      parameters:{type:"object",properties:{
        noteIds:{type:"array",minItems:2,maxItems:5,items:{type:"string",minLength:1,maxLength:128}},
        expectedVersions:{type:"array",minItems:2,maxItems:5,items:{type:"integer",minimum:1}},
        keepNoteId:{type:"string",minLength:1,maxLength:128},
        reason:{type:"string",minLength:5,maxLength:240},
      },required:["noteIds","expectedVersions","keepNoteId","reason"],additionalProperties:false},
    },
    effect:"proposal" as const,
    ...limited(()=>Boolean(turn.duplicateMergePreview),"merge_preview_already_proposed_this_turn"),
    execute:async args=>{
      if(options.signal?.aborted)throw new Error("aborted");
      let preview;
      try {preview=verifyDuplicateMergeRequest(args,turn.duplicateGroups);}
      catch {return {error:"invalid_or_unverified_duplicate_merge_proposal"};}
      if(options.signal?.aborted)throw new Error("aborted");
      turn.duplicateMergePreview=preview;
      return {status:"awaiting_user_confirmation",saved:false,
        requiresUserTap:true,keepNoteId:preview.keepNoteId,
        noteCount:preview.noteIds.length,attachments:preview.attachmentCount};
    },
    verify:r=>r.status==="awaiting_user_confirmation" && r.saved===false &&
      r.requiresUserTap===true ? "pending_confirmation" as const : "failed" as const,
  }] : [];

  // Photo positions refer to the current message only, never provider IDs
  // or filenames. Claims stay inside this catalog even on protected turns.
  const count=options.localPhotoCount || 0;
  const all=Array.from({length:count},(_,i)=>i+1);
  const select=count>1 || Boolean(count && options.previousPhotos);
  const claimed=turn.claimedPhotos;
  const textSource=options.attachments?.some(f=>f.kind==="text");
  const base = select ? {
    ...FACT_TOOL_PARAMETERS,
    properties:{...FACT_TOOL_PARAMETERS.properties,photoNumbers:{
      type:"array",items:{type:"integer"},maxItems:count,
      description:"Номера фото в этой заметке от 1 до "+count+" по порядку в сообщении. Для общей подписи укажи все номера в одном черновике. "+(options.previousPhotos ? "Если фото к этой заметке не относится, укажи []." : "Каждая заметка должна содержать хотя бы одно фото.")+"",
    }},
    required:[...FACT_TOOL_PARAMETERS.required,"photoNumbers"],
  } : FACT_TOOL_PARAMETERS;
  const parameters = diskOriginals ? {
    ...base,
    properties:{...base.properties,diskPaths:{
      type:"array",items:{type:"string"},maxItems:MAX_CHAT_FILES,
      description:"Только по просьбе сохранить сам файл с Яндекс Диска в заметке. Возьми path с attachable=true из list_disk_files этого ответа. Для текста или пересказа укажи [].",
    }},
    required:[...base.required,"diskPaths"],
  } : base;
  // Only the owner's original text, never host notices or assistant replies.
  const ownerTexts=()=>[{content:options.prompt,attachments:options.attachments,ownerTextChars:undefined},
    ...options.history.filter(t=>t.role==="user")].flatMap(t=>
      [t.content.slice(0,t.ownerTextChars),...(t.attachments||[]).filter(f=>f.kind==="text").map(f=>f.data)]).concat(turn.openedTexts);
  const draft:ToolSpec={
    definition: {name:FACT_TOOL_NAME,parameters,description:FACT_TOOL_DESCRIPTION +
      (count ? " Для сохранения без просмотра моделью достаточно подписи. На карточке владелец выбирает «Сохранить с фото» или «Только текст»." : "") +
      (count>1 ? " Один набор фото — одна заметка. Разделяй только по явной просьбе. Один снимок нельзя включать дважды." : "") +
      (textSource ? " Если черновик один, исходный файл сохранится вместе с заметкой по выбору владельца." : "")},
    effect:"proposal",
    execute: async args=>{
      const numbers=args.photoNumbers===undefined && !select ? all : args.photoNumbers;
      if ((!select && args.photoNumbers!==undefined) || !Array.isArray(numbers) ||
          numbers.length>count || (!numbers.length && count && !options.previousPhotos) ||
          numbers.some(n=>!Number.isInteger(n) || !all.includes(n)) || new Set(numbers).size!==numbers.length)
        return {error:"invalid_photo_selection",
          hint:options.previousPhotos ? "Укажи в photoNumbers номера фото из прошлого сообщения или [], если фото к этой заметке не относится." : "Укажи номера приложенных фото для этой заметки."};
      const files=diskOriginals ? diskOriginals(args.diskPaths) : args.diskPaths===undefined ? [] : undefined;
      if (!files) return {error:"invalid_disk_selection",
        hint:"В diskPaths выбери разные файлы с attachable=true из list_disk_files этого ответа или [] для текста. Если оригинал недоступен, сообщи об этом. Не заменяй файл текстом без согласия."};
      const copied=copiedBody(args,ownerTexts());
      if (copied && "error" in copied) return copied;
      const proposal=factProposal(copied ? {...args,...copied} : args);
      const key=turn.fingerprint(proposal)+photoKey(numbers,count)+
        (files.length ? JSON.stringify(files.map(file=>[file.path,file.md5])) : "");
      const duplicate=turn.pending.has(key);
      if (!duplicate) {
        if (numbers.some(n=>claimed.has(n))) return {error:"photo_already_in_draft",
          hint:"Этот снимок уже лежит в открытой карточке. Пользователь может исправить её текст сам или отклонить её, тогда снимок можно положить в новую."};
        const propose=turn.protectedTurn() ? options.stageHistoryDraft : options.propose;
        if (!propose) return {error:"tool_not_allowed"};
        const id=files.length ? propose(proposal,select ? numbers : undefined,files) :
          select ? propose(proposal,numbers) : propose(proposal);
        turn.pending.set(key,id || undefined);
        numbers.forEach(n=>claimed.add(n));
        options.diagnostic?.("memory.tool_draft",{name:FACT_TOOL_NAME});
      }
      const proposalId=turn.pending.get(key);
      if (proposalId && options.draftIsActive?.(proposalId)===false) return {error:"draft_closed"};
      if (proposalId) turn.proposalIds.add(proposalId);
      return {status:"awaiting_user_confirmation",saved:false,...(duplicate?{duplicate:true}:{}),
        ...(files.length?{diskOriginals:files.length,file:"owner_opt_in"}:{}),
        ...(proposalId?{proposalId}:{}),...(textSource?{file:"owner_opt_in"}:{}),
        ...(copied ? {copied:{chars:proposal.body.length,start:proposal.body.slice(0,80),end:proposal.body.slice(-80)}} : {}),
        ...(numbers.length?{photos:"owner_opt_in",photoNumbers:numbers}:{})};
    },
    verify:r=>r.status==="awaiting_user_confirmation" && r.saved===false ? "pending_confirmation" : "failed",
  };
  return {move,section,duplicates,draft};
}
