import type {NativeStackNavigationProp} from "@react-navigation/native-stack";
import type {RootStackParams} from "../navigation";
import type {Icon} from "./Surface";
import {calendarSupported} from "../calendar/access";

export type SetupNav=NativeStackNavigationProp<RootStackParams>;
/** Only these destinations can be requested by chat. Route arguments are
 * constructed locally. The real parent (and its draft) stays on the stack. */
function feature(title:string,goal:string,icon:Icon,open:(n:SetupNav)=>void) {
  return {title,goal,icon,open};
}
export const features={
  model:feature("Модели и подключения","Подключить помощника","cpu",n=>n.push("ModelConnections")),
  web:feature("Интернет-поиск","Искать в интернете","globe",n=>n.push("ModelConnections",{web:true})),
  memory:feature("Настройки работы с памятью","Находить записи","layers",n=>n.push("SettingsDetail",{topic:"smart-search"})),
  backup:feature("Резервное копирование и восстановление","Перенести данные","archive",n=>n.push("MemoryBackup")),
  voice:feature("Голосовой ввод","Общаться голосом","mic",n=>n.push("SettingsDetail",{topic:"voice"})),
  photos:feature("Фотографии и поиск","Искать фотографии","image",n=>n.push("SettingsDetail",{topic:"photos"})),
  files:feature("Чтение фото, аудио и сканов","Читать фото, аудио и сканы","file-text",n=>n.push("SettingsDetail",{topic:"media"})),
  offline:feature("Для работы офлайн","Работать без интернета","download",n=>n.push("SettingsDetail",{topic:"offline"})),
  telegram:feature("Telegram","Работать с Telegram","send",n=>n.push("TelegramSettings")),
  disk:feature("Яндекс Диск","Работать с файлами на Диске","hard-drive",n=>n.push("SettingsDetail",{topic:"disk"})),
  calendar:feature("Календарь телефона","Работать с календарём","calendar",n=>n.push("SettingsDetail",{topic:"calendar"})),
};
export type Feature=keyof typeof features;
export const featureIds=(Object.keys(features) as Feature[]).filter(id=>id!=="calendar" || calendarSupported());
export const options:Feature[]=["voice","photos","files","web","telegram","disk"];
export type SetupPage="welcome"|"overview"|"connect"|"services"|"memory"|"options"|"examples"|"help"|"privacy"|"about"|"local";
export const pageTitles:Record<SetupPage,string>={
  welcome:"",overview:"Начальная настройка",connect:"Помощник",services:"Выберите сервис",
  memory:"Для работы офлайн",options:"Возможности",examples:"Примеры",help:"Помощь и примеры",
  privacy:"Конфиденциальность и безопасность",about:"О приложении",local:"На телефоне"
};
export function openSetup(n:SetupNav,page:SetupPage,help=false){
  const routes=n.getState().routes;
  const existing=routes.findIndex(r=>r.name==="Setup" && (r.params as {page?:string})?.page===page);
  if(existing>=0){
    const steps=routes.length-1-existing;
    if(steps>0)n.pop(steps);
    return;
  }
  n.push("Setup",{page,help});
}
