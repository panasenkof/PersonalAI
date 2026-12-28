import { MAX_NOTE_BODY_CHARS } from "../local-memory/note-limits";
import { AppendNoteAttachments } from "../media/AppendNoteAttachments";
import { Hint } from "../setup/Hint";
import { useNavigation, usePreventRemove, useRoute } from "@react-navigation/native";
import type { RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useHeaderHeight } from "@react-navigation/elements";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useProfile } from "../profile/ProfileContext";
import { BottomSheet } from "../components/BottomSheet";
import { NebulaConfirmSheet } from "../components/NebulaConfirmSheet";
import { MarkdownText } from "../components/Markdown";
import { NoteAiEditor } from "../components/NoteAiEditor";
import { mayEditNoteText, type NoteDraft } from "../direct-agent/edit-note";
import { useDirectChat } from "../direct-agent/ChatContext";
import { MemoryCover } from "../media/MemoryCover";
import { VoiceInput } from "../components/VoiceInput";
import { localMemoryRepository } from "../local-memory/repository";
import type { SqliteMemoryRepository } from "../local-memory/repository";
import { MemoryConflictError } from "../local-memory/types";
import type { NoteSelection } from "../local-memory/note-actions";
import type { CollectionRecord, EntityRecord } from "../local-memory/types";
import { localMemorySessionUnlocked, onLocalMemorySessionChange } from "../local-memory/storage";
import { noteSourcePassage, type OpenedSource } from "./noteSourcePassage";
import { memoryErrorMessage } from "../local-memory/errors";
import { enrichable } from "../local-memory/enrichment-policy";
import { noteText, splitNoteText, type NoteText } from "../local-memory/note-text";
import { ensureSections } from "../local-memory/sections";
import { indexTermsAvailable, scheduleIndexTerms } from "../direct-agent/enrich-runner";
import { schedulePhotoIndex } from "../media/photo-index-runner";
import { scheduleVectors } from "../media/vector-runner";

import type { RootStackParams } from "../navigation";
import { File } from "expo-file-system";
import { attachmentsForEntity, materializeAttachment, savedOriginalRevision, applyRecognitionCandidate, removeNoteAttachment } from "../media/attachments";
import type { Attachment } from "../media/attachments";
import { noteWithoutFile } from "../media/batch-recognition";
import type { NoteAccess } from "../local-memory/repository";
import { readFile, type FileReading } from "../media/extract";
import { readerLabel } from "../media/producers";
import { maySendOriginalToProvider } from "../media/recognitionPolicy";
import { pendingAttachmentText } from "../media/saved-text";
import { AttachmentView } from "../media/AttachmentView";
import { attachmentPreviewKind } from "../media/attachmentPresentation";
import { useTheme } from "../theme";
import { nebulaRadii, nebulaSpacing, nebulaTouch, nebulaTypography } from "../design/nebula/tokens";
import { memoryNoteHasPhoto, memoryDisplayTitle } from "../design/nebula/memoryNotePresentation";
import { NoteEditorSection } from "../design/nebula/NoteEditorSection";
import { NoteReadPreview } from "../design/nebula/NoteReadPreview";
import { noteReadExcerpt } from "../design/nebula/noteReadExcerpt";
import { SourceProvenanceCard } from "../design/nebula/SourceProvenanceCard";
import { describeSourceProvenance } from "../media/source-provenance";
import { NebulaAction } from "../design/nebula/components";
import { PrivateSwitch } from "../components/PrivateSwitch";

/** Longer notes open as an excerpt: rendering all of their markup at once is slow. */
const FULL_TEXT_CHARS = 4000;

