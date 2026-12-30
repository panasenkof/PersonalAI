import type { DirectAgentOptions } from "../engine";
import type { NoteFilter, CatalogHandle } from "../../local-memory/agent-catalog";
import { bindNoteCitations, resolveArticleCitation } from "../article-citations";
import { withoutSourceLabels } from "../answer-sources";
import type { ExportProposal, ExportRejection, ExportRequest } from "../knowledge-export";
import { limited } from "./helpers";
import type { ToolSpec, TurnState } from "./types";

export const EXPORT_NOTES="propose_export_notes";
const HINTS:Record<ExportRejection|"invalid_arguments"|"no_list"|"unknown_note",string>={
  invalid_arguments:"Передай title и summary текстом, texts и all — true или false, notes и exclude — списки id. При all=true notes=[], при all=false exclude=[] и в notes хотя бы один id. При texts=false сводка обязательна.",
  no_list:"all=true берёт условия последнего list_local_notes этого ответа без periodFrom и periodBefore. Сначала получи такой список или перечисли записи в notes с all=false.",
  unknown_note:"Этих записей не было в результатах текущего ответа. Возьми id из search_local_notes или list_local_notes.",
  nothing_selected:"По этому отбору нет ни одной записи. Файл не нужен, скажи об этом пользователю.",
  note_changed:"Одна из записей закрыта, удалена или изменилась после чтения. Получи список заново.",
};

/** One more card over the notes already found in this answer. It repeats no
 * search or filter: the list tool keeps the selection, the owner taps. */
export function exportTool(options:DirectAgentOptions,turn:TurnState,
  memory:{readonly lastFilter?:NoteFilter;citations:CatalogHandle[]}) {
  let proposal:ExportProposal|undefined;
  function numbered(summary:string,members:readonly CatalogHandle[]) {
    const place=(id?:string)=>{
      const at=members.findIndex(n=>n.id===id);
      return at<0 ? "(источника нет в этом файле)" : "(запись "+(at+1)+")";
    };
    // The file names whole notes, so the short citeAs of a read note is enough here.
    const named=summary.replace(/\[\[N([1-9]\d{0,3})\]\]/g,(label,n)=>{
      const note=memory.citations[Number(n)-1];
      return note && turn.readNotes.has(note.id) ? place(note.id) : label;
    });
    const bound=bindNoteCitations(named,turn.articleCoverage.report(memory.citations,"cited_note_reads"));
    return withoutSourceLabels(bound.text
      .replace(/\[\[S(\d+):(\d+)-(\d+)\]\]/g,(_,n,a,b)=>
        place(resolveArticleCitation(bound.report,{index:Number(n),startChar:Number(a),endChar:Number(b)})?.id))
      .replace(/\[\[M\d+\]\]/g,label=>turn.used.has(label) ? place(turn.used.get(label)!.id) : "(источник не проверен)")
      .replaceAll("〔источник не проверен〕","(источник не проверен)")).trim();
  }
  const ids={type:"array",items:{type:"string"}};
  const fields={
    title:{type:"string",description:"Короткий заголовок файла."},
    summary:{type:"string",description:"Сводка для начала файла из 3–5 предложений с источниками по citeAs или linkAs, как в ответе. Приложение заменит их номерами записей. Если пользователь просил таблицу или готовый текст, помести его сюда. Без сводки — пустая строка."},
    texts:{type:"boolean",description:"true — после сводки добавить полные тексты записей. false — только сводка и перечень источников, если пользователю нужен лишь готовый текст или в записях есть постороннее."},
    all:{type:"boolean",description:"true — все записи по условиям последнего list_local_notes этого ответа, включая страницы, которые ты не открывал. false — только записи из notes."},
    notes:{...ids,description:"id нужных записей из результатов этого ответа в нужном порядке при all=false. Иначе []."},
    exclude:{...ids,description:"id записей, которые пользователь попросил не включать, при all=true. Иначе []."},
  };
  const specs:ToolSpec[]=options.previewExport && !options.skipLocalMemory ? [{
    effect:"proposal",
    definition:{name:EXPORT_NOTES,
      description:"Предложить сохранить записи в один текстовый файл Markdown на телефон или на Яндекс Диск: сводка и тексты выбранных записей. Тексты собирает само приложение, повторять их не нужно. Пользователь видит состав на карточке, и кнопкой выбирает место. Вложения и закрытые записи в файл не входят. Это не резервная копия.",
      parameters:{type:"object",properties:fields,required:Object.keys(fields),additionalProperties:false}},
    ...limited(()=>Boolean(proposal),"export_already_proposed","Карточка файла уже показана в этом ответе. Другой состав предложи после просьбы пользователя."),
    async execute(args) {
      const fail=(reason:keyof typeof HINTS)=>({error:"export_not_prepared",reason,hint:HINTS[reason]});
      const {title,summary,texts,all,notes,exclude}=args;
      const list=(value:unknown):value is string[]=>Array.isArray(value) && value.every(id=>typeof id==="string") && new Set(value).size===value.length;
      if(typeof title!=="string" || !title.trim() || typeof summary!=="string" || typeof texts!=="boolean" || (!texts && !summary.trim()) || typeof all!=="boolean" ||
         !list(notes) || !list(exclude) || (all ? notes.length : exclude.length || !notes.length) ||
         Object.keys(args).some(k=>!Object.hasOwn(fields,k)))return fail("invalid_arguments");
      if([...notes,...exclude].some(id=>!turn.noteHandles.has(id)))return fail("unknown_note");
      if(all && !memory.lastFilter)return fail("no_list");
      const selection:ExportRequest["selection"]=all ? {filter:memory.lastFilter!,exclude}
        : {notes:notes.map(id=>({id,version:turn.noteHandles.get(id)!}))};
      options.status?.("Собираю состав файла");
      const read=[...turn.readNotes].filter(id=>turn.noteHandles.has(id));
      const preview=await options.previewExport!({title:title.trim().replace(/\s+/g," "),summary:"",texts,selection,
        readInFull:read.filter(id=>turn.articleCoverage.summary([{id,version:turn.noteHandles.get(id)!}]).fullyReadCount===1)});
      if("rejected" in preview)return fail(preview.rejected);
      proposal=Object.freeze({...preview,summary:numbered(summary,preview.members)});
      return {status:"awaiting_user_confirmation",saved:false,requiresUserTap:true,
        notes:preview.members.length,attachmentsLeftOut:preview.attachments,readInFull:preview.summaryRead};
    },
    verify:r=>r.status==="awaiting_user_confirmation" && r.saved===false && r.requiresUserTap===true ? "pending_confirmation" : "failed",
  }] : [];
  return {specs,proposal:()=>proposal};
}
