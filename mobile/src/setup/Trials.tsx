import React,{useEffect,useRef,useState} from "react";
import {Linking,View} from "react-native";
import {useFocusEffect,useNavigation} from "@react-navigation/native";
import * as DocumentPicker from "expo-document-picker";
import {ExpoSpeechRecognitionModule as Speech} from "expo-speech-recognition";
import {File,Paths} from "expo-file-system";
import {withNativeInteraction} from "../security/native-interaction";
import {localMemorySessionUnlocked} from "../local-memory/storage";
import {useProfile} from "../profile/ProfileContext";
import {useWhisperStatus} from "../media/whisper";
import {useVoiceEngine,resolveVoiceEngine,hasOnlineSpeechConsent} from "../media/voice-engine";
import {VoiceInput} from "../components/VoiceInput";
import {NebulaAction} from "../design/nebula/components";
import {NebulaConfirmSheet} from "../components/NebulaConfirmSheet";
import {mediaKind,readSavedMedia,extractMedia,officialAudioProvider,type ImportFile,mediaLimitMb} from "../media/extract";
import {loadMediaPreferences} from "../media/preferences";
import {loadDirectConnections} from "../direct-agent/settings";
import {pdfCoverageMessage} from "../media/pdf-pages";
import {Card,Copy,Link} from "./Surface";
import type {SetupNav} from "./features";
import {useLocalRead} from "./useLocalRead";
import {configured,readMic} from "./status";

export function VoiceTrial(){
  const n=useNavigation<SetupNav>(),choice=useVoiceEngine(),model=useWhisperStatus();
  const local=resolveVoiceEngine(choice.preference,model.state==="ready")==="whisper";
  const mic=useLocalRead(readMic);
  const [checked,check]=useState(false),[error,fail]=useState(""),[text,set]=useState("");
  const pending=useRef(false);
  const [consent,allowed]=useState(false);
  useEffect(()=>{check(false);fail("");set("");allowed(false);
    void hasOnlineSpeechConsent().then(allowed,()=>allowed(false));},[local,choice.saving]);
  async function permission(){
    if(pending.current)return;
    pending.current=true;fail("");
    try{
      const info=await readMic();
      const p=info?.granted?info:await withNativeInteraction(()=>Speech.requestPermissionsAsync(),{permissionPrompt:true});
      if(!localMemorySessionUnlocked() || !n.isFocused())return;
      check(p.granted);
      if(!p.granted)fail("Доступ запрещён. Разрешите PersAI доступ к микрофону.");
      mic.refresh();
    }catch{fail("Не удалось проверить доступ к микрофону.");}
    finally{pending.current=false;}
  }
  const blocked=mic.data && !mic.data.granted && !mic.data.canAskAgain;
  return <Card hero icon="mic" title="Проверка микрофона">
    <Copy>Надиктуйте короткую фразу. После проверки вы увидите, как помощник её распознал. В чат она не попадёт.</Copy>
    <Copy prominent>{local?model.state==="ready"?"Whisper · Модель установлена":"Сначала скачайте модель Whisper":
      consent?"Системная служба может передать речь через интернет.":"Сначала подтвердите выбор системной диктовки."}</Copy>
    {error && <Copy alert>{error}</Copy>}
    {blocked?<>
      <Copy alert>Доступ запрещён. После возврата начните проверку сами.</Copy>
      <NebulaAction variant="primary" label="Открыть настройки телефона" onPress={()=>void Linking.openSettings().catch(()=>fail("Откройте настройки приложения вручную."))}/>
    </>:checked && mic.data?.granted?
      <VoiceInput trial value={text} onChange={set} onError={fail} onBegin={()=>fail("")}/>:
      <NebulaAction label="Проверить микрофон" variant="primary" disabled={local?model.state!=="ready":!consent} onPress={()=>void permission()}/>}
    {!!text && <><Copy prominent>{text}</Copy><Link label="Повторить" onPress={()=>set("")}/></>}
    <Link label={text?"Готово":"Вернуться без проверки"} onPress={()=>n.goBack()}/>
  </Card>;
}

