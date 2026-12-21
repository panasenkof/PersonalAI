import React,{useEffect,useState} from "react";
import {View} from "react-native";
import {useNavigation} from "@react-navigation/native";
import {useProfile} from "../profile/ProfileContext";
import {localMemorySessionUnlocked} from "../local-memory/storage";
import {setupFlags,updateFlags,type HintId} from "./preferences";
import {features,openSetup,type SetupNav} from "./features";
import type {SetupDestination} from "../direct-agent/tools/setup";
import {Copy,Link} from "./Surface";

const hints:Record<HintId,string>={
  photo:"Можно попросить описать снимок, сохранить его или найти похожие фотографии.",
  saved:"Теперь можно спросить об этом своими словами.",
  source:"Здесь можно проверить сохранённую информацию.",
  photos:"Для поиска по содержимому нужно подготовить фотографии.",
  web:"Можно подключить поиск в интернете.",
  history:"Можно разрешить помощнику учитывать подходящие фрагменты прошлых бесед.",
  terms:"Модель может сама подобрать похожие слова для поиска. Это может стоить денег.",
  backup:"Рекомендуется создать резервную копию."
};

/** Callers supply a verified event, never model prose. No queue or reading timer. */
export function Hint({id,action,local=false}:{id:HintId;action?:()=>void;local?:boolean}){
  const profile=useProfile();
  const [shown,set]=useState(false);
  useEffect(()=>{
    let active=true;set(false);
    void setupFlags(profile).then(f=>{
      if(!active || f.seen?.includes(id) || !localMemorySessionUnlocked())return;
      set(true);
    }).catch(()=>{});
    return ()=>{active=false;};
  },[profile,id]);
  useEffect(()=>{
    if(!shown)return;
    const frame=requestAnimationFrame(()=>{
      if(localMemorySessionUnlocked())void updateFlags(profile,f=>({...f,seen:[...new Set([...(f.seen||[]),id])]})).catch(()=>{});
    });
    return ()=>cancelAnimationFrame(frame);
  },[shown,profile,id]);
  if(!shown)return null;
  return <View style={{paddingHorizontal:16,gap:4}}>
    <Copy>{local?"Запись можно найти на телефоне.":hints[id]}</Copy>
    <View style={{flexDirection:"row",flexWrap:"wrap",gap:18}}>
      {action && <Link label={id==="terms"?"Как это работает":"Настроить"} onPress={()=>{set(false);action();}}/>}
      <Link label="Понятно" onPress={()=>set(false)}/>
    </View>
  </View>;
}

export function SetupSuggestion({destination,current}:{destination:SetupDestination;current:()=>boolean}){
  const n=useNavigation<SetupNav>();
  const open=()=>{
    if(!current() || !n.isFocused() || !localMemorySessionUnlocked())return;
    if(destination==="overview")openSetup(n,"overview");
    else if(destination==="history")n.push("SettingsDetail",{topic:"smart-search",step:"history",single:true});
    else features[destination].open(n);
  };
  if(destination==="history")return <Hint id="history" action={open}/>;
  return <Link label={destination==="overview"?"Проверить возможности":features[destination].title} onPress={open}/>;
}
