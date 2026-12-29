import {checkedTotals,expandQuantityRanges,quantityEvidence, exactSum} from "../verified-quantities";

const read=(content:string,offset=0,hasMore=false)=>quantityEvidence({content,offset,hasMore});
test("GAP-4: exact written values, checked sign, UTF-16 coordinates and dimensions",()=>{
  const text="🧾 К1 8 400 ₽ и К2 1\u202f600,10 руб. Возврат −0,10 ₽. Другая оплата 25 €.";
  const values=read(text);
  expect(values.map(v=>v.literal)).toEqual(["8 400 ₽","1\u202f600,10 руб","−0,10 ₽","25 €"]);
  for(const q of values)expect(text.slice(q.startChar,q.endChar)).toBe(q.literal);
  expect(exactSum(values.slice(0,3))).toBe("10 000 ₽");
  expect(exactSum(values)).toBeUndefined();
  expect(exactSum(read("0,1 € + 0.2 € и -0,3 €"))).toBe("0 €");
  expect(exactSum(read("Сбор Н1 — 750 г и Н2 — 1,25 кг."))).toBe("2 кг");
  expect(exactSum(read("750 г, ещё 1,25 кг"))).toBe("2 кг");
  expect(exactSum(read("250 мл и 1 л"))).toBe("1,25 л");
  expect(exactSum(read("2 кг и 2 л"))).toBeUndefined();
  expect(exactSum([])).toBeUndefined();
});

test("GAP-4: unsupported, ambiguous and truncated values do not become smaller valid operands",()=>{
  for(const s of ["", "2025 г.", "07.08.2025 г.", "1,23,4 кг","1.2.3 ₽","1/2 кг","- -20 €",
    "2–4 кг","2-4 кг","1—5 кг","3 — 7 кг","4 кг/м²","1e9 ₽","1234 56 ₽","0.003 ₽","12 тыс. ₽",
    "A13 кг","нет единицы 50","2 кгс","0000000000000000000000001 кг",
    "9200000000000000000 ₽","Только корзины","1,2222 кг","2.500,25 €"]){
    expect([s,read(s)]).toEqual([s,[]]);
  }
  expect(read("20 €",10)).toEqual([]);
  expect(read("Цена 20 €",0,true)).toEqual([]);
  expect(read(" 250 г и 1 кг.",4).map(n=>n.literal)).toEqual(["1 кг"]);
  expect(exactSum(read("90071992547409,91 ₽ и 0,01 ₽"))).toBeUndefined();
  const content="Плата 120 ₽. Ссылка https://example.test/99 ₽";
  const passage={content,offset:10,hasMore:false};
  expect(quantityEvidence({...passage,origin:{kind:"link_only"}})).toEqual([]);
  expect(quantityEvidence({...passage,origin:{kind:"mixed",textRanges:[{startChar:10,endChar:22}]}}))
    .toMatchObject([{startChar:16,endChar:21,literal:"120 ₽"}]);
  const hundred=read("1 ₽. ".repeat(100));
  expect(hundred).toHaveLength(100);
  expect(hundred[99]).toMatchObject({startChar:495,endChar:498,literal:"1 ₽"});
  expect(exactSum(hundred)).toBe("100 ₽");
});

test("GAP-4: sums use issued references, never proposed amounts, repeated handles or incompatible corrections",()=>{
  const keys=["N1:0-5","N2:0-5","N3:0-5","N4:0-5","N5:0-5"];
  const values=new Map(keys.map((k,i)=>[k,read(["А1 100 ₽","Копия А1 100 ₽","Б2 100 ₽",
    "Б2 130 ₽ после поправки","120 €"][i])[0]]));
  const rows=keys.map((at,i)=>({at,role:["add","copy","superseded","add","uncertain"][i],
    target:i===1?keys[0]:i===2?keys[3]:null}));
  const text=checkedTotals(rows,values);
  expect(text).toContain("230 ₽");
  expect(text).toContain("120 €");
  expect(text).toContain("статус неизвестен");
  for(const key of keys)expect(text).toContain("[["+key+"]]");
  for(const patch of [{at:keys[1]},{at:"N9:0-5"},{role:"unavailable"},{value:9000},
    {role:"copy",target:keys[3]},{role:"superseded",target:keys[4]},{target:keys[0]}])
    expect(checkedTotals([{...rows[0],...patch},...rows.slice(1)],values)).toBeUndefined();
  expect(checkedTotals(rows.slice(1),values)).toBeUndefined();
  expect(checkedTotals([],new Map())).toBeUndefined();
  const unknown=checkedTotals(rows.map(r=>({...r,role:"uncertain",target:null})),values);
  expect(unknown).toContain("Нет подтверждённых");
  expect(unknown).not.toContain("Подытог");
});