export function MemoryNoteScreen() {
  const t = useTheme(); const insets = useSafeAreaInsets(); const headerHeight = useHeaderHeight();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParams>>();
  const route = useRoute<RouteProp<RootStackParams, "MemoryNote">>();
  const profile = useProfile();
  const { store: chatStore } = useDirectChat();
  const sourceAtOpen = useRef<{profile:string;body:string;kind:"assistant_reply"|"dialogue_summary"}|null>(null);
  const activeProfile = useRef(profile); activeProfile.current = profile;
  const extraction = useRef<AbortController | null>(null);
  const repeatRequest = useRef(0);
  const sourceLock = useRef(0);
  useEffect(() => { const off = onLocalMemorySessionChange(unlocked => { if (!unlocked) { sourceLock.current++; extraction.current?.abort(); repeatRequest.current++; setCandidate(null); setLeaveOpen(false); setTrashTarget(null); setRemoving(null); } }); return () => { off(); extraction.current?.abort(); }; }, []);
  const repository = useRef<SqliteMemoryRepository | null>(null); const alive = useRef(true); const pending = useRef(false);
  const loadSequence = useRef(0);
  /** The text shows a cursor. Reading and editing are the same card. */
  const [typing, setTyping] = useState(false);
  const [aiField, setAiField] = useState<"body" | "extracted" | null>(null);
  const aiOpen = aiField !== null;
  const [trashTarget, setTrashTarget] = useState<NoteSelection | null>(null);
  /** One file waiting for the confirmation; `only`: the note is nothing but this file. */
  const [removing, setRemoving] = useState<{ file: Attachment; version: number; only: boolean; text: "none" | "removed" | "kept" } | null>(null);
  const [trashBatch, setTrashBatch] = useState<string | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [beforeAi, setBeforeAi] = useState<{ text: string; title: string; extracted: string } | null>(null);
  const closeAi = useCallback(() => setAiField(null), []);
  const [selected, setSelected] = useState<EntityRecord | null>(null);
  const [collections, setCollections] = useState<CollectionRecord[]>([]);
  const [collectionId, setCollectionId] = useState(route.params?.collectionId);
  // The person sees one text. The title is kept for search and never shown on its own.
  const [title, setTitle] = useState(""); const [text, setText] = useState("");
  const [shown, setShown] = useState<NoteText>({ text: "", titleShown: false });
  const [modelKeepsTitle, setModelKeepsTitle] = useState(false);
  const aiTitled = useRef(false);
  const [extractedText, setExtractedText] = useState("");
  const [readingTask,setReadingTask] = useState<ReturnType<typeof pendingAttachmentText>>();
  const reading = Boolean(readingTask && selected && readingTask.profile===profile &&
    readingTask.id===selected.id && readingTask.version===selected.record_version);
  // A read never blocks navigation. Only refresh the original revision, and
  // preserve a draft edited while the device was still reading its files.
  useEffect(()=>{
    if (!reading || !selected || !readingTask) return;
    let subscribed=true;
    void readingTask.done.then(updated=>{
      if (!subscribed || !alive.current || activeProfile.current!==profile) return;
      setReadingTask(undefined);
      if (!updated || updated.id!==selected.id || !localMemorySessionUnlocked()) return;
      setExtractedText(old=>old===String(selected.payload.extracted_text||"")
        ? String(updated.payload.extracted_text||"") : old);
      setSelected(updated);
      setLinkedSource(undefined);
    });
    return ()=>{subscribed=false;};
  },[reading,readingTask,selected,profile]);
  function attachmentsSaved(updated:EntityRecord) {
    if (!profile || !alive.current || activeProfile.current!==profile) return;
    setReadingTask(pendingAttachmentText(profile,updated.id));
    setSelected(updated); setBeforeAi(null); scheduleIndexTerms(profile); scheduleVectors(profile);
  }
  // Temporary candidate only: no new persisted version/table or duplicate original.
  const [candidate, setCandidate] = useState<(FileReading & {
    attachment: Attachment; sourceVersion: string; recordVersion: number;
  }) | null>(null);
  const [access, setAccess] = useState<NoteAccess>();
  const [loading, setLoading] = useState(true); const [working, setBusy] = useState(false);
  const [attachmentBusy, setAttachmentBusy] = useState(false); const [attachmentDraft, setAttachmentDraft] = useState(false);
  const busy = working || attachmentBusy; const [error, setError] = useState("");
  const [retry, setRetry] = useState(0); const [leaving, setLeaving] = useState(false);
  const [fileContentOpen, setFileContentOpen] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [linkedSource,setLinkedSource]=useState<OpenedSource>();
  const baseline = useRef({ title: "", collectionId: route.params?.collectionId });
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setKeyboardOpen(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const chosenSection = collections.find(c => c.id === collectionId);
  const sectionPrivate = Boolean(chosenSection && chosenSection.sensitivity !== "standard");
  const savedPrivate = Boolean(selected && (!["inherit", "standard"].includes(selected.sensitivity) ||
    collections.find(c => c.id === selected.collection_id)?.sensitivity !== "standard"));
  const isPrivate = sectionPrivate || (access ? access === "private" : savedPrivate);
  // A string rule only: which part of the text is the title, or whether it stays hidden.
  const parts = splitNoteText(text, { title, payload: selected?.payload ?? {}, kind: selected?.kind }, shown, modelKeepsTitle);
  const textChanged = text !== shown.text || title !== baseline.current.title;
  const extractedChanged = extractedText !== String(selected?.payload.extracted_text || "");
  const dirty = access !== undefined || extractedChanged || textChanged || collectionId !== baseline.current.collectionId;
  const changeText = (value: string) => { aiTitled.current = false; setBeforeAi(null); setText(value); };
  usePreventRemove(!leaving && (busy || dirty || voiceActive || attachmentDraft), ({ data }) => {
    if (busy || voiceActive) { setError("Дождитесь завершения сохранения или диктовки."); return; }
    setLeaveOpen(true);
  });
  useEffect(() => { if (leaving) navigation.goBack(); }, [leaving, navigation]);
  useEffect(() => {
    setTrashTarget(null); setRemoving(null); setTrashBatch(null);
    const sequence = ++loadSequence.current;
    const openedAtLock=sourceLock.current;
    setSelected(null); setLinkedSource(undefined);
    const stillCurrent = () => alive.current && loadSequence.current === sequence && activeProfile.current === profile;
    alive.current = true; setLoading(true); setAiField(null); setError(""); setFileContentOpen(false); setTyping(!route.params?.entityId); repeatRequest.current++; setCandidate(null);
    void (async () => {
      if (!profile) throw new Error("profile_missing");
      const db = await localMemoryRepository(profile);
      const sections = await ensureSections(db);
      const task = route.params?.entityId ? pendingAttachmentText(profile,route.params.entityId) : undefined;
      const note = route.params?.entityId ? await db.entity(route.params.entityId) : null;
      if (route.params?.entityId && !note) throw new Error("Запись не найдена.");
      if (route.params?.chatReply && route.params?.entityId) throw new Error("Нельзя одновременно открыть существующую запись и ответ ИИ.");
      // Resolve from the encrypted store AFTER opening the user profile.
      // Never copy the private response body into navigation parameters.
      const fromChat = route.params?.chatReply
        ? await chatStore.prepareReplyNote(route.params.chatReply)
        : null;
      if (!stillCurrent()) return;
      const link=route.params?.eventSource;
      const initialTitle = note?.title || fromChat?.title || "";
      const initialBody = fromChat?.body || "";
      const initialCollection = note?.collection_id || route.params?.collectionId ||
        (fromChat ? sections.find(c => c.slug === "notes")?.id : undefined);
      const available = await indexTermsAvailable(profile);
      const keeps = available && (note ? enrichable(note, sections) :
        !initialCollection || sections.find(c => c.id === initialCollection)?.sensitivity === "standard");
      const initialText = note ? noteText(note, keeps) : { text: initialBody, titleShown: false };
      if (!stillCurrent()) return;
      // Publish neither the parent nor its actions while a source is being
      // resolved. Check both versions and the folder path after all awaits.
      if (link) {
        const opened=await noteSourcePassage(profile,db,note,link);
        if (!stillCurrent()) return;
        if (sourceLock.current!==openedAtLock || !localMemorySessionUnlocked())
          throw new Error(link.range ? "Фрагмент изменился или больше недоступен." : "Запись изменилась или больше недоступна.");
        setLinkedSource(opened);
      }
      sourceAtOpen.current = fromChat ? {profile,body:fromChat.body,kind:fromChat.provenance.kind} : null;
      setReadingTask(note && task?.version===note.record_version ? task : undefined);
      repository.current = db; setCollections(sections); setSelected(note); setExtractedText(String(note?.payload.extracted_text || "")); setAccess(undefined);
      baseline.current = { title: initialTitle, collectionId: initialCollection };
      aiTitled.current = false; setModelKeepsTitle(keeps); setShown(initialText);
      setTitle(initialTitle); setText(initialText.text); setCollectionId(initialCollection);
    })().catch(e => { if (stillCurrent()) setError(memoryErrorMessage(e)); }).finally(() => { if (stillCurrent()) setLoading(false); });
    return () => { loadSequence.current++; alive.current = false; repository.current = null; };
  }, [profile, chatStore, route.params?.entityId, route.params?.collectionId,
    route.params?.chatReply?.conversationId, route.params?.chatReply?.rowId, route.params?.eventSource, retry]);
  const run = useCallback(async (work: (db: SqliteMemoryRepository) => Promise<void>) => {
    if (!repository.current || pending.current) return;
    pending.current = true; setBusy(true); setError("");
    try { await work(repository.current); }
    catch (e) { if (alive.current) setError(e instanceof MemoryConflictError ? "Запись изменилась. Откройте её заново перед сохранением." : memoryErrorMessage(e)); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  }, []);
  // Pin the confirmation to the revision visible when the sheet opened.
  const canTrash = Boolean(selected && selected.id === route.params?.entityId &&
    selected.domain === "notes" && ["active", "archived"].includes(selected.record_status) &&
    !loading && !busy && !dirty && !attachmentDraft && !reading &&
    !candidate && !voiceActive && profile);
  const viewSequence = loadSequence.current, viewLock = sourceLock.current;
  const sameView = () => alive.current && loadSequence.current === viewSequence &&
    activeProfile.current === profile && sourceLock.current === viewLock && localMemorySessionUnlocked();
  const trashOpenedNote = () => {
    setTrashTarget(null);
    if (!canTrash || !trashTarget || !selected || trashTarget.id !== selected.id ||
        trashTarget.record_version !== selected.record_version || !sameView()) return;
    void run(async db => {
      const batch = await db.changeNotes("trash", [trashTarget]);
      if (!sameView()) return;
      // The cited version is now stale. Keep only the operation receipt on
      // screen. Reopening the link must still go through noteSourcePassage.
      setLinkedSource(undefined);
      setTrashBatch(batch);
    });
  };
  const save = () => run(async db => {
    if (voiceActive) throw new Error("Завершите диктовку перед сохранением.");
    if (textMissing) throw new Error("Введите текст записи.");
    const lock=sourceLock.current,sequence=loadSequence.current;
    const active=()=>alive.current && activeProfile.current===profile && repository.current===db &&
      sequence===loadSequence.current && sourceLock.current===lock && localMemorySessionUnlocked();
    let collection = collectionId;
    if (!collection) {
      const all = await db.listCollections();
      let notes = all.find(c => c.slug === "notes");
      if (!notes) notes = await db.createCollection({ name: "Заметки", slug: "notes", sensitivity: "standard" });
      collection = notes.id;
    }
    // Re-check source identity and current profile before writing a source-backed
    // copy. The existing SQLCipher writer is the only note write path.
    const fromChat = route.params?.chatReply && !selected
      ? await chatStore.prepareReplyNote(route.params.chatReply)
      : null;
    if (route.params?.chatReply && !selected &&
      (activeProfile.current !== profile || sourceAtOpen.current?.profile !== profile ||
       !fromChat || sourceAtOpen.current?.body !== fromChat.body))
      throw new Error("Исходный ответ или профиль изменился. Откройте ответ из диалога заново.");
    const { body, check } = parts;
    // An untouched reply keeps the name the chat gave it.
    const finalTitle = fromChat && !textChanged ? title : parts.title;
    const kept = { ...selected?.payload };
    if (textChanged) delete kept.title_check;
    const payload:Record<string,unknown>=selected ? {
      ...kept,
      ...(textChanged ? { body } : {}),
      ...(textChanged && finalTitle !== selected.title ? { title: finalTitle } : {}),
      // The background request that picks search words will also compare the hidden title with the new text.
      ...(textChanged && check && !aiTitled.current ? { title_check: true } : {}),
      ...(extractedChanged?{extracted_text:extractedText}:{}),
    } : { type: "note", title: finalTitle,
      // H-SAVE1a preserves Markdown and its trailing newlines exactly;
      // ordinary hand-written notes retain the established trim behavior.
      body: fromChat ? body : body.trim(), extracted_text: extractedText.trim(),
      ...(fromChat && textChanged && check && !aiTitled.current ? { title_check: true } : {}),
      ...(fromChat ? { chat_origin: { ...fromChat.provenance, label: fromChat.provenance.kind === "dialogue_summary" ? "Итог диалога" : "Ответ ИИ",
        savedAt: new Date().toISOString() } } : {}) };
    if (selected) {
      if (dirty) {
        await db.reviseEntity(selected.id, selected.record_version, payload,
          access ? access === "private" ? "Запись стала личной" : "Запись больше не личная" : beforeAi ? "Подтверждённая правка ИИ" : "Редактирование записи",
          collection, access, undefined,
          {active,source:route.params?.eventSource ??
            (route.params?.fromChat?{id:selected.id,version:selected.record_version}:undefined)});
        if(!active())return;
      }
    } else {
      await db.createEntity({ collection_id: collection, domain: "notes", title: finalTitle, payload,
        sensitivity: access === "private" ? "sensitive" : "inherit", source_kind: "user", source_ref: "device" });
    }
    if (profile) { scheduleIndexTerms(profile); scheduleVectors(profile); if (access === "open") schedulePhotoIndex(profile); }
    if (alive.current) setLeaving(true);
  });
  const openPhotoOriginal = () => {
    if (!selected || !profile || busy || !localMemorySessionUnlocked()) return;
    const noteId = selected.id;
    void attachmentsForEntity(profile, noteId).then(files => {
      if (!alive.current || activeProfile.current !== profile || !localMemorySessionUnlocked()) return;
      const image = files.find(file => attachmentPreviewKind(file) === "image");
      if (image) navigation.push("MemoryNote", { entityId: noteId, photoAttachmentId: image.id, fromChat: route.params?.fromChat });
      else setError("Оригинал фотографии не найден.");
    }).catch(e => { if (alive.current && activeProfile.current === profile) setError(memoryErrorMessage(e)); });
  };
  /** The new text is only a candidate: nothing changes until the owner accepts it. */
  const rerunAttachment = (attachment: Attachment) => {
    if (!selected || !profile || activeProfile.current !== profile || busy || reading || dirty || selected.record_status !== "active") return;
    const note = selected, request = ++repeatRequest.current;
    const currentRequest = () => alive.current && activeProfile.current === profile &&
      request === repeatRequest.current && localMemorySessionUnlocked();
    void run(async db => {
      setCandidate(null);
      const unchanged = async () => {
        const now = await db.entity(note.id);
        if (!now || now.record_version !== note.record_version || now.record_status !== "active")
          throw new MemoryConflictError("stale_memory_version");
        return now;
      };
      await unchanged();
      const aborter = new AbortController();
      extraction.current = aborter;
      let uri = "";
      try {
        const sourceVersion = await savedOriginalRevision(profile, attachment);
        uri = await materializeAttachment(profile, attachment, aborter.signal);
        const read = await readFile(profile, { uri, name: attachment.name, mimeType: attachment.mime }, aborter.signal, async () => {
          const now = await unchanged();
          const section = (await db.listCollections()).find(c => c.id === now.collection_id);
          return currentRequest() && maySendOriginalToProvider(now.sensitivity, section?.sensitivity);
        });
        if (!aborter.signal.aborted && currentRequest())
          setCandidate({ ...read, attachment, sourceVersion, recordVersion: note.record_version });
      } finally {
        if (extraction.current === aborter) extraction.current = null;
        if (uri) { try { const file = new File(uri); if (file.exists) file.delete(); } catch { /* Lock may purge cache first. */ } }
      }
    });
  };
  const acceptCandidate = () => void run(async db => {
    if (!profile || activeProfile.current !== profile || !selected || !candidate) return;
    if (dirty || candidate.recordVersion !== selected.record_version)
      throw new MemoryConflictError("stale_memory_version");
    const updated = await applyRecognitionCandidate(db,{
      note:selected,attachment:candidate.attachment,
      expectedSourceVersion:candidate.sourceVersion,text:candidate.text,
      producer:candidate.producer,
      segments:candidate.segments,pdfCoverage:candidate.pdfCoverage,
    });
    if (alive.current) {
      setSelected(updated); setExtractedText(String(updated.payload.extracted_text || "")); setCandidate(null);
      scheduleIndexTerms(profile); scheduleVectors(profile);
    }
  });
  const recognize = !busy && !reading && !dirty && selected?.record_status === "active" ? rerunAttachment : undefined;
  const live = selected ? ["active", "archived"].includes(selected.record_status) : false;
  const canRemove = Boolean(live && !busy && !reading && !dirty && !voiceActive && !attachmentDraft);
  const askRemove = canRemove && selected ? (file: Attachment, all: Attachment[]) => setRemoving({ file, version: selected.record_version,
    only: all.length === 1 && !text.trim() && !selected.payload.source_url, text: noteWithoutFile(selected, all, file).text }) : undefined;
  const removeFile = () => {
    const target = removing;
    setRemoving(null);
    if (!target || !selected || !profile || !canRemove || target.version !== selected.record_version || !sameView()) return;
    void run(async db => {
      if (target.only) {
        const batch = await db.changeNotes("trash", [{ id: selected.id, record_version: target.version }]);
        if (sameView()) { setLinkedSource(undefined); setTrashBatch(batch); }
        return;
      }
      const updated = await removeNoteAttachment(profile, selected.id, target.version, target.file.id);
      scheduleIndexTerms(profile); scheduleVectors(profile);
      if (!sameView()) return;
      const next = noteText(updated, modelKeepsTitle);
      baseline.current = { ...baseline.current, title: updated.title || "" };
      setCandidate(null); setLinkedSource(undefined); setBeforeAi(null);
      setShown(next); setText(next.text); setTitle(updated.title || "");
      setExtractedText(String(updated.payload.extracted_text || "")); setSelected(updated);
    });
  };
  const field = { borderWidth: 1, borderColor: t.line, borderRadius: nebulaRadii.field, backgroundColor: t.panel, minHeight: nebulaTouch.minimum, padding: nebulaSpacing.md, color: t.text, ...nebulaTypography.body };
  // Files, a link or read text keep a record meaningful without a caption.
  const textMissing = !text.trim() && !(selected && (selected.payload.source_file ||
    (!shown.titleShown && (selected.payload.source_url || extractedText.trim()))));
  const trashed = selected?.record_status === "trashed";
  const saveDisabled = busy || voiceActive || textMissing;
  const readingTitle = selected ? memoryDisplayTitle(selected) : "";
  // A persisted note owns the same provenance fields as its import draft.
  // Old notes without coverage remain explicitly "unknown", never upgraded.
  const sourceDescription = selected ? describeSourceProvenance({
    sourceUrl:selected.payload.source_url,coverage:selected.payload.source_text_coverage,
    sourceRef:selected.source_ref,
  }) : null;
  const button = { minHeight: nebulaTouch.minimum, borderRadius: nebulaRadii.field, justifyContent: "center" as const, padding: nebulaSpacing.md };
  const restoreAction = <View testID="note-quick-actions"
    style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: nebulaSpacing.sm }}>
    <Text accessibilityLiveRegion="polite" style={{ color: t.muted }}>Запись в корзине</Text>
    <NebulaAction icon="rotate-ccw" label="Восстановить" accessibilityLabel="Восстановить запись из корзины"
      disabled={busy} onPress={() => {
        if (!selected || !profile || !sameView()) return;
        void run(async db => {
          if (trashBatch) await db.undoNotes(trashBatch);
          else await db.changeNotes("restore", [selected], undefined);
          if (!sameView()) return;
          scheduleVectors(profile);
          setLeaving(true);
        });
      }} />
  </View>;
  if (trashBatch) return <ScrollView style={{ backgroundColor: t.bg }}
    contentContainerStyle={{ padding: nebulaSpacing.md, gap: nebulaSpacing.sm }}>
    {restoreAction}
    {error ? <Text accessibilityRole="alert" style={{ color: t.err }}>{error}</Text> : null}
  </ScrollView>;
  const startTyping = () => { if (!busy && !trashed) setTyping(true); };
  const range = route.params?.eventSource?.range;
  // One text for all files of the note: it stands under them, next to reading them again.
  const fileText = selected && extractedText.trim() && extractedText.trim() !== text.trim() || extractedChanged ? <NoteEditorSection
    testID="note-extracted-toggle" title="Текст из файлов" summary={noteReadExcerpt(extractedText, 4).preview}
    expanded={fileContentOpen} onToggle={() => { Keyboard.dismiss(); setFileContentOpen(open => !open); }}>
    <TextInput accessibilityLabel="Распознанное содержимое файла" multiline scrollEnabled
      editable={!busy && !trashed} value={extractedText} onChangeText={value => {setBeforeAi(null); setExtractedText(value);}} maxLength={60_000}
      style={{ ...field, height: 184, maxHeight: 220, textAlignVertical: "top" }} />
    {extractedText.trim() && !trashed ? <NebulaAction icon="zap" label="Улучшить текст файла с ИИ" size="compact"
      disabled={busy || voiceActive} onPress={() => setAiField("extracted")} /> : null}
  </NoteEditorSection> : null;
  const sourceValid = linkedSource?.excerpt && selected?.record_version === linkedSource.version;
  return <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === "ios" ? "padding" : "height"} keyboardVerticalOffset={Platform.OS === "ios" ? headerHeight : 0}>
    <ScrollView testID="note-editor-scroll" keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ padding: nebulaSpacing.md, paddingBottom: Math.max(insets.bottom, 24) + nebulaSpacing.xl, gap: nebulaSpacing.sm }}>
      {!loading && repository.current && trashed ? restoreAction : null}
      {loading ? <ActivityIndicator accessibilityLabel="Загрузка записи" /> : null}
      {!loading && dirty ? <Text accessibilityLabel="Несохранённые изменения" style={{ color: t.muted, ...nebulaTypography.label }}>Не сохранено</Text> : null}
      {!loading && route.params?.chatReply && !selected ? <Text style={{color:t.muted,...nebulaTypography.label}}>
        {sourceAtOpen.current?.kind === "dialogue_summary"
          ? "Итог диалога · проверьте полноту и исправьте текст перед сохранением. Запись в память только по кнопке «Сохранить»."
          : "Черновик из ответа ИИ · текст и разметку можно изменить. Сохранение выполняется на телефоне без запроса к модели."}
      </Text> : null}

      {!loading && repository.current ? <>
        {selected && route.params?.fromChat && <Hint id="source"/>}
        {selected && linkedSource?.changed ? <Text style={{color:t.muted}}>
          Запись изменилась после этого ответа. Показан её текущий текст.
        </Text> : selected && range ? <Text selectable style={{color:t.text}}>
          {sourceValid ? "Фрагмент из ответа · "+linkedSource.excerpt : "Фрагмент изменился или больше недоступен."}
        </Text> : null}
        {profile && selected ? route.params?.photoAttachmentId ? <AttachmentView payload={selected.payload} reading={reading}
          key={selected.record_version + ":" + route.params.photoAttachmentId} profile={profile} entityId={selected.id}
          photoAttachmentId={route.params.photoAttachmentId} onRecognize={recognize}>{fileText}</AttachmentView>
          : memoryNoteHasPhoto(selected) ? <Pressable
            testID="note-photo-open" accessibilityRole="button" accessibilityLabel="Открыть оригинал фотографии"
            disabled={busy} onPress={openPhotoOriginal} style={{ borderRadius: nebulaRadii.card, overflow: "hidden" }}>
            <MemoryCover profile={profile} entityId={selected.id} height={210} label={readingTitle} />
          </Pressable> : null : null}
        {typing && !trashed ? <TextInput testID="note-body-input" accessibilityLabel="Текст заметки" multiline autoFocus={Boolean(selected)}
          value={text} onChangeText={changeText} editable={!busy} placeholder="Что нужно запомнить?" placeholderTextColor={t.muted}
          style={{ ...field, minHeight: 200, textAlignVertical: "top", lineHeight: 23 }} />
          : <Pressable testID="note-text" accessibilityRole={trashed ? undefined : "button"} accessibilityHint={trashed ? undefined : "Нажмите, чтобы изменить текст"}
            disabled={busy || trashed} onPress={startTyping} style={{ minHeight: nebulaTouch.minimum, justifyContent: "center" }}>
            {!text.trim() ? <Text style={{ color: t.muted, ...nebulaTypography.body }}>{trashed ? "Без текста" : "Добавить текст"}</Text>
              : text.length > FULL_TEXT_CHARS ? <NoteReadPreview testID="note-read-body" text={text} fullTitle="Полный текст заметки"
                actionLabel="Читать полностью" maxLines={8} onPress={startTyping} />
              : <MarkdownText text={text} onPress={startTyping} style={{ color: t.text, ...nebulaTypography.body }} />}
          </Pressable>}
        {!trashed ? <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: nebulaSpacing.sm }}>
          <VoiceInput value={text} onChange={changeText} maxLength={MAX_NOTE_BODY_CHARS}
            disabled={busy || aiOpen} onActiveChange={setVoiceActive} onError={setError} />
          <NebulaAction testID="note-ai-edit-action" icon="zap" label="Изменить с ИИ" size="compact" accessibilityLabel="Изменить заметку с ИИ"
            disabled={busy || voiceActive || !text.trim()} onPress={() => { Keyboard.dismiss(); setAiField("body"); }} />
          {beforeAi ? <NebulaAction icon="rotate-ccw" label="Отменить правку ИИ" size="compact"
            accessibilityLabel="Вернуть текст до правки ИИ"
            onPress={() => { aiTitled.current = false; setTitle(beforeAi.title); setText(beforeAi.text); setExtractedText(beforeAi.extracted); setBeforeAi(null); }} /> : null}
        </View> : null}

        {selected && profile && !route.params?.photoAttachmentId ? <AttachmentView payload={selected.payload} reading={reading}
          key={selected.record_version} profile={profile} entityId={selected.id} onRecognize={recognize} onRemove={askRemove}>{fileText}</AttachmentView> : null}
        {selected && profile && live ? <AppendNoteAttachments
          key={profile + selected.id} profile={profile} note={selected} reading={reading} disabled={working || dirty || voiceActive}
          onBusyChange={setAttachmentBusy} onDraftChange={setAttachmentDraft}
          onSaved={attachmentsSaved} /> : null}

        {sourceDescription ? <SourceProvenanceCard source={sourceDescription}
          onOpenError={()=>setError("Не удалось открыть источник.")}/> : null}
        {selected?.payload.chat_origin && typeof selected.payload.chat_origin==="object" ? <Text style={{color:t.muted,...nebulaTypography.label}}>
          {((selected.payload.chat_origin as {kind?:string}).kind === "dialogue_summary")
            ? "Источник: созданный ИИ итог диалога. Сведения требуют проверки, оригиналы вложений не включены."
            : "Источник: ответ ИИ. Это сохранённый текст помощника, а не подтверждённый факт."}
        </Text> : null}
        {!trashed ? <PrivateSwitch value={isPrivate} disabled={busy} onChange={next => {
          // A private section keeps its notes private: an opened note leaves it.
          if (!next && sectionPrivate) setCollectionId(collections.find(c => c.slug === "notes" && c.sensitivity === "standard")?.id);
          setAccess(next === savedPrivate ? undefined : next ? "private" : "open");
        }} /> : null}
        {live && selected ? <View style={{ alignItems: "flex-start" }}><NebulaAction icon="trash-2" label="В корзину" size="compact"
          accessibilityLabel="Убрать открытую запись в корзину" disabled={!canTrash}
          onPress={() => setTrashTarget({ id: selected.id, record_version: selected.record_version })} /></View> : null}
      </> : null}
      {error ? <Text accessibilityRole="alert" style={{ color: t.err }}>{error}</Text> : null}
      {!loading && !repository.current ? <NebulaAction icon="refresh-cw"
        label="Повторить загрузку" onPress={() => setRetry(n => n + 1)} /> : null}
    </ScrollView>
    {!loading && repository.current && !trashed && (dirty || !selected) ? <View style={{ paddingHorizontal: nebulaSpacing.md, paddingTop: nebulaSpacing.xs, paddingBottom: keyboardOpen ? nebulaSpacing.xs : insets.bottom + nebulaSpacing.xs, borderTopWidth: 1, borderTopColor: t.line, backgroundColor: t.bg }}>
      <Pressable testID="note-save-button" accessibilityRole="button" accessibilityLabel="Сохранить запись" disabled={saveDisabled} accessibilityState={{ disabled: saveDisabled }}
        onPress={() => { Keyboard.dismiss(); void save(); }}
        style={{ ...button, backgroundColor: t.accent, opacity: saveDisabled ? 0.45 : 1, alignItems: "center" }}>
        <Text style={{ color: "#fff", fontWeight: "700" }}>{busy ? "Сохранение…" : "Сохранить"}</Text>
      </Pressable>
    </View> : null}
    {aiOpen && profile ? <NoteAiEditor profile={profile} draft={aiField === "extracted" ? { title: "", body: extractedText } : { title: parts.check ? title : "", body: text }}
      allowed={mayEditNoteText(selected?.sensitivity || "inherit", collections.find(c => c.id === collectionId)?.sensitivity || (!selected && !collectionId ? "standard" : undefined), selected ? collections.find(c => c.id === selected.collection_id)?.sensitivity || "unclassified" : undefined)}
      onClose={closeAi} onApply={draft => {
        setBeforeAi({ title, text, extracted: extractedText });
        if (aiField === "extracted") { setExtractedText(draft.body); setFileContentOpen(true); return; }
        // Only a title the person does not see comes back separately from the text.
        if (parts.check && draft.title) { aiTitled.current = true; setTitle(draft.title); }
        setText(draft.body);
      }} /> : null}
    <BottomSheet visible={Boolean(candidate)} title="Сравнить результат" onClose={() => setCandidate(null)}>
          {candidate ? <View testID="re-recognition-review" style={{borderColor:t.line,borderWidth:1,
            borderRadius:nebulaRadii.card,padding:nebulaSpacing.md,gap:nebulaSpacing.sm,backgroundColor:t.panel}}>
            <Text accessibilityRole="header" style={{color:t.text,fontWeight:"700"}}>Новый результат · {candidate.attachment.name}</Text>
            <Text style={{color:t.muted}}>Прочитано {readerLabel(candidate.producer)}</Text>
            <Text style={{color:t.muted}}>Текст изменится только после применения. Ваш комментарий сохранится.</Text>
            <Text style={{color:t.secondary}}>Текущий текст</Text>
            <ScrollView nestedScrollEnabled style={{maxHeight:160}}><Text selectable style={{color:t.text}}>{extractedText}</Text></ScrollView>
            <Text style={{color:t.secondary}}>Новый текст файла</Text>
            <ScrollView nestedScrollEnabled style={{maxHeight:240}}>
              <Text selectable style={{color:t.text,lineHeight:23}}>{candidate.text}</Text>
            </ScrollView>
            <View style={{flexDirection:"row",flexWrap:"wrap",gap:nebulaSpacing.sm}}>
              <NebulaAction icon="x" label="Оставить текущий"
                accessibilityLabel="Оставить текущий текст" onPress={()=>setCandidate(null)} />
              <NebulaAction icon="check" label="Применить новый"
                accessibilityLabel="Применить новый текст" variant="primary"
                disabled={busy || dirty} onPress={acceptCandidate} />
            </View>
          </View> : null}
    </BottomSheet>
    <BottomSheet visible={Boolean(trashTarget && selected && !loading)}
      title="Убрать запись в корзину?" onClose={() => setTrashTarget(null)}>
        <Text selectable style={{ color: t.text, fontWeight: "700" }}>{readingTitle}</Text>
        <Text style={{ color: t.text }}>
          В корзину попадёт вся запись со всеми вложениями. Переписка и другие записи сохранятся. Восстановить запись можно до очистки корзины.
        </Text>
        <Text style={{ color: t.muted }}>Если неверен один факт, отмените и исправьте текст.</Text>
        <NebulaAction icon="trash-2" label="Переместить 1 запись в корзину" variant="danger"
          disabled={!canTrash} onPress={trashOpenedNote} />
        <NebulaAction icon="x" label="Отмена" accessibilityLabel="Оставить запись" onPress={() => setTrashTarget(null)} />
    </BottomSheet>
    <NebulaConfirmSheet visible={Boolean(removing)} title={removing?.only ? "Убрать запись в корзину?" : "Удалить файл?"}
      message={!removing ? "" : removing.only
        ? `Кроме файла «${removing.file.name}», в записи ничего нет. В корзину попадёт вся запись. Восстановить её можно до очистки корзины.`
        : `«${removing.file.name}» ${removing.text === "removed" ? "удалится навсегда вместе с прочитанным из него текстом. Остальной текст записи сохранится."
          : removing.text === "kept" ? "удалится навсегда. Прочитанный из него текст не удалось отделить, он останется в блоке «Текст из файлов», лишнее можно стереть."
          : "удалится навсегда. Текст записи сохранится."}`}
      confirmLabel={removing?.only ? "Убрать в корзину" : "Удалить файл"} danger disabled={busy}
      onCancel={() => setRemoving(null)} onConfirm={removeFile} />
    <NebulaConfirmSheet visible={leaveOpen} title="Изменения не сохранены"
      message="Изменения в записи не сохранятся. Продолжить редактирование или выйти без сохранения?"
      confirmLabel="Выйти без сохранения" cancelLabel="Продолжить редактирование" danger disabled={busy}
      onCancel={() => setLeaveOpen(false)}
      onConfirm={() => { setLeaveOpen(false); setLeaving(true);      }} />
  </KeyboardAvoidingView>;
}