const kinds={document:"Документы с текстом",image:"Изображения и сканы",audio:"Аудио и дорожка видео"};
type Kind=keyof typeof kinds;
async function target(profile:string,kind:Kind){
  if(kind==="document")return;
  const prefs=await loadMediaPreferences(profile);
  if(kind==="audio" && prefs.fileAsrMode==="device")return;
  const saved=await loadDirectConnections(profile);
  const id=(kind==="audio"?prefs.speechId:prefs.visionId)||saved.activeId;
  const c=saved.connections.find(item=>item.id===id);
  if(!c || !configured(c) || (kind==="audio" && !officialAudioProvider(c)))throw Error();
  return {...c,generation:saved.generation};
}
type Trial={file:ImportFile;recipient?:Pick<NonNullable<Awaited<ReturnType<typeof target>>>,"generation"|"id"|"name"|"baseUrl"|"model"|"provider">;online:boolean};
export function FileTrial(){
  const profile=useProfile();
  const [kind,pick]=useState<Kind>("document"),[remote,send]=useState(false);
  const [trial,stage]=useState<Trial>(),[confirm,ask]=useState(false);
  const [result,show]=useState(""),[error,fail]=useState(""),[busy,start]=useState(false);
  const controller=useRef<AbortController|null>(null);
  const cache=useRef<File|null>(null);
  function clear(){
    controller.current?.abort();controller.current=null;
    try{if(cache.current?.uri.startsWith(Paths.cache.uri) && cache.current.exists)cache.current.delete();}catch{}
    cache.current=null;stage(undefined);show("");fail("");ask(false);start(false);
  }
  useFocusEffect(React.useCallback(()=>clear,[profile]));
  async function select(){
    if(controller.current)return;
    clear();start(true);
    const op=controller.current=new AbortController();
    try{
      const picked=await withNativeInteraction(()=>DocumentPicker.getDocumentAsync({
        multiple:false,copyToCacheDirectory:true,type:kind==="document"?["application/pdf","text/*"]:kind==="image"?"image/*":["audio/*","video/*"]
      }));
      if(picked.canceled||picked.assets.length!==1)return;
      const file=picked.assets[0];
      const cached=new File(file.uri);
      if(op.signal.aborted || !localMemorySessionUnlocked())return;
      cache.current=cached;
      const actual=mediaKind(file);
      if((actual==="text"?"document":actual==="video"?"audio":actual)!==kind)throw Error();
      const recipient=kind==="image"&&!remote?undefined:await target(profile,kind);
      if(!op.signal.aborted && localMemorySessionUnlocked()){
        stage({file:{...file,size:cached.size},recipient:recipient && {
          id:recipient.id,name:recipient.name,generation:recipient.generation,baseUrl:recipient.baseUrl,model:recipient.model,provider:recipient.provider
        },online:!!recipient});ask(true);
      }
    }catch{if(!op.signal.aborted)fail("Проверьте тип файла и подключение для этого способа распознавания.");}
    finally{if(controller.current===op){controller.current=null;start(false);}}
  }
  async function run(){
    if(!trial||controller.current)return;
    const op=controller.current=new AbortController();
    ask(false);start(true);fail("");show("");
    try{
      const {file,recipient}=trial;
      if(!localMemorySessionUnlocked())return;
      if(recipient){
        const current=await target(profile,kind);
        if(!current || current.id!==recipient.id || current.baseUrl!==recipient.baseUrl || current.model!==recipient.model ||
           current.generation!==recipient.generation || current.provider!==recipient.provider || op.signal.aborted || !localMemorySessionUnlocked())throw Error();
        const text=await extractMedia(file,current,true,op.signal,fetch,{...current,fileAsrMode:"online"});
        if(!op.signal.aborted)show(text.trim().slice(0,800)||"Текст не найден.");
      }else{
        const {text,pdfCoverage}=await readSavedMedia(profile,file,op.signal);
        if(!op.signal.aborted)show((pdfCoverage?pdfCoverageMessage(pdfCoverage,"result")+"\n":"")+(text.trim().slice(0,800)||"Текст не найден."));
      }
    }catch{if(!op.signal.aborted)fail("Проверьте размер файла и доступность распознавания."+(trial.online?" Запрос мог быть оплачен.":" Для скана или звука нужна локальная модель."));}
    finally{if(controller.current===op){controller.current=null;start(false);}}
  }
  return <Card icon="file-text" hero title="Проверить распознавание">
    <Copy>Выберите тип. Проба не добавит файл в чат или память. Способ обработки можно настроить ниже.</Copy>
    {(Object.keys(kinds) as Kind[]).map(id=><NebulaAction key={id} disabled={busy} label={kinds[id]} variant={kind===id?"primary":"quiet"} onPress={()=>{clear();pick(id);}}/>)}
    <Copy>{kind==="document"?"Текст PDF читается на телефоне. Для скана нужна модель распознавания.":kind==="image"?
       remote?"Запрос описания изображения у модели":"Распознавание текста на телефоне":"Используем выбор для готовых файлов ниже. Диктовка в чате на него не влияет."}</Copy>
    {kind==="image" && <Link disabled={busy} label={remote?"Распознать на телефоне":"Выбрать описание через модель"} onPress={()=>{clear();send(!remote);}}/>}
    {error && <Copy alert>{error}</Copy>}
    {result && <><Copy prominent>Результат · первые 800 символов</Copy><Copy>{result}</Copy></>}
    {busy?<Link label="Отменить пробу" onPress={clear}/>:<>
      <NebulaAction label="Выбрать один файл для пробы" onPress={()=>void select()}/>
      {trial && <Link label="Повторить пробу" onPress={()=>ask(true)}/>}
    </>}
    {trial && <NebulaConfirmSheet visible={confirm} title="Проверить выбранный файл?"
      message={kinds[kind]+" · "+Math.ceil((trial.file.size||0)/1024)+" КБ · до "+mediaLimitMb(mediaKind(trial.file))+" МБ. "+
        (trial.recipient?"Получатель — "+trial.recipient.name+" · "+new URL(trial.recipient.baseUrl).host+". Возможна оплата.":"Обработка на телефоне.")}
      confirmLabel={trial.online?"Отправить файл для пробы":"Проверить на телефоне"} cancelLabel="Отмена"
      onConfirm={()=>void run()} onCancel={()=>ask(false)}/>}
  </Card>;
}