test("Only a complete number may be offered, not the tail of a decimal, quotient or range",()=>{
  const literals=[".50 €","4⁄5 л","2∕3 кг","2…4 кг","7 ÷ 8 м",",50 ₽","9 ⁄ 10 г","4／5 л","A2—10 €","K2: 10 €"];
  expect(read("Счёт 42\n10 €").map(q=>q.literal)).toEqual(["10 €"]);
  expect(literals.flatMap(s=>read(s).map(q=>[s,q.literal]))).toEqual([]);
});

test("equal amounts never authorize loss of a second transaction",()=>{
  function compare(a:string,b:string,role="copy"){
    const rows=[{at:"A",role:"add",target:null},{at:"B",role,target:"A"}];
    return checkedTotals(rows,new Map([["A",read(a)[0]],["B",read(b)[0]]]));
  }
  expect(compare("TX-8 40 €","Копия TX-8 40 €")).toContain("40 €");
  // The app checks the shared code and the amounts, not the words around them.
  expect(compare("TX-8 40 €","Дубль чека TX-8 40 €")).toContain("копия [[B]]");
  for(const other of ["TX-9 40 €","Копия TX-9 40 €","Копия 40 €","Копия TX-8 TX-9 40 €","Копия TX-8 41 €"])
    expect(compare("TX-8 40 €",other)).toBeUndefined();
  expect(compare("100 ₽","100 ₽")).toBeUndefined();
  expect(compare("Т1 90 ₽","Т1 100 ₽","superseded")).toContain("до поправки 100 ₽ [[B]]");
  expect(compare("Т1 90 ₽","Т1 90 ₽","superseded")).toBeUndefined();
  expect(compare("Т1 90 ₽","Т2 100 ₽","superseded")).toBeUndefined();
  const content="Копия ZX2 55 €";
  const values=quantityEvidence({content,offset:0,hasMore:false,origin:{kind:"mixed",
    textRanges:[{startChar:content.indexOf("55"),endChar:content.length}]}});
  expect(values[0].operation).toBeUndefined();
});

test("a correction in the same record needs no code, and a code counted twice is shown to the person",()=>{
  const body="Аренда 720 ₽ вместо 700 ₽";
  const [now,before]=read(body),at=(q:{startChar:number;endChar:number})=>"N1:"+q.startChar+"-"+q.endChar;
  const values=new Map([[at(now),now],[at(before),before]]);
  expect(checkedTotals([{at:at(now),role:"add",target:null},{at:at(before),role:"superseded",target:at(now)}],values))
    .toContain("720 ₽ [["+at(now)+"]] (до поправки 700 ₽ [["+at(before)+"]])");
  // Two payments of one order are legal. The shared code stays visible.
  const parts=new Map([["N1:0-5",read("М8 700 ₽")[0]],["N2:0-5",read("М8 720 ₽")[0]],["N3:0-5",read("К1 10 ₽")[0]]]);
  const text=checkedTotals([...parts.keys()].map(at=>({at,role:"add",target:null})),parts)!;
  expect(text).toContain("1 430 ₽");
  expect(text.match(/\(код М8\)/g)).toHaveLength(2);
  expect(text).not.toContain("код К1");
});

