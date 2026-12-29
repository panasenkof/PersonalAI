/** Arithmetic over a bounded, already authorized UTF-16 passage. No inference
 * about payment, identity, dates, duplicates or which record the owner meant. */
const units={
  "₽":["₽",2], "руб":["₽",2], "rub":["₽",2], "€":["€",2], "eur":["€",2],
  "usd":["USD",2], "£":["£",2],
  "кг":["kg",6], "kg":["kg",6], "г":["kg",3], "g":["kg",3],
  "л":["l",6], "l":["l",6], "мл":["l",3], "ml":["l",3],
  "км":["km",6], "km":["km",6], "м":["km",3], "m":["km",3],
} as const;
type Unit=keyof typeof units;
export type Quantity={startChar:number;endChar:number;literal:string;unit:Unit;value:number;
  operation?:string};

// A visible operation code, not an amount, ties two passages together.
// Whether it is a copy, a correction or a cancellation is for the model.
export function operationCode(text:string):string|undefined{
  const code=/(?:^|[^\p{L}\p{N}_])((?:\p{L}{1,12}[-/]?|№\s*)\d{1,20})(?![\p{L}\p{N}_])/gu;
  const refs=new Set([...text.matchAll(code)].map(m=>m[1].replace(/\s/g,"")));
  return refs.size===1 ? [...refs][0] : undefined;
}

// Do not carry a code across an unrelated value, URL or unverified chunk.
function bindOperations(content:string,offset:number,values:Quantity[],ranges?:readonly {startChar:number;endChar:number}[]){
  for(const [i,q] of values.entries()){
    const previous=values[i-1];
    const range=ranges?.find(r=>r.startChar<=q.startChar&&q.endChar<=r.endChar);
    const start=Math.max(offset,range?.startChar??0,previous?.endChar??0,q.startChar-128);
    const before=content.slice(start-offset,q.startChar-offset);
    const operation=operationCode(before);
    if(operation)q.operation=operation;
  }
}

const token=/(?<![\p{L}\d_])([+−-]?[ \u00a0\u202f]{0,3})(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,](\d+))?[ \u00a0\u202f]*(руб(?:ль|ля|лей)?|rub|евро|eur|usd|[₽€£]|кг|kg|г|g|мл|ml|литр(?:а|ов)?|л|l|км|km|м|m)(?![\p{L}\d_²³])/giu;

export function quantityEvidence(passage:{
  content:string;offset:number;hasMore:boolean;
  origin?:{kind:string;textRanges?:readonly {startChar:number;endChar:number}[]};
}):Quantity[]{
  const {content,offset,origin}=passage;
  const found:Quantity[]=[];
  if(origin?.kind==="link_only")return found;
  // Do not consume the last digits of an issued code as a thousands group.
  // Keep the same UTF-16 offsets for the literal and the origin checks.
  const scan=content.replace(/(?:\p{L}{1,12}[-/]|№[ \u00a0]?)\d{1,20}(?=[ \u00a0\u202f]+\d)/gu,
    s=>"x".repeat(s.length));
  for(const match of scan.matchAll(token)){
    const [,sign,whole,fraction="",symbol]=match;
    const literal=match[0].trimStart(),end=match.index!+match[0].length,pos=end-literal.length;
    const startChar=offset+pos,endChar=offset+end;
    if(origin?.textRanges && !origin.textRanges.some(r=>r.startChar<=startChar && r.endChar>=endChar))continue;
    const left=scan.slice(0,pos),right=content.slice(end);
    if((offset && (!left.trim() || /^\s*\d+\s*$/.test(left))) || (passage.hasMore && !right.trim()) ||
        // A decimal or expression suffix is not an independent operand.
        /[.,]$|[+−–\/-]\s*$/u.test(left) || /\d[ \u00a0\u202f]*[\p{Sm}\p{Po}]\s*$/u.test(left) ||
        /\d\s*—\s*$/.test(left) && !/[\p{L}]\d+\s+—\s+$/u.test(left) ||
        /(?:^|[^\p{L}\d_])\d+[ \u00a0\u202f]+$/u.test(left) ||
        /^\s*[/²³]/u.test(right) || /^[.,]\d/.test(right))continue;
    // Normalize only the unit. Offsets and literal must still open the source.
    const raw=symbol.toLowerCase();
    const unit=raw.startsWith("руб")?"руб":raw.startsWith("литр")?"л":raw==="евро"?"€":raw as Unit;
    if(!Object.hasOwn(units,unit))continue;
    const scale=units[unit][1];
    const integral=whole.replace(/\s/g,"");
    if(fraction.length>Math.min(scale,3) || integral.length+fraction.length>16 ||
       literal.length>40 || (/^[12]\d{3}$/.test(integral) && unit==="г" && right.startsWith(".")))continue;
    const value=Number(integral+fraction.padEnd(scale,"0"))*(/[-−]/.test(sign)?-1:1);
    if(!Number.isSafeInteger(value))continue;
    found.push({startChar,endChar,literal,unit,value});
  }
  bindOperations(content,offset,found,origin?.textRanges);
  return found;
}

