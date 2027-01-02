import { inspectDisk } from "../yandex-disk/account";
import { MAX_MODEL_CALL_LIMIT, MAX_USER_PROMPT_CHARS } from "../direct-agent/limits";
import { Hint,SetupSuggestion } from "../setup/Hint";
import { useBeforeWrite } from "../setup/FirstWrite";
import { openSetup } from "../setup/features";
import { BottomSheet } from "../components/BottomSheet";
import { CalendarUndoSheet } from "../components/CalendarUndoSheet";
import Feather from "@expo/vector-icons/Feather";
import { useChatAttachments } from "../media/useChatAttachments";
import { capturePhotoDraft83, discardCameraPhotoDraft83 } from "../media/vision-chat-camera";
import { hostOf } from "../direct-agent/net";
import { photoSearchReadiness83 } from "../media/photo-readiness";
import { MAX_CHAT_FILES } from "../direct-agent/chat-attachments";
import { planDocumentSynthesis } from "../direct-agent/document-synthesis";
import { loadModelCallLimit } from "../direct-agent/agent-preferences";
import { ChatAttachmentPreview } from "../media/ChatAttachmentList";
import { loadPhotoResultCount, DEFAULT_PHOTO_RESULT_COUNT } from "../media/photo-result-preferences";
import { memoryErrorMessage } from "../local-memory/errors";
import { localMemorySessionUnlocked, onLocalMemorySessionChange } from "../local-memory/storage";
import { useFocusEffect, useIsFocused, useNavigation, useRoute } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StatusBar } from "expo-status-bar";
import { ActivityIndicator, Alert, FlatList, Image, Keyboard, KeyboardAvoidingView, Linking, Platform, Pressable, Text, useWindowDimensions, View } from "react-native";
import { useProfile } from "../profile/ProfileContext";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useDirectChat } from "../direct-agent/ChatContext";
import { canRetryTurn, hasConversationContent } from "../direct-agent/chat-store";
import { anonymousLocalAllowed, loadDirectConnections } from "../direct-agent/settings";
import type { DirectAgentSettings } from "../direct-agent/settings";
import { needsTransferPrompt, useTransferPrompts } from "../direct-agent/transfer-prompts";
import type { RootStackParams } from "../navigation";
import { ArtworkVisibility, useHomeVisuals } from "../design/nebula/homeVisuals";
import { DialogueLight } from "../design/nebula/DialogueLight";
import { NebulaHomeHeader } from "../design/nebula/NebulaHomeHeader";
import { ConversationHistorySheet } from "../design/nebula/ConversationHistorySheet";
import type { ChatDraft } from "../direct-agent/conversations";
import { ChatDraftFooter, ChatEmptyState } from "../components/chat/ChatListExtras";
import { nebulaEmptyOrbSize } from "../design/nebula/homeArtLayout";
import { resolveNebulaHomePhase, resolveNebulaStatus, type NebulaVoicePhase } from "../design/nebula/homePhase";
import type { CellRendererProps } from "react-native";
import { presentChatRows, type PresentedChatRow } from "../design/nebula/chatPresentation";
import { nebulaSpacing, nebulaTouch } from "../design/nebula/tokens";
import { NebulaAction, NebulaSettingRow } from "../design/nebula/components";
import { useChatBottomFollow } from "../design/nebula/useChatBottomFollow";
import { showDraftImprove, useVoiceEngine } from "../media/voice-engine";
import { ChatRowView } from "../components/chat/ChatRowView";
import { ChatComposer } from "../components/chat/ChatComposer";
import { NebulaHomeThemeProvider, useTheme } from "../theme";
import { useDraftNormalization } from "../direct-agent/use-draft-normalization";
import { prepareAssistantReplyNote } from "../direct-agent/chat-response-note";
import { planDialogueSummary, type DialogueSummaryScope } from "../direct-agent/dialogue-summary";
const SEARCH_SERVICE = {deepseek:"DeepSeek", yandex:"Яндекс", tavily:"Tavily"};