test("ranges are shorthand for complete, single-value notes and never authorize extra operands",()=>{
  const keys=(n:number)=>"N"+n+":0-5";
  const values=new Map(Array.from({length:60},(_,i)=>[keys(i+1),read("100 ₽")[0]] as const));
  const add=(at:string)=>({at,role:"add",target:null});
  const all=expandQuantityRanges([add("N1-N60")],values,()=>true);
  expect(checkedTotals(all,values)).toContain("6 000 ₽");
  const mixed=expandQuantityRanges([{...add("N1-N10"),role:"outside"},add("N11-N60")],values,()=>true);
  expect(checkedTotals(mixed,values)).toContain("5 000 ₽");
  expect(checkedTotals(mixed,values)).not.toContain("[[N10:");
  for(const rows of [[add("N1-N59")],[add("N1-N30"),add("N30-N59")],[add("N60-N1")],
    [add("N1-N9007199254740991")],[add("N1-N61")],[add("N1-N60"),add(keys(1))],
    [{...add("N1-N60"),role:"copy",target:keys(1)}],[{...add("N1-N60"),value:999}]]){
    expect(checkedTotals(expandQuantityRanges(rows,values,()=>true),values)).toBeUndefined();
  }
  expect(expandQuantityRanges([add("N1-N60")],values,i=>i!==60)).toBeUndefined();
  values.set(keys(60),read("Отменено 100 ₽")[0]);
  expect(checkedTotals(expandQuantityRanges([add("N1-N59"),{...add("N60"),role:"cancelled"}],values,()=>true),values))
    .toMatch(/5 900 ₽[^]*В расчёт не вошли 100 ₽ \[\[N60:0-5\]\] \(отменено\)/);
  values.set("N60:9-14",read("500 ₽")[0]);
  expect(expandQuantityRanges([add("N1-N60")],values,()=>true)).toBeUndefined();
});

test("Russian money and volume preserve their exact original ranges and units",()=>{
  const text="1 рубль, 2 рубля и 3 800 рублей. Ещё 500 РУБЛЕЙ и 0,50 ₽.";
  const values=read(text);
  expect(values.map(q=>q.literal)).toEqual(["1 рубль","2 рубля","3 800 рублей","500 РУБЛЕЙ","0,50 ₽"]);
  for(const q of values)expect(text.slice(q.startChar,q.endChar)).toBe(q.literal);
  expect(exactSum(values)).toBe("4 303,5 ₽");
  expect(exactSum(read("1 литр, 2 литра, 4,25 литров и 750 мл."))).toBe("8 л");
  expect(exactSum(read("25 евро и 10 €"))).toBe("35 €");
  for(const bad of ["10 рублёвых", "100 рублей/кг", "2 литровых", "1/2 литра", "2,555 рубля"])
    expect(read(bad)).toEqual([]);
});

test("a mixed yearly selection fits the compatible call limit without counting unrelated rows",()=>{
  const values=new Map(Array.from({length:365},(_,i)=>["N"+(i+1)+":0-5",read("100 ₽")[0]] as const));
  const select=(role:string,start:number)=>({role,target:null,
    at:Array.from({length:Math.floor((365-start)/2)+1},(_,i)=>"N"+(start+i*2)).join(",")});
  const totals=[select("add",1),select("outside",2)];
  expect(JSON.stringify({totals}).length).toBeLessThan(5000);
  const expanded=expandQuantityRanges(totals,values,()=>true);
  expect(expanded).toHaveLength(365);
  const text=checkedTotals(expanded,values);
  expect(text).toContain("18 300 ₽");
  expect(text).toContain("[[N365:0-5]]");
  expect(text).not.toContain("[[N364:");
  for(const at of ["N1-N363, N364-N365","N1,N2-N365"]){
    expect(checkedTotals(expandQuantityRanges([{at,role:"add",target:null}],values,()=>true),values))
      .toContain("36 500 ₽");
  }
  for(const at of ["N1-N363,N363-N364","N1,N1-N365","N1-N365,","N1-N366","N0-N364","N1-N365.0"])
    expect(checkedTotals(expandQuantityRanges([{at,role:"add",target:null}],values,()=>true),values)).toBeUndefined();
});
