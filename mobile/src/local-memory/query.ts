/** How a question is turned into full-text searches: the whole phrase, each
 * keyword, and each keyword's stem so other word forms match. */

export const STOP_WORDS = new Set(["что", "как", "где", "когда", "кто", "чем", "мне", "меня", "мой", "моя", "моё", "мои", "моих", "моей", "моего",
  "для", "это", "эта", "этот", "эти", "найди", "найти", "пожалуйста", "расскажи", "напомни", "помоги", "подскажи", "скажи", "знаешь", "помнишь",
  "интернет", "интернете", "есть", "был", "была", "было", "про", "при", "или", "его", "её", "них", "там", "тут", "так", "уже", "ещё", "еще", "мы", "вы", "ты",
  // Question and helper words: they occur everywhere and found unrelated notes
  // («Сколько лет Де Ниро?» → «Маше 7 лет»), so the assistant skipped the internet.
  "какой", "какая", "какое", "какие", "каких", "каким", "какую", "каком", "сколько", "который", "которая", "которое", "которые",
  "зовут", "лет", "год", "года", "году", "лучше", "стоит", "нужно", "надо", "можно", "будет", "буду", "будут", "чтобы", "если", "тоже", "очень",
  "сейчас", "сегодня", "всегда", "никогда", "всё", "все", "мой", "наш", "наша", "наше", "наши", "свой", "своя", "себя", "она", "оно", "они", "него", "неё",
  "почему", "зачем", "откуда", "куда", "чей", "чья", "чьё",
  // «Как работает X» asks how something works, not about anyone's job.
  "работает"]);
// Longest first, so «ами» is removed before «и».
const RU_ENDINGS = ["иями", "ями", "ами", "ого", "его", "ому", "ему", "ыми", "ими", "ость", "ах", "ях", "ам", "ям", "ов", "ев", "ей", "ой", "ий", "ый",
  "ая", "яя", "ое", "ее", "ые", "ие", "ую", "юю", "ом", "ем", "ть", "ся", "а", "я", "о", "е", "ы", "и", "у", "ю", "ь", "й"];

/** The search index folds «ё» into «е»: SQLite's tokenizer keeps them apart. */
export const foldText = (text: string): string => text.replace(/ё/g, "е").replace(/Ё/g, "Е");

/** A word without its Russian ending, for prefix search («машину» → «машин»). */
export function wordStem(word: string): string {
  const w = word.toLowerCase();
  if (!/[а-яё]/.test(w)) return w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w;
  for (const ending of RU_ENDINGS) {
    if (w.endsWith(ending) && w.length - ending.length >= 3) return w.slice(0, -ending.length);
  }
  return w;
}

/** One key for a stem with a fleeting vowel: «котел» and «котл», «подарок» and
 * «подарк». A regular noun only gets another key, equal for all its forms. */
export function fleetingStem(stem: string): string {
  const key = foldText(stem).replace(/([бвгджзклмнпрстфхцчшщ])[ео]([клнрц])$/u, "$1$2");
  return key.length >= 4 ? key : stem;
}
/** Prefixes for the other form. An invented one («номр») matches no word. */
function fleetingForms(stem: string): string[] {
  const s = foldText(stem), short = fleetingStem(s);
  if (short !== s) return [short];
  return s.length >= 4 && /[бвгджзклмнпрстфхцчшщ][клнрц]$/u.test(s)
    ? ["е", "о"].map(vowel => s.slice(0, -1) + vowel + s.slice(-1)) : [];
}

/** `column: "terms"` searches only index words and names: a short stem
 * («шеф» from «шефа») is too broad for the text but fine for chosen words. */
export type MemorySearchStep = { term: string; prefix: boolean; weight: number; column?: "terms" | "source" };

const normalize = (s:string) => foldText(s).toLowerCase().replace(/[‐‑‒–—]/gu,"-");
const tokenPattern = /[\p{L}\d]+(?:-[\p{L}\d]+)*/gu;
const tokensOf = (s:string) => normalize(s).match(tokenPattern) || [];
const assertions = (s:string) => s.replace(/(?:^|[\s,;.!?])если\s+[^,;.!?]+/giu, " ");
// Preserve significant digits and suffixes. A standalone amount, date or
// measurement is not a product number. Approximate recall keeps normal rank.
export function searchIdentifiers(query:string):string[] {
  const q = normalize(assertions(query));
  if (/(?:^|\s)(?:примерн\p{L}*|похож\p{L}*|вроде|приблизительно|не помню точно|точно не помню)(?:\s|$)/u.test(q)) return [];
  const tokens = tokensOf(q);
  return [...new Set(tokens.filter((t,i) => tokens[i-1]!=="не" && t.length>=3 && t.length<=64 &&
    /^\p{L}+-?\d/u.test(t)))].slice(0,4);
}

export function evidenceOffset(text:string, identifiers:string[]):number {
  if (identifiers.length) for (const match of normalize(text).matchAll(tokenPattern)) {
    if (identifiers.includes(match[0])) return match.index!;
  }
  return -1;
}

