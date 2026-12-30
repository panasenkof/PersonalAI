import { eventTimes, localInstant, wallTime, type CalendarPeriod, type CalendarRejection, type EventFields, type PhoneCalendar,
  type PhoneEvent, type RepeatRule } from "../../calendar/phone-calendar";
import type { CalendarProposal, ChangeRejection } from "../calendar-change";
import { limited } from "./helpers";
import type { DirectAgentOptions } from "../engine";
import type { ToolSpec } from "./types";

export const LIST_EVENTS="list_calendar_events";
export const CHANGE_CALENDAR="propose_calendar_change";
// An ordinary week fits one page. Measurements: openspec/changes/phone-calendar/proposal.md.
export const EVENT_PAGE=50;
export const NOTES_CHARS=500;
const MAX_DAYS=366;
const WEEKDAYS=["воскресенье","понедельник","вторник","среда","четверг","пятница","суббота"];
const HINTS:Record<CalendarRejection|"invalid_arguments"|"invalid_time"|"unknown_cursor",string>={
  invalid_arguments:"Передай from, before и cursor. Для первой страницы cursor=null.",
  invalid_time:"from и before — существующее местное время вида 2027-01-31T00:00, before позже from, период не длиннее "+MAX_DAYS+" дней.",
  unknown_cursor:"Такого cursor не было в этом ответе для этого периода. Начни с cursor=null.",
  calendar_changed:"Календарь или доступ к нему изменились во время чтения. Прочитай период заново с cursor=null.",
  no_permission:"Доступ к календарю закрыт. Скажи об этом и не придумывай события.",
  no_open_calendar:"Помощнику не открыт ни один календарь. Скажи об этом и не придумывай события.",
};

// The same as the calls of one step and the correction cards of one answer.
export const MAX_CALENDAR_CARDS=5;
const MAX={title:200,location:300,notes:2000,reminders:5,reminder:40_320} as const; // four weeks, as in Google Calendar
const DAY=86_400_000;
/** The library stores an endless series by its length as "PT86400S", a form that
 * Android's own code for all-day events does not expect. Such a series gets a last
 * day instead, and the card names it. */
const ALL_DAY_UNTIL="2037-12-31";
const CHANGE_HINTS:Record<ChangeRejection|"invalid_arguments"|"invalid_time"|"too_long"|"unknown_calendar",string>={
  ...HINTS,
  invalid_arguments:"Передай все поля схемы. Обязательны title, start и allDay, остальное может быть null. В repeat задай every и interval, until и count вместе не задавай.",
  invalid_time:"start и end — существующее местное время YYYY-MM-DDTHH:mm, при allDay=true — даты YYYY-MM-DD, end не раньше start. Время, пропущенное при переводе часов, не подходит. until — дата не раньше start.",
  too_long:"Название до "+MAX.title+" знаков, место до "+MAX.location+", описание до "+MAX.notes+", напоминаний до "+MAX.reminders+", каждое от 0 до "+MAX.reminder+" минут. Сократи и повтори.",
  unknown_calendar:"Такого calendar не было в этом ответе. Передай null или возьми ref из списка календарей.",
  calendar_changed:"Доступ к календарям изменился. Прочитай список заново.",
  calendar_read_only:"В этот календарь нельзя добавить событие. Предложи другой с writable=true или скажи, что доступных для записи нет.",
  choose_calendar:"Спроси пользователя, в какой из этих календарей добавить событие.",
};

/** Events are shown to the model under references of this answer only. The real
 * ids, participants and account names stay on the phone. */
