import {collectSources} from "./engine";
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
    const anthropic=settings.provider==="anthropic",responses=settings.provider==="openai";
    const headers:Record<string,string>={"Content-Type":"application/json"};
    if(anthropic){headers["anthropic-version"]="2023-06-01";headers["x-api-key"]=key;}
    else if(key)headers.Authorization="Bearer "+key;
    const folder=yandexFolder(model);
    if(folder)headers["OpenAI-Project"]=folder;
    const reply=await requestModel({settings,signal,transport,prompt,history:[],lookup:async()=>[],propose:()=>{},timeouts:SHORT_TIMEOUTS},
      base+(anthropic?"/messages":responses?"/responses":"/chat/completions"),headers,
      responses?{model,input:prompt,store:false,max_output_tokens:128}:
        {model,messages:[{role:"user",content:prompt}],max_tokens:128},anthropic?"anthropic":responses?"responses":"chat");
    const result=responses?reply?.output?.find((m:any)=>m.type==="message")?.content?.find((b:any)=>b.type==="output_text")?.text:
      anthropic?reply?.content?.find((b:any)=>b.type==="text")?.text:reply?.choices?.[0]?.message?.content;
    if(signal?.aborted || reply?.error || (responses && reply?.status && reply.status!=="completed") ||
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
  if (!settings.allowWeb) return { ok: false, message: "Интернет-поиск выключен. Для проверки разрешите модели предлагать поиск в интернете." };
  try {
    const query="курс доллара сегодня";
    let web:{sources:string[]};
    if(settings.searchProvider==="builtin"){
      if(settings.provider!=="openai" || !settings.apiKey.trim())return {ok:false,message:"Требуется подключение OpenAI Responses."};
      const response=await requestModel({settings,signal,transport,prompt:query,history:[],lookup:async()=>[],propose:()=>{}},
        validateBaseUrl(settings.baseUrl,settings.provider)+"/responses",{"Content-Type":"application/json",Authorization:"Bearer "+settings.apiKey},
        {model:validateModel(settings.model),store:false,input:query,tools:[{type:"web_search"}],tool_choice:"required",
          include:["web_search_call.action.sources"]},"responses");
      web={sources:collectSources(Array.isArray(response?.output)?response.output:[])};
    }else web=await fetchWebContext(query,settings,transport,signal);
    return web.sources.length ? { ok: true, count: web.sources.length, first: web.sources[0] } :
      { ok: false, message: "Поиск ответил, но не вернул ни одной ссылки. Повторите позже или выберите другой способ поиска." };
  } catch (e) {
    return { ok: false, message: String((e as Error)?.message || e) };
  }
}
