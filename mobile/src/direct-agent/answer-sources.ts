import type { UsedNote } from "./context";
import type { ChatArticleReadReport } from "./conversations";
import type { CorrectionProposal } from "./note-correction";

// M/H point only into the catalogue and history of this turn. They carry
// neither model-supplied IDs nor access rights. N/S range validation stays
// with article-citations. Never infer a source from words in the answer.
const marker=/\[\[([MH])(\d+)\]\]/gu;
// «рыбалку [[M1]].» must not leave a space before the full stop.
const spacedLabels=/[ \t]+(?:\[\[[MH]\d+\]\][ \t]*)+(?=[.,;:!?…)]|$)/gmu;
export function withoutSourceLabels(text:string) {
  return text.replace(spacedLabels,"").replace(marker,"").replace(/\[\[[MH]\d*\]?$/u,"");
}

function markedSources(text:string,available:ReadonlyMap<string,UsedNote>,history:Set<number>){
  const found=new Set<string>();
  for(const [token,kind,number] of text.matchAll(marker)){
    if(!/^[1-9]\d{0,3}$/.test(number))continue;
    if(kind==="H")history.add(Number(number));
    else if(available.has(token))found.add(token);
  }
  return found;
}

export function answerSources(available:ReadonlyMap<string,UsedNote>) {
  let cited=new Set<string>();
  const history=new Set<number>();
  function bind(answer:string|undefined) {
    cited.clear();
    history.clear();
    if(!answer)return answer;
    const prose=withoutSourceLabels(answer).trim();
    if(!prose)return "Не удалось получить читаемый ответ. Повторите сообщение.";
    cited=markedSources(answer,available,history);
    return prose;
  }
  function notes(report?:ChatArticleReadReport, edits:readonly CorrectionProposal[]=[]) {
    const links=new Map<string,UsedNote>();
    function add(note?:UsedNote) {
      if(!note)return;
      // Distinct attachment ranges may share the same parent.
      const key=JSON.stringify([note.id,note.version,note.segment,note.segment && note.range]);
      if(!links.has(key))links.set(key,note);
    }
    // The owner's profile texts are not sources of this answer.
    for(const edit of edits)if(!("rewrite" in edit.change))add({id:edit.change.id,version:edit.change.version,title:edit.title,via:"assistant"});
    for(const label of cited)add(available.get(label));
    // A precise N citation already has its own checked renderer. Preserve
    // the record locator for consumers that navigate from the answer.
    for(const entry of report?.entries??[]){
      if(entry.status==="complete_saved_note_text" || entry.status==="partial_saved_note")
        add({id:entry.id,version:entry.version,title:entry.title||"Запись",via:"assistant"});
    }
    return [...links.values()];
  }
  return {bind,notes,history};
}
