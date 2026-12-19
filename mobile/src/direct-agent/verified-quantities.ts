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
export type Quantity={startChar:number;endChar:number;literal:string;unit:Unit;value:number};

const token=/(?<![\p{L}\d_])([+−-]?[ \u00a0\u202f]{0,3})(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,](\d+))?[ \u00a0\u202f]*(руб|rub|eur|usd|[₽€£]|кг|kg|г|g|мл|ml|л|l|км|km|м|m)(?![\p{L}\d_²³])/giu;

export function quantityEvidence(passage:{
  content:string;offset:number;hasMore:boolean;
  origin?:{kind:string;textRanges?:readonly {startChar:number;endChar:number}[]};
}):Quantity[]{
  const {content,offset,origin}=passage;
  const found:Quantity[]=[];
  if(origin?.kind==="link_only")return found;
  for(const match of content.matchAll(token)){
    const [,sign,whole,fraction="",symbol]=match;
    const literal=match[0].trimStart(),end=match.index!+match[0].length,pos=end-literal.length;
    const startChar=offset+pos,endChar=offset+end;
    if(origin?.textRanges && !origin.textRanges.some(r=>r.startChar<=startChar && r.endChar>=endChar))continue;
    const left=content.slice(0,pos),right=content.slice(end);
    if((offset && (!left.trim() || /^\s*\d+\s*$/.test(left))) || (passage.hasMore && !right.trim()) ||
        /[.,]$/.test(left) || /[+−–…÷\/\-]\s*$/u.test(left) || /\d\s*—\s*$/.test(left) && !/[\p{L}]\d+\s+—\s+$/u.test(left) || /\d[.,:]\s*$/u.test(left) ||
        /(?:^|[^\p{L}\d_])\d+[ \u00a0\u202f]+$/u.test(left) ||
        /^\s*[/²³]/u.test(right) || /^[.,]\d/.test(right))continue;
    const unit=symbol.toLowerCase() as Unit;
    if(!Object.hasOwn(units,unit))continue;
    const scale=units[unit][1];
    const integral=whole.replace(/\s/g,"");
    if(fraction.length>Math.min(scale,3) || integral.length+fraction.length>16 ||
       literal.length>40 || (/^[12]\d{3}$/.test(integral) && unit==="г"))continue;
    const value=Number(integral+fraction.padEnd(scale,"0"))*(/[-−]/.test(sign)?-1:1);
    if(!Number.isSafeInteger(value))continue;
    found.push({startChar,endChar,literal,unit,value});
    if(found.length===12)break;
  }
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

const roles=["add","compare","copy","superseded","uncertain","cancelled","plan","outside"] as const;
export type Operand={at:string;role:typeof roles[number];target:string|null};
export const totalsField={
  type:["array","null"],maxItems:24,
  description:"Для подытога по прочитанным данным укажи для каждого значения из quantities его at и роль. add — сложить совместимые позиции. Для доли или разных периодов ставь compare, величины будут показаны отдельно без предположений о знаменателе. copy и superseded — копия или заменённое значение с target на учитываемое at. Для прочих target=null. Неизвестный статус — uncertain, вне запроса — outside. Для позиции без измерения используй unmeasured и at диапазона в виде N1:0-45 (до 160 знаков). Другие поля вызова null. При чтении totals=null. Арифметику и ссылки покажет приложение.",
  items:{type:"object",properties:{at:{type:"string"},role:{type:"string",enum:[...roles,"unmeasured"]},target:{type:["string","null"]}},
    required:["at","role","target"],additionalProperties:false},
};

/** Evaluate the model's grouping, never its arithmetic. The only operands are
 * previously revealed ranges, identified by ephemeral per-answer labels. */
export function checkedTotals(rows:unknown,available:ReadonlyMap<string,Quantity>){
  if(!Array.isArray(rows) || !rows.length || rows.length>24 || rows.length!==available.size)return;
  const byKey=new Map<string,Operand>();
  for(const item of rows){
    if(!item || typeof item!=="object" || Object.keys(item).length!==3 ||
       !available.has(item.at) || byKey.has(item.at) || !roles.includes(item.role) ||
       (item.role==="copy" || item.role==="superseded" ? typeof item.target!=="string":item.target!==null))return;
    byKey.set(item.at,item);
  }
  let comparison=false;
  const groups=new Map<string,Quantity[]>();
  const extra:string[]=[],lines:string[]=[];
  for(const [at,item] of byKey){
    const value=available.get(at)!;
    const link="[["+at+"]]";
    const dimension=units[value.unit][0];
    if(item.target!==null){
      const target=available.get(item.target);
      if(!target || byKey.get(item.target)?.role!=="add" || units[target.unit][0]!==dimension ||
          (item.role==="copy" && value.value!==target.value))return;
      continue;
    }
    if(item.role==="outside")continue;
    if(item.role==="compare")comparison=true;
    else if(item.role!=="add"){
      const reason=item.role==="uncertain"?"статус неизвестен":item.role==="cancelled"?"отменено":"план";
      extra.push(value.literal+" "+link+" ("+reason+")");
      continue;
    }
    const group=groups.get(dimension)??[];
    group.push(value);
    groups.set(dimension,group);
    const supports=[...byKey.values()].filter(old=>old.target===at).map(old=>
      (old.role==="copy"?"копия":"до поправки "+available.get(old.at)!.literal)+" [["+old.at+"]]");
    lines.push((lines.length+1)+". "+value.literal+" "+link+
      (supports.length?" ("+supports.join(", ")+")":""));
  }
  const totals=comparison ? [] : [...groups.values()].map(exactSum);
  const result=comparison
    ? "Значения показаны отдельно. Общее основание сравнения не подтверждено."+
      ([...groups.values()].some(group=>group.some(q=>q.value===0))?" На нулевое значение делить нельзя.":"")
    : totals.some(t=>!t) ? "Значения показаны отдельно. Слишком большие числа для точного расчёта."
    : totals.length ? "Подытог по выбранным позициям — "+totals.join(" и ")+"."
    : "Нет подтверждённых величин для расчёта.";
  return [result,...lines,...(extra.length?["В расчёт не вошли "+extra.join(", ")+"."]:[])].join("\n");
}