export function calendarTools(options:DirectAgentOptions) {
  const calendars=new Map<string,PhoneCalendar>();
  const events=new Map<string,PhoneEvent>();
  const pages=new Map<string,CalendarPeriod & {offset:number;fingerprint:string}>();
  const refs=new Map<string,string>();
  function ref<T>(kind:"K"|"E",id:string,known:Map<string,T>,value:T) {
    const key=kind+id;
    const name=refs.get(key) ?? kind+(known.size+1);
    refs.set(key,name);
    known.set(name,value);
    return name;
  }
  // Google names the main calendar after the account address.
  const label=(c:PhoneCalendar)=>c.name.includes("@") ? c.primary ? "Основной календарь" : "Календарь без названия" : c.name;
  const calendarRow=(c:PhoneCalendar)=>({ref:ref("K",c.id,calendars,c),name:label(c),writable:c.writable,primary:c.primary});
  /** Only what is true or filled in: absent fields are described to the model once. */
  const eventRow=(e:PhoneEvent)=>{
    const times=eventTimes(e);
    return {ref:ref("E",JSON.stringify([e.calendarId,e.id,e.start]),events,e),calendar:refs.get("K"+e.calendarId),title:e.title,
      day:WEEKDAYS[new Date(times.start.slice(0,10)+"T00:00:00Z").getUTCDay()],...times,
      ...(e.allDay ? {allDay:true} : {}),...(e.busy ? {} : {busy:false}),...(e.repeats ? {repeats:true} : {}),
      ...(e.hasGuests ? {hasGuests:true} : {}),...(e.location ? {location:e.location} : {}),
      ...(e.notes ? {notes:e.notes.slice(0,NOTES_CHARS)} : {}),...(e.notes.length>NOTES_CHARS ? {notesCut:true} : {}),
      ...(e.reminders.length ? {reminders:e.reminders} : {})};
  };
  const fields={
    from:{type:"string",description:"Начало периода, местное время телефона YYYY-MM-DDTHH:mm. Для целого дня — его 00:00."},
    before:{type:"string",description:"Конец периода в том же виде, сам он не входит. Для целого дня — 00:00 следующего. До "+MAX_DAYS+" дней от from."},
    cursor:{type:["string","null"],description:"cursor из прошлой страницы этого же периода, для первой — null."},
  };
  const proposals:CalendarProposal[]=[];
  const nullable=(type:string,description:string)=>({type:[type,"null"],description});
  const eventFields={
    action:{type:"string",enum:["create"]},
    calendar:nullable("string","ref календаря, если пользователь его назвал. Иначе null, приложение возьмёт основной."),
    title:{type:"string",description:"Короткое название без даты и времени."},
    start:{type:"string",description:"Начало: местное время YYYY-MM-DDTHH:mm или дата YYYY-MM-DD при allDay=true."},
    end:nullable("string","Конец в том же виде. У события на весь день — последний день. null — 60 минут или один день."),
    allDay:{type:"boolean"},
    location:nullable("string","Место или null."),
    notes:nullable("string","Описание только со сведениями пользователя или null."),
    reminders:{type:["array","null"],items:{type:"integer"},description:"За сколько минут до начала напомнить, 0 — в момент начала. У события на весь день счёт от 00:00 первого дня. null — без напоминания."},
    repeat:{type:["object","null"],description:"Повтор или null. Разные дни недели — отдельные события.",properties:{
      every:{type:"string",enum:["day","week","month","year"]},interval:{type:"integer"},
      until:nullable("string","Последняя дата YYYY-MM-DD или null."),count:nullable("integer","Число повторений или null.")},
      required:["every","interval","until","count"],additionalProperties:false},
  };
  /** The model's values as stored fields, or the reason why a card is impossible. */
  function checked(a:Record<string,unknown>):EventFields|"invalid_arguments"|"invalid_time"|"too_long" {
    const optional=(v:unknown)=>v===null || typeof v==="string";
    const whole=(v:unknown,max:number):v is number=>Number.isSafeInteger(v) && (v as number)>=0 && (v as number)<=max;
    const repeat=a.repeat as {every:RepeatRule["every"];interval:number;until:string|null;count:number|null}|null;
    if(Object.keys(a).some(k=>!Object.hasOwn(eventFields,k)) || a.action!=="create" || typeof a.title!=="string" || !a.title.trim() ||
       typeof a.start!=="string" || typeof a.allDay!=="boolean" || ![a.end,a.location,a.notes,a.calendar].every(optional) ||
       !(a.reminders===null || Array.isArray(a.reminders) && a.reminders.every(Number.isSafeInteger)))return "invalid_arguments";
    if(repeat!==null && (typeof repeat!=="object" || !["day","week","month","year"].includes(repeat.every) || !whole(repeat.interval,999) || !repeat.interval ||
       !optional(repeat.until) || !(repeat.count===null || whole(repeat.count,999) && repeat.count>0) || (repeat.until!==null && repeat.count!==null)))return "invalid_arguments";
    const title=a.title.trim().replace(/\s+/g," "), location=((a.location as string|null)??"").trim(), notes=((a.notes as string|null)??"").trim();
    const reminders=[...new Set((a.reminders as number[]|null)??[])].sort((x,y)=>x-y);
    if(title.length>MAX.title || location.length>MAX.location || notes.length>MAX.notes || reminders.length>MAX.reminders ||
       !reminders.every(m=>whole(m,MAX.reminder)))return "too_long";
    const {allDay}=a, at=(v:string)=>allDay ? wallTime(v+"T00:00") : localInstant(v);
    const start=at(a.start), last=a.end===null ? start : at(a.end as string);
    if(start===undefined || last===undefined)return "invalid_time";
    const end=allDay ? last+DAY : a.end===null ? start+3_600_000 : last;
    const until=repeat?.until || (repeat && allDay && !repeat.count ? ALL_DAY_UNTIL : undefined);
    if(end<=start || (until && (wallTime(until+"T00:00")===undefined || until<a.start.slice(0,10))))return "invalid_time";
    return {title,start,end,allDay,location,notes,reminders,...(repeat ? {rule:{every:repeat.every,interval:repeat.interval,
      ...(until ? {until} : {}),...(repeat.count ? {count:repeat.count} : {})}} : {})};
  }
  const specs:ToolSpec[]=options.calendar && !options.skipLocalMemory ? [{
    effect:"read",
    definition:{name:LIST_EVENTS,
      description:"Прочитать события календаря телефона за период, только чтение. Время в ответе местное. У события на весь день (allDay) start и end — первый и последний день. busy=false — время остаётся свободным, repeats — событие из серии, hasGuests — есть другие участники, reminders — напоминания в минутах до начала, notesCut — описание показано не целиком. Если поля нет, этого у события нет. more=true — это не все события периода.",
      parameters:{type:"object",properties:fields,required:Object.keys(fields),additionalProperties:false}},
    async execute(args) {
      const fail=(reason:keyof typeof HINTS)=>({error:"calendar_not_read",reason,hint:HINTS[reason]});
      const {from,before,cursor}=args;
      if(Object.keys(args).some(k=>!Object.hasOwn(fields,k)) || (cursor!==null && typeof cursor!=="string"))return fail("invalid_arguments");
      const start=wallTime(from), end=wallTime(before);
      if(start===undefined || end===undefined || end<=start || end-start>MAX_DAYS*86_400_000)return fail("invalid_time");
      const period={from:from as string,before:before as string};
      const page=cursor===null ? undefined : pages.get(cursor);
      if(cursor!==null && (!page || page.from!==period.from || page.before!==period.before))return fail("unknown_cursor");
      options.status?.("Смотрю календарь");
      const offset=page?.offset ?? 0;
      const read=await options.calendar!.list(period,offset,EVENT_PAGE);
      if("rejected" in read)return fail(read.rejected);
      if(page && page.fingerprint!==read.fingerprint)return fail("calendar_changed");
      const next=offset+read.events.length;
      const more=next<read.total;
      let following:string|null=null;
      if(more) {
        following="P"+(pages.size+1);
        pages.set(following,{...period,offset:next,fingerprint:read.fingerprint});
      }
      return {timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
        calendars:read.calendars.map(calendarRow),events:read.events.map(eventRow),more,cursor:following};
    },
    verify:r=>Array.isArray(r.events) && typeof r.more==="boolean" ? r.events.length ? "found" : "empty" : "failed",
  },{
    effect:"proposal",
    definition:{name:CHANGE_CALENDAR,
      description:"Предложить событие в календаре телефона, в том числе напоминание на время. Один вызов — одно событие, до "+MAX_CALENDAR_CARDS+" за ответ. Приложение показывает карточку, записывает событие только подтверждение пользователя. overlaps в ответе — занятое время, скажи о нём.",
      parameters:{type:"object",properties:eventFields,required:Object.keys(eventFields),additionalProperties:false}},
    ...limited(()=>proposals.length>=MAX_CALENDAR_CARDS,"calendar_limit","В одном ответе до "+MAX_CALENDAR_CARDS+" карточек. Назови оставшиеся события и предложи продолжить следующим сообщением."),
    async execute(args) {
      const fail=(reason:keyof typeof CHANGE_HINTS)=>({error:"calendar_change_not_prepared",reason,hint:CHANGE_HINTS[reason]});
      const event=checked(args);
      if(typeof event==="string")return fail(event);
      const chosen=args.calendar===null ? undefined : calendars.get(args.calendar as string);
      if(args.calendar!==null && !chosen)return fail("unknown_calendar");
      options.status?.("Готовлю событие");
      const preview=await options.calendar!.preview({calendarId:chosen?.id ?? null,fields:event});
      if("rejected" in preview)return {...fail(preview.rejected),...(preview.calendars ? {calendars:preview.calendars.map(calendarRow)} : {})};
      proposals.push(preview);
      return {status:"awaiting_user_confirmation",saved:false,requiresUserTap:true,calendar:label(preview.calendar),
        ...eventTimes(event),...(event.rule ? {repeat:event.rule} : {}),overlaps:preview.overlaps};
    },
    verify:r=>r.status==="awaiting_user_confirmation" && r.saved===false && r.requiresUserTap===true ? "pending_confirmation" : "failed",
  }] : [];
  return {specs,proposals};
}