/** All items of a dimension use the same integer base (e.g. mg for mass).
 * Insert the decimal separator in the integer string. Never round a float. */
export function exactSum(items:readonly Quantity[]):string|undefined {
  if(!items.length)return;
  let total=0,display=items[0].unit;
  for(const item of items){
    if(units[display][0]!==units[item.unit][0] || !Number.isSafeInteger(item.value))return;
    if(units[item.unit][1]>units[display][1])display=item.unit;
    total+=item.value;
    if(!Number.isSafeInteger(total))return;
  }
  const [dimension,scale]=units[display];
  const digits=String(Math.abs(total)).padStart(scale+1,"0");
  const whole=digits.slice(0,-scale).replace(/\B(?=(\d{3})+(?!\d))/g," ");
  const fraction=digits.slice(-scale).replace(/0+$/,"");
  const label=scale===2?dimension:display;
  return (total<0?"−":"")+whole+(fraction?","+fraction:"")+" "+label;
}

const roles=["add","copy","superseded","uncertain","cancelled","plan","outside"] as const;
export type Operand={at:string;role:typeof roles[number];target:string|null};
export const totalsField={
  type:["array","null"],
  description:"Для подытога по прочитанным данным укажи для каждого значения из quantities его at и роль. Для полностью прочитанных записей с одной величиной и одинаковой ролью после проверки каждой можно сгруппировать номера, например at=N1-N50,N52,N54-N80. Роль определи по смыслу прочитанного текста. add — учесть состоявшееся. Отменённое, неоплаченное и план не учитывай, их роли cancelled и plan. copy и superseded — копия или заменённое поправкой значение, target — учитываемое at. Для них нужен общий код операции (operation в quantities) или одна запись. Совпадение цен недостаточно. Если код одинаков у нескольких add, проверь, что это разные платежи. Для прочих target=null. Неизвестный статус — uncertain, вне запроса — outside. Для позиции без измерения используй unmeasured и at диапазона в виде N1:0-45 (до 160 знаков). Если нужная сумма есть в прочитанном тексте, но не в quantities (например, знак валюты распознан неверно), расчёт будет неполным: не вызывай totals, перечисли слагаемые со ссылками и сложи их в ответе. При чтении totals=null. Арифметику и ссылки покажет приложение.",
  items:{type:"object",properties:{at:{type:"string"},role:{type:"string",enum:[...roles,"unmeasured"]},target:{type:["string","null"]}},
    required:["at","role","target"],additionalProperties:false},
};

// Abbreviate consecutive, individually checked one-value records. Intervals
// are resolved locally and never create amounts, capabilities or new labels.
export function expandQuantityRanges(items:unknown,available:ReadonlyMap<string,Quantity>,
  complete:(index:number)=>boolean,explain?:(reason:string)=>void):Array<{at:string;role:string;target:unknown}>|undefined {
  function reject(reason:string):undefined{explain?.(reason);}
  if(!Array.isArray(items))return reject("totals должен быть массивом позиций.");
  // Only free-text annotations require additional individual reads. The
  // number of numeric operands is bounded by the actual observed values.
  let operands=0,annotations=0;
  const single=new Map<number,string|null>();
  for(const key of available.keys()){
    const n=Number(key.slice(1,key.indexOf(":")));
    single.set(n,single.has(n)?null:key);
  }
  const expanded=[];
  for(const row of items){
    if(!row || typeof row!=="object" || typeof row.at!=="string" ||
       typeof row.role!=="string" || !Object.hasOwn(row,"target") || Object.keys(row).length!==3)
      return reject("Для каждой позиции нужны только at, role и target. Не передавай сами числа.");
    if(row.at.includes(":")){
      if(row.role==="unmeasured"){
        if(++annotations>6)return reject("За один расчёт можно проверить до 6 позиций unmeasured.");
      }else if(++operands>available.size)return reject("Позиций больше, чем прочитанных величин. Проверь повторы и непрочитанные записи.");
      expanded.push(row);
      continue;
    }
    if(row.target!==null || !["add","outside","uncertain","cancelled","plan"].includes(row.role))
      return reject("Для этой роли или target нужен точный диапазон at вместо номера записи.");
    for(const group of row.at.split(",")){
      const range=/^N([1-9]\d*)(?:-N([1-9]\d*))?$/.exec(group.trim());
      if(!range)return reject("Неверный формат at. Возьми at из quantities или укажи диапазон вида N1-N3.");
      const first=Number(range[1]),last=Number(range[2]??range[1]);
      if(!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last<first ||
         last-first+1>available.size-operands)return reject("Диапазон неверен или превышает число прочитанных величин.");
      operands+=last-first+1;
      for(let i=first;i<=last;i++){
        const at=single.get(i);
        if(!at || !complete(i))return reject("Для сокращения N"+i+" нужна полностью прочитанная запись с одной величиной. Иначе используй точные at из quantities.");
        expanded.push({at,role:row.role,target:null});
      }
    }
  }
  return expanded;
}

