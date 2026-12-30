import {Platform} from "react-native";
import {ExpoSpeechRecognitionModule as Speech} from "expo-speech-recognition";
import {loadDirectConnections,searchKeyOf,anonymousLocalAllowed,type DirectConnection} from "../direct-agent/settings";
import {termsAccess} from "../direct-agent/enrich-runner";
import {loadModelCallLimit} from "../direct-agent/agent-preferences";
import {getEmbedderStatus} from "../media/embedder";
import {getVectorState} from "../media/vector-runner";
import {getVisionModelStatus} from "../media/vision-model-manager";
import {getVoiceEngine,resolveVoiceEngine,hasOnlineSpeechConsent} from "../media/voice-engine";
import {getTinyASRStatus} from "../media/tinyasr";
import {getRussianOcrStatus} from "../media/russian-ocr";
import {getPhotoIndexState} from "../media/photo-index-runner";
import {loadMediaPreferences} from "../media/preferences";
import {inspectTelegramBot} from "../telegram/bot-settings";
import {inspectDisk} from "../yandex-disk/account";
import {tdlibAvailable,tdlibAccountState} from "../telegram/account";
import {localMemorySessionUnlocked} from "../local-memory/storage";
import {calendarSupported,loadCalendarAccess} from "../calendar/access";
import {calendarPermission} from "../calendar/phone-calendar";
import {featureIds,features,type Feature} from "./features";

type Kind="unknown"|"checking"|"readError"|"unavailable"|"off"|"needsPrerequisite"|"inProgress"|"partial"|"savedUnverified"|"verified"|"failed";
export interface Status {kind:Kind; text:string}
const status=(kind:Kind,text:string):Status=>({kind,text});
const unreadable=status("readError","Не удалось проверить");
const missing=status("needsPrerequisite","Нет подключения");
export const checking=status("checking","Проверяем…");
export const systems={tavily:"Tavily",deepseek:"DeepSeek",yandex:"Яндекс"};
export function configured(c:DirectConnection){
  return !!c.model && !!c.baseUrl && (!!c.apiKey || anonymousLocalAllowed(c));
}
function webState(c:DirectConnection){
  const engine=c.searchProvider||"tavily";
  const name=systems[engine];
  if(!searchKeyOf(c,engine))return status("needsPrerequisite",name+" · Нужен ключ");
  if(engine==="yandex" && !c.searchFolderId)return status("needsPrerequisite","Нужен идентификатор каталога");
  return status("savedUnverified",name+" · Готов к поиску");
}
export async function readMic(){
  if(Platform.OS==="web")return null;
  return await Speech.getPermissionsAsync?.() ?? null;
}
export function localSearch(){
  const m=getEmbedderStatus(),v=getVectorState();
  if(m.state==="unsupported")return status("unavailable","Доступен поиск по словам");
  if(m.state==="downloading")return status("inProgress","Загрузка · "+m.progress+"%");
  if(m.state==="error")return status("failed","Не удалось скачать модель");
  if(m.state!=="ready")return status("needsPrerequisite","Для поиска по смыслу нужна модель");
  if(v.running)return status("inProgress","Поиск готовится");
  if(v.error || v.done<v.total)return status("partial","Подготовлено фрагментов · "+v.done+" из "+v.total);
  return v.total>0?status("verified","Поиск готов"):status("unknown","Модель установлена · Охват неизвестен");
}
function offlineState(){
  const ready=[getRussianOcrStatus().ready,getTinyASRStatus().state==="ready",getEmbedderStatus().state==="ready",!!getVisionModelStatus().activeId]
    .filter(Boolean).length;
  return ready?status(ready===4?"verified":"partial","Скачано "+ready+" из 4"):status("needsPrerequisite","Ничего не скачано");
}
export function photoState(){
  const p=getVisionModelStatus();
  if(!p.loaded)return checking;
  if(p.busy)return status("inProgress","Подготовка модели · "+p.progress+"%");
  if(p.error)return status("failed","Проверьте модель");
  if(!p.activeId)return status("needsPrerequisite","Нужна модель на телефоне");
  const index=getPhotoIndexState();
  return index.running?status("inProgress","Готовлю фото, осталось "+index.left):status("partial","Работает на телефоне");
}

