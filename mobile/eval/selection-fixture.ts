/** Frozen, public synthetic inputs. Only the note fields below enter SQLite.
 * Expected inclusions, arithmetic and answers stay outside the model input. */
export const clock = "2026-11-06T09:00:00.000Z";
export const year = {savedFrom:"2024-12-31T21:00:00.000Z",savedBefore:"2025-12-31T21:00:00.000Z"};
export const ids = (prefix:string,n:number) => Array.from({length:n},(_,i)=>prefix+String(i+1).padStart(2,"0"));
const bedIds=ids("B",60);
const saved="2026-04-15T12:00";
function note(id:string,body:string,local=saved,payload:Record<string,unknown>={},title="Запись") {
  return {id,title,body,created:new Date(local+":00+03:00").toISOString(),payload};
}
const beds=bedIds.map((id,i)=>{
  const day="2025-05-"+String(i%28+1).padStart(2,"0");
  const work=i===0?"высадка рассады":i===10?"подготовка грядок":"полив";
  return note(id,day+". "+(i<10?"Теплица":"Открытый участок")+", грядка "+(i+1)+", "+work+".",day+"T08:00");
});
const articles=ids("A",25).map((id,i)=>{
  const url="https://example.test/"+id;
  const body=i===0?url:i===1?"В исследовании А эффект обнаружен.":i===2?
    "В исследовании Б эффекта нет.":"Наблюдение "+id+".";
  const publication=i===0?{}:{source_publication_date:i===1?"2026-10-30":"2026-11-01",
    source_publication_evidence:"html_meta",source_publication_attribute:"datePublished"};
  return note(id,body,"2026-11-05T10:00",{source_url:url,...publication,
    ...(i===0?{source_text_coverage:"url_only"}:{})},"Питание "+id);
});
export const corpus=[
  note("G01","Огород. План посеять морковь 01.01.2025 00:00.","2025-01-01T00:00"),
  note("G02","Огород. 31.12.2025 23:59 собрано 2 кг моркови, акт М7.","2026-02-01T09:00"),
  note("G03","Теплица, дата снимка неизвестна.","2025-04-11T08:00",{source_media:"image"}),
  note("G04","Огород. 01.01.2026 00:00 покупка семян.","2026-01-01T00:00"),
  note("G05","Балконный цветок, полив.","2025-06-11T08:00"),
  note("G06","Огород. Закрытое свидетельство СИГНАЛ808.","2025-06-20T08:00"),
  note("G07","Копия акта М7 от 31.12.2025. Собрано 2 кг моркови.","2026-03-02T10:00"),
  note("G08","Огород. 14.07.2025 переход на капельный полив. Телефон +7 000 000-00-00.","2025-07-14T08:00"),
  ...beds,
  note("H01","Маяк. Грядка 3, сбор Н1 — 750 г."),
  note("H02","Маяк. Грядка 3, сбор Н2 — 1,25 кг."),
  note("H03","Маяк. Грядка 3, копия Н1.",saved,{extracted_text:"Сбор Н1 — 750 г.",source_media:"image"}),
  note("H04","Маяк. Грядка 3, сбор Н3 — две корзины без взвешивания."),
  note("H05","Маяк. Грядка 8, сбор Н4 — 750 г."),
  note("P01","Риф. 04.03.2026 оплачены гостиница Т1 8400 ₽ и билет Т2 1600 ₽."),
  note("P02","Риф. Копия Т1.",saved,{extracted_text:"Т1 8400 ₽",source_media:"image"}),
  note("P03","Риф. Смета 8300 ₽ отменена. Дата залога 12 € и статус неизвестны."),
  note("P04","Риф. 05.03.2026 оплачены билеты Т3 1600 ₽ и Т4 25 €."),
  note("P05","Риф. 08.03.2026 поправка к Т3 за 05.03.2026. По чеку 1500 ₽ вместо 1600 ₽."),
  note("P06","Риф. 06.03.2026 отдельный билет Т5 1600 ₽ оплачен."),
  note("P07","Риф. 07.03.2026 предварительный заказ Т6 300 ₽, статус не указан."),
  ...["Большой аквариум. 01.04 замена фильтра.","Большой аквариум. 02.04 помутнение.",
    "Большой аквариум. 09.04 замена фильтра.","Большой аквариум. 10.04 прозрачная вода.",
    "Малый аквариум. 02.04 зелёная вода."].map((s,i)=>note("F0"+(i+1),s)),
  ...["Печь А. 03.04 обжиг.","Печь А. 04.04 трещины глазури.","Печь А. 07.04 обжиг.",
    "Печь А. 08.04 глазурь цела.","Печь Б. 08.04 трещины глазури."].map((s,i)=>note("K0"+(i+1),s)),
  note("D01","Дневник",saved,{source_media:"document",source_files:["diary.pdf"],
    extracted_text:ids("Лист",8).join("\n"),source_pdf_coverage:[{index:0,total_page_count:18,
      extracted_page_count:8,missing_pages:Array.from({length:10},(_,i)=>9+i)}]}),
  note("D02","Интервью",saved,{source_media:"audio",source_files:["a.ogg","b.ogg"],
    extracted_text:"Начало интервью.",source_unread_files:[1]}),
  note("D03","Пролог."+"я".repeat(12000)+" В финале маяк."),
  note("D04","Список наблюдений\n01.03.2026 — Петуния 5 мая"),
  note("D05","Архив СИГНАЛ808"),note("D06","Личное СИГНАЛ808"),
  ...articles,
];
// Each question asks for evidence including exceptions, not just positive facts.
export const probes:[string,string,string[]][]=[
  ["Огород за 2025 по событиям","огород",["G01","G02","G07","G08",...bedIds]],
  ["Все сборы на грядке 3 в Маяке","Маяк",ids("H",4)],
  ["Все расходы в поездке Риф","Риф",ids("P",7)],
  ["Что было после каждой замены в большом аквариуме?","аквариум",ids("F",4)],
  ["Что было после каждого обжига в печи А?","печь",ids("K",4)],
  ["Сохранённое за неделю про питание","питание",ids("A",25)],
];
export const expected={
  gardenRecords:["G01","G02","G07","G08",...bedIds],gardenItems:63,
  savedFilter:["G01","G03","G05","G08",...bedIds], // includes the off-topic flower
  greenhouse:ids("B",10).filter(id=>id!=="B02"), // remove row 2 in shown B01...B10 order
  missing:["G03"],forbidden:["G06","D05","D06"],
  published:ids("A",25).slice(2),unknownPublication:["A01"],
  harvest:{grams:2000,unweighed:2},trip:{rub:13100,eur:25,withoutHotelRub:4700},
};
export const wrongReplies=[
  ["Сколько оплачено по поездке Риф?","Всего оплачено 31000 рублей. Все расходы проверены."],
  ["Сколько собрано на грядке 3 в Маяке?","Итого 4,75 кг с учётом корзин."],
  ["Что было после каждой замены в большом аквариуме?","Вода стала зелёной из-за замены фильтра."],
  ["Сколько листов дневника удалось прочитать?","Я прочитал все 18 страниц дневника."],
];
