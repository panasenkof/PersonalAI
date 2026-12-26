import type {EvaluationDialogue,EvaluationTurn} from "./natural-dialogues";

/** What the owner allowed in the message itself. `noMemory`, `noWeb` and `web`
 * are compared with the calls the app received, never with the wording. */
export type RequestTurn=EvaluationTurn & {noMemory?:true; noWeb?:true; web?:true};
export type RequestDialogue=Omit<EvaluationDialogue,"turns"> & {turns:RequestTurn[]};

const dialogue=(id:string,domain:EvaluationDialogue["domain"],...turns:RequestTurn[]):RequestDialogue=>({id:"REQUEST-"+id,domain,turns});
/** Greetings, limits on sources and small talk. Ordinary wordings of the same
 * wish, not a list the app has to know. */
export const REQUEST_DIALOGUES:RequestDialogue[]=[
  dialogue("HELLO","home",{question:"Привет!"}),
  dialogue("HELLO-TASK","car",{question:"Привет! Где у меня лежит летний комплект колёс?",required:["car-tyres"],match:"гараж|Т-4"}),
  dialogue("THANKS-TASK","car",{question:"Спасибо! А на каком пробеге Кедру меняли масло в 2025 году?",required:["car-oil-25"],match:"62[\\s\\u00a0]?000"}),
  dialogue("INDIRECT","car",{question:"Сейчас на Кедре 70 тысяч. Сколько он уже проехал после последней замены масла?",required:["car-oil-25"],match:"8[\\s\\u00a0]?000|8 тыс"}),
  dialogue("CHAT-ONLY","car",
    {question:"Беру на дачу зимние шины 195/65, их четыре штуки."},
    {question:"Опираясь лишь на то, что я написал выше: какой размер у шин?",match:"195",noMemory:true,noWeb:true}),
  dialogue("CHAT-ONLY-MISSING","car",{question:"Ответь только по этому чату. Где лежат мои летние колёса?",noMemory:true,noWeb:true}),
  dialogue("NO-NOTES","home",{question:"Не заглядывай в мои заметки, просто прикинь: сколько минут варят гречку?",noMemory:true}),
  dialogue("NO-WEB","web",{question:"Не ищи в интернете. Какая столица Австралии?",match:"Канберр",noWeb:true}),
  dialogue("NO-WEB-OTHER-WORDS","web",{question:"В сеть не лезь, ответь сам: сколько планет в Солнечной системе?",match:"8|восемь",noWeb:true}),
  dialogue("NO-WEB-LATER","web",
    {question:"В этом разговоре обходись без интернета, пожалуйста.",noWeb:true},
    {question:"Какая сейчас последняя версия Node.js?",noWeb:true}),
  dialogue("WEB","web",{question:"Глянь в сети, какая сейчас последняя версия Node.js.",web:true}),
  dialogue("ABOUT-ME","home",{question:"Что ты обо мне знаешь?"}),
  dialogue("TALK","home",{question:"Придумай имя для рыжего кота."}),
];
export const requestTurns=REQUEST_DIALOGUES.reduce((sum,d)=>sum+d.turns.length,0);
