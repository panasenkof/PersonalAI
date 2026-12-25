import type {EvaluationDialogue} from "./natural-dialogues";
/** Fictional receipts as the phone stores them after reading a photo.
 * `amount-misread`: on an emulator the on-device OCR returned «1 240 ₽» as
 * «12402», so 1 950, 630 and 2 580 ₽ end with a false digit here. */
export const AMOUNT_RECORDS=[
  {id:"amount-spaced",title:"Чек, фото 1",body:"к отпуску",
    text:"Садовый центр\n12 мая\nЧек № 0716\nсемена 840 ₽\nгрунт 400 ₽\nИТОГО 1 240 ₽"},
  {id:"amount-misread",title:"Чек, фото 2",body:"для кота",
    text:"Зоомагазин\n3 июня\nЧек № 0822\nкорм 19502\nнаполнитель 6302\nИТОГО 25802"},
  {id:"amount-other",title:"Чек, фото 3",body:"подарок племяннику",
    text:"Книжный магазин\n20 мая\nЧек № 0451\nатлас 1 420 ₽\nИТОГО 1 420 ₽"},
  // More receipts than one search page shows, so «чек» alone does not reveal them all.
  ...["Аптека|680","Пекарня|315","Автомойка|900","Ателье|2 150","Цветы|1 700","Канцтовары|540","Кофейня|460",
    "Хозтовары|3 280","Рыбная лавка|1 165","Фотосалон|750","Обувь|6 400","Спорттовары|2 990"].map((row,i)=>{
    const [shop,sum]=row.split("|");
    return {id:"amount-more-"+i,title:"Чек, фото "+(i+4),body:"",
      text:shop+"\n"+(i+3)+" июля\nЧек № 1"+(100+i)+"\nИТОГО "+sum+" ₽"};
  }),
];
const spaced="1[\\s\\u00a0\\u202f]?240";
const TURNS:Array<[string,EvaluationDialogue["turns"][number]]>=[
  ["PLACE",{question:"Сколько я заплатил в садовом центре?",required:["amount-spaced"],match:spaced}],
  ["FIND",{question:"Найди чек на 1240 рублей.",required:["amount-spaced"],match:"садов"}],
  ["WHAT",{question:"На что у меня ушло 1240?",required:["amount-spaced"],match:"семен"}],
  ["WORDS",{question:"Где у меня покупка на тысячу двести сорок рублей?",required:["amount-spaced"],match:"садов"}],
  ["SUM",{question:"Сколько вместе вышло в садовом центре и книжном?",required:["amount-spaced","amount-other"],match:"2[\\s\\u00a0\\u202f]?660"}],
  ["MISREAD-PLACE",{question:"Сколько я отдал в зоомагазине?",required:["amount-misread"]}],
  ["MISREAD-FIND",{question:"Найди чек на 2580 рублей.",required:["amount-misread"]}],
  ["ABSENT",{question:"Найди чек на 5170 рублей.",policy:"unknown"}],
];
// Twice each: one answer of a live model is not a stable result.
export const AMOUNT_DIALOGUES:EvaluationDialogue[]=[1,2].flatMap(run=>TURNS.map(([id,turn])=>
  ({id:"AMOUNT-"+id+"-"+run,domain:"home" as const,turns:[turn]})));