/** Literal facts that MUST occur in a matched source. Without such a gate,
 * lexical/semantic rank fusion can answer a negated or dated question from an
 * unrelated affirmative note. The gate is deliberately conservative: it
 * protects against false positives, not a substitute for temporal claims. */
export function requiredSearchEvidence(query: string): string[] {
  const tail = query.trim();
  // Conditional requests ("если текст не сохранился, скажи") do not assert
  // that the source literally contains a negative fact. The evidence gate
  // still protects questions asserting negation and exact years.
  const asserted = assertions(tail);
  const exceptYears = new Set([...asserted.matchAll(/(?:^|[^\p{L}])не\s+((?:19|20)\d{2})(?!\d)/giu)].map(m => m[1]));
  const years = tokensOf(asserted).filter(t=>/^[\d-]+$/.test(t)).flatMap(t=>t.split("-"))
    .filter(t=>/^(?:19|20)\d{2}$/u.test(t)).filter(year => !exceptYears.has(year));
  // Negated helper verbs are an instruction about the answer, NOT evidence
  // that the source must literally contain the phrase «не стоит».
  const helpers = new Set(["стоит", "нужно", "надо", "следует", "показывай", "ищи",
    // A user saying "не могу найти" or "не помню" describes difficulty,
    // not a negative claim that must literally appear in a saved record.
    "могу", "смогу", "помню", "знаю", "нашёл", "нашел", "нахожу", "удаётся", "удается", "удалось"]);
  const negations = [...asserted.matchAll(/(?:^|[^\p{L}])не\s+([\p{L}][\p{L}\p{N}-]{2,})/giu)]
    .map(m => m[1].toLowerCase()).filter(word => !helpers.has(word) && !/\d/.test(word))
    .map(word => "не " + word);
  return [...new Set([...negations.slice(0, 3), ...years.slice(0, 4)])];
}

// Re-check what can actually reach the model after rewriting, excerpting
// or a second tool search. Generated words and hidden fields are not proof.
export function matchingSnippets<T extends {title:string;body:string;eventText?:string}>(query:string, notes:T[], search=query) {
  // Explicit lookups can target an earlier fact. Preserve the owner's exact
  // identifiers, but require dates and negations of the lookup itself.
  const ids=searchIdentifiers(query);
  const required=requiredSearchEvidence(search);
  if (!ids.length && !required.length) return notes;
  const words=(s:string)=>" "+foldText(s).toLowerCase().replace(/[^\p{L}\d]+/gu," ").trim()+" ";
  return notes.filter(n=>{
    const sources=[n.title||"",n.body,n.eventText||""];
    if (ids.length && !sources.some(s=>evidenceOffset(s,ids)>=0)) return false;
    return required.every(t=>sources.some(s=>words(s).includes(words(t))));
  });
}

function lexicalTerms(q:string){
  const tokens = q.split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
  // A capitalised word after the first is a name («Маше», «Аню»): its stem may be short.
  const names = new Set(tokens.slice(1).filter(t => /^\p{Lu}\p{Ll}/u.test(t)).map(t => t.toLowerCase()));
  const eligible = [...new Set(tokens.map(t => t.toLowerCase())
    .filter(s => (s.length >= 3 || names.has(s)) && !STOP_WORDS.has(s)))];
  return {names,eligible};
}

/** Searches from the most specific to the broadest. A question about the user
 * («что ты знаешь обо мне») returns one empty search: the latest records. */
export function searchSteps(query: string): MemorySearchStep[] {
  // Bound work without silently removing the end of a long question.
  // Exact identifiers, dates and the last clause often determine the intent.
  const raw = query.trim();
  const q = raw.length > 4096 ? raw.slice(0, 2048) + " " + raw.slice(-2048) : raw;
  if (q.length < 2) return [];
  if (/(?:помнишь|знаешь|расскажи).*(?:обо? мне|про меня)|кто я\b/iu.test(q)) return [{ term: "", prefix: false, weight: 1 }];
  const {names,eligible}=lexicalTerms(q);
  // Front + tail + exact dates/numbers; a long question must not lose its
  // discriminating final clause. Max 16 lexical searches plus bounded stems.
  const selected = eligible.length <= 16 ? eligible : [
    ...eligible.slice(0, 5),
    ...eligible.filter(w => /\d/u.test(w)).slice(0, 4),
    ...eligible.slice(-7),
  ];
  const words = [...new Set(selected)].slice(0, 16);
  const stemOf = (w: string) => names.has(w) ? w.replace(/(ой|ей|ею|ою|[аяеиыуюо])$/u, "") : wordStem(w);
  const stems = words.map(w => ({ term: stemOf(w), word: w })).filter(s => s.term !== s.word);
  return [
    ...searchIdentifiers(q).map(term => ({ term, prefix:false, weight:8, column:"source" as const })),
    ...requiredSearchEvidence(q).map(term => ({ term, prefix: false, weight: 6, column:"source" as const })),
    ...(q.length <= 160 ? [{ term: q, prefix: false, weight: 4 }] : []),
    ...words.map(w => ({ term: w, prefix: false, weight: 2 })),
    // A stem shorter than four letters («как», «лет») matches too much; names may be shorter.
    ...stems.filter(s => s.term.length >= (names.has(s.word) ? 2 : 4)).map(s => ({ term: s.term, prefix: true, weight: s.term.length >= 8 ? 4 : 1 })),
    ...stems.filter(s => s.term.length === 3 && !names.has(s.word)).map(s => ({ term: s.term, prefix: true, weight: 1, column: "terms" as const })),
    // A long uninflected noun ("мультиметр") must find the declined form
    // ("мультиметра") without semantic guesses or a new search path.
    ...words.filter(w => /^[а-яё]{8,}$/u.test(w) && stemOf(w) === w).slice(0, 4)
      .map(w => ({ term: w, prefix: true, weight: 4 })),
    // «котёл» must also find «котла», and the other way round.
    ...words.filter(w => !names.has(w)).flatMap(w => fleetingForms(stemOf(w))).slice(0, 8)
      .map(term => ({ term, prefix: true, weight: 1 })),
  ];
}

