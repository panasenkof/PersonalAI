import {requestModel} from "./request";
import {anonymousLocalAllowed,validateBaseUrl,validateModel,yandexFolder} from "./settings";
import {ModelRequestError,redact,SHORT_TIMEOUTS} from "./net";
import { fetchWebContext } from "./web-search";
import type { DirectAgentSettings } from "./settings";

export type ConnectionCheck = { ok: true; reply: string } | { ok: false; message: string };

/** Exactly one non-streaming request. Never pass the agent's prompt, tools,
 * fallback policy, history, media, or the user's saved memory to this probe. */
export async function checkConnection(settings:DirectAgentSettings,transport?:typeof fetch,signal?:AbortSignal):Promise<ConnectionCheck>{
  try{
    const base=validateBaseUrl(settings.baseUrl,settings.provider);
    const model=validateModel(settings.model);
    const key=settings.apiKey.trim();
    if(!key && !anonymousLocalAllowed(settings))return {ok:false,message:"Введите API-ключ."};
    if(/[<>]/.test(model))return {ok:false,message:"Укажите идентификатор каталога и модель."};
    const prompt="Поздоровайся по-русски одной короткой фразой.";
    const anthropic=settings.provider==="anthropic";
    const headers:Record<string,string>={"Content-Type":"application/json"};
    if(anthropic){headers["anthropic-version"]="2023-06-01";headers["x-api-key"]=key;}
    else if(key)headers.Authorization="Bearer "+key;
    const folder=yandexFolder(model);
    if(folder)headers["OpenAI-Project"]=folder;
    const reply=await requestModel({settings,signal,transport,prompt,history:[],lookup:async()=>[],propose:()=>{},timeouts:SHORT_TIMEOUTS},
      base+(anthropic?"/messages":"/chat/completions"),headers,
      {model,messages:[{role:"user",content:prompt}],max_tokens:128},anthropic?"anthropic":"chat");
    const result=anthropic?reply?.content?.find((b:any)=>b.type==="text")?.text:reply?.choices?.[0]?.message?.content;
    if(signal?.aborted || reply?.error ||
       typeof result!=="string" || !result.trim() || /[‪-‮⁦-⁩]/.test(result))
      return {ok:false,message:"Сервис не вернул подходящий ответ. Запрос мог быть оплачен."};
    return {ok:true,reply:redact(result,[key].filter(Boolean)).replace(/\s+/g," ").trim().slice(0,120)};
  }catch(e){
    return {ok:false,message:e instanceof ModelRequestError && e.status?
      "Не удалось подтвердить доступ (HTTP "+e.status+"). Проверьте ключ, права, модель и лимит.":
      e instanceof ModelRequestError?e.message+" Запрос мог быть оплачен.":"Проверьте адрес сервера и название модели."};
  }
}

export type SearchCheck = { ok: true; count: number; first?: string } | { ok: false; message: string };

/** One real search with the connection's search settings: shows the exact
 * reason (key not accepted, quota, region, timeout) before a chat needs it. */
export async function checkWebSearch(settings: DirectAgentSettings, transport: typeof fetch = fetch, signal?: AbortSignal): Promise<SearchCheck> {
  try {
    const query="курс доллара сегодня";
    const web=await fetchWebContext(query,settings,transport,signal);
    return web.sources.length ? { ok: true, count: web.sources.length, first: web.sources[0] } :
      { ok: false, message: "Поиск ответил, но не вернул ни одной ссылки. Повторите позже или выберите другой способ поиска." };
  } catch (e) {
    return { ok: false, message: String((e as Error)?.message || e) };
  }
}
