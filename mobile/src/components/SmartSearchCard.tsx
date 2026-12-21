import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { EMBEDDER_APPROX_MB, cancelEmbedderDownload, deleteEmbedder, downloadEmbedder, useEmbedderStatus } from "../media/embedder";
import { refreshVectorStatus, scheduleVectors, stopVectors, useVectorState } from "../media/vector-runner";
import { useProfile } from "../profile/ProfileContext";
import { refreshIndexTermsStatus, scheduleIndexTerms, setIndexTermsEnabled, useEnrichState } from "../direct-agent/enrich-runner";
import { useTheme } from "../theme";
import { Card, Copy, Link } from "../setup/Surface";
import { VECTOR_MODEL } from "../local-memory/vectors";
import { termsAccess } from "../direct-agent/enrich-runner";
import { canEnrich,indexTermsModel } from "../direct-agent/enrich";
import { loadDirectConnections } from "../direct-agent/settings";
import { useLocalRead } from "../setup/useLocalRead";
import { NebulaConfirmSheet } from "./NebulaConfirmSheet";
import { NebulaAction } from "../design/nebula/components";

export function SmartSearchCard() {
  const t=useTheme(); const profile=useProfile();
  const [advanced,expand]=useState(false);
  const model = useEmbedderStatus(); const vectors = useVectorState();
  const [approval, setApproval] = useState<"download" | "delete" | null>(null);
  useEffect(() => { if (profile) { void refreshVectorStatus(profile); } }, [profile]);
  // A finished download starts indexing at once.
  const previous = useRef(model.state);
  useEffect(() => {
    if (model.state === "ready" && previous.current === "downloading" && profile) scheduleVectors(profile, 0);
    if (model.state === "ready" && profile) void refreshVectorStatus(profile);
    previous.current = model.state;
  }, [model.state, profile]);
  const button = (primary: boolean) => ({ minHeight: 46, paddingHorizontal: 16, justifyContent: "center" as const, alignItems: "center" as const,
    borderRadius: 16, borderWidth: 1, borderColor: t.accent, backgroundColor: primary ? t.accent : t.panel });
  const confirmModelAction = () => {
    const action = approval;
    setApproval(null);
    // A cancelled/changed download must not be deleted by a stale dialog.
    if (action === "download" &&
        (model.state === "absent" || model.state === "error")) {
      void downloadEmbedder();
    } else if (action === "delete" && model.state === "ready") {
      stopVectors();
      void deleteEmbedder();
    }
  };
  return <><Card icon="search" title="Поиск по смыслу">
    <Copy>Находит записи, даже если вы забыли точные слова. Поиск работает на телефоне.</Copy>
    {model.state === "unsupported" ? <Text style={{ color: t.muted, fontSize: 12, lineHeight: 17 }}>Требует Android 13 или новее (iOS 17). На этом телефоне поиск работает по словам и словам для поиска.</Text> : <>
      <Copy>Интернет нужен для загрузки файла. Поиск по словам останется доступен.</Copy>
      {model.state === "ready" ? <>
        <Copy prominent>На телефоне · Модель установлена</Copy>
        {vectors.total>0 ? <>
          <View accessibilityRole="progressbar" accessibilityValue={{min:0,max:vectors.total,now:vectors.done}}
            style={{height:5,borderRadius:4,backgroundColor:t.soft}}>
            <View style={{backgroundColor:t.secondary,height:5,width:(Math.min(100,vectors.done/vectors.total*100)+"%") as `${number}%`}} />
          </View><Copy>{vectors.running?"Готовим":"Готово"} фрагментов · {vectors.done} из {vectors.total}</Copy>
        </> : <Copy>Нет подтверждённых данных о подготовке фрагментов</Copy>}
        {vectors.running ? <ActivityIndicator /> : null}
        {vectors.error ? <Text selectable accessibilityRole="alert" style={{ color: t.err }}>{vectors.error}</Text> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {!vectors.running && vectors.done < vectors.total ? <Pressable accessibilityRole="button" accessibilityLabel="Посчитать векторы сейчас" onPress={() => { if (profile) scheduleVectors(profile, 0); }} style={button(false)}>
            <Text style={{ color: t.secondary }}>Продолжить подготовку</Text></Pressable> : null}
        </View>
      </> : model.state === "downloading" ? <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}><ActivityIndicator /><Text style={{ color: t.text }}>Скачивается: {model.progress}%</Text></View>
        <View style={{ height: 6, borderRadius: 3, backgroundColor: t.soft, overflow: "hidden" }}><View style={{ width: `${model.progress}%`, height: 6, backgroundColor: t.accent }} /></View>
        <NebulaAction icon="x" label="Отменить скачивание" size="compact" accessibilityLabel="Отменить скачивание модели поиска"
          onPress={cancelEmbedderDownload} />
      </View> : <>
        {model.state === "error" ? <Text selectable accessibilityRole="alert" style={{ color: t.err }}>{model.message}</Text> : null}
        <NebulaAction icon="download" label={"Скачать модель · около " + EMBEDDER_APPROX_MB + " МБ"}
          accessibilityLabel="Скачать модель поиска по смыслу" variant="primary" onPress={() => setApproval("download")} />
      </>}
    </>}
    <Link label={advanced?"Скрыть подробности":"Дополнительно"} onPress={()=>expand(!advanced)}/>
    {advanced && <><Copy>{VECTOR_MODEL} · около {EMBEDDER_APPROX_MB} МБ</Copy>
      {model.state==="ready" && <NebulaAction icon="trash-2" label="Удалить модель" variant="danger"
        accessibilityLabel="Удалить модель поиска по смыслу" onPress={()=>setApproval("delete")}/>}</>}
  </Card>
    <NebulaConfirmSheet visible={approval !== null}
      title={approval === "delete" ? "Удалить модель поиска по смыслу?" : "Скачать модель поиска по смыслу?"}
      message={approval === "delete"
        ? "Модель будет удалена с телефона, освободится место. Ваши записи сохранятся, поиск по словам продолжит работать."
        : `Около ${EMBEDDER_APPROX_MB} МБ, рекомендуется Wi-Fi. Модель хранится и работает только на телефоне, записи не передаются на сервер.`}
      confirmLabel={approval === "delete" ? "Удалить модель" : "Скачать модель"}
      cancelLabel="Отмена" danger={approval === "delete"} disabled={model.state === "downloading"}
      onCancel={() => setApproval(null)} onConfirm={confirmModelAction} />
    </>;
}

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
