import { splitTables } from "../components/markdown-parse";
import { extractionSummary, type NoteReadOrigin } from "./article-read-coverage";
import { quantityEvidence, supportedAmount, type Quantity } from "./verified-quantities";

// Inspect completed assertions, never route the user prompt or grant a tool.
// This is a consistency check, not a proof of an arbitrary interpretation.
type Evidence={
  readCount:number;
  amounts?:readonly Quantity[];
  forClaim?:(part:string)=>{amounts?:readonly Quantity[];causes:readonly string[]};
  files:readonly NoteReadOrigin[];
  incomplete:boolean;
  negative:boolean;
};
const inference=/(?:из[- ]за|по причине|причиной (?:был|стал|явля)|вызван[аоы]? |привел[аои]? к |привёл к |caused by|because of|resulted in)/iu;
const qualified=/(?:возможно|вероятно|предполож|гипотез|мог(?:ло|ла|ли)? |может |не все |не из-за|не доказан|не подтвержд|не установлен|неизвестн|possibly|may have|could be)/iu;
const agreement=/(?:все |кажд[а-яё]+ |оба |обе |all |both )[^.!?\n]{0,40}(?:подтвержда|доказыва|согласны|единодушны|agree|confirm)/iu;
const total=/(?:всего|итог|суммарн|сумм[аеуы]|подтверждено|в сумме|вместе|общ(?:ая|ий|ее)|оплачено|составил|total|altogether)/iu;
const projected=/(?:если |при условии|прогноз|планиру|ориентировоч|примерно|предполож|заложить|бюджет на|обойд[её]тся|при той же цене|would cost|assuming )/iu;
const disputed=/(?:ошиб[коч]|неверн|неправильн|не (?:было|равно|составил)|опроверг|не подтвержд|не доказан|не все |не из-за|incorrect|not confirmed)/iu;
const complete=/(?:все |весь |всю |полностью|целиком|без пропусков|every |all |entire )/iu;
const readClaim=/(?:прочит|извле[кч]|распозна|обработа|провер(?:ил|ен)|read |extract|processed)/iu;

function fileConflict(line:string,files:readonly NoteReadOrigin[]){
  if(!files.length || !readClaim.test(line) || /(?:не все|не удалось|не прочит|не извле|не провер)/iu.test(line))return false;
  if(complete.test(line) && files.some(f=>f.source_unread_files?.length ||
    f.source_pdf_coverage?.some(p=>p.missing_pages.length || p.total_page_count===null)))return true;
  const pages=files.flatMap(f=>f.source_pdf_coverage??[]);
  const count=line.match(/(\d+)\s*(?:из\s*\d+\s*)?(?:страниц|лист|pages?)/iu);
  return pages.length===1 && !!count && Number(count[1])>pages[0].extracted_page_count;
}


const sentenceBoundary=/(?<=[.!?…])(?=\s)|(?=\n)/u;
const links=/\[\[[^\]\n]*\]\]/gu;
const normalize=(text:string)=>text.replace(links,"").replace(/[*_\x60]/g,"").trim();

// Only directly reported explanations can override the chronology warning.
// Keep the original coordinates and require a complete sentence in one read.
export function statedCauses({content,offset,hasMore,origin}:{
  content:string;offset:number;hasMore:boolean;origin?:NoteReadOrigin;
}){
  if(origin?.kind==="link_only" || !inference.test(content))return [];
  let at=offset;
  return content.split(sentenceBoundary).flatMap(part=>{
    const start=at;
    at+=part.length;
    if(!inference.test(part) || offset && start===offset || hasMore && at===offset+content.length)return [];
    const startChar=start+part.length-part.trimStart().length,endChar=start+part.trimEnd().length;
    if(origin?.textRanges && !origin.textRanges.some(r=>r.startChar<=startChar && r.endChar>=endChar))return [];
    return [{text:normalize(part),startChar,endChar}];
  });
}