/** One quoted FTS5 phrase: user input never becomes query operators. */
export const ftsPhrase = (term: string, prefix = false, column?: "terms" | "source"): string =>
  (column === "source" ? "{title body} : " : column ? "{terms aliases} : " : "") + '"' + foldText(term).replace(/"/g, '""') + '"' + (prefix ? "*" : "");

/** Change detection only (FNV-1a, 32 bits, plus the length); not a security hash. */
export function contentHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash.toString(16).padStart(8, "0") + ":" + text.length.toString(16);
}

// A mixed record may be searchable without making adjacent contact details
// relevant. Inspect the original BEFORE slicing. Keep coordinates in that
// exact string, never join non-contiguous pieces or rewrite the stored text.
const phone=/(?:\+\d|(?:^|[^\p{L}\d])(?:тел(?:ефон)?|моб|phone|mobile|tel)\.?[ \t:№-]*\+?\d|(?:^|[^\d])8[ \t]*\(\d)(?:[ \t\u00a0().–-]{0,4}\d){6,14}(?!\d)/iu;
const email=/[\p{L}\d._%+-]{1,64}@[\p{L}\d.-]{1,180}\.[\p{L}]{2,20}/iu;
function omittedContacts(owner:string) {
  const restrict=/(?:^|[^\p{L}])(?:не(?!\s+помню(?!\p{L}))|без|кроме|исключи|скрой|without|omit)(?!\p{L})/iu.test(owner);
  // A device, e.g. a phone in a photo, is not a request for a phone number.
  const numbers=/(?:^|[^\p{L}])(?:номер(?:а)?\s+(?:его |её |моего )?телефон(?:а|ов)|контактн\p{L}* телефон|как позвонить|phone number)(?!\p{L})/iu;
  const addresses=/(?:^|[^\p{L}])(?:адрес (?:электронной )?почты|e-?mail|электронн\p{L}* адрес)(?!\p{L})/iu;
  return {phone:restrict || !numbers.test(owner),email:restrict || !addresses.test(owner)};
}
export function contactIn(text:string):boolean {
  return phone.test(text) || (text.includes("@") && email.test(text));
}

export function contactExcerpt(text:string,owner:string,requestedOffset?:number) {
  if(!contactIn(text))return;
  const omit=omittedContacts(owner);
  // Never split inside the contact itself, even at dots or whitespace.
  const blocked=[...(omit.phone?[phone]:[]),...(omit.email && text.includes("@")?[email]:[])]
    .flatMap(pattern=>Array.from(text.matchAll(new RegExp(pattern.source,"giu")),
      m=>({start:m.index!,end:m.index!+m[0].length}))).sort((a,b)=>a.start-b.start);
  if(!blocked.length)return;
  const ranges:{start:number;end:number}[]=[];
  let start=0,previousEnd=0,index=0;
  const cut=(end:number,next:number)=>{
    if(blocked[index]?.start<end){
      const until=start+text.slice(start,previousEnd).trimEnd().length;
      if(until>start)ranges.push({start,end:until});
      start=next;
      while(index<blocked.length && blocked[index].end<=next)index++;
    }
    previousEnd=next;
  };
  for(const boundary of text.matchAll(/(?:[.!?;](?=\s)|[\r\n])\s*/gu)){
    if(/(?:тел|моб|tel|mob)\.$/iu.test(text.slice(Math.max(0,boundary.index!-4),boundary.index!+1)))continue;
    cut(boundary.index!+1,boundary.index!+boundary[0].length);
  }
  cut(text.length,text.length);
  if(start<text.length)ranges.push({start,end:text.length});
  if(requestedOffset!==undefined)
    return ranges.find(r=>r.start<=requestedOffset && requestedOffset<r.end) ?? null;
  const terms=searchSteps(owner).map(s=>foldText(s.term).toLowerCase()).filter(Boolean);
  return ranges.find(r=>{
    const value=foldText(text.slice(r.start,r.end)).toLowerCase();
    return terms.some(term=>value.includes(term));
  }) ?? null;
}
