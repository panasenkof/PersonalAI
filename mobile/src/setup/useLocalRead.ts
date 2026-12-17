import {useCallback, useState} from "react";
import {useFocusEffect} from "@react-navigation/native";
import {AppState} from "react-native";
import {localMemorySessionUnlocked} from "../local-memory/storage";
import {useProfile} from "../profile/ProfileContext";

/** Focus, foreground and retry share cancellation. No stale success on a failed read. */
export function useLocalRead<T>(read:(profile:string)=>Promise<T>) {
  const profile=useProfile();
  const [revision,retry]=useState(0);
  const [result,set]=useState<{profile:string;data?:T;failed?:boolean}>();
  useFocusEffect(useCallback(()=>{
    let generation=0;
    const run=()=>{
      const id=++generation;
      set(undefined);
      const current=()=>generation===id && localMemorySessionUnlocked();
      if(current())void read(profile).then(data=>{
        if(current())set({profile,data});
      },()=>{if(current())set({profile,failed:true});});
    };
    run();
    const sub=AppState.addEventListener("change",state=>{if(state==="active")run();});
    return ()=>{++generation;sub.remove();};
  },[read,profile,revision]));
  return {...(result?.profile===profile?result:undefined),refresh:()=>retry(n=>n+1)};
}