async function calendarState(profile:string){
  if(!calendarSupported())return status("unavailable","Недоступно на этом устройстве");
  if(!(await loadCalendarAccess(profile)).enabled)return status("off","Доступ выключен");
  return await calendarPermission()?status("verified","Помощник читает события"):status("needsPrerequisite","Нужно разрешение Android");
}
async function safe<T>(work:()=>Promise<T>){try{return await work();}catch{return undefined;}}
export async function readSetup(profile:string){
  return resolveSetup(profile);
}
// A chat request uses only its already-authorised connection and non-secret
// local facts. It must not enumerate credentials or inspect bot tokens.
export async function setupReport(profile:string,settings:import("../direct-agent/settings").DirectAgentSettings,feature:import("../direct-agent/tools/setup").SetupDestination){
  if(feature==="history")return [{feature:"Прошлые беседы",state:settings.allowHistory?"unknown":"off"}];
  const facts=await resolveSetup(profile,settings);
  const scope=feature==="overview"?featureIds:[feature];
  return scope.map(id=>({feature:features[id].title,state:facts.states[id].kind}));
}
async function resolveSetup(profile:string,chat?:import("../direct-agent/settings").DirectAgentSettings){
  if(!localMemorySessionUnlocked())throw new Error("locked");
  const [saved,limit,mic,consent,bot,media,calendar,disk]=await Promise.all([
    chat?{activeId:"active",connections:[{...chat,id:"active",name:""}]}:safe(()=>loadDirectConnections(profile)),
    chat?undefined:safe(()=>loadModelCallLimit(profile)),safe(readMic),
    safe(hasOnlineSpeechConsent),chat?undefined:safe(()=>inspectTelegramBot(profile)),safe(()=>loadMediaPreferences(profile)),safe(()=>calendarState(profile)),
    safe(()=>inspectDisk(profile))]);
  const active=saved?.connections.find(c=>c.id===saved.activeId && configured(c));
  const terms=active && !chat?await safe(()=>termsAccess(profile,active)):false;
  const recipients=chat?undefined:saved?.connections.filter(configured).map(c=>({
    label:[c.name,new URL(c.baseUrl).host,c.model].join(" · "),active:c===active,history:!!c.allowHistory,
    web:webState(c).text,local:anonymousLocalAllowed(c),reads:media?.mode==="online" && c.id===(media.connectionId||saved.activeId)
  }));
  const voice=getVoiceEngine(),tinyasr=getTinyASRStatus();
  const system=resolveVoiceEngine(voice.preference,tinyasr.state==="ready")==="system";
  const account=!tdlibAvailable()?"Аккаунт недоступен в этой сборке":
    tdlibAccountState()==="authorizationStateReady"?"Аккаунт подключён":"Вход не подтверждён";
  const channel=bot===undefined?"Бот · Не удалось проверить":bot.paired?"Бот привязан":bot.configured?"Нужна привязка бота":"Бот не подключён";
  const semantic=localSearch();
  const states:Record<Feature,Status>={
    model:!saved?unreadable:!active?missing:status("savedUnverified",active.name+" · Не проверено"),
    web:!saved?unreadable:!active?missing:webState(active),
    voice:!voice.loaded?checking:voice.error || mic===undefined?unreadable:
      !system && tinyasr.state!=="ready"?status(tinyasr.state==="downloading"?"inProgress":tinyasr.state==="unsupported"?"unavailable":"needsPrerequisite",
        tinyasr.state==="downloading"?"Загружаем «Речь, TinyASR»":tinyasr.state==="unsupported"?"Недоступно на телефоне":"Скачайте «Речь»"):
      mic && !mic.granted?status("needsPrerequisite","Нужен доступ к микрофону"):
      system && !consent?status("needsPrerequisite","Системный ввод · Нужно согласие"):
      status("savedUnverified",(system?"Системный ввод":"TinyASR на телефоне")+" · Проверьте микрофон"),
    photos:photoState(),
    memory:!saved?unreadable:status(semantic.kind,[active?.allowHistory?"Беседы разрешены":"Беседы выключены",semantic.text,
      terms?"Подбор слов включён":terms===undefined?"Проверьте подбор слов":""].filter(Boolean).join(" · ")),
    files:!media?unreadable:status("partial",media.mode==="online"?
      recipients && !recipients.some(c=>c.reads)?"Через ИИ · Нужно подключение":"Через ИИ в интернете":"На телефоне, офлайн"),
    offline:offlineState(),
    telegram:status(bot?.paired?"partial":tdlibAvailable()?"unknown":"unavailable",account+" · "+channel),
    disk:!disk?unreadable:disk.connected?status("savedUnverified","Подключён"):
      status("needsPrerequisite",disk.signInAgain?"Войдите снова":"Не подключён"),
    calendar:calendar??unreadable,
    backup:status("unknown","Сохранение не подтверждено")
  };
  if(!localMemorySessionUnlocked())throw new Error("locked");
  return {states,limit,recipients,terms,system,account,channel,mic:mic?.granted};
}
export type SetupFacts=Awaited<ReturnType<typeof readSetup>>;
