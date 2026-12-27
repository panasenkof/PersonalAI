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
import {readFile} from "../media/extract";
import {newOriginalKind,ORIGINAL_TYPES} from "../media/kinds";
import {readerLabel} from "../media/producers";
import {pdfCoverageMessage} from "../media/pdf-pages";
import {Card,Copy,Link} from "./Surface";
import type {SetupNav} from "./features";
import {useLocalRead} from "./useLocalRead";
import {readMic} from "./status";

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
    <Copy prominent>{local?model.state==="ready"?"Whisper · Модель установлена":"Сначала скачайте «Речь, Whisper» в разделе «Для работы офлайн»":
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

/** Reads one chosen file exactly as a saved one, without saving anything. */
export function FileTrial(){
  const profile=useProfile();
  const [result,show]=useState<{text:string;reader:string}>(),[error,fail]=useState(""),[busy,start]=useState(false);
  const controller=useRef<AbortController|null>(null);
  function clear(){controller.current?.abort();controller.current=null;show(undefined);fail("");start(false);}
  useFocusEffect(React.useCallback(()=>clear,[profile]));
  async function run(){
    if(controller.current)return;
    clear();start(true);
    const op=controller.current=new AbortController();
    let copy:File|undefined;
    try{
      const picked=await withNativeInteraction(()=>DocumentPicker.getDocumentAsync({multiple:false,copyToCacheDirectory:true,type:ORIGINAL_TYPES}));
      if(picked.canceled||picked.assets.length!==1)return;
      copy=new File(picked.assets[0].uri);
      if(op.signal.aborted || !localMemorySessionUnlocked())return;
      const file={...picked.assets[0],size:copy.size};
      newOriginalKind(file);
      const read=await readFile(profile,file,op.signal,async()=>!op.signal.aborted && localMemorySessionUnlocked());
      if(!op.signal.aborted)show({text:(read.pdfCoverage?pdfCoverageMessage(read.pdfCoverage,"result")+"\n":"")+(read.text.trim().slice(0,800)||"Текст не найден."),
        reader:readerLabel(read.producer)});
    }catch(e){if(!op.signal.aborted)fail(e instanceof Error?e.message:"Не удалось прочитать файл.");}
    finally{
      try{if(copy?.uri.startsWith(Paths.cache.uri) && copy.exists)copy.delete();}catch{}
      if(controller.current===op){controller.current=null;start(false);}
    }
  }
  return <Card icon="file-text" title="Проверить на своём файле">
    <Copy>Выберите фото, PDF или аудио. Файл прочитается так, как задано выше, и не попадёт в чат или память.</Copy>
    {error && <Copy alert>{error}</Copy>}
    {result && <><Copy prominent>Прочитано {result.reader}</Copy><Copy>{result.text}</Copy></>}
    {busy?<Link label="Отменить" onPress={clear}/>:<NebulaAction label="Выбрать файл" onPress={()=>void run()}/>}
  </Card>;
}
