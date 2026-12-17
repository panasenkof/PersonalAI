import {useEffect} from "react";
import {useEmbedderStatus} from "../media/embedder";
import {useWhisperStatus} from "../media/whisper";
import {useVisionModelStatus} from "../media/vision-model-manager";
import {useVoiceEngine} from "../media/voice-engine";
import {useVectorState} from "../media/vector-runner";
import {readSetup} from "./status";
import {useLocalRead} from "./useLocalRead";

export function useSetup(){
  const result=useLocalRead(readSetup);
  const model=useEmbedderStatus(),voice=useVoiceEngine(),photos=useVisionModelStatus(),whisper=useWhisperStatus(),vectors=useVectorState();
  useEffect(result.refresh,[model.state,voice.preference,voice.loaded,photos.loaded,photos.busy,whisper.state,vectors.running]);
  return result;
}
