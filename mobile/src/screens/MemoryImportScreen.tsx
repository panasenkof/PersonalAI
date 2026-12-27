import { MAX_NOTE_BODY_CHARS } from "../local-memory/note-limits";
import { useBeforeWrite } from "../setup/FirstWrite";
import { useNavigation, useRoute, usePreventRemove } from "@react-navigation/native";
import type { NavigationAction } from "@react-navigation/native";
import type { RouteProp } from "@react-navigation/native";
import { localMemoryRepository } from "../local-memory/repository";
import { ensureSections, orderCollections } from "../local-memory/sections";
import type { CollectionRecord } from "../local-memory/types";
import { onLocalMemorySessionChange, localMemorySessionUnlocked } from "../local-memory/storage";
import * as ImagePicker from "expo-image-picker";
import { importLink, linkImportErrorMessage, publicImportUrl, type HtmlPublicationClaim } from "../media/link-import";
import { sharedLinkPreview } from "../media/messenger-share-links";
import { describeSourceProvenance, type SourceCoverage, type TelegramTextObservation } from "../media/source-provenance";
import { SourceProvenanceCard } from "../design/nebula/SourceProvenanceCard";
import { classifyImportCollectionWithAgent, classificationExcerpt, type ImportClassification } from "../media/import-llm-classifier";
import { loadModelCallLimit } from "../direct-agent/agent-preferences";
import { needsTransferPrompt, useTransferPrompts } from "../direct-agent/transfer-prompts";
import * as Crypto from "expo-crypto";
import { File, Directory, Paths } from "expo-file-system";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useHeaderHeight } from "@react-navigation/elements";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useProfile } from "../profile/ProfileContext";
import { loadDirectConnections, anonymousLocalAllowed } from "../direct-agent/settings";
import type { DirectConnection } from "../direct-agent/settings";
import { MAX_ORIGINALS_PER_NOTE, MAX_TOTAL_ORIGINAL_BYTES, saveMediaNote, type ShareReplay } from "../media/attachments";
import { NoteAiEditor } from "../components/NoteAiEditor";
import { incomingName, mediaKind, newOriginalKind, ORIGINAL_TYPES, type ImportFile } from "../media/kinds";
import { PrivateSwitch } from "../components/PrivateSwitch";
import { NoteEditorSection } from "../design/nebula/NoteEditorSection";
import type { RootStackParams } from "../navigation";
import { withNativeInteraction } from "../security/native-interaction";
import { memoryErrorMessage } from "../local-memory/errors";
import { useTheme } from "../theme";
import { BottomSheet } from "../components/BottomSheet";
import { NebulaConfirmSheet } from "../components/NebulaConfirmSheet";
import { NebulaAction } from "../design/nebula/components";
import { ImportFileSummary } from "../design/nebula/ImportFileSummary";
import { scheduleIndexTerms } from "../direct-agent/enrich-runner";
import { scheduleVectors } from "../media/vector-runner";

const IMPORT_KIND_LABELS: Record<string, string> = {
  image: "Фото", document: "Документ", audio: "Аудио", video: "Видео", text: "Текст",
};