export const subtotalPrefix="Подытог по выбранным позициям — ";
export function subtotal(items:readonly Quantity[]){
  const groups=new Map<string,Quantity[]>();
  for(const item of items){
    const dimension=units[item.unit][0];
    const group=groups.get(dimension)??[];
    group.push(item);
    groups.set(dimension,group);
  }
  const totals=[...groups.values()].map(exactSum);
  if(totals.some(t=>!t))return;
  return totals.length ? subtotalPrefix+totals.join(" и ")+"."
    : "Нет подтверждённых величин для расчёта.";
}

const sameNote=(a:string,b:string)=>a.includes(":") && a.split(":")[0]===b.split(":")[0];

/** Evaluate the model's grouping, never its arithmetic. The only operands are
 * previously revealed ranges, identified by ephemeral per-answer labels. */
export function checkedTotals(rows:unknown,available:ReadonlyMap<string,Quantity>,explain?:(reason:string)=>void){
  function reject(reason:string):undefined{explain?.(reason);}
  if(!Array.isArray(rows) || !rows.length || rows.length!==available.size)
    return reject(available.size ? "Нужно указать все величины из quantities со всех чтений ("+available.size+"), включая исключённые с ролью outside." :
      "В прочитанных фрагментах нет подтверждённых величин.");
  const byKey=new Map<string,Operand>();
  for(const item of rows){
    if(!item || typeof item!=="object" || Object.keys(item).length!==3 || !available.has(item.at))
      return reject("Позиция не совпадает с прочитанной величиной. Скопируй at из quantities без изменений.");
    if(byKey.has(item.at))return reject("Повторяется at "+item.at+". Укажи каждую величину ровно один раз.");
    if(!roles.includes(item.role) ||
       (item.role==="copy" || item.role==="superseded" ? typeof item.target!=="string":item.target!==null))
      return reject("Проверь роль и target у "+item.at+". Для copy и superseded укажи at учитываемой позиции, иначе null.");
    byKey.set(item.at,item);
  }
  const supports=new Map<string,string[]>(),counted=new Map<string,number>();
  for(const [at,item] of byKey){
    const value=available.get(at)!;
    if(item.role==="add" && value.operation)counted.set(value.operation,(counted.get(value.operation)??0)+1);
    if(item.target!==null){
      const links=supports.get(item.target)??[];
      links.push((item.role==="copy"?"копия":"до поправки "+value.literal)+" [["+at+"]]");
      supports.set(item.target,links);
    }
  }
  const included:Quantity[]=[];
  const extra:string[]=[],lines:string[]=[];
  for(const [at,item] of byKey){
    const value=available.get(at)!;
    const link="[["+at+"]]";
    const dimension=units[value.unit][0];
    if(item.target!==null){
      const target=available.get(item.target);
      if(!target || byKey.get(item.target)?.role!=="add" || units[target.unit][0]!==dimension ||
          !(sameNote(at,item.target) || value.operation && value.operation===target.operation) ||
          (item.role==="copy")!==(value.value===target.value))
        return reject("Не подтверждена связь "+at+" с target. Нужны роль add у цели и общий код операции или одна запись. У копии величина та же, у заменённого значения другая.");
      continue;
    }
    if(item.role==="outside")continue;
    if(item.role!=="add"){
      const reason=item.role==="uncertain"?"статус неизвестен":item.role==="cancelled"?"отменено":"план";
      extra.push(value.literal+" "+link+" ("+reason+")");
      continue;
    }
    included.push(value);
    const links=supports.get(at);
    lines.push((lines.length+1)+". "+value.literal+" "+link+(links?" ("+links.join(", ")+")":"")+
      // Two payments or a missed copy: the person sees the shared code.
      (value.operation && counted.get(value.operation)!>1?" (код "+value.operation+")":""));
  }
  const result=subtotal(included);
  if(!result)return reject("Точный подытог непредставим. Проверь единицы и допустимый диапазон чисел.");
  return [result,...lines,...(extra.length?["В расчёт не вошли "+extra.join(", ")+"."]:[])].join("\n");
}
