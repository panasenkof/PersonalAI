import * as SecureStore from "expo-secure-store";
import type {SetupNav} from "./features";

export type HintId="photo"|"saved"|"source"|"photos"|"web"|"backup"|"history"|"terms";
type Flags={intro?:"new"|"done";beforeWrite?:boolean;seen?:HintId[]};
const key=(profile:string)=>"persai.setup.v1."+profile;
let writes=Promise.resolve();
async function read(profile:string):Promise<Flags>{
  const raw=await SecureStore.getItemAsync(key(profile));
  if(raw===null)return {};
  const flags=JSON.parse(raw);
  if(!flags || typeof flags!=="object" || (flags.seen && !Array.isArray(flags.seen)))throw Error("setup");
  return flags;
}
export async function setupFlags(profile:string){
  await writes;
  return read(profile);
}
export function updateFlags(profile:string,change:(f:Flags)=>Flags){
  const next=writes.then(async()=>{
    const value=change(await read(profile));
    await SecureStore.setItemAsync(key(profile),JSON.stringify(value),{keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY});
  });
  writes=next.catch(()=>{});
  return next;
}
export function inFirstRun(n:Pick<SetupNav,"getState">){
  return n.getState().routes.some(r=>r.name==="Setup" && (r.params as {page?:string})?.page==="welcome");
}