function statements(text:string){
  const parts:string[]=[];
  for(const segment of text.split(sentenceBoundary)){
    // A trailing reference belongs to the preceding assertion even on a
    // separate line. Never attach the words of the following assertion.
    const marker=segment.match(/^(?:[ \t\n]*\[\[[^\]\n]*\]\])+/u)?.[0];
    if(marker && parts.length){
      parts[parts.length-1]+=marker;
      if(segment.length>marker.length)parts.push(segment.slice(marker.length));
    }else parts.push(segment);
  }
  return parts;
}

export function checkedProse(answer:string,e:Evidence):string {
  if(!e.readCount)return answer;
  const problems=new Set<string>();
  function check(text:string,refs=text,heading=""){
    const statement=normalize(text);
    const line=statement.replace(/«[^»]+»|“[^”]+”|"[^"]+"/gu,"").trim();
    if(!line || line.startsWith(">") || line.endsWith("?") || disputed.test(line))return true;
    if(fileConflict(line,e.files)){
      for(const file of e.files)problems.add(extractionSummary(file));
      return false;
    }
    if(e.incomplete && complete.test(line) && readClaim.test(line) &&
       !/(?:не все|не удалось|не прочит|не провер)/iu.test(line)){
      problems.add("Проверена только часть материалов. Полнота не подтверждена.");
      return false;
    }
    const scope=e.forClaim?.(refs);
    if(e.readCount>1 && !qualified.test(line)){
      if((e.negative || e.incomplete) && agreement.test(line)){
        problems.add("Общий вывод по всем источникам не подтверждён. Нужно сопоставить их по отдельности.");
        return false;
      }
      if(inference.test(line) && !scope?.causes.includes(statement) &&
        !/^(?:по словам|согласно |источник указывает|according to )/iu.test(line)){
        problems.add("Последовательность событий в этих записях сама по себе не доказывает причину.");
        return false;
      }
    }
    const source=scope ? scope.amounts : e.amounts;
    if(!source || projected.test(line) || projected.test(heading) ||
        !(total.test(heading) || total.test(line) || source.length>=2 && /^[-+\d]/u.test(line)))return true;
    const content=line.replace(/рубл(?:ей|я|ь|ях)|руб\./giu,"₽")
      .replace(/килограмм(?:а|ов)?/giu,"кг").replace(/грамм(?:а|ов)?/giu,"г");
    if(quantityEvidence({content,offset:0,hasMore:false}).some(q=>!supportedAmount(q,source))){
      problems.add("Итог не подтверждён прочитанными величинами и единицами. Нужен расчёт по исходным позициям.");
      return false;
    }
    return true;
  }
  const normalized=answer.replace(/\r\n?/g,"\n");
  const parts=normalized.includes("|") ? splitTables(normalized):[];
  if(!parts.length)parts.push(normalized);
  const kept=parts.map((part,index)=>{
    if(typeof part==="string")return statements(part).filter(s=>check(s)).join("");
    const [header,...rows]=part.rows;
    const next=parts[index+1];
    // Only a standalone reference immediately following the last row can
    // belong to it. Do not copy it onto earlier, independent rows.
    const suffix=typeof next==="string" && next.match(/^(?:[ \t]*\[\[[^\]\n]*\]\][ \t]*)+(?=\n|$)/u)?.[0];
    for(const [j,row] of rows.entries()){
      const tail=j===rows.length-1 && suffix ? suffix : "";
      const refs=row.join(" ")+tail;
      const cells=row.map((cell,i)=>check(cell,cell.includes("[[")?cell:refs,normalize(header[i]+" "+row[0]))
        ? cell : "Не подтверждено");
      if(cells.every((cell,i)=>cell===row[i]))continue;
      if(tail)parts[index+1]=String(next).slice(tail.length);
      // Drop orphaned references, preserving the original headings, alignment
      // and every untouched row verbatim.
      for(const [i,cell] of cells.entries())if(cell.includes("[[") &&
          !quantityEvidence({content:cell,offset:0,hasMore:false}).length)
        cells[i]=cell.replace(links,"").trim()||"—";
      part.lines[j+2]="| "+cells.map(c=>c.replace(/\|/g,"\\|")).join(" | ")+" |";
    }
    return part.lines.join("\n");
  });
  if(!problems.size)return answer;
  return [kept.join("\n").trim(),...problems].filter(Boolean).join("\n\n");
}
