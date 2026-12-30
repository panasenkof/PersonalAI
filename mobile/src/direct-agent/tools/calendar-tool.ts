import { eventTimes, wallTime, type CalendarPeriod, type CalendarRejection, type PhoneCalendar, type PhoneEvent } from "../../calendar/phone-calendar";
import type { DirectAgentOptions } from "../engine";
import type { ToolSpec } from "./types";

export const LIST_EVENTS="list_calendar_events";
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
  }] : [];
  return {specs};
}
