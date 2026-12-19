import {checkedTotals,quantityEvidence, exactSum} from "../verified-quantities";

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
  expect(read("1 ₽. ".repeat(100))).toHaveLength(12);
});

test("GAP-4: sums use issued references, never proposed amounts, repeated handles or incompatible corrections",()=>{
  const keys=["N1:0-5","N2:0-5","N3:0-5","N4:0-5","N5:0-5"];
  const values=new Map(keys.map((k,i)=>[k,read(["100 ₽","100 ₽","100 ₽","130 ₽","120 €"][i])[0]]));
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

test("A numeric suffix, interval or calendar year is not an exact measurement",()=>{
  for(const s of [".50 €",",8 кг","Цена .25 €","−,2 кг","4−7 кг","2026 г","1998 г ","3e+8 ₽","≈.1 л",
    "1÷2 кг","15:30 ₽","_0,3 кг","÷2 кг","2…4 кг","шт. 6–9 г","119.99.90 €","1.000,00 €"])
    expect([s,read(s)]).toEqual([s,[]]);
  expect(exactSum(read("Вход 100 ₽. Возврат −100 ₽."))).toBe("0 ₽");
  expect(exactSum(read("Масса 500 г, 1 кг и -250 г"))).toBe("1,25 кг");
  expect(read("Стоимость: 125 €")).toHaveLength(1);
});

test("Comparisons without a proven denominator and overflow retain separate cited values",()=>{
  for(const [a,b,role,reason] of [
    ["10 ₽","0 ₽","compare","нулев"],
    ["0 ₽","10 ₽","compare","основан"],
    ["10 ₽","20 €","compare","основан"],
    ["10 ₽","20 ₽","compare","основан"],
    ["90071992547409,91 ₽","0,01 ₽","add","точно"],
  ]){
    const values=new Map([a,b].map((s,i)=>["N"+(i+1)+":0-"+s.length,read(s)[0]] as const));
    const rows=[...values.keys()].map(at=>({at,role,target:null}));
    const output=checkedTotals(rows,values);
    for(const [at,value] of values)expect(output).toContain(value.literal+" [["+at+"]]");
    expect(output).toContain(reason);
    expect(output).not.toMatch(/%|Подытог|NaN|Infinity/);
    if(role==="compare"){
      expect(checkedTotals([{...rows[0],role:"add"},rows[1]],values)).not.toMatch(/%|Подытог/);
      expect(checkedTotals([{...rows[0],role:"uncertain"},rows[1]],values)).not.toMatch(/%|Подытог/);
    }
  }
});