export function MemoryImportScreen() {
  const route = useRoute<RouteProp<RootStackParams, "MemoryImport">>();
  const incoming = route.params?.incoming;
  const manual = route.params?.manual && !incoming;
  // One Android Share event containing files (including an optional caption)
  // is one proposed note. Text-only multi-item Share keeps the existing
  // sequential confirmation workflow.
  const groupedIncoming = Boolean(incoming && incoming.length > 1 &&
    incoming.some(item => item.shareType !== "text" && item.shareType !== "url"));
  const [publicationClaim,setPublicationClaim] = useState<HtmlPublicationClaim|null>(null);
  const [sourceUrl, setSourceUrl] = useState(""); // Confirmed provenance only.
  const [sourceCoverage, setSourceCoverage] = useState<SourceCoverage | null>(null);
  const [telegramObservation,setTelegramObservation] = useState<TelegramTextObservation|null>(null);
  const [linkDraft, setLinkDraft] = useState(""); // Unconfirmed URL never changes saved provenance.
  const [linkOnly, setLinkOnly] = useState(false); // Confirmed draft without fetched content.
  const [sourceChoice, setSourceChoice] = useState(route.params?.source);
  const [sourcePickerOpen, setSourcePickerOpen] = useState(true);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [sectionOpen, setSectionOpen] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setKeyboardOpen(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const cameraStarted = useRef(false);
  const [position, setPosition] = useState(0);
  const [collections, setCollections] = useState<CollectionRecord[]>([]);
  const [collectionId, setCollectionId] = useState("");
  const [modelCollectionHint, setModelCollectionHint] = useState<ImportClassification | null>(null);
  const [leaving, setLeaving] = useState(false);
  const leaveAction = useRef<NavigationAction | null>(null);
  const leaveDispatched = useRef(false);
  const [leaveApproval, setLeaveApproval] = useState(false);
  const [skipApproval, setSkipApproval] = useState<{ profile: string; position: number } | null>(null);
  const [prepareAttempt, setPrepareAttempt] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const t = useTheme();
  // Shared visual treatment for mutually exclusive choices in this form.
  // Selection changes only the user's existing local draft, never saves or
  // uploads anything without the canonical operation and confirmation.
  const choiceStyle = (selected: boolean, disabled = false) => ({
    minHeight: 48,
    justifyContent: "center" as const,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: selected ? 2 : 1,
    borderColor: selected ? t.accent : t.line,
    backgroundColor: selected ? t.soft : t.panel,
    opacity: disabled ? 0.5 : 1,
  });
  const header = useHeaderHeight(); const insets = useSafeAreaInsets();
  const profile = useProfile();
  const firstWrite=useBeforeWrite();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParams>>();
  const [files, setFiles] = useState<ImportFile[]>([]);
  const file = files[0] || null;
  const [active, setActive] = useState<DirectConnection>();
  const [classification, setClassification] = useState<"sensitive" | "standard">("standard");
  const captionTitle=(text:string)=>text.trim().split("\n",1)[0].slice(0,160);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [extractedText, setExtractedText] = useState("");
  // An LLM suggestion is evidence about the PREVIOUS visible text. Any later
  // local OCR/edit/title change invalidates it without moving the draft.
  useEffect(() => {
    setModelCollectionHint(null);
  }, [body, extractedText, title]);
  const [notice, setNotice] = useState("");
  const [aiField, setAiField] = useState<"body" | "extracted" | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const controller = useRef<AbortController | null>(null);
  const ownedFiles = useRef<string[]>([]);
  useEffect(() => {
    alive.current = true;
    if (profile) void loadDirectConnections(profile).then(v => {
      if (alive.current) setActive(v.connections.find(c => c.id === v.activeId));
    }).catch(() => { if (alive.current) setNotice("Не удалось прочитать подключения. Откройте настройки модели."); });
    return () => {
      alive.current = false; controller.current?.abort();
      for (const uri of ownedFiles.current) void FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
    };
  }, [profile]);
  useEffect(() => { if (profile) void localMemoryRepository(profile).then(db=>db.listCollections()).then(orderCollections).then(cols => {
    if (alive.current) {
      setCollections(cols);
      // Android Share defaults to the canonical "inbox" destination. An empty
      // collectionId means the existing saveMediaNote writer resolves/creates
      // that collection at confirmation, not during draft preview.
      const requested = cols.find(c => c.id === route.params?.collectionId);
      setCollectionId(incoming && (!requested || requested.slug === "inbox") ? "" :
        requested?.id || cols.find(c => c.slug === "notes")?.id || "");
    }
  }).catch(() => { if (alive.current) setNotice("Не удалось открыть память."); }); }, [profile]);
  useEffect(() => {
    const payload = incoming?.[position]; if (!payload) return;
    let cancelled = false; const staged: File[] = [];
    const cleanup = () => { for (const copy of staged) {
      try { if (copy.exists) copy.delete(); } catch { /* Only our private cache. */ }
    } };
    const off = onLocalMemorySessionChange(unlocked => {
      if (unlocked) return;
      cancelled = true; cleanup(); setFiles([]); setPreparing(false);
      setNotice("Подготовка прервана блокировкой. Повторите приём после разблокировки.");
    });
    setPreparing(true); setTitle(""); setFiles([]); setBody(""); setExtractedText(""); setNotice(""); setSourceUrl(""); setSourceCoverage(null); setTelegramObservation(null); setPublicationClaim(null); setLinkDraft(""); setLinkOnly(false); setSourcePickerOpen(false);
    void (async () => {
      if (incoming!.length > 30) throw new Error("Отправляйте не более 30 материалов за один раз.");
      if (groupedIncoming) {
        // MSG-2.A: the existing canonical saveMediaNote(files) handles every
        // original in ONE note. No per-file note writes, no external fetch.
        const captions: string[] = [];
        const assets: ImportFile[] = [];
        const dir = new Directory(Paths.cache, "persai-incoming");
        dir.create({ intermediates: true, idempotent: true });
        let bytes = 0;
        for (const item of incoming!) {
          if (cancelled) { cleanup(); return; }
          const isText = item.shareType === "text" || item.shareType === "url";
          if (!item.value || (isText && item.value.length > MAX_NOTE_BODY_CHARS))
            throw new Error("Пустой или слишком длинный входящий материал.");
          if (isText) { captions.push(item.value); continue; }
          if (!["file", "image", "audio", "video"].includes(item.shareType) ||
              !/^(content|file):\/\//.test(item.value))
            throw new Error("Оригинал недоступен. Отправьте файлы из приложения ещё раз.");
          if (assets.length >= MAX_ORIGINALS_PER_NOTE)
            throw new Error("Не более 10 файлов в одной заметке. Отправьте альбом частями.");
          const source = new File(item.value);
          const target = new File(dir, Crypto.randomUUID());
          staged.push(target);
          await FileSystem.copyAsync({ from: item.value, to: target.uri });
          if (cancelled) { cleanup(); return; }
          const size = target.size;
          if (!Number.isFinite(size) || size < 0 || (bytes += size) > MAX_TOTAL_ORIGINAL_BYTES)
            throw new Error("Суммарный размер оригиналов превышает 80 МБ.");
          const asset: ImportFile = {
            uri: target.uri, name: incomingName(source.name,item.mimeType,assets.length,"uri"), mimeType: item.mimeType,
          };
          newOriginalKind(asset);
          assets.push(asset);
        }
        const caption = captions.join("\n\n");
        if (caption.length > MAX_NOTE_BODY_CHARS) throw new Error("Общая подпись длиннее 200 000 символов.");
        if (cancelled) { cleanup(); return; }
        // Do not mark any URL within the caption as verified source metadata
        // for every file in the album. It remains ordinary user-provided text.
        ownedFiles.current.push(...staged.map(copy => copy.uri));
        setFiles(assets);
        setBody(caption);
        setTitle(caption.split("\n").find(line => line.trim())?.slice(0, 160) ||
          (assets.length > 1 ? "Полученные материалы" : assets[0]?.name.slice(0, 160) || "Материал"));
        setNotice("Один черновик для всех файлов и подписи. Сохранение только после подтверждения.");
        return;
      }
      const text = payload.shareType === "text" || payload.shareType === "url";
      if (!payload.value || (text && payload.value.length > MAX_NOTE_BODY_CHARS)) throw new Error("Пустой или слишком длинный материал.");
      if (text) {
        // MSG-0/1: inspect ONLY the actual Share payload. Never fetch, infer
        // author/date, read another URL from a multi-link message or save.
        // A link stays URL-only until the user explicitly asks to load it.
        const link=sharedLinkPreview(payload);
        if(!cancelled){
          if(link){
            // Reuse the existing canonical HTTPS/SSRF gate even for Share text.
            const checked=publicImportUrl(link.url);
            if(link.kind!=="restricted"){
              setSourceUrl(checked);setSourceCoverage("url_only");setLinkDraft(checked);setLinkOnly(true);
             
            }else{
              setNotice("Ссылка-приглашение или закрытая ссылка не является публичным постом. Откройте сообщение и выберите «Поделиться». Содержимое не загружено.");
            }
          }else if(payload.shareType==="url"){
            setNotice("Адрес не прошёл проверку публичной HTTPS-ссылки. Сохраните только текст или отправьте другую ссылку.");
          }
          setTitle(payload.shareType==="url"?"Ссылка":payload.value.split("\n")[0].slice(0,160));
          setBody(payload.value);
        }
        return;
      }
      const source = new File(payload.value);
      const dir = new Directory(Paths.cache, "persai-incoming"); dir.create({ intermediates: true, idempotent: true });
      const target = new File(dir, Crypto.randomUUID()); staged.push(target);
      await FileSystem.copyAsync({ from: payload.value, to: target.uri });
      if (cancelled) { cleanup(); return; }
      ownedFiles.current.push(target.uri);
      const asset = { uri: target.uri, name: incomingName(source.name,payload.mimeType,0,"uri"), mimeType: payload.mimeType };
      newOriginalKind(asset); setFiles([asset]); setTitle(asset.name.slice(0, 160));
    })().catch(e => { cleanup(); if (!cancelled) setNotice(memoryErrorMessage(e)); }).finally(() => { if (!cancelled) setPreparing(false); });
    return () => { cancelled = true; off(); cleanup(); };
  }, [incoming, position, prepareAttempt]);
  usePreventRemove(!leaving && Boolean(incoming || file || body || extractedText || linkDraft.trim()), ({ data }) => {
    if (busy || preparing) { setNotice("Дождитесь завершения операции или остановите её."); return; }
    leaveAction.current = data.action;
    setLeaveApproval(true);
  });
  useEffect(() => {
    if (!leaving || leaveDispatched.current) return;
    leaveDispatched.current = true;
    const original = leaveAction.current;
    leaveAction.current = null;
    if (original) navigation.dispatch(original);
    else navigation.goBack();
  }, [leaving, navigation]);
  useEffect(() => onLocalMemorySessionChange(unlocked => {
    if (!unlocked) {
      controller.current?.abort(); leaveAction.current = null;
      setLeaveApproval(false); setSkipApproval(null); setAiField(null);
    }
  }), []);
  useEffect(() => {
    leaveAction.current = null; setLeaveApproval(false);
    setSkipApproval(null); setAiField(null);
  }, [profile]);
  useEffect(() => { setSkipApproval(null); setAiField(null); setModelCollectionHint(null); }, [position, prepareAttempt, profile]);
  // Both target record AND collection must permit provider egress.
  const inboxCollection = collections.find(c => c.slug === "inbox");
  // Android Share keeps its private "Входящие" even before that section exists.
  const sectionSensitivity = collectionId ? collections.find(c => c.id === collectionId)?.sensitivity
    : incoming ? inboxCollection?.sensitivity ?? "sensitive" : "standard";
  const collectionAllowsProvider = sectionSensitivity === "standard";
  useTransferPrompts(profile);
  const providerApproved = classification === "standard" && collectionAllowsProvider;
  const isPrivate = !providerApproved;
  const kind = file ? mediaKind(file) : null;
  const field = { color: t.text, backgroundColor: t.panel, borderWidth: 1, borderColor: t.line, borderRadius: 16, padding: 14, minHeight: 50 };
  const button = { backgroundColor: t.accent, padding: 14, borderRadius: 17, minHeight: 50, justifyContent: "center" as const, alignItems: "center" as const };

  /** Manual import classification: opt-in provider egress,
   * no original, screenshot, URI or external web content is transmitted.
   * The user still has to press the canonical Save button afterwards. */
  function askModelForCollection() {
    if (!manual || !profile || !alive.current || busy || preparing || controller.current) return;
    if (!localMemorySessionUnlocked()) { setNotice("Разблокируйте память перед отправкой текста модели."); return; }
    if (classification !== "standard" || (collectionId && collections.find(c=>c.id===collectionId)?.sensitivity !== "standard")) {
      setNotice("Личные материалы нельзя передавать модели для определения раздела.");
      return;
    }
    if (!classificationExcerpt(body, extractedText).substantive) {
      setNotice("Для определения раздела добавьте подпись или распознайте текст. ИИ не читает оригиналы автоматически.");
      return;
    }
    const connection = active;
    if (!connection || (!connection.apiKey && !anonymousLocalAllowed(connection))) {
      setNotice("Сначала настройте подключение модели в настройках.");
      return;
    }
    if (!needsTransferPrompt(profile, "section")) { void classifyWithModel(connection); return; }
    Alert.alert("Разрешить ИИ подобрать раздел?",
      "Модели будет отправлен только видимый текст подписи/распознавания (не более 6000 символов), заголовок и названия обычных разделов. "+
      "Оригиналы фото, документов и другие файлы не отправляются. Возможно до 2 платных обращений к модели. "+
      "Предложенный раздел можно исправить до сохранения.",
      [
        {text:"Отмена",style:"cancel"},
        {text:"Разрешить один подбор",onPress:()=>{void classifyWithModel(connection);}},
      ]);
  }

  async function classifyWithModel(connection: DirectConnection) {
    if (!manual || !profile || !alive.current || busy || preparing || controller.current || classification !== "standard" ||
        (collectionId && collections.find(c=>c.id===collectionId)?.sensitivity !== "standard") ||
        !localMemorySessionUnlocked()) return;
    const aborter=new AbortController(); controller.current=aborter;
    setBusy(true);setNotice("ИИ определяет раздел по разрешённому тексту…");
    try {
      const limit=await loadModelCallLimit(profile);
      if (aborter.signal.aborted || !alive.current || !localMemorySessionUnlocked()) return;
      const proposal=await classifyImportCollectionWithAgent({
        title,body,extractedText,collections,settings:connection,
        explicitConsent:true,sensitivity:classification,modelCallLimit:limit,signal:aborter.signal,
      });
      if (aborter.signal.aborted || !alive.current || !localMemorySessionUnlocked()) return;
      if (!proposal) {
        setModelCollectionHint(null);
        setNotice("ИИ не смог уверенно подобрать существующий раздел. Можно сохранить без изменений.");
        return;
      }
      // The model is only allowed to select an existing standard collection.
      // Manual selection still overrides it; no note is created yet.
      if (proposal.collectionId) setCollectionId(proposal.collectionId);
      setModelCollectionHint(proposal);
      setNotice(proposal.collectionId
        ? "Проверьте предложенный раздел перед сохранением."
        : "Раздел не определён.");
    } catch(e) {
      if (alive.current && !aborter.signal.aborted)
        setNotice("Раздел не определён: "+((e as Error).message || "Ошибка модели")+". Можно сохранить без ИИ.");
    } finally {
      if (controller.current===aborter)controller.current=null;
      if (alive.current)setBusy(false);
    }
  }

  function cancelPicker() {
    if (!alive.current) return;
    if (file || extractedText) {
      setSourcePickerOpen(false);
      setLinkDraft(sourceUrl);
    } else if (route.params?.source || route.params?.camera) {
      navigation.goBack();
    }
  }
  async function gallery() {
    setPreparing(true);
    const copies: ImportFile[] = [];
    try {
      const result = await withNativeInteraction(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: MAX_ORIGINALS_PER_NOTE, quality: 1 }));
      if (result.canceled) { cancelPicker(); return; }
      if (!alive.current) return;
      const originals = result.assets.map((asset,index) => ({ uri: asset.uri, name: incomingName(asset.fileName,asset.mimeType || "image/jpeg",index), mimeType: asset.mimeType || "image/jpeg" }));
      if (originals.length > MAX_ORIGINALS_PER_NOTE || originals.reduce((sum, asset) => sum + new File(asset.uri).size, 0) > MAX_TOTAL_ORIGINAL_BYTES) throw new Error("Выберите до 10 фото общим размером до 80 МБ.");
      const directory = new Directory(Paths.cache, "persai-incoming"); directory.create({ intermediates: true, idempotent: true });
      for (const original of originals) {
        const target = new File(directory, Crypto.randomUUID() + (original.name.match(/\.[a-z0-9]{1,8}$/i)?.[0] || ".jpg"));
        copies.push({ ...original, uri: target.uri });
        await FileSystem.copyAsync({ from: original.uri, to: target.uri });
      }
      if (!alive.current) { for (const copy of copies) await FileSystem.deleteAsync(copy.uri, { idempotent: true }); return; }
      ownedFiles.current.push(...copies.map(copy => copy.uri));
      setFiles(copies); setTitle(""); setSourceUrl(""); setSourceCoverage(null); setPublicationClaim(null); setLinkDraft(""); setLinkOnly(false); setSourcePickerOpen(false); setExtractedText(""); setBody("");
    } catch (e) {
      for (const copy of copies) await FileSystem.deleteAsync(copy.uri, { idempotent: true }).catch(() => {});
      if (alive.current) setNotice(memoryErrorMessage(e));
    } finally { if (alive.current) setPreparing(false); }
  }
  async function camera() {
    setPreparing(true);
    try {
      const permission = await withNativeInteraction(() => ImagePicker.requestCameraPermissionsAsync());
      if (!alive.current) return;
      if (!permission.granted) throw new Error("Разрешите камеру в настройках телефона.");
      const shot = await withNativeInteraction(() => ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 1 }));
      if (shot.canceled) { cancelPicker(); return; }
      if (!alive.current) return;
      const asset = shot.assets[0];
      const dir = new Directory(Paths.cache, "persai-incoming"); dir.create({ intermediates: true, idempotent: true });
      const target = new File(dir, Crypto.randomUUID() + ".jpg");
      try { await FileSystem.copyAsync({ from: asset.uri, to: target.uri }); }
      finally { await FileSystem.deleteAsync(asset.uri, { idempotent: true }); }
      if (!alive.current) { if (target.exists) target.delete(); return; }
      ownedFiles.current.push(target.uri);
      setFiles([{ uri: target.uri, name: asset.fileName || "camera.jpg", mimeType: asset.mimeType || "image/jpeg" }]);
      setTitle("Снимок"); setSourceUrl(""); setSourceCoverage(null); setPublicationClaim(null); setLinkDraft(""); setLinkOnly(false); setSourcePickerOpen(false); setExtractedText(""); setBody("");
    } catch (e) { if (alive.current) setNotice(memoryErrorMessage(e)); }
    finally { if (alive.current) setPreparing(false); }
  }
  useEffect(() => {
    if (cameraStarted.current || incoming) return;
    const source = route.params?.camera ? "camera" : route.params?.source;
    if (source !== "camera" && source !== "gallery" && source !== "file") return;
    cameraStarted.current = true;
    if (source === "camera") void camera();
    else if (source === "gallery") void gallery();
    else void pick();
  }, [incoming, route.params]);
  // A URL-only preview is a user decision, never an implicit save or network call.
  function previewLinkOnly() {
    if (busy || preparing || controller.current) return;
    try {
      const source = publicImportUrl(linkDraft);
      const domain = new URL(source).hostname;
      setSourceUrl(source); setSourceCoverage("url_only"); setTelegramObservation(null); setPublicationClaim(null);
      setLinkDraft(source);
      setLinkOnly(true);
      setFiles([]);
      setExtractedText("");
      setTitle(current => file || !current.trim() ? "Ссылка · " + domain : current);
      setSourcePickerOpen(false);
      setNotice("Сохранится только адрес и ваша заметка. Содержимое сайта не загружено.");
      // body is the user's annotation and must survive failed and retried imports.
    } catch (error) { setNotice(linkImportErrorMessage(error)); }
  }
  async function readLink() {
    if (busy || controller.current) return;
    const aborter = new AbortController(); controller.current = aborter; setBusy(true); setNotice("");
    try {
      const result = await importLink(linkDraft, aborter.signal);
      if (!alive.current || aborter.signal.aborted) { if (result.file) await FileSystem.deleteAsync(result.file.uri, { idempotent: true }); return; }
      if (result.file) { ownedFiles.current.push(result.file.uri); setFiles([result.file]); setExtractedText(""); setTitle(result.file.name); }
      else { setFiles([]); setExtractedText(result.text || ""); setTitle(result.title || "Материал по ссылке"); }
      setLinkOnly(false); setPublicationClaim(result.publicationClaim || null);
      setTelegramObservation(result.telegramObservation || null);
      setSourceCoverage(result.file ? "file_downloaded" :
        result.textCoverage === "telegram_post_text_only" ? "telegram_post_text_only" : "web_text_unverified");
      setSourceUrl(result.source); setLinkDraft(result.source); setSourcePickerOpen(false);
      if (result.text) setNotice((result.textCoverage === "telegram_post_text_only"
        ? "Текст именно этого сообщения Telegram найден в публичном HTML. Фото, видео, вложения, автор и дата не подтверждены и не загружены. Сохранится только доступный текст и ссылка."
        : result.partial
          ? "Получен фрагмент страницы: разметка обрывается. Проверьте текст перед сохранением."
          : "Текст страницы извлечён. Проверьте заголовки и полноту: сайт мог предоставить только часть статьи.") +
          (result.publicationClaim ? " Дата публикации по метаданным сайта: " + result.publicationClaim.date + " (не проверена независимо)." : ""));
    } catch (e) { if (alive.current) setNotice(linkImportErrorMessage(e)); }
    finally { if (controller.current === aborter) controller.current = null; if (alive.current) setBusy(false); }
  }
  async function pick() {
    setPreparing(true);
    setNotice("");
    try {
      const result = await withNativeInteraction(() => DocumentPicker.getDocumentAsync({
        type: ORIGINAL_TYPES, copyToCacheDirectory: true, multiple: true,
      }));
      if (result.canceled || !result.assets.length) { cancelPicker(); return; }
      if (!alive.current) return;
      const chosen = result.assets.map((asset,index) => ({
        uri:asset.uri, mimeType:asset.mimeType, size:asset.size,
        name:incomingName(asset.name,asset.mimeType,index),
      }));
      if (chosen.length > MAX_ORIGINALS_PER_NOTE) throw new Error("Не более 10 вложений в одной заметке.");
      chosen.forEach(newOriginalKind);
      const knownBytes = chosen.reduce((sum, item) => sum + (item.size || 0), 0);
      if (knownBytes > MAX_TOTAL_ORIGINAL_BYTES) throw new Error("Суммарный размер вложений — не более 80 МБ.");
      for (const asset of chosen) {
        if (FileSystem.cacheDirectory && asset.uri.startsWith(FileSystem.cacheDirectory)) ownedFiles.current.push(asset.uri);
      }
      setFiles(chosen);
      setSourceUrl(""); setSourceCoverage(null); setPublicationClaim(null); setLinkDraft(""); setLinkOnly(false); setSourcePickerOpen(false);
      setTitle(chosen[0].name.slice(0, 160)); setBody(""); setExtractedText(""); setClassification("standard");
    } catch (e) { if (alive.current) setNotice((e as Error).message); }
    finally { if (alive.current) setPreparing(false); }
  }
  async function save(allowSeparateCopy = false) {
    if (!profile || (!file && !body.trim() && !extractedText.trim() && !(linkOnly && sourceUrl)) || busy || preparing || controller.current) return;
    const aborter = new AbortController(); controller.current = aborter;
    setBusy(true); setNotice("");
    try {
      // The original is saved at once. Reading starts right after the save.
      const content = extractedText;
      const metadata = manual ? modelCollectionHint : null;
      const aiSelectedSection = Boolean(metadata?.collectionId && collectionId === metadata.collectionId);
      let replay: ShareReplay | null = null;
      // Share resolves Inbox in the canonical writer. For a direct import the
      // default Notes collection may be missing until the first confirmed save.
      const destination=collectionId || (!incoming ?
        (await ensureSections(await localMemoryRepository(profile))).find(c=>c.slug==="notes")?.id : undefined);
      if(aborter.signal.aborted || !alive.current || !localMemorySessionUnlocked())return;
      const savedId = await saveMediaNote(profile, {
        files,
        title, body, ...(!metadata ? {indexEnrichmentOptOut:true} : {}),
        ...(aiSelectedSection ? {generatedSection:true} : {}), extractedText: content,
        sourceUrl: sourceUrl || undefined, sourceCoverage: sourceCoverage || undefined,
        ...(telegramObservation && sourceCoverage === "telegram_post_text_only" && content.trim() ? {telegramObservation} : {}),
        ...(sourceUrl && !linkOnly && publicationClaim && !file ? {publicationClaim} : {}),
        sensitivity: classification, collectionId: destination,
        ...(incoming ? {
          receipt: JSON.stringify(groupedIncoming ? incoming : incoming[position]),
          ...(allowSeparateCopy ? { allowSeparateCopy: true } : {}),
          onReplay: (existing: ShareReplay) => { replay = existing; },
        } : {}),
      }, aborter.signal);
      if (replay) {
        const status: ShareReplay['recordStatus'] = (replay as ShareReplay).recordStatus;
        const location = status === "trashed" ? "в корзине" :
          status === "archived" ? "в архиве" : "в памяти";
        setNotice("Совпадающий материал уже " + location +
          ". Новая запись не создана. Можно сохранить отдельную копию.");
        Alert.alert("Материал уже " + location,
          "Совпали текст и содержимое вложений. Это может быть повторная отправка или отдельное сообщение с тем же файлом.",
          [
            {text:"Оставить черновик",style:"cancel"},
            {text:"Сохранить отдельно",onPress:()=>{void save(true);}},
          ]);
        return;
      }
      scheduleIndexTerms(profile); scheduleVectors(profile);
      if (alive.current) { if (incoming && !groupedIncoming && position + 1 < incoming.length) setPosition(p => p + 1); else setLeaving(true); }
    } catch (e) { if (alive.current) setNotice("Не удалось сохранить: " + memoryErrorMessage(e)); }
    finally { if (controller.current === aborter) controller.current = null; if (alive.current) setBusy(false); }
  }
  const incomingLink=incoming?.[position]?sharedLinkPreview(incoming[position]):null;
  const sourceDescription = describeSourceProvenance({
    sourceUrl,coverage:sourceCoverage,observation:telegramObservation,
    sourceRef:incoming?"android-share":"device-import",
    publicationDate:publicationClaim?.date,
    publicationEvidence:publicationClaim?.evidence,
    publicationAttribute:publicationClaim?.sourceAttribute,
  });
  const hasMaterial = Boolean(file || extractedText || linkOnly || (incoming && !preparing));
  const saveDisabled = busy || preparing || (!body.trim() && !extractedText.trim() && !file && !(linkOnly && sourceUrl));
  return <View style={{ flex: 1, backgroundColor: t.bg, paddingBottom: keyboardOpen ? 0 : insets.bottom }}>
    {firstWrite.sheet}
  <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"} keyboardVerticalOffset={Platform.OS === "ios" ? header : 0}>
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ padding: 18, gap: 15, paddingBottom: 24 }}>
      <Text accessibilityRole="header" style={{ color: t.text, fontSize: 25, fontWeight: "800" }}>{incoming ? (groupedIncoming ? "Новая заметка · альбом" : `Новая заметка · ${position + 1}/${incoming.length}`) : file || extractedText ? "Проверьте и сохраните" : sourceChoice === "link" ? "Добавить ссылку" : sourceChoice === "file" ? "Файл" : sourceChoice === "camera" ? "Камера" : sourceChoice === "gallery" ? "Галерея" : "Выберите материал"}</Text>
      {!hasMaterial && !sourceChoice ? <Text style={{ color: t.muted, lineHeight: 21 }}>Фото, документы, аудио и ссылки сохраняются в заметку. Текст из файлов прочитается сам.</Text> : null}

      {incoming ? <Text style={{ color: t.muted }}>Получено через «Поделиться». Сохранение — только после подтверждения.</Text> : null}
      {!incoming && (file || extractedText || linkOnly) && !sourcePickerOpen ? <Pressable disabled={busy || preparing} accessibilityRole="button" accessibilityLabel="Заменить вложение" onPress={() => { setSourceChoice(undefined); setSourcePickerOpen(true); }}
        style={{ minHeight: 48, justifyContent: "center", padding: 12, backgroundColor: t.panel, borderColor: t.line, borderWidth: 1, borderRadius: 14 }}>
        <Text style={{ color: t.secondary, fontWeight: "700" }}>Заменить вложение</Text>
      </Pressable> : null}
      {!incoming && (sourcePickerOpen || (!file && !extractedText && !linkOnly)) ? <View testID="import-source-choices" style={{ gap: 12, padding: 14, borderRadius: 18, borderWidth: 1, borderColor: t.line, backgroundColor: t.panel }}>
        {(!sourceChoice || sourceChoice === "file") ? <Pressable disabled={busy || preparing} accessibilityRole="button" accessibilityLabel="Выбрать файл для памяти" style={{ ...button, backgroundColor: t.soft, alignItems: "flex-start" }} onPress={() => void pick()}><Text style={{ color: t.text, fontSize: 16, fontWeight: "700" }}>Выбрать файл с телефона</Text><Text style={{ color: t.muted }}>Документ, аудио или видео</Text></Pressable> : null}
        {(!sourceChoice || sourceChoice === "photo" || sourceChoice === "gallery") ? <>
        <Pressable disabled={busy || preparing} accessibilityRole="button" accessibilityLabel="Выбрать фото из галереи" style={{ ...button, backgroundColor: t.soft, alignItems: "flex-start" }} onPress={() => void gallery()}><Text style={{ color: t.text, fontSize: 16 }}>Выбрать фото из галереи</Text></Pressable>
        </> : null}
        {(!sourceChoice || sourceChoice === "photo" || sourceChoice === "camera") ? <>
        <Pressable disabled={busy || preparing} accessibilityRole="button" accessibilityLabel="Сфотографировать" style={{ ...button, backgroundColor: t.soft, alignItems: "flex-start" }} onPress={() => void camera()}><Text style={{ color: t.text, fontSize: 16 }}>Сфотографировать</Text></Pressable>
        </> : null}
        {!sourceChoice ? <Pressable accessibilityRole="button" disabled={busy || preparing} style={{...button, backgroundColor:t.soft}} onPress={() => setSourceChoice("link")}><Text style={{color:t.text}}>Ссылка</Text></Pressable> : null}
        {sourceChoice === "link" ? <>
        <Text style={{ color: t.text, fontWeight: "600" }}>Ссылка на статью или файл</Text>
        <TextInput autoFocus accessibilityLabel="Ссылка для импорта" value={linkDraft} onChangeText={setLinkDraft} editable={!busy} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://…" placeholderTextColor={t.muted} style={field} />
        <Pressable disabled={busy || !linkDraft.trim()} accessibilityRole="button" style={[button, { opacity: busy || !linkDraft.trim() ? .5 : 1 }]} onPress={() => void readLink()}><Text style={{ color: t.userText }}>Загрузить по ссылке</Text></Pressable>
        <Pressable disabled={busy || !linkDraft.trim()} accessibilityRole="button" accessibilityLabel="Продолжить только со ссылкой"
          style={{ minHeight: 48, justifyContent: "center", alignItems: "center", borderWidth: 1, borderColor: t.line, borderRadius: 16, opacity: busy || !linkDraft.trim() ? .5 : 1 }}
          onPress={previewLinkOnly}><Text style={{ color: t.secondary, fontWeight: "700" }}>Продолжить только со ссылкой</Text></Pressable>
        <Text style={{ color: t.muted, fontSize: 13, lineHeight: 20 }}>Загрузка требует публичную HTTPS-ссылку. Если сайт недоступен, можно сохранить адрес без текста.</Text>
        </> : null}
        {hasMaterial ? <Pressable accessibilityRole="button" disabled={busy || preparing} style={button} onPress={cancelPicker}><Text style={{color:t.userText}}>Оставить текущее</Text></Pressable> : null}
      </View> : null}
      {sourceDescription ? <View style={{gap:7}}>
        <SourceProvenanceCard source={sourceDescription}
          onOpenError={()=>setNotice("Не удалось открыть источник в браузере.")}/>
        {incoming && incomingLink?.url===sourceUrl && incomingLink.canFetch && linkOnly ?
          <NebulaAction icon="download" label="Загрузить публичное содержимое"
            size="compact" disabled={busy || preparing}
            accessibilityLabel="Загрузить содержимое публичной ссылки после согласия"
            onPress={()=>void readLink()}/> : null}
      </View> : null}
      {!file && extractedText ? <Text style={{ color: t.muted, fontSize: 12 }}>Выбранный источник: текст по ссылке</Text> : null}
      {preparing ? <ActivityIndicator accessibilityLabel="Подготовка входящего файла" /> : null}

      {file ? <ImportFileSummary key={files.map(item => item.uri).join("|")}
        files={files.map(item => ({ id: item.uri, name: item.name, kind: IMPORT_KIND_LABELS[mediaKind(item)] || "Файл" }))}
        preview={kind === "image" ? <Image source={{ uri: file.uri }} resizeMode="contain"
          style={{ width: "100%", height: 180, borderRadius: 14 }} /> : undefined} /> : null}
      {busy ? <View style={{ gap: 8 }}><ActivityIndicator />
        <NebulaAction icon="square" label="Остановить" variant="danger"
          onPress={() => controller.current?.abort()} />
      </View> : null}
      {groupedIncoming && files.length ? <Text style={{ color: t.muted, fontSize: 13 }}>
        Файлов в одной заметке: {files.length}. Подпись можно отредактировать перед сохранением.
      </Text> : null}
      {incoming && !preparing ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <NebulaAction icon="refresh-cw" label="Повторить подготовку" size="compact" disabled={busy}
          onPress={() => setPrepareAttempt(n => n + 1)} />
        {!groupedIncoming && position + 1 < incoming.length ? <NebulaAction icon="skip-forward" label="Пропустить материал" size="compact"
          disabled={busy || preparing} onPress={() => { if (profile) setSkipApproval({ profile, position }); }} /> : null}
      </View> : null}
      {notice ? <Text accessibilityRole="alert" style={{ color: t.muted }}>{notice}</Text> : null}
      {hasMaterial ? <>
        <TextInput accessibilityLabel="Сведения из файла" editable={!busy} multiline value={body} onChangeText={value=>{
          // Keep the editable import preview in sync with a typed caption.
          // An individually chosen title takes precedence.
          if (file && !sourceUrl && (!title || title===file.name.slice(0,160) || title===captionTitle(body)))
            setTitle(captionTitle(value));
          setBody(value);
          setModelCollectionHint(null);
        }} maxLength={MAX_NOTE_BODY_CHARS} style={[field, { minHeight: 96, textAlignVertical: "top" }]} placeholder={linkOnly ? "Моя заметка — что важно сохранить? (необязательно)" : "Добавьте подпись — необязательно"} placeholderTextColor={t.muted} />
        {body.trim() ? <NebulaAction icon="zap" label="Улучшить подпись с ИИ" size="compact" disabled={busy} onPress={() => setAiField("body")} /> : null}
        {manual ? <>
        <Pressable accessibilityRole="button" accessibilityLabel="Выбрать коллекцию" disabled={busy} onPress={() => { Keyboard.dismiss(); setSectionOpen(true); }} style={{ ...button, backgroundColor: t.panel, alignItems: "flex-start" }}><Text style={{ color: t.text }}>Коллекция: {collections.find(c => c.id === collectionId)?.name || "Заметки"} · Изменить</Text></Pressable>
        <View style={{ gap: 4 }}>
          <NebulaAction icon="cpu" label="Определить раздел с ИИ" accessibilityLabel="Определить раздел с ИИ" size="compact"
            disabled={busy || preparing}
            onPress={askModelForCollection} />
          {modelCollectionHint ? <Text accessibilityLabel="Предложенный ИИ раздел"
            style={{ color: t.secondary, fontSize: 13 }}>
            ИИ предложил: «{modelCollectionHint.sectionName || "Раздел не определён"}». Можно исправить перед сохранением.
            {modelCollectionHint.excerptTruncated ? " Использован только фрагмент текста." : ""}
          </Text> : <Text style={{ color: t.muted, fontSize: 12 }}>
            Модель увидит только подпись или текст страницы. Файлы и личные записи не отправляются.
          </Text>}
        </View>
        </> : null}
        <PrivateSwitch value={isPrivate} disabled={busy} sectionPrivate={!collectionAllowsProvider} onChange={next => {
          if (!next && !collectionAllowsProvider) void localMemoryRepository(profile).then(ensureSections).then(orderCollections).then(all => {
            if (alive.current) { setCollections(all); setCollectionId(all.find(c => c.slug === "notes")?.id || ""); }
          }).catch(e => { if (alive.current) setNotice(memoryErrorMessage(e)); });
          setClassification(next ? "sensitive" : "standard"); setModelCollectionHint(null);
        }} />
        {file ? <Text style={{ color: t.muted, fontSize: 13 }}>{files.length > 1 ? "Файлы сохранятся" : "Файл сохранится"} сразу, текст прочитаю следом. Его можно будет исправить или распознать заново в записи.</Text> : null}
        {extractedText ? <>
          <Text style={{ color: t.text }}>Текст страницы</Text>
          <TextInput accessibilityLabel="Текст страницы" editable={!busy} multiline
            scrollEnabled value={extractedText} onChangeText={setExtractedText} maxLength={60_000}
            style={[field, { minHeight: 140, maxHeight: 188, textAlignVertical: "top" }]} />
          <NebulaAction icon="zap" label="Улучшить текст с ИИ" size="compact" disabled={busy} onPress={() => setAiField("extracted")} />
        </> : null}
        <NoteEditorSection title="Дополнительные параметры" summary="Название" expanded={detailsOpen} onToggle={() => setDetailsOpen(v => !v)}>
          <Text style={{ color: t.text }}>Название — необязательно</Text>
          <TextInput accessibilityLabel="Название импортируемой заметки" editable={!busy} value={title} onChangeText={setTitle} style={field} />
          <Text style={{ color: t.muted, fontSize: 13 }}>Оригиналы хранятся зашифрованными. До 10 файлов и 80 МБ в одной записи.</Text>
        </NoteEditorSection>
      </> : null}
    </ScrollView>
    {hasMaterial ? <View testID="import-save-bar" style={{ padding: 12, backgroundColor: t.bg, borderTopWidth: 1, borderTopColor: t.line }}>
      <Pressable disabled={saveDisabled} accessibilityRole="button" accessibilityState={{ disabled: saveDisabled }} accessibilityLabel="Сохранить сведения в память" style={[button, { opacity: saveDisabled ? .45 : 1 }]} onPress={() => { Keyboard.dismiss(); void firstWrite.guard(()=>void save()); }}>
        <Text style={{ color: t.userText, fontWeight: "700" }}>{busy ? "Подождите…" : linkOnly ? "Сохранить ссылку" : "Сохранить в память"}</Text>
      </Pressable>
    </View> : null}
  </KeyboardAvoidingView>
  <NebulaConfirmSheet visible={leaveApproval}
    title="Закрыть без сохранения?"
    message="Несохранённые материалы будут отменены. Сохранённые заметки и оригиналы не затрагиваются."
    confirmLabel="Закрыть без сохранения" cancelLabel="Продолжить редактирование" danger disabled={busy || preparing}
    onCancel={() => { leaveAction.current = null; setLeaveApproval(false); }}
    onConfirm={() => { if (busy || preparing) return; setLeaveApproval(false); setLeaving(true); }} />
  <NebulaConfirmSheet visible={skipApproval !== null && skipApproval.profile === profile}
    title="Пропустить материал?"
    message="Текущий материал не будет сохранён. Следующий материал откроется для проверки без автоматического сохранения."
    confirmLabel="Пропустить материал без сохранения" cancelLabel="Оставить текущий материал" danger disabled={busy || preparing}
    onCancel={() => setSkipApproval(null)}
    onConfirm={() => {
      const approval = skipApproval; setSkipApproval(null);
      if (!approval || approval.profile !== profile || approval.position !== position ||
        !incoming || position + 1 >= incoming.length || busy || preparing) return;
      setPosition(p => p + 1);
    }} />
  {aiField && profile ? <NoteAiEditor key={profile + position + aiField} profile={profile}
    allowed={providerApproved} draft={{title: "", body: aiField === "body" ? body : extractedText}}
    onClose={() => setAiField(null)} onApply={draft => {
      if (providerApproved) (aiField === "body" ? setBody : setExtractedText)(draft.body);
    }} /> : null}
  {manual ? <BottomSheet visible={sectionOpen} title="Коллекция для записи" onClose={() => setSectionOpen(false)}>
        {collections.map(c =>
          <Pressable key={c.id} disabled={busy} accessibilityRole="button"
            accessibilityLabel={"Коллекция: " + c.name}
            onPress={() => { setCollectionId(c.id);  setModelCollectionHint(null); setSectionOpen(false); }}
            style={choiceStyle(c.id === collectionId, busy)}>
            <Text style={{ color: c.id === collectionId ? t.secondary : t.text }}>
              {c.id === collectionId ? "● " : "○ "}{c.name}
            </Text>
          </Pressable>)}
  </BottomSheet> : null}
  </View>;
}
