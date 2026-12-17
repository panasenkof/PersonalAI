import React from "react";
import {Linking} from "react-native";
import {Card,Copy,Link} from "./Surface";
import type {ProviderPreset} from "../direct-agent/settings";

// Editorial sources and revision date in unify-guided-setup/journeys.md.
// Never interpolate a folder, endpoint or credentials into external links.
const help:Record<string,[string,string,string,string?]>={
  deepseek:["Войдите на платформу DeepSeek, откройте API keys, создайте ключ и скопируйте его. Запрос получает DeepSeek.",
    "https://platform.deepseek.com/api_keys","https://api-docs.deepseek.com/","https://api-docs.deepseek.com/quick_start/pricing/"],
  openrouter:["Откройте Keys в OpenRouter, создайте ключ и выберите модель. Запрос пройдёт через OpenRouter и исполнителя, который может меняться.",
    "https://openrouter.ai/settings/keys","https://openrouter.ai/docs/quickstart","https://openrouter.ai/pricing"],
  yandex:["Выберите облако и каталог в Yandex Cloud. Создайте ключ API для AI Studio. Скопируйте ID каталога. Платит подключённый платёжный аккаунт.",
    "https://console.yandex.cloud/","https://yandex.cloud/ru/docs/ai-studio/operations/get-api-key"],
  openai:["Войдите в API Platform, выберите проект и создайте ключ. OpenAI оплачивается по использованию API, отдельно от подписки на чат.",
    "https://platform.openai.com/api-keys","https://platform.openai.com/docs/quickstart","https://platform.openai.com/pricing/"],
  anthropic:["В Claude Console выберите рабочую область. Откройте API Keys, создайте и скопируйте ключ. Запрос получает Anthropic.",
    "https://platform.claude.com/","https://platform.claude.com/docs/en/get-started","https://platform.claude.com/docs/en/about-claude/pricing"],
  local:["Запустите совместимый сервер на компьютере в доверенной сети. Уточните адрес, порт, имя модели и нужна ли авторизация. Проверьте, куда сервер пересылает запросы.",
    "https://docs.ollama.com/openai","https://lmstudio.ai/docs/developer/openai-compat"]
};
export function ProviderHelp({preset}:{preset?:ProviderPreset}){
  const [failed,setFailed]=React.useState(false);
  const links=preset && help[preset.id],local=preset?.id==="local";
  return <Card icon="help-circle" title={local?"Подключить компьютер":"Где получить ключ"}>
    <Copy>{links?.[0]||"Уточните способ входа, адрес и условия у оператора сервера."}</Copy>
    <Copy>Вставьте ключ только в защищённое поле. Не отправляйте его в чат. Проверьте доступность и стоимость у сервиса. Поддержка инструментов, файлов и изображений зависит от модели.</Copy>
    {links?.slice(1).map((url,i)=>url && <Link key={url}
      label={(local?["Ollama","LM Studio"]:["Открыть кабинет","Инструкция сервиса","Тарифы"])[i]+" ↗"}
      onPress={()=>void Linking.openURL(url).catch(()=>setFailed(true))}/>)}
    {failed && <Copy alert>Не удалось открыть ссылку. Проверьте браузер.</Copy>}
  </Card>;
}
