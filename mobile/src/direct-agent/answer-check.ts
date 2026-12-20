import { extractionSummary, type NoteReadOrigin } from "./article-read-coverage";
import { quantityEvidence, supportedAmount, type Quantity } from "./verified-quantities";

// Inspect completed assertions, never route the user prompt or grant a tool.
// This is a consistency check, not a proof of an arbitrary interpretation.
type Evidence={
  readCount:number;
  amounts:readonly Quantity[];
  amountsFor?:(part:string)=>readonly Quantity[]|undefined;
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

export function checkedProse(answer:string,e:Evidence):string {
  if(!e.readCount)return answer;
  const problems=new Set<string>();
  const kept:string[]=[];
  // Keep unrelated sentences, including a separate answer in the same paragraph.
  const parts:string[]=[];
  for(const segment of answer.split(/(?<=[.!?…])(?=\s)|(?=\n)/u)){
    const marker=segment.match(/^(?:[ \t]*\[\[[^\]\n]*\]\])+/u)?.[0];
    if(marker && parts.length){
      parts[parts.length-1]+=marker;
      if(segment.length>marker.length)parts.push(segment.slice(marker.length));
    }else parts.push(segment);
  }
  for(const part of parts){
      const line=part.replace(/\[\[[^\]\n]*\]\]/gu,"").replace(/[*_\x60]/g,"")
        .replace(/«[^»]+»|“[^”]+”|"[^"]+"/gu,"").trim();
      if(!line || line.startsWith(">") || line.endsWith("?") || disputed.test(line)){
        kept.push(part);
        continue;
      }
      let problem=false;
      if(fileConflict(line,e.files)){
        for(const file of e.files)problems.add(extractionSummary(file));
        problem=true;
      }else if(e.incomplete && complete.test(line) && readClaim.test(line) &&
        !/(?:не все|не удалось|не прочит|не провер)/iu.test(line)){
        problems.add("Проверена только часть материалов. Полнота не подтверждена.");
        problem=true;
      }
      if(e.readCount>1 && !qualified.test(line)){
        if((e.negative || e.incomplete) && agreement.test(line)){
          problems.add("Общий вывод по всем источникам не подтверждён. Нужно сопоставить их по отдельности.");
          problem=true;
        }
        if(inference.test(line) && !/^(?:по словам|согласно |источник указывает|according to )/iu.test(line)){
          problems.add("Последовательность событий в этих записях сама по себе не доказывает причину.");
          problem=true;
        }
      }
      const source=e.amountsFor?.(part)??e.amounts;
      const asserted=total.test(line) || source.length>=2 && /^[-+\d]/u.test(line);
      if(!source.length || !asserted || projected.test(line)){
        if(!problem)kept.push(part);
        continue;
      }
      const content=line.replace(/рубл(?:ей|я|ь|ях)|руб\./giu,"₽")
        .replace(/килограмм(?:а|ов)?/giu,"кг").replace(/грамм(?:а|ов)?/giu,"г");
      const amounts=quantityEvidence({content,offset:0,hasMore:false});
      if(amounts.some(q=>!supportedAmount(q,source))){
        problems.add("Итог не подтверждён прочитанными величинами и единицами. Нужен расчёт по исходным позициям.");
        problem=true;
      }
      if(!problem)kept.push(part);
  }
  if(!problems.size)return answer;
  const safe=kept.filter(b=>!(complete.test(b) && readClaim.test(b) && !disputed.test(b))).join("").trim();
  return [safe,...problems].filter(Boolean).join("\n\n");
}
