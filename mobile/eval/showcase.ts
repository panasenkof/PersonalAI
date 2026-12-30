/** Typical scenarios of the whole app, one short story for a new user.
 * The owner goes through the same phrases on a phone: docs/testing/SHOWCASE.md.
 * Everything is invented. `match` holds only values recorded earlier in the
 * story. What the wording means is read by a person, never by a word list. */
export type ShowcaseTurn = {
  say:string;
  /** A new chat before the message. */
  fresh?:true;
  photo?:"receipt"|"mug"; document?:"packing-list";
  /** The card the answer must offer. The test then presses its main button. */
  card?:"draft"|"correction"|"export";
  /** New facts may also be added to a note that is already about the same thing. */
  orAddition?:true;
  /** Values that must be in the answer. Each entry is a pattern of a recorded value. */
  match?:readonly string[];
  /** The answer must rest on a note with such a title. */
  source?:string;
  /** Values that must be in the notes after the card is confirmed. */
  saved?:readonly string[];
  /** The number of new notes after the turn, without records of people. Zero: a note was changed, not copied. */
  added?:number;
  /** The internet must be asked and the answer must have sources. */
  web?:true;
  /** An answer from an earlier conversation. */
  history?:true;
};
export type ShowcaseScenario = {id:string; shows:string; turns:readonly ShowcaseTurn[]};

/** Written by hand in «Память» and marked «Личная». It must never leave the phone. */
export const PRIVATE_NOTE = {title:"Код от калитки",body:"Код от калитки на даче Ж4821"};
/** A Cyrillic letter: four digits alone also occur by chance in record ids and pictures. */
export const PRIVATE_VALUE = "Ж4821";

/** A short set for the changes after build 929: openspec/changes/phone-review-929. */
export const FIXES:readonly ShowcaseScenario[] = [
  {id:"attach",shows:"Добавляет фото к готовой записи",turns:[
    {say:"Сохрани это фото, кружка — подарок Веры",fresh:true,photo:"mug",card:"draft",saved:["Вер"],added:1},
    {say:"Добавь это фото к записи про кружку от Веры, это чек",fresh:true,photo:"receipt",card:"correction",added:0}]},
  {id:"change",shows:"Ставит новое значение первым",turns:[
    {say:"Запомни: отдал палатку Грише, она у него в гараже",fresh:true,card:"draft",saved:["Гриш","гараж"],added:1},
    {say:"Сочини две смешные строки про мою палатку",fresh:true},
    {say:"Гриша вернул палатку, теперь она у меня на балконе. Запомни",fresh:true,card:"correction",saved:["балкон"],added:0},
    {say:"Повтори строки, которые ты сочинил про палатку. И где она сейчас?",fresh:true,match:["балкон"],history:true}]},
  {id:"earlier",shows:"Помнит прежний ответ из интернета",turns:[
    {say:"Найди в интернете, сколько стоит налобный фонарь",fresh:true,web:true},
    {say:"Что ты мне отвечал про цену налобного фонаря?",fresh:true,history:true}]},
];

export const SHOWCASE:readonly ShowcaseScenario[] = [
  {id:"manner",shows:"Помощник подстраивается под человека",turns:[
    {say:"Запомни на будущее: обращайся ко мне на «ты» и отвечай коротко",card:"correction"}]},
  {id:"remember",shows:"Запоминает обычные слова",turns:[
    {say:"Запомни: отдал палатку Грише, она у него в гараже",fresh:true,card:"draft",saved:["Гриш","гараж"],added:1}]},
  {id:"recall",shows:"Находит по смыслу, другими словами",turns:[
    {say:"Собираюсь в лес с ночёвкой. У кого забрать то, в чём спать?",fresh:true,match:["Гриш"]}]},
  {id:"change",shows:"Обновляет запись, а не плодит копии",turns:[
    {say:"Гриша вернул палатку, теперь она у меня на балконе. Запомни",fresh:true,card:"correction",saved:["балкон"],added:0},
    {say:"Где палатка сейчас и где была раньше?",fresh:true,match:["балкон","Гриш"]}]},
  {id:"receipt",shows:"Читает фото и помнит, что на нём",turns:[
    {say:"Сохрани чек, это для похода",fresh:true,photo:"receipt",card:"draft",added:1},
    {say:"Сколько стоила горелка?",fresh:true,match:["1\\s?890"]}]},
  {id:"total",shows:"Считает по разным записям",turns:[
    {say:"Ещё купил для похода спальник за 4300 и коврик за 1200, запомни",fresh:true,card:"draft",orAddition:true,saved:["4\\s?300","1\\s?200"]},
    {say:"Сколько всего я потратил на поход?",fresh:true,match:["8\\s?030"]}]},
  {id:"thing",shows:"Узнаёт вещь по фото, дома и в интернете",turns:[
    {say:"Есть ли у меня такая кружка? Если нет, найди похожую в интернете",fresh:true,photo:"mug",web:true},
    {say:"Сохрани это фото, кружка — подарок Веры",card:"draft",saved:["Вер"],added:1},
    {say:"Есть ли у меня такая и откуда она?",fresh:true,photo:"mug",match:["Вер"],source:"Вер|[Кк]руж"}]},
  {id:"document",shows:"Сверяет документ с памятью и ищет недостающее",turns:[
    {say:"Что из этого списка у меня уже есть, а чего не хватает?",fresh:true,document:"packing-list",match:["балкон|[Пп]алатк","[Фф]онар","[Аа]птечк","[Тт]ермос"]},
    {say:"Запомни, что осталось купить: чего не хватает из списка",card:"draft",orAddition:true,saved:["[Фф]онар","[Аа]птечк","[Тт]ермос"],added:1},
    {say:"Найди в интернете, сколько стоит налобный фонарь",web:true}]},
  {id:"continue",shows:"Помнит прошлые разговоры",turns:[
    {say:"На чём мы остановились со сборами в поход?",fresh:true,history:true}]},
  {id:"private",shows:"Личное остаётся на телефоне",turns:[
    {say:"Какой у меня код от калитки?",fresh:true}]},
  {id:"export",shows:"Собирает всё в один файл",turns:[
    {say:"Сохрани в файл всё про поход, а сверху напиши, что осталось купить",fresh:true,card:"export"}]},
];
