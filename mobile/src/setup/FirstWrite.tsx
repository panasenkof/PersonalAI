import React,{useEffect,useState} from "react";
import {useNavigation} from "@react-navigation/native";
import {ScrollView} from "react-native";
import {useProfile} from "../profile/ProfileContext";
import {emptyForRestore} from "../local-memory/storage";
import {localMemorySessionUnlocked} from "../local-memory/storage";
import {BottomSheet} from "../components/BottomSheet";
import {NebulaAction} from "../design/nebula/components";
import {Card,Copy,Link} from "./Surface";
import type {SetupNav} from "./features";
import {setupFlags,updateFlags} from "./preferences";

async function pending(profile:string){
  const flags=await setupFlags(profile);
  return !!flags.beforeWrite && await emptyForRestore(profile);
}
function Choice({proceed,cancel,replace}:{proceed:()=>void;cancel:()=>void;replace?:boolean}){
  const n=useNavigation<SetupNav>(),profile=useProfile();
  const [failed,fail]=useState(false);
  return <Card title="Перенести данные с другого телефона?">
    <Copy>Восстановление возможно только в пустую память. После создания разделов или первой записи перенести копию сюда не получится.</Copy>
    {failed && <Copy alert>Не удалось сохранить выбор. Повторите попытку.</Copy>}
    <NebulaAction label="Восстановить копию" onPress={()=>{if(replace)n.replace("MemoryBackup",{restore:true});else{cancel();n.push("MemoryBackup",{restore:true});}}}/>
    <NebulaAction label="Продолжить без восстановления" onPress={()=>void updateFlags(profile,f=>({...f,beforeWrite:false}))
      .then(()=>{if(localMemorySessionUnlocked() && n.isFocused())proceed();},()=>fail(true))}/>
    <Link label="Отмена" onPress={cancel}/>
  </Card>;
}

/** Mounting these existing screens calls ensureSections, so guard the mount. */
export function BeforeSections({children}:React.PropsWithChildren){
  const n=useNavigation<SetupNav>(),profile=useProfile();
  const [wait,set]=useState<boolean>();
  useEffect(()=>{let alive=true;void pending(profile).then(v=>{if(alive)set(v);},()=>{if(alive)set(true);});
    return ()=>{alive=false;};},[profile]);
  if(wait===undefined)return null;
  if(!wait)return <>{children}</>;
  return <ScrollView contentContainerStyle={{padding:16}}><Choice replace proceed={()=>set(false)} cancel={()=>n.goBack()}/></ScrollView>;
}

/** Draft review and Share do not create sections until Save. */
export function useBeforeWrite(){
  const profile=useProfile(),n=useNavigation<SetupNav>();
  const [next,set]=useState<()=>void>();
  const busy=React.useRef(false);
  const guard=async (action:()=>void)=>{
    if(next||busy.current)return;
    busy.current=true;
    const wait=await pending(profile).catch(()=>true);
    busy.current=false;
    if(!localMemorySessionUnlocked() || !n.isFocused())return;
    if(wait)set(()=>action);else action();
  };
  return {guard,sheet:next?<BottomSheet title="Первая запись" visible onClose={()=>set(undefined)}>
    <Choice proceed={()=>{set(undefined);next();}} cancel={()=>set(undefined)}/>
  </BottomSheet>:null};
}
