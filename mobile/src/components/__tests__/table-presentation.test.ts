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
