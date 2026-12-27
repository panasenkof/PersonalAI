import React, { useEffect, useRef, useState } from "react";
import { useProfile } from "../profile/ProfileContext";
import { refreshIndexTermsStatus, scheduleIndexTerms, setIndexTermsEnabled, useEnrichState } from "../direct-agent/enrich-runner";
import { Card, Copy } from "../setup/Surface";
import { termsAccess } from "../direct-agent/enrich-runner";
import { canEnrich,indexTermsModel } from "../direct-agent/enrich";
import { loadDirectConnections } from "../direct-agent/settings";
import { useLocalRead } from "../setup/useLocalRead";
import { NebulaConfirmSheet } from "./NebulaConfirmSheet";
import { NebulaAction } from "../design/nebula/components";

async function readRecipient(profile:string){
  const saved=await loadDirectConnections(profile,true);
  const target=saved.connections.find(c=>c.id===saved.activeId);
  if(!target || !canEnrich(target))return null;
  return {target,enabled:await termsAccess(profile,target)};
}

export function TermsCard({onConnect}:{onConnect:()=>void}){
  const profile=useProfile();
  const enrich=useEnrichState();
  const {data,failed,refresh}=useLocalRead(readRecipient);
  const [confirm,ask]=useState<typeof data>();
  const [error,setError]=useState(false);
  const saving=useRef(false);
  useEffect(()=>{void refreshIndexTermsStatus(profile);},[profile]);
  const change=async(enabled:boolean)=>{
    if(!data || saving.current || (enabled && confirm!==data))return;
    saving.current=true;
    ask(undefined);setError(false);
    try {await setIndexTermsEnabled(enabled,profile,data.target);}
    catch{setError(true);}
    finally{saving.current=false;refresh();}
  };
  const who=data && [data.target.name,indexTermsModel(data.target).model,new URL(data.target.baseUrl).host].join(" · ");
  const warning="Обычные записи, включая будущие, будут автоматически передаваться модели. Документы и личные разделы исключены. Возможна оплата. Точная стоимость неизвестна.";
  return <Card icon="star" title="Дополнительные слова для поиска">
    <Copy>Модель сама подберёт похожие слова. Например, по слову «автомобиль» можно будет найти «машину».</Copy>
    {error && <Copy alert>Не удалось подтвердить изменение. Проверьте получателя.</Copy>}
    {failed ? <NebulaAction label="Повторить проверку" onPress={refresh}/> :
      data===undefined ? <Copy>Проверяем…</Copy> : data===null ?
      <NebulaAction label="Выбрать подключение" onPress={onConnect}/> : <>
        <Copy prominent>{data.enabled?"Включено":"Выключено"} · {who}</Copy>
        <Copy>{warning}</Copy>
        {data.enabled && <>
          <Copy>{enrich.running?"Подбираем слова. ":""}Готово для записей · {enrich.done} · Ждут {enrich.pending}</Copy>
          {!!enrich.error && <Copy alert>Подбор остановлен. Проверьте подключение.</Copy>}
          {!enrich.running && enrich.pending>0 && <NebulaAction label="Подобрать сейчас" onPress={()=>scheduleIndexTerms(profile,0)}/>}
        </>}
        <NebulaAction label={data.enabled?"Выключить подбор слов":"Настроить подбор слов"}
          onPress={()=>data.enabled?void change(false):ask(data)}/>
        <NebulaConfirmSheet visible={confirm===data} title="Разрешить подбор слов?"
          message={who+". "+warning+" "+(enrich.pending?"В очереди записей: "+enrich.pending:"Точный объём не подтверждён.")}
          confirmLabel="Разрешить" cancelLabel="Отмена" onCancel={()=>ask(undefined)} onConfirm={()=>void change(true)}/>
      </>}
  </Card>;
}