export function HomeScreen() {
  return <NebulaHomeThemeProvider><NebulaHomeContent /></NebulaHomeThemeProvider>;
}
function NebulaHomeContent() {
  const t = useTheme();
  const isFocused = useIsFocused();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParams>>();
  const profile = useProfile();
  const { store, ready, error, historyUnsaved, notice: historyNotice, conversations, active, transferApproval, calendarReview, sourcePreview } = useDirectChat();
  const [settings, setSettings] = useState<DirectAgentSettings | null>(null);
  const [notice, setNotice] = useState("");
  const [photoResultCount, setPhotoResultCount] = useState<number>(DEFAULT_PHOTO_RESULT_COUNT);
  const confirming=useRef<symbol|null>(null);
  const [cameraBusy,setCameraBusy] = useState(false);
  const [previewId,setPreviewId]=useState<string|null>(null);
  const cameraController = useRef<AbortController|null>(null);
  useEffect(() => {
    const off=onLocalMemorySessionChange(unlocked => {
      if(!unlocked){confirming.current=null;cameraController.current?.abort();setPreviewId(null);setAttachmentMenu(false);}
    });
    return () => {cameraController.current?.abort();off();};
  },[profile]);
  const {picking: pickingAttachment, pick: pickAttachment, audioPreparing, cancel: cancelAttachmentPreparation, failedFiles, dismissFailure} = useChatAttachments(store, active?.id, isFocused, setNotice);
  const [summaryId, setSummaryId] = useState<string | null>(null);
  const [summaryScope, setSummaryScope] = useState<DialogueSummaryScope>("last10");
  const [summaryLimit, setSummaryLimit] = useState<number | null>(null);
  const [summaryError, setSummaryError] = useState("");
  useEffect(() => {
    if (!summaryId || !profile) return;
    let current = true;
    void loadModelCallLimit(profile).then(limit => { if (current) setSummaryLimit(limit); })
      .catch(() => { if (current) setSummaryError("Не удалось загрузить лимит обращений."); });
    return () => { current = false; };
  }, [profile, summaryId]);
  useEffect(() => {
    setSummaryId(null);
    return onLocalMemorySessionChange(unlocked => { if (!unlocked) setSummaryId(null); });
  }, [profile]);
  const [editingIds, setEditingIds] = useState<string[]>([]);
  const [attachmentMenu,setAttachmentMenu]=useState(false);
  useEffect(()=>setAttachmentMenu(false),[active?.id,profile]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const homeRoute=useRoute<import("@react-navigation/native").RouteProp<RootStackParams,"Home">>();
  useEffect(()=>{
    if(homeRoute.params?.history){setHistoryOpen(true);navigation.setParams({history:undefined});}
  },[homeRoute.params?.history,navigation]);
  const historyChats=useMemo(()=>historyOpen ? conversations.filter(hasConversationContent) : [],[conversations,historyOpen]);
  const newChatEnabled=ready && !!active && !active.deleting && hasConversationContent(active);
  const [historyTarget, setHistoryTarget] = useState<{ conversationId: string; rowId: string } | null>(null);
  const voicePreference = useVoiceEngine();
  const showTinyASRImprove = showDraftImprove(voicePreference.pending ?? voicePreference.preference);
  const [voiceReset, setVoiceReset] = useState(0);
  const [voicePhase, setVoicePhase] = useState<NebulaVoicePhase>("idle");
  const dictating = voicePhase !== "idle";
  const [composerFocused, setComposerFocused] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [listWidth, setListWidth] = useState(0);
  const [listViewportHeight, setListViewportHeight] = useState(0);
  const rows = useMemo(() => presentChatRows(active?.rows || [], Boolean(active?.busy), active?.streamText),
    [active?.rows, active?.busy, active?.streamText]);
  const turnId = [...(active?.rows || [])].reverse().find(row => row.role === "user")?.id;
  const viewport = useChatBottomFollow(active?.id, isFocused, turnId, rows.length > 0);
  useEffect(() => {
    if (historyOpen || !historyTarget || active?.id !== historyTarget.conversationId) return;
    const index = rows.findIndex(row => row.id === historyTarget.rowId);
    if (index >= 0) viewport.jumpToMessage(index);
    // Never try to navigate to a deleted/damaged message or to another chat.
    setHistoryTarget(null);
  }, [historyOpen, historyTarget, active?.id, rows, viewport.jumpToMessage]);
  // Stable component identity is essential: recreating this on tokens remounts cells.
  const ChatCell = useCallback(({ onLayout, children, style, onFocusCapture }: CellRendererProps<PresentedChatRow>) =>
    <View {...{ style, onFocusCapture }} onLayout={onLayout}>{children}</View>, []);
  useEffect(() => {
    // Browser QA / React Native Web may omit the native Keyboard module.
    // Native Android still reports keyboardDidShow/Hide; focus is the fallback.
    if (!isFocused) {
      store.flushDraft();
      store.dismissPrivateOverlays();
      setAttachmentMenu(false);
      setKeyboardOpen(false);
      setComposerFocused(false);
      return;
    }
    if (!Keyboard?.addListener) return;
    const shown = Keyboard.addListener("keyboardDidShow", () => setKeyboardOpen(true));
    const hidden = Keyboard.addListener("keyboardDidHide", () => {
      setKeyboardOpen(false);
      // Android can keep the TextInput focused after Back dismisses Gboard.
      setComposerFocused(false);
    });
    return () => { shown.remove(); hidden.remove(); };
  }, [isFocused, store]);
  const normalization = useDraftNormalization(store, profile, setNotice);
  useFocusEffect(useCallback(() => {
    let alive = true;
    setSettings(null);
    if (profile) void loadPhotoResultCount(profile).then(value => { if (alive) setPhotoResultCount(value); }).catch(() => { if (alive) setPhotoResultCount(DEFAULT_PHOTO_RESULT_COUNT); });
    if (profile) void loadDirectConnections(profile).then(value => {
      if (!alive) return;
      const connection = value.connections.find(c => c.id === value.activeId)!;
      setSettings(connection); setNotice("");
    }).catch(() => { if (alive) { setSettings(null); setNotice("Не удалось прочитать подключения. Откройте настройки."); } });
    // Changing focus does not own or abort an agent request.
    return () => { alive = false; };
  }, [profile, store]));
  const needsSetup = Boolean(settings && !settings.apiKey && !anonymousLocalAllowed(settings));
  const canSend = Boolean(ready && !pickingAttachment && !cameraBusy && !active?.deleting && settings && !needsSetup);
  const photoPrompt = useTransferPrompts(profile || "") !== "none";
  const draftPhotos = Boolean(active?.attachments?.some(f => f.kind === "image"));
  const example=store.exampleText?.();
  const question = example ?? active?.question ?? "";
  const busy = active?.busy || false;
  const statusSignals = { voicePhase, busy, streamText: active?.streamText, progress: active?.progress, error, ready, needsSetup };
  const orbPhase = resolveNebulaHomePhase(statusSignals);
  const statusText = transferApproval || calendarReview ? "Жду подтверждения"
    : normalization.busy && !busy ? "Улучшаю текст" : resolveNebulaStatus(statusSignals);
  const composerOccluded = keyboardOpen || composerFocused;
  const artLayout = { listHeight: listViewportHeight, windowHeight: height,
    windowWidth: width, composerOccluded };
  const artworkSize = nebulaEmptyOrbSize(artLayout);
  const preview=active?.attachments?.find(f=>f.id===previewId);
  const drafts = active?.drafts || [];
  const editing = drafts.filter(d => editingIds.includes(d.id));
  const visuals = useHomeVisuals(orbPhase,
    isFocused && ready && !historyOpen && !attachmentMenu && !summaryId && !preview && !editing.length && !transferApproval && !calendarReview,
    viewport.showJumpToLatest || (composerOccluded && voicePhase === "idle"), rows.length > 0);

  async function captureToDraft() {
    if(cameraController.current || !ready || !active?.id || busy || pickingAttachment || dictating)return;
    const conversationId=active.id;
    const before=store.getSnapshot().conversations.find(c=>c.id===conversationId);
    if((before?.attachments?.length || 0)>=MAX_CHAT_FILES){
      Alert.alert("Вложения","В сообщении может быть не более трёх файлов. Уберите один перед съёмкой.");return;
    }
    const controller=new AbortController();
    cameraController.current=controller;
    setCameraBusy(true);setNotice("");
    try {
      const draft=await capturePhotoDraft83(controller.signal);
      if(!draft)return;
      if(controller.signal.aborted || store.getSnapshot().activeId!==conversationId){
        discardCameraPhotoDraft83(draft.originalUri);return;
      }
      const current=store.getSnapshot().conversations.find(c=>c.id===conversationId);
      if(!current || current.busy || current.deleting || (current.attachments?.length || 0)>=MAX_CHAT_FILES){
        discardCameraPhotoDraft83(draft.originalUri);return;
      }
      try{store.setAttachments(conversationId,[...(current.attachments || []),draft.attachment],draft);}
      catch(e){discardCameraPhotoDraft83(draft.originalUri);throw e;}
      Keyboard.dismiss();
      setComposerFocused(false);
    } catch(e) {
      if(!controller.signal.aborted)Alert.alert("Камера",memoryErrorMessage(e),[{text:"Закрыть"}]);
    } finally {cameraController.current=null;setCameraBusy(false);}
  }
  const last=active?.rows.at(-1);
  const recovery=last?.photoAction ? last : undefined;
  const retryInput=recovery && active?.rows.slice().reverse().find(row=>row.role==="user");
  const lostPhoto=!!retryInput?.photoCount && active?.turnPhotos?.files.length!==retryInput.photoCount;
  const [photoState,setPhotoState]=useState<{id:string;action:"model"|"prepare"|"import"|"retry"}>();
  useFocusEffect(useCallback(()=>{
    setPhotoState(undefined);
    if(!profile || !recovery || lostPhoto)return;
    const controller=new AbortController();
    void photoSearchReadiness83(profile,controller.signal).then(({state:status})=>{
      if(!controller.signal.aborted)setPhotoState({id:recovery.id,action:
        status==="model_missing" ? "model" : status==="empty" ? "import" :
        status==="ready" || status==="partial" ? "retry" : "prepare"});
    }).catch(()=>{if(!controller.signal.aborted)setPhotoState({id:recovery.id,action:"prepare"});});
    return ()=>controller.abort();
  },[profile,recovery,lostPhoto]));
  useEffect(()=>()=>{confirming.current=null;},[profile,isFocused,active?.id]);
  const sendOrStop = (retryId?:string) => {
    if (busy) { if(!retryId)store.stop(); return; }
    if(confirming.current || !active || !profile || (retryId && dictating))return;
    // Never send a partial draft while a selected file is being decoded/ASR.
    if (pickingAttachment || cameraBusy || active?.deleting) return;
    if (!settings || !canSend) {setNotice("Подключите модель для работы с чатом.");return;}
    // Only a deliberate Send closes Gboard (not a pause in typing).
    Keyboard?.dismiss?.();
    setComposerFocused(false);
    setVoiceReset(n => n + 1);
    {
      const original=retryId ? active.rows.slice().reverse().find(row=>row.role==="user") : undefined;
      if(retryId && (!original || !canRetryTurn(active,retryId)))return;
      const submit=(approval?:Parameters<typeof store.send>[1])=>{
        if(retryId)return store.retry(settings,active.id,retryId,approval);
        if(example!==undefined){
          if(store.getSnapshot().activeId!==active.id || store.exampleText()!==example)return;
          store.setQuestion(example);
        }
        return store.send(settings,approval);
      };
      let plan;
      try {plan=planDocumentSynthesis((original ? original.attachments : active.attachments)||[],settings.model);}
      catch(e){setNotice((e as Error).message);return;}
      if(!plan){void submit();return;}
      if(plan.calls>MAX_MODEL_CALL_LIMIT){
        setNotice("Для анализа потребуется "+plan.calls+" обращений. Максимум за раз — "+MAX_MODEL_CALL_LIMIT+". Разделите документы.");
        return;
      }
      const selectedSettings=settings;
      const approvedPlan=plan;
      const token=Symbol();
      confirming.current=token;
      const close=()=>{if(confirming.current===token)confirming.current=null;};
      const current=()=>{
        const snapshot=store.getSnapshot();
        const reviewed=snapshot.conversations.find(c=>c.id===active.id);
        return confirming.current===token && localMemorySessionUnlocked() && snapshot.activeId===active.id &&
          reviewed && !reviewed.busy && !reviewed.deleting && (retryId
            ? canRetryTurn(reviewed,retryId) && reviewed.rows.includes(original!)
            : reviewed.question===active.question && reviewed.attachments===active.attachments);
      };
      void loadModelCallLimit(profile).then(limit=>{
        if(!current()){close();return;}
        const extra=approvedPlan.calls>limit;
        const process=()=>{
            if(!current()){close();return;}
            void Promise.all([loadDirectConnections(profile),loadModelCallLimit(profile)]).then(([saved,now])=>{
              if(confirming.current!==token)return;
              const recipient=saved.connections.find(c=>c.id===saved.activeId);
              if(!current() || limit!==now || !recipient || recipient.id!==settings.id ||
                recipient.provider!==settings.provider || recipient.baseUrl!==settings.baseUrl ||
                recipient.model!==settings.model || recipient.apiKey!==settings.apiKey){
                if(recipient)setSettings(recipient);
                setNotice("Условия изменились. Проверьте подключение, вопрос и файлы ещё раз.");
                return;
              }
              close();
              void submit(extra ? {approvalKey:approvedPlan.approvalKey,calls:approvedPlan.calls} : approvedPlan.approvalKey);
            }).catch(()=>{if(current())setNotice("Не удалось проверить подключение. Запрос не отправлен.");}).finally(close);
        };
        // Exceeding the saved limit is a question about cost, so it always stays.
        if(!extra && !needsTransferPrompt(profile,"document")){process();return;}
        Alert.alert(extra ? "Разово увеличить лимит?" : "Обработка больших документов",
          (extra ? "Обычный лимит — "+limit+". Для этого сообщения нужно "+approvedPlan.calls+". Настройки не изменятся.\n" : "")+
          "Модель: "+selectedSettings.model+" · "+selectedSettings.provider+" · "+hostOf(selectedSettings.baseUrl)+".\n"+
          "Файлов: "+approvedPlan.files+", символов: "+approvedPlan.textChars.toLocaleString("ru-RU")+".\n"+
          "План: "+approvedPlan.parts.length+" частей + итог, до "+approvedPlan.calls+
          " вызовов ИИ. Текст каждой части отправится выбранному провайдеру через сеть; "+
          "услуга может быть платной, точная стоимость зависит от его тарифов. "+
          "Оригинальные PDF/аудиофайлы не отправляются. Без согласия сеть не используется.",
          [{text:"Отмена",style:"cancel",onPress:close},{text:extra ? "Увеличить и обработать" : "Разрешить и обработать",onPress:process}],{cancelable:false});
      }).catch(()=>{close();setNotice("Не удалось проверить лимит обращений к ИИ. Документы не отправлены.");});
    }
  };
  /** H-SAVE1b is opt-in, never an automatic paid background summary. */
  const chooseDialogueSummary = (id: string) => {
    setSummaryLimit(null); setSummaryError(""); setSummaryScope("last10"); setSummaryId(id);
  };
  const summaryConversation = conversations.find(c => c.id === summaryId);
  const summary = useMemo(() => {
    if (!summaryConversation || !settings) return { error: "Диалог или подключение недоступны." };
    try {
      return { plan: planDialogueSummary(summaryConversation, summaryScope, settings.model, settings.provider) };
    } catch (e) { return { error: (e as Error).message }; }
  }, [summaryConversation, summaryScope, settings]);
  const createSummary = () => {
    const plan = summary.plan;
    if (!plan || !settings || summaryLimit === null || plan.calls > summaryLimit || !summaryId) return;
    setSummaryId(null);
    void store.summarizeForNote(summaryId, settings, plan.scope, plan.approvalKey)
      .then(locator => { if (store.getSnapshot().conversations.some(c => c.id === locator.conversationId))
        navigation.navigate("MemoryNote", {chatReply: locator}); })
      .catch(e => setNotice((e as Error).message));
  };
  /** Local-only action: no LLM call. The editor revalidates the IDs on Save. */
  const saveReplyToNotes = (rowId:string) => {
    const conversationId=active?.id;
    if(!conversationId)return;
    const locator={conversationId,rowId};
    try {
      // Validation is local/read-only; MemoryNote rechecks the locator on Save.
      prepareAssistantReplyNote(store.getSnapshot().conversations,locator);
      if (store.getSnapshot().activeId !== conversationId) return;
      navigation.navigate("MemoryNote",{chatReply:locator});
    } catch(e) { setNotice((e as Error).message); }
  };
  const openConnections = () => openSetup(navigation,"connect");
  // A short list can show just the bottom of a card. Keep the decision
  // together with its text in one keyboard-aware sheet in that case.
  const compactDraft = drafts.length > 0 && listViewportHeight > 0 && listViewportHeight < 210;
  // A receipt or a neighbouring draft can occupy precisely the old Save
  // target on the next frame. Ignore a second tap through that transition.
  const [saveGuard,setSaveGuard]=useState<{chatId:string;draftId:string;previous:Set<string>}>();
  useEffect(()=>{
    if(!saveGuard)return;
    const timeout=setTimeout(()=>setSaveGuard(undefined),500);
    return ()=>clearTimeout(timeout);
  },[saveGuard]);
  const guarding=saveGuard && saveGuard.chatId===active?.id ? saveGuard : undefined;
  const importing=useRef(false);
  useEffect(()=>{if(isFocused) importing.current=false;},[isFocused]);
  const firstWrite=useBeforeWrite();
  const draftActions = {
    t, savingDraft: active?.savingDraft || guarding?.draftId, draftError: active?.draftError,
    photosFor: (id:string) => store.draftPhotos(id),
    originals: (draft:ChatDraft) => {
      const source=store.originalCandidates(draft.id);
      return source?.draft===draft ? source.files.map(file=>({id:file.id,name:file.name,
        ...("folder" in file ? {folder:file.folder} : {})})) : [];
    },
    onPrivate: (id:string,value:boolean) => store.setDraftPrivate(id,value),
    onApprove: (draft: ChatDraft, includeOriginals?:boolean, documentIds?:string[]) => {
      if(!active || guarding)return;
      void firstWrite.guard(()=>{
      if(store.getSnapshot().activeId!==active.id)return;
      setSaveGuard({chatId:active.id,draftId:draft.id,previous:new Set(active.rows.map(row=>row.id))});
      void store.approve(draft,includeOriginals,documentIds);
      });
    },
    onChange: (id: string, value: string) => store.editDraft(id, value),
    onDropPerson: (id: string) => store.dropDraftPerson(id),
    onDismiss: (draft: ChatDraft) => store.dismiss(draft),
  };
  // Android 35 edge-to-edge does not reliably resize this screen above the IME on its own.
  // Keep the composer on screen with height avoidance; FlatList follows only finger gestures,
  // so the keyboard relayout must not be interpreted as a user scroll.
  return <KeyboardAvoidingView style={{ flex: 1, paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: keyboardOpen ? 0 : insets.bottom, backgroundColor: t.bg }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
    <StatusBar style={isFocused ? "light" : "auto"} />
    <ArtworkVisibility.Provider value={visuals}>
    <NebulaHomeHeader statusText={statusText} onHistory={() => setHistoryOpen(true)}
      onSettings={() => navigation.navigate("Settings")}
      onReview={compactDraft ? () => setEditingIds(drafts.map(d => d.id)) : undefined}
      showOrb={ready} orbPhase={orbPhase}
      newChatEnabled={newChatEnabled} onNewChat={() => store.create()} />
    <BottomSheet visible={attachmentMenu && isFocused && !!active && ready} title="Прикрепить"
      onClose={()=>setAttachmentMenu(false)}>
      {([
        ["photo","Фото","image","JPEG, PNG или WebP"],
        ["audio","Аудио","headphones","Прочитаю речь из записи"],
        ["document","Документ","file-text","PDF, текст или JSON"],
        ["all","Другое","folder","Все поддерживаемые форматы вместе"],
      ] as const).map(([category,title,icon,summary])=>
        <NebulaSettingRow key={category} title={title} icon={icon} summary={summary}
          disabled={busy || dictating || cameraBusy || pickingAttachment}
          onPress={()=>{
            setAttachmentMenu(false);
            if(!cameraController.current) void pickAttachment(category);
          }}/>)}
    </BottomSheet>
    {!ready ? <View style={{ padding: 20, gap: 12 }}>{!error ? <ActivityIndicator accessibilityLabel="Загрузка диалогов" /> : null}
      {error ? <NebulaAction icon="refresh-cw" label="Повторить загрузку" size="compact" onPress={() => void store.initialize()} /> : null}</View> : null}
    <View style={{ flex: 1 }}>
    {visuals.light ? <DialogueLight width={listWidth} height={listViewportHeight}
      phase={orbPhase} appearance={visuals.light} /> : null}
    <FlatList key={active?.id || "empty"} ref={viewport.list} data={rows} keyExtractor={item => item.viewKey}
      testID="chat-message-list" style={{ flex: 1 }} removeClippedSubviews={false}
      CellRendererComponent={ChatCell}
      onLayout={event => {
        setListWidth(Math.round(event.nativeEvent.layout.width));
        const nextHeight = Math.round(event.nativeEvent.layout.height);
        setListViewportHeight(previous => previous === nextHeight ? previous : nextHeight);
        viewport.onViewport(nextHeight);
      }}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="none"
      scrollEventThrottle={64}
      onScrollBeginDrag={() => { viewport.beginDrag(); Keyboard?.dismiss?.(); }}
      onScroll={event => viewport.onScroll(event.nativeEvent)}
      onScrollEndDrag={event => viewport.endDrag(event.nativeEvent)}
      onMomentumScrollBegin={viewport.beginDrag}
      onMomentumScrollEnd={event => viewport.endDrag(event.nativeEvent)}
      onContentSizeChange={viewport.onContent}
       onScrollToIndexFailed={viewport.onScrollToIndexFailed}
      contentContainerStyle={{ padding: nebulaSpacing.md, paddingBottom: active?.drafts.length ? nebulaSpacing.xs : nebulaSpacing.md, gap: nebulaSpacing.sm, flexGrow: 1 }}
      ListEmptyComponent={<ChatEmptyState ready={ready} needsSetup={needsSetup} busy={busy}
        orbPhase={orbPhase} artworkSize={artworkSize} t={t} onOpenConnections={openConnections} />}
      renderItem={({ item }) => <ChatRowView translucent={visuals.translucent}
        item={item} t={t}
        photoRecovery={item.photoAction && item.id===recovery?.id ? lostPhoto ? "missing" :
          photoState?.id===item.id ? photoState.action : "checking" : undefined} profile={profile} photoResultCount={photoResultCount}
        ready={ready} busy={busy} canSend={canSend} settings={settings}
        movingRowId={active?.movingRowId}
        onSaveReply={saveReplyToNotes}
        receiptDisabled={Boolean(guarding && !guarding.previous.has(item.id))}
        onOpenNote={(noteId, photoAttachmentId,eventSource) => navigation.navigate("MemoryNote",
          {entityId:noteId, fromChat:true, ...(eventSource?{eventSource}:{}), ...(photoAttachmentId ? {photoAttachmentId} : {})})}
        onRetryRequest={active && settings && (item.error || item.photoAction) && canRetryTurn(active, item.id)
          ? () => sendOrStop(item.id) : undefined}
        onPhotoAction={action => action === "import" ? navigation.navigate("MemoryImport", {source:"photo"}) : navigation.navigate("PhotoSearchSettings")}
        onConfirmProposal={(rowId,target,ids,place) => {
          const confirm=()=>store.confirmProposal(rowId,settings || undefined,ids,target,place);
          if(place!=="disk"){void confirm();return;}
          // Without a connection the button leads to it. The card stays in the chat.
          void inspectDisk(profile).then(disk=>disk.connected ? confirm() : navigation.navigate("SettingsDetail",{topic:"disk"}),
            ()=>setNotice("Не удалось прочитать настройки Яндекс Диска."));
        }}
        onDismissProposal={(rowId,target) => store.dismissProposal(rowId,target)}
        onUndoProposal={(rowId,target) => { void store.undoProposal(rowId,target); }}
        onOpenHistory={source=>{void store.openSource(source);}}
        onOpenSource={url => { void Linking.openURL(url).catch(() => setNotice("Не удалось открыть ссылку.")); }}
      />}
      ListFooterComponent={<>
        {active?.webSent?.map((sent,i) => <Text key={i} selectable accessibilityLiveRegion="polite"
          style={{color:t.muted,fontSize:13,lineHeight:19}}>
          {(sent.kind === "read" ? "Страница открыта через " : sent.kind === "photo" ? "Снимок для поиска отправлен в " : "Запрос отправлен в ") +
            SEARCH_SERVICE[sent.provider] + (sent.value ? ": " + sent.value : "")}
        </Text>)}
        {compactDraft || editing.length ? null :
          <ChatDraftFooter drafts={drafts} {...draftActions} onEdit={id => setEditingIds([id])} />}
      </>}
    />
    {viewport.showJumpToLatest ? <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: nebulaSpacing.sm, zIndex: 4, alignItems: "center" }}>
      <Pressable testID="chat-jump-to-latest" accessibilityRole="button"
        accessibilityLabel="К последнему сообщению" accessibilityHint="Прокрутить чат к последнему сообщению"
        onPress={viewport.jumpToLatest}
        style={{ paddingHorizontal: nebulaSpacing.md, minWidth: nebulaTouch.minimum, minHeight: nebulaTouch.minimum,
          justifyContent: "center", alignItems: "center",
          borderRadius: 20, borderWidth: 1, borderColor: t.line, backgroundColor: t.panel,
          elevation: 6, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } }}>
        <Text style={{ color: t.accent, fontSize: 12 }}>↓ К последнему</Text>
      </Pressable>
    </View> : null}
    </View>
    {calendarReview ? <CalendarUndoSheet visible={isFocused} review={calendarReview} /> : null}
    {sourcePreview ? <BottomSheet visible={isFocused} title="Исходное сообщение" onClose={()=>store.closeSource()}>
      <Text style={{color:t.muted,fontSize:14}}>
        {sourcePreview.source.role==="user" ? "Вы" : "Помощник"} · Дата сообщения неизвестна
      </Text>
      <Text selectable style={{color:t.text,fontSize:16,lineHeight:23}}>{sourcePreview.text ?? "Проверяю источник…"}</Text>
    </BottomSheet> : null}
    {transferApproval ? <BottomSheet visible={isFocused} title={transferApproval.kind === "file" ? "Прочитать файл с Диска?" : transferApproval.kind === "photos" ? "Показать фото модели?" : transferApproval.kind === "photo" ? "Поиск по снимку" : "Поиск в интернете"} onClose={() => transferApproval.decide(false)}>
      {(transferApproval.searchNumber ?? 0)>1 ? <Text style={{color:t.secondary}}>
        Поисковый запрос №{transferApproval.searchNumber} по этому сообщению. Для новой формулировки нужно отдельное разрешение.
      </Text> : null}
      <Text style={{color:t.text, fontSize:16, lineHeight:22}}>
        {transferApproval.kind === "file"
          ? "Модель получит содержимое этого файла с Яндекс Диска для ответа на текущее сообщение."
          : transferApproval.kind === "photos" && transferApproval.saved
          ? "Модель получит сохранённые снимки из этой записи для одного запроса."
          : transferApproval.kind === "photos"
          ? "Модель получит снимки из этого сообщения для одного запроса. Для поиска похожих фото на телефоне передача не требуется."
          : transferApproval.kind === "photo"
          ? "Отправить этот снимок" + (transferApproval.note ? " из записи «" + transferApproval.note + "»" : "") + " в " + SEARCH_SERVICE[transferApproval.provider] + " для поиска похожих изображений? Поиск может быть платным. Место и время съёмки из копии удаляются."
          : "Отправить " + (transferApproval.kind === "read" ? "ссылку для чтения" : "поисковый запрос") +
            " в " + SEARCH_SERVICE[transferApproval.provider] + "?"}
      </Text>
      {transferApproval.kind === "photo" && transferApproval.photo ? <Image accessibilityLabel="Снимок для поиска" resizeMode="contain"
        source={{uri:"data:" + transferApproval.photo.mime + ";base64," + transferApproval.photo.data}}
        style={{width:"100%", height:220, borderRadius:12, backgroundColor:t.soft}} /> : null}
      {transferApproval.value ? <Text selectable style={{color:t.text, fontSize:16, lineHeight:22, backgroundColor:t.soft, padding:12, borderRadius:12}}>
        {transferApproval.value}
      </Text> : null}
      <NebulaAction label="Отправить один раз"
        onPress={() => transferApproval.decide(true)} />
      <NebulaAction label={transferApproval.kind === "file" ? "Продолжить без файла" : transferApproval.kind === "photos" ? "Продолжить без фото" : "Продолжить без интернета"} onPress={() => transferApproval.decide(false)} />
    </BottomSheet> : null}
    <BottomSheet visible={editing.length > 0} title={editing.length > 1 ? "Проверить записи" : "Изменить запись"} onClose={() => {
      setEditingIds([]);
      void store.checkpoint("active").catch(() => {});
    }}>
      <ChatDraftFooter drafts={editing} {...draftActions} />
    </BottomSheet>
    {error || notice || historyNotice ? <View style={{ paddingHorizontal: 16, paddingVertical: 6 }}>
      <View style={{flexDirection:"row",alignItems:"center",gap:8}}>
        <Text accessibilityRole="alert" style={{ flex:1,color: error || notice ? t.err : t.muted }}>{error || notice || historyNotice}</Text>
        {notice || (error && ready && !historyUnsaved) ? <Pressable accessibilityRole="button" accessibilityLabel="Закрыть сообщение об ошибке"
          onPress={() => error && ready && !historyUnsaved ? store.dismissError() : setNotice("")}
          style={{minWidth:48,minHeight:48,justifyContent:"center",alignItems:"center"}}>
          <Feather name="x" size={18} color={t.secondary}/>
        </Pressable> : null}
      </View>
      {error && historyUnsaved && ready ? <NebulaAction icon="refresh-cw" label="Повторить сохранение истории"
        onPress={() => void store.checkpoint().catch(() => {})} /> : null}</View> : null}
    {needsSetup && ready && active?.rows.length ? <View style={{paddingHorizontal:nebulaSpacing.md}}>
      <NebulaAction icon="settings" label="Настроить подключение модели"
        accessibilityLabel="Добавьте модель в настройках подключений" onPress={() => openConnections()} />
    </View> : null}
    {isFocused && !busy && !error && !notice && !historyNotice && !transferApproval && !calendarReview && !sourcePreview &&
      !preview && !historyOpen && !attachmentMenu && !firstWrite.sheet && !editing.length && active && !active.draftError && <>
      {active.setup && last?.id===active.setup.rowId?
        <SetupSuggestion destination={active.setup.feature} current={()=>{
          const live=store.getSnapshot();
          return live.activeId===active.id && live.conversations.find(c=>c.id===active.id)?.rows.at(-1)?.id===last.id;
        }}/>:
        active.attachments?.some(f=>f.kind==="image")?<Hint key="photo" id="photo"/>:
        last?.role==="info" && last.memory?.some(m=>m.via==="assistant")?<Hint key="saved" id="saved" local={needsSetup}/>:
        recovery && (photoState?.action==="model" || photoState?.action==="prepare")?<Hint key="photos" id="photos"
          action={()=>navigation.push("SettingsDetail",{topic:"photos"})}/>:
        null}
    </>}
    {firstWrite.sheet}
    <ChatComposer t={t}
      pickingAttachment={pickingAttachment} audioPreparing={audioPreparing}
      draftPhotos={draftPhotos} photoPrompt={photoPrompt} failedFiles={failedFiles}
      ready={ready} busy={busy} dictating={dictating} cameraBusy={cameraBusy}
      attachments={active?.attachments}
      question={question} example={isFocused && !!example} activeId={active?.id} voiceReset={voiceReset}
      showTinyASRImprove={showTinyASRImprove} normalizationBusy={normalization.busy}
      normalizationNormalized={Boolean(normalization.normalized)}
      normalizationAlternate={Boolean(normalization.alternate)}
      canSend={canSend} settings={settings}
      onDismissPhotos={active?.turnPhotos && !busy && !draftPhotos
        ? () => store.dismissPhotos(active.id) : undefined}
      onCancelAttachmentPreparation={cancelAttachmentPreparation}
      folderFor={id=>store.documentFolder(id)}
      onImportFile={()=>navigation.navigate("MemoryImport",{source:"file"})}
      onPickAttachment={() => {
        if(cameraController.current || busy || dictating || pickingAttachment)return;
        if((active?.attachments?.length || 0)>=MAX_CHAT_FILES){
          setNotice("Уже прикреплено 3 файла. Нажмите «Убрать» у ненужного вложения.");return;
        }
        Keyboard.dismiss();
        setAttachmentMenu(true);
      }}
      onDismissFailure={dismissFailure}
      onPreview={setPreviewId}
      onRemoveAttachment={id => { try {
        setNotice("");
        if (active) store.setAttachments(active.id, active.attachments!.filter(f => f.id !== id));
        if (previewId === id) setPreviewId(null);
      } catch (e) { setNotice((e as Error).message); } }}
      onQuestionChange={value => store.setQuestion(value)}
      onClearQuestion={() => { normalization.reset(); setVoiceReset(n => n + 1); }}
      onFocusChange={focused => { setComposerFocused(focused); if (!focused) store.flushDraft(); }}
      onCaptureCamera={() => { void captureToDraft(); }}
      onVoiceChange={value => { if (store.getSnapshot().activeId === active?.id) store.setQuestion(value); }}
      onVoiceError={setNotice}
      onVoiceSetup={() => { Keyboard.dismiss(); navigation.navigate("SettingsDetail", { topic: "voice" }); }}
      onDownloads={() => { Keyboard.dismiss(); navigation.navigate("SettingsDetail", { topic: "offline" }); }}
      onVoiceBegin={() => { normalization.reset(); setNotice(""); }}
      onVoicePhaseChange={setVoicePhase}
      onToggleNormalization={() => { void normalization.toggle(settings); }}
      onSendOrStop={()=>sendOrStop()}
    />
    <ChatAttachmentPreview file={preview} onClose={()=>setPreviewId(null)}/>
    <BottomSheet visible={Boolean(summaryId)} title="Итог диалога" onClose={() => setSummaryId(null)}>
      {summary.plan && summary.plan.totalRows <= 10 ? null :
        <NebulaAction icon="list" size="compact" label={summaryScope === "all" ? "Выбрать последние 10 сообщений" : "Выбрать весь диалог"}
          onPress={() => setSummaryScope(summaryScope === "all" ? "last10" : "all")} />}
      {summary.plan ? <View style={{gap:8}}>
        <Text style={{color:t.text, fontWeight:"700"}}>
          {summary.plan.includedRows === summary.plan.totalRows ? "Весь диалог" : "Последние 10 сообщений"}
        </Text>
        <Text style={{color:t.text}}>Сообщений: {summary.plan.includedRows} из {summary.plan.totalRows} · {summary.plan.source.length.toLocaleString("ru-RU")} символов</Text>
        <Text style={{color:t.secondary}}>{settings?.provider} · {settings?.model}{"\n"}Обращений к модели: до {summary.plan.calls}. Лимит: {summaryLimit ?? "…"}.</Text>
        <Text style={{color:t.muted}}>Модель получит текст переписки без оригиналов файлов. Возможна оплата. Итог откроется в черновике.</Text>
      </View> : null}
      {summary.error || summaryError ? <Text accessibilityRole="alert" style={{color:t.err}}>{summary.error || summaryError}</Text> : null}
      {summary.plan && summaryLimit !== null && summary.plan.calls > summaryLimit ?
        <Text style={{color:t.err}}>Превышен лимит обращений к модели.</Text> : null}
      <NebulaAction icon="check" label="Создать итог" variant="primary"
        disabled={!summary.plan || summaryLimit === null || summary.plan.calls > summaryLimit || summaryConversation?.busy}
        onPress={createSummary} />
      <NebulaAction icon="x" label="Отмена" size="compact" onPress={() => setSummaryId(null)} />
    </BottomSheet>
    <ConversationHistorySheet onToggleHistory={c=>void store.toggleHistoryExclusion(c.id)}
      visible={historyOpen} conversations={historyChats} newChatEnabled={newChatEnabled} activeId={active?.id}
      onClose={() => setHistoryOpen(false)}
      onSelect={(c, rowId) => {
         setHistoryTarget(rowId ? { conversationId: c.id, rowId } : null);
         store.select(c.id);
         setHistoryOpen(false);
       }}
      onSummary={c => {store.select(c.id);setHistoryOpen(false);chooseDialogueSummary(c.id);}}
      onDelete={c => Alert.alert("Удалить диалог?", c.title, [
        { text: "Отмена", style: "cancel" },
        { text: "Удалить", style: "destructive", onPress: () => void store.remove(c.id) },
      ])}
      onNewChat={() => { store.create(); setHistoryOpen(false); }}
    />
    </ArtworkVisibility.Provider>
  </KeyboardAvoidingView>;
}

