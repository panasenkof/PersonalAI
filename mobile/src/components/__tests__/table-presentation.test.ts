import {tableLayout} from "../table-layout";
import {tableParts} from "../markdown-parse";

test("table presentation preserves surrounding text, escaped delimiters, links, currencies and order",()=>{
  expect(tableParts("До\n| Вид | Цена |\n| --- | ---: |\n| А\\|Б [[S1:0-2]] | 35 € |\n| В | 41 000 ₽ |\nПосле"))
    .toEqual(["До",[["Вид","Цена"],["А|Б [[S1:0-2]]","35 €"],["В","41 000 ₽"]],"После"]);
  expect(tableParts("А | Б\n---|---\n1|2")).toEqual([[["А","Б"],["1","2"]]]);
});

test("incomplete or malformed data and fenced examples stay selectable as written",()=>{
  for(const text of ["А|Б\n---|---","А|Б\n---|---\n1|2|3","А|Б\n---|---\n1",
    "```\nА|Б\n---|---\n1|2\n```","А|Б\n---|---"+"\n1|2".repeat(200)])
    expect(tableParts(text)).toEqual([]);
});


const rows=[
  ["Услуга","Стоимость","Основание"],
  ["Тренировка в зале","За квартал 5600 рублей при прежней ставке","Прайс от 5 мая"],
  ["Запланированные занятия","Сумма неизвестна","Подтверждения нет"],
];
test.each([320,360,390,430,720])("one set of cell edges fits a %d viewport and scales with text",width=>{
  const fit=tableLayout(rows,width,1);
  expect(fit.total).toBe(width);
  expect(fit.overflow).toBe(false);
  for(const scale of [1,1.3,1.6,2]){
    for(const grid of [rows,rows.map(r=>r.slice(0,2)),rows.map(r=>[...r,...r,...r])]){
      const layout=tableLayout(grid,width,scale);
      expect(layout.widths.reduce((sum,n)=>sum+n,0)).toBe(layout.total);
      expect(layout.widths.every(n=>n>0)).toBe(true);
      expect(layout.overflow).toBe(layout.total>width);
      if(layout.pin)expect(Math.max(...layout.widths.slice(1))+layout.widths[0]).toBeLessThanOrEqual(width);
    }
  }
  // At large sizes every column needs its minimum. On wide screens
  // extra space can redistribute as short columns reach their ideal width.
  expect(tableLayout(rows,width,2).widths.every(value=>value>=175)).toBe(true);
});

test("a narrow column grows only with the visible label, not citation coordinates",()=>{
  const sizes=(value:string)=>tableLayout([["A","B"],[value,"B"]],0,1).widths;
  expect(sizes("[[S1:0-1234567]]")).toEqual(sizes("〔1〕"));
  expect(tableLayout(rows,320,2).pin).toBe(false);
  expect(tableLayout(rows,320,2).overflow).toBe(true);
});
