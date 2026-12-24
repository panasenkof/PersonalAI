import { useFocusEffect, useNavigation, usePreventRemove, useRoute } from "@react-navigation/native";
import type { RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useHeaderHeight } from "@react-navigation/elements";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import { useProfile } from "../profile/ProfileContext";
import { PROVIDER_PRESETS, apiTypeOf, isDeepSeekApi, connectionFromPreset, defaultBaseUrl, loadDirectConnections, newDirectConnection, providerFor, saveDirectConnections, searchKeyOf } from "../direct-agent/settings";
import { useTransferPrompts } from "../direct-agent/transfer-prompts";
import { TRANSFER_MODES } from "../components/TransferPromptsCard";
import { checkConnection, checkWebSearch } from "../direct-agent/check";
import type { ConnectionCheck, SearchCheck } from "../direct-agent/check";
import type { ApiType, DirectConnection, DirectConnections, KeyedSearch, ProviderPreset, SearchKeys, SearchProvider } from "../direct-agent/settings";
import { yandexFolder } from "../direct-agent/compatible";
import { fetchTavilyUsage, formatTavilyUsage } from "../direct-agent/web-search";
import type { RootStackParams } from "../navigation";
import { useTheme } from "../theme";
import { connectionDraftFingerprint } from "./connectionDraft";
import {ProviderHelp} from "../setup/ProviderHelp";
import {Card,Copy,Link} from "../setup/Surface";
import {SetupOrb} from "../setup/SetupOrb";
import {NebulaSettingRow} from "../design/nebula/components";
import {openSetup} from "../setup/features";
import {configured} from "../setup/status";
import {localMemorySessionUnlocked} from "../local-memory/storage";
import { NebulaConfirmSheet } from "../components/NebulaConfirmSheet";
import { NebulaAction } from "../design/nebula/components";

const API_TYPES: Array<{ id: ApiType; name: string; hint: string }> = [
  { id: "openai", name: "OpenAI-совместимый", hint: "DeepSeek, YandexGPT, OpenRouter, OpenAI, Ollama, LM Studio и большинство других сервисов." },
  { id: "anthropic", name: "Anthropic", hint: "Модели Claude напрямую через API Anthropic." },
];
const SEARCH_OPTIONS: Array<{ id: SearchProvider; name: string; hint: string }> = [
  { id: "yandex", name: "Яндекс", hint: "Нужны API-ключ сервисного аккаунта (роль «search-api.webSearch.user», область «yc.search-api.execute») и идентификатор каталога." },
  { id: "deepseek", name: "DeepSeek", hint: "Если подключение — DeepSeek, отдельный ключ не нужен. Модель может прочитать страницу из результатов целиком (DeepSeek Fetch, возможна плата)." },
  { id: "tavily", name: "Tavily", hint: "Ключ доступен на tavily.com. Условия и доступность уточните у сервиса." },
  { id: "builtin", name: "Встроенный OpenAI", hint: "Поиск самой модели OpenAI; оплачивается OpenAI." },
];

export function DirectAgentSettingsScreen() {
  const profile = useProfile();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParams>>();
  const route = useRoute<RouteProp<RootStackParams, "ModelConnections">>();
  const presetId = route.params?.presetId;
  const prompts = useTransferPrompts(profile);
  const guided=route.params?.guided,web=route.params?.web;
  const [advanced,expand]=useState(!guided||presetId==="local");
  const [guide,showGuide]=useState(!!route.params?.help);
  const [probe,ask]=useState<"search"|"model"|null>(null);
  const [savedName,savedAs]=useState("");
  const exitAction=useRef<import("@react-navigation/native").NavigationAction|undefined>(undefined);
  const scroll=useRef<ScrollView>(null);
  const usageAbort=useRef<AbortController|null>(null);
  const t = useTheme();
  const headerHeight = useHeaderHeight(); const insets = useSafeAreaInsets();
  const [value, setValue] = useState<DirectConnections | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const pending = useRef(false);
  const baselineFingerprint = useRef("");
  const [leaving, setLeaving] = useState(false);
  const [confirmation, setConfirmation] = useState<
    { kind: "leave"; profile: string } | { kind: "remove"; profile: string; id: string; name: string } | null
  >(null);
  useEffect(() => { setConfirmation(null); }, [profile]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(0);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<ConnectionCheck | null>(null);
  const checkAbort = useRef<AbortController | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchCheck, setSearchCheck] = useState<SearchCheck | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const [usage, setUsage] = useState<{ text: string; ok: boolean } | null>(null);


  useFocusEffect(useCallback(() => {
    let alive = true;
    setValue(null); setNotice(""); baselineFingerprint.current = "";
    if (profile) void loadDirectConnections(profile).then(saved => {
      if (!alive) return;
      baselineFingerprint.current = connectionDraftFingerprint(saved, saved.activeId);
      const preset = presetId ? PROVIDER_PRESETS.find(p => p.id === presetId) : undefined;
      if(preset && saved.connections.length>=20){setNotice("Достигнут лимит подключений. Измените существующее или удалите ненужное.");return;}
      if (preset) {
        // First-run setup: reuse an unconfigured connection of the same kind, or add one.
        const existing = saved.connections.find(c => preset.id!=="local" && c.provider === preset.provider && c.baseUrl === preset.baseUrl && !c.apiKey);
        const chosen = existing || (preset.id==="local"?{...connectionFromPreset(preset),baseUrl:"",model:""}:connectionFromPreset(preset));
        setValue(existing ? saved : { ...saved, connections: [...saved.connections, chosen] }); setSelectedId(chosen.id);
        baselineFingerprint.current=connectionDraftFingerprint(existing?saved:{...saved,connections:[...saved.connections,chosen]},chosen.id);
      } else { setValue(saved); setSelectedId(saved.activeId); }
    }).catch(() => { if (alive) setNotice("Не удалось открыть защищённые подключения."); });
    return () => { alive = false; setValue(null); setConfirmation(null); checkAbort.current?.abort(); setChecking(false); setCheck(null);
      searchAbort.current?.abort(); usageAbort.current?.abort(); ask(null); setSearching(false); setSearchCheck(null); };
  }, [profile, retry]));

  const dirty = Boolean(value && baselineFingerprint.current && connectionDraftFingerprint(value,web?value.activeId:selectedId) !== baselineFingerprint.current);
  usePreventRemove(!leaving && !savedName && (busy || dirty), ({data}) => {
    exitAction.current=data.action;
    if (busy) { exitAction.current=undefined; setNotice("Дождитесь завершения сохранения настроек."); return; }
    if (profile) setConfirmation({ kind: "leave", profile });
  });
  useEffect(() => { if (leaving) {if(exitAction.current)navigation.dispatch(exitAction.current);else navigation.goBack();} }, [leaving, navigation]);

  const selected = value?.connections.find(c => c.id === selectedId);
  const type = selected ? apiTypeOf(selected.provider) : "openai";
  const preset = selected && PROVIDER_PRESETS.find(p => p.provider === selected.provider && p.baseUrl === selected.baseUrl);
  const search = selected ? (selected.searchProvider === "builtin" && selected.provider !== "openai" ? "tavily" : selected.searchProvider || "tavily") : "tavily";
  const keys: SearchKeys = selected ? selected.searchKeys ?? (search !== "builtin" && selected.webSearchKey ? { [search]: selected.webSearchKey } as SearchKeys : {}) : {};

  function invalidate(){
    checkAbort.current?.abort();searchAbort.current?.abort();usageAbort.current?.abort();
    setChecking(false);setSearching(false);setCheck(null);setSearchCheck(null);setUsage(null);ask(null);
  }
  function choose(id: string) { invalidate();setSelectedId(id); }
  function finishConfirmation() {
    const request = confirmation;
    setConfirmation(null);
    if (!request || !profile || request.profile !== profile || busy) return;
    if (request.kind === "leave") { setLeaving(true); return; }
    // The draft can change while a modal is open, e.g. after a profile reload.
    // Do not apply removal to a different selected connection.
    if (!value || value.connections.length < 2 || selectedId !== request.id ||
      !value.connections.some(c => c.id === request.id && c.name === request.name)) {
      setNotice("Список подключений изменился. Проверьте его перед удалением.");
      return;
    }
    const remaining = value.connections.filter(c => c.id !== request.id);
    setValue({ ...value, activeId: remaining.some(c => c.id === value.activeId) ? value.activeId : remaining[0].id,
      connections: remaining });
    choose(remaining[0].id);
    setNotice("Подключение убрано из списка. Для применения нажмите «Сохранить настройки».");
  }
  function add(connection: DirectConnection) {
    setValue(v => v ? { ...v, connections: [...v.connections, connection] } : v); choose(connection.id);
  }
  function update(patch: Partial<DirectConnection>) {
    invalidate();
    const recipientChanged = "baseUrl" in patch || "provider" in patch || "model" in patch || "apiKey" in patch;
    setValue(v => v ? { ...v, connections: v.connections.map(c => c.id === selectedId ?
      { ...c, ...patch, ...(recipientChanged ? {allowHistory:undefined} : {}) } : c) } : v);
  }
  /** The model key is bound to its address: a new address or type needs the key of that service. */
  function setAddress(baseUrl: string) { update({ baseUrl, provider: providerFor(type, baseUrl), apiKey: "" }); }
  function setType(next: ApiType) {
    if (!selected || next === type) return;
    const baseUrl = defaultBaseUrl(next === "anthropic" ? "anthropic" : "openai");
    update({ provider: providerFor(next, baseUrl), baseUrl, apiKey: "", model: next === "anthropic" ? "claude-sonnet-4-5" : "gpt-4.1-mini" });
  }
  function applyPreset(p: ProviderPreset) {
    update({ name: p.name, provider: p.provider, baseUrl: p.id==="local"?"":p.baseUrl, model: p.id==="local"?"":p.model, apiKey: "" });
  }
  function setSearchKey(id: KeyedSearch, key: string) {
    const searchKeys: SearchKeys = { ...keys, [id]: key };
    update({ searchKeys, webSearchKey: searchKeyOf({ searchKeys, webSearchKey: "" }, search) });
  }
  function chooseSearch(id: SearchProvider) {
    if (!selected) return;
    update({ searchProvider: id, searchKeys: keys, webSearchKey: searchKeyOf({ searchKeys: keys, webSearchKey: "" }, id),
      ...(id === "yandex" && !selected.searchFolderId && yandexFolder(selected.model) ? { searchFolderId: yandexFolder(selected.model)! } : {}) });
  }
  async function usageOnRequest(){
    if(!keys.tavily)return;
    usageAbort.current?.abort();
    const aborter=usageAbort.current=new AbortController();
    try{
      const u=await fetchTavilyUsage(keys.tavily,fetch,aborter.signal);
      if(!aborter.signal.aborted)setUsage({text:formatTavilyUsage(u),ok:u.limit===null||u.used<u.limit});
    }catch{if(!aborter.signal.aborted)setUsage({text:"Не удалось узнать остаток Tavily.",ok:false});}
  }

  async function runCheck() {
    if (!selected || checking || !localMemorySessionUnlocked() || (checkAbort.current && !checkAbort.current.signal.aborted)) return;
    checkAbort.current?.abort(); const aborter = new AbortController(); checkAbort.current = aborter;
    setChecking(true); setCheck(null);
    const result = await checkConnection(selected, undefined, aborter.signal);
    if (!aborter.signal.aborted && localMemorySessionUnlocked()) {
      checkAbort.current=null;setCheck(result); setChecking(false);
      if(result.ok)scroll.current?.scrollTo({y:0,animated:false});
    }
  }
  async function runSearchCheck() {
    if (!selected || searching || !localMemorySessionUnlocked() || (searchAbort.current && !searchAbort.current.signal.aborted)) return;
    searchAbort.current?.abort(); const aborter = new AbortController(); searchAbort.current = aborter;
    setSearching(true); setSearchCheck(null);
    const result = await checkWebSearch({ ...selected, searchProvider: search, searchKeys: keys }, fetch, aborter.signal);
    if (!aborter.signal.aborted) { setSearchCheck(result); setSearching(false); searchAbort.current=null; }
  }
  async function save() {
    if (!profile || !value || !selected || pending.current || !localMemorySessionUnlocked()) return;
    if(guided && !configured(selected)){setNotice("Введите ключ и проверьте параметры модели.");return;}
    pending.current = true;
    setBusy(true); setNotice("");
    try {
      await saveDirectConnections(profile, { ...value, activeId: web?value.activeId:selectedId,
        connections: value.connections.map(c => c.searchProvider === "builtin" && c.provider !== "openai" ? { ...c, searchProvider: "tavily" as const } : c) }, "owner");
      if(guided){
        savedAs(selected.name);scroll.current?.scrollTo({y:0,animated:false});
      }else setLeaving(true);
    } catch (e) { expand(true);setNotice((e as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }

  const field = { borderWidth: 1, borderColor: t.line, padding: 14, minHeight: 50, borderRadius: 16, color: t.text, backgroundColor: t.panel };
  const label = { color: t.text, fontWeight: "600" as const };
  const small = { color: t.muted, fontSize: 14, lineHeight: 20 };
  const card = { backgroundColor: t.soft, padding: 16, borderRadius: 22, gap: 10 };
  const chip = (on: boolean) => ({ minHeight: 48, paddingHorizontal: 14, justifyContent: "center" as const, borderRadius: 14,
    borderWidth: 1, borderColor: on ? t.accent : t.line, backgroundColor: on ? t.panel : t.bg });
  const host = (url: string) => { try { return new URL(url).host; } catch { return "Проверьте адрес"; } };
  return (
    <>
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={headerHeight}>
    <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ width:"100%",maxWidth:720,alignSelf:"center",padding:16, paddingBottom: insets.bottom + 24, gap:16 }}>
      {savedName?<View style={{gap:14}}>
        <View style={{alignSelf:"center"}}><SetupOrb size={206} backdrop={t.bg}/></View>
        <Text accessibilityRole="header" style={{textAlign:"center",fontSize:23,fontWeight:"700",color:t.text}}>Подключение сохранено</Text>
        <Text style={{textAlign:"center",color:check?.ok?t.ok:t.muted}}>{savedName} · {check?.ok?"Проверено":"Подключение ещё не проверено"}</Text>
        {navigation.getState().routes.some(r=>r.name==="SettingsDetail" || (r.name==="ModelConnections" && r.key!==route.key))?
          <NebulaAction variant="primary" label="Вернуться к настройке" onPress={()=>{
            const routes=navigation.getState().routes;
            navigation.pop(routes.length-routes.findIndex(r=>r.name==="Setup" && (r.params as {page?:string})?.page==="connect"));
          }}/>:
          <>
            <NebulaSettingRow title="Попробовать в чате" icon="message-square" summary="Начните с готового примера или напишите свой вопрос" onPress={()=>openSetup(navigation,"examples")}/>
            <NebulaSettingRow title="Продолжить настройку" icon="layers" summary="Поиск по смыслу, голос и другие возможности" onPress={()=>openSetup(navigation,"memory")}/>
            <Link label="Перейти в чат" onPress={()=>navigation.popToTop()}/>
          </>}
      </View>:<>
      {!guided && <Card hero title={web?"Находите свежую информацию с источниками":"Ваши модели"}>
        <Copy>{web?"Выберите подключение. Разрешение действует только для него.":"Подключите сервис или компьютер в вашей сети."}</Copy>
        {!web && <NebulaAction label="Настроить пошагово" disabled={dirty} variant="primary" onPress={()=>openSetup(navigation,"connect")}/>}
      </Card>}
      {dirty && !guided && !check?.ok ? <Text accessibilityLiveRegion="polite" accessibilityLabel="Несохранённые настройки подключения" style={{ color: t.secondary, fontSize: 13 }}>Изменения не сохранены. Нажмите «Сохранить настройки», чтобы применить их.</Text> : null}
      {!value && !notice ? <ActivityIndicator accessibilityLabel="Загрузка подключений" /> : null}
      {value && selected ? <>

        {!guided && !check?.ok && <View style={{ gap: 8 }}>
          {value.connections.filter(c=>!web || configured(c)).map(c => {
            const on = c.id === selectedId;
            return <Pressable key={c.id} disabled={busy} accessibilityRole="button" accessibilityLabel={"Подключение " + c.name}
              accessibilityState={{ selected: on }} onPress={() => choose(c.id)}
              style={{ padding: 14, borderRadius: 18, borderWidth: 1, borderColor: on ? t.accent : t.line, backgroundColor: on ? t.soft : t.panel }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <Text style={{ color: t.text, fontWeight: "700", flex: 1 }}>{c.name}</Text>
                {c.id === value.activeId ? <Text style={{ color: t.secondary, fontSize: 12 }}>активна</Text> : null}
              </View>
              <Text style={{ ...small, marginTop: 4 }} numberOfLines={1}>{c.model || "модель не указана"} · {host(c.baseUrl)}</Text>
            </Pressable>;
          })}
          {!web && <Pressable disabled={busy || value.connections.length >= 20} accessibilityRole="button" accessibilityLabel="Добавить подключение"
            style={{ ...chip(false), alignItems: "center" }} onPress={() => add({ ...newDirectConnection("openai-compatible"), name: "Новое подключение", baseUrl: "", model: "" })}>
            <Text style={{ color: t.secondary, fontWeight: "700" }}>+ Новое подключение</Text>
          </Pressable>}
        </View>}
        {web?null:check?.ok?<View style={{gap:14}}>
          <View style={{alignSelf:"center"}}><SetupOrb size={206} backdrop={t.bg}/></View>
          <Text accessibilityRole="header" style={{color:t.text,fontSize:23,fontWeight:"700",textAlign:"center"}}>Модель ответила</Text>
          <Text style={{textAlign:"center",fontWeight:"600",color:t.ok}}>{selected.name} · Проверка прошла</Text>
          <Card hero title="Ответ на проверку"><Copy prominent>{check.reply}</Copy><Copy>Отправили только тестовый запрос, без ваших записей и диалогов.</Copy></Card>
          <Card title="Подключение ещё не сохранено"><Copy>Сохраните его, чтобы попробовать помощника в чате.</Copy></Card>
        </View>:<>
        <Copy prominent>{selected.name} · {host(selected.baseUrl)}</Copy>
        <Copy>Проверка возможна до сохранения. Рабочее подключение пока не изменится.</Copy>
        {presetId==="local" && <Copy>Укажите адрес Ollama, LM Studio или совместимого сервера. Запросы пойдут с телефона на этот компьютер.</Copy>}
        <Link label={guide?"Скрыть инструкцию":"Как получить ключ"} onPress={()=>showGuide(!guide)}/>
        {guide && <ProviderHelp preset={preset}/>}
        <View style={card}>
          {preset?.id==="yandex" && <>
            <Text style={label}>Идентификатор каталога</Text>
            <TextInput style={field} accessibilityLabel="ID каталога AI Studio" autoCapitalize="none" autoCorrect={false}
              value={yandexFolder(selected.model)??""} onChangeText={id=>update({model:"gpt://"+(id.replace(/[^a-zA-Z0-9_-]/g,"")||"<ID-каталога>")+"/yandexgpt/latest"})}/>
          </>}
          {advanced && <>
          <Text style={label}>Тип API</Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            {API_TYPES.map(a => <Pressable key={a.id} disabled={busy} accessibilityRole="button" accessibilityLabel={"Тип API " + a.name}
              accessibilityState={{ selected: type === a.id }} style={{ ...chip(type === a.id), flex: 1, alignItems: "center" }} onPress={() => setType(a.id)}>
              <Text style={{ color: type === a.id ? t.secondary : t.text, fontWeight: type === a.id ? "700" : "400" }}>{type === a.id ? "● " : "○ "}{a.name}</Text>
            </Pressable>)}
          </View>
          <Text style={small}>{API_TYPES.find(a => a.id === type)!.hint}</Text>

          <Text style={label}>Заполнить по шаблону</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {PROVIDER_PRESETS.filter(p => apiTypeOf(p.provider) === type).map(p => <Pressable key={p.id} disabled={busy} accessibilityRole="button"
              accessibilityLabel={"Шаблон " + p.name} style={chip(preset?.id === p.id)} onPress={() => applyPreset(p)}>
              <Text style={{ color: t.secondary }}>{p.name}</Text>
            </Pressable>)}
          </View>
          <Text style={small}>Шаблон подставит адрес и модель; ключ вставьте свой.{preset ? " " + preset.hint : ""}</Text>

          <Text style={label}>Название</Text>
          <TextInput editable={!busy} accessibilityLabel="Название подключения" value={selected.name} onChangeText={name => update({ name })}
            placeholder="Например, DeepSeek" placeholderTextColor={t.muted} style={field} maxLength={60} />
          <Text style={label}>Адрес API</Text>
          <TextInput editable={!busy} accessibilityLabel="Адрес API LLM" autoCapitalize="none" autoCorrect={false} keyboardType="url"
            value={selected.baseUrl} onChangeText={setAddress} placeholder="https://…" placeholderTextColor={t.muted} style={field} />
          <Text style={small}>Только https://; http:// — для модели в вашей локальной сети. После смены адреса ключ нужно ввести заново.</Text>
          </>}
          <Text style={label}>API-ключ (токен){selected.apiKey ? " — введён" : ""}</Text>
          <TextInput editable={!busy} accessibilityLabel="API-ключ LLM" secureTextEntry autoCapitalize="none" autoCorrect={false}
            value={selected.apiKey} onChangeText={apiKey => update({ apiKey })} placeholder={/^http:\/\//.test(selected.baseUrl) ? "Не нужен" : "Ключ этого сервиса"} placeholderTextColor={t.muted} style={field} />
          {advanced && <><Text style={label}>Модель</Text>
          <TextInput editable={!busy} accessibilityLabel="Название модели" autoCapitalize="none" autoCorrect={false} value={selected.model}
            onChangeText={model => update({ model })} placeholder="Например, deepseek-flash" placeholderTextColor={t.muted} style={field} />
          </>}
          <Link label={advanced?"Свернуть параметры":"Дополнительно"} onPress={()=>expand(!advanced)}/>
          {check && !check.ok && <Copy alert>{check.message}</Copy>}
        </View>
        <Card icon="shield" title="Что увидит сервис">
          <Copy>Только короткий запрос для проверки. Без ваших записей, диалогов и файлов. Запрос может стоить денег.</Copy>
          {prompts !== "all" && <Copy>В чате действует режим «{TRANSFER_MODES.find(m=>m.id===prompts)!.title}». Он относится и к новому подключению.</Copy>}
        </Card>
        <NebulaAction label={checking?"Проверяем…":"Проверить подключение"} variant="primary" disabled={busy||checking}
          onPress={()=>ask("model")}/>
        </>}
        {web && (!configured(selected)?<Card title="Сначала подключите модель">
          <NebulaAction label="Подключить модель" disabled={dirty} onPress={()=>openSetup(navigation,"connect")}/>
        </Card>:<View style={card}>
          <Copy prominent>{selected.name} · {selected.model} · {host(selected.baseUrl)}</Copy>
          <Copy>Поисковую фразу получит {SEARCH_OPTIONS.find(o=>o.id===search)?.name}. Чтение страниц и поиск могут оплачиваться отдельно.</Copy>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Text style={{ color: t.text, flex: 1 }}>Разрешить модели предлагать поиск в интернете</Text>
            <Switch disabled={busy} accessibilityLabel="Разрешить веб-поиск" value={selected.allowWeb} onValueChange={allowWeb => update({ allowWeb })} />
          </View>
          {selected.allowWeb ? <>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {SEARCH_OPTIONS.filter(o => o.id !== "builtin" || selected.provider === "openai").map(o => <Pressable key={o.id} disabled={busy} accessibilityRole="button"
                accessibilityLabel={"Поиск " + o.name} accessibilityState={{ selected: search === o.id }} style={chip(search === o.id)} onPress={() => chooseSearch(o.id)}>
                <Text style={{ color: search === o.id ? t.secondary : t.text, fontWeight: search === o.id ? "700" : "400" }}>{search === o.id ? "● " : "○ "}{o.name}</Text>
              </Pressable>)}
            </View>
            <Text style={small}>{prompts !== "all" ? "Поиск идёт без вопроса, отправленный текст виден в чате. Это задано в разделе «Конфиденциальность и безопасность»." : search === "builtin"
              ? "Перед поиском вы увидите текст для OpenAI и сможете разрешить поиск один раз или отказаться. OpenAI сам составит поисковые запросы по этому тексту."
              : "Перед каждой отправкой вы увидите поисковый запрос или ссылку и сможете отказаться."}</Text>
            <Text style={small}>{SEARCH_OPTIONS.find(o => o.id === search)!.hint} Ключи сервисов сохраняются раздельно.</Text>
            {search === "tavily" ? <TextInput editable={!busy} accessibilityLabel="Ключ Tavily" secureTextEntry autoCapitalize="none" autoCorrect={false}
              value={keys.tavily || ""} onChangeText={key => setSearchKey("tavily", key)} placeholder="Ключ Tavily (tvly-…)" placeholderTextColor={t.muted} style={field} /> : null}
            {search==="tavily" && !!keys.tavily && <Link label="Запросить остаток Tavily" onPress={()=>void usageOnRequest()}/>}
            {search === "tavily" && usage ? <Text selectable accessibilityLabel="Остаток запросов Tavily" style={{ color: usage.ok ? t.muted : t.err, fontSize: 13 }}>{usage.text}</Text> : null}
            {search === "deepseek" ? <TextInput editable={!busy} accessibilityLabel="Ключ DeepSeek для поиска" secureTextEntry autoCapitalize="none" autoCorrect={false}
              value={keys.deepseek || ""} onChangeText={key => setSearchKey("deepseek", key)}
              placeholder={isDeepSeekApi(selected.baseUrl) ? "Ключ из подключения" : "Ключ DeepSeek (sk-…)"} placeholderTextColor={t.muted} style={field} /> : null}
            {search === "yandex" ? <>
              <TextInput editable={!busy} accessibilityLabel="API-ключ Yandex Cloud для поиска" secureTextEntry autoCapitalize="none" autoCorrect={false}
                value={keys.yandex || ""} onChangeText={key => setSearchKey("yandex", key)} placeholder="API-ключ Yandex Cloud (AQVN…)" placeholderTextColor={t.muted} style={field} />
              <TextInput editable={!busy} accessibilityLabel="Идентификатор каталога Yandex Cloud" autoCapitalize="none" autoCorrect={false}
                value={selected.searchFolderId || ""} onChangeText={searchFolderId => update({ searchFolderId })} placeholder="Идентификатор каталога (b1g…)" placeholderTextColor={t.muted} style={field} />
            </> : null}
            <Pressable accessibilityRole="button" accessibilityLabel="Проверить поиск" disabled={busy || searching} onPress={()=>ask("search")}
              style={{ minHeight: 48, minWidth: 48, justifyContent: "center", alignItems: "center", borderRadius: 16, borderWidth: 1, borderColor: t.accent }}>
              {searching ? <ActivityIndicator accessibilityLabel="Проверка поиска" /> : <Text style={{ color: t.secondary, fontWeight: "700" }}>Проверить поиск</Text>}
            </Pressable>
            {searchCheck ? <Text selectable accessibilityRole="alert" style={{ color: searchCheck.ok ? t.ok : t.err }}>{searchCheck.ok ? "Поиск работает: найдено ссылок — " + searchCheck.count + (searchCheck.first ? ", первая: " + searchCheck.first : "") + "." : searchCheck.message}</Text> : null}
          </> : <Text style={small}>Модель сможет запросить внешние сведения. Пустая память сама по себе не запускает поиск.</Text>}
        </View>
        )}
        {!web && value.activeId!==selectedId && value.connections.some(c=>c.id===value.activeId && configured(c)) && <Copy>Активное подключение изменится с «{value.connections.find(c=>c.id===value.activeId)?.name}» на «{selected.name}».</Copy>}
        {notice ? <Text accessibilityRole="alert" style={{ color: t.err }}>{notice}</Text> : null}
        {(!web||configured(selected)) && <NebulaAction label={busy?"Сохранение…":check?.ok?"Сохранить и использовать":guided?"Сохранить без проверки":"Сохранить настройки"}
            disabled={busy||checking||searching} variant={guided&&!check?.ok?"quiet":"primary"} onPress={()=>void save()}/>}
        {check?.ok && <Link label="Вернуться к параметрам" onPress={()=>setCheck(null)}/>}
        {!web && !guided && !check?.ok && <><Copy>Сохранение делает выбранное подключение активным. Лимиты и расходы доступны в настройках.</Copy>
        {configured(selected) && !dirty && <Link label={"Интернет-поиск · "+selected.name} disabled={busy||checking}
          onPress={()=>navigation.push("ModelConnections",{web:true})}/>}
        {value.connections.length > 1 ? <NebulaAction icon="trash-2" label="Удалить это подключение"
          accessibilityLabel="Удалить подключение" variant="danger" disabled={busy}
          onPress={() => { if (profile) setConfirmation({ kind: "remove", profile, id: selectedId, name: selected.name }); }} /> : null}
        </>}
      </> : null}
      {notice && !value ? <><Text accessibilityRole="alert" style={{ color: t.err }}>{notice}</Text>
        <NebulaAction icon="refresh-cw" label="Повторить загрузку" onPress={() => setRetry(x => x + 1)} />
      </> : null}
      </>}
      </ScrollView>
    </KeyboardAvoidingView>
    <NebulaConfirmSheet visible={!!probe} title={probe==="model"?"Проверить подключение к "+selected?.name+"?":"Проверить поиск?"}
      message={(probe==="model"?host(selected?.baseUrl||"")+". Отправим короткую просьбу поздороваться без ваших записей, файлов и диалогов.":
        SEARCH_OPTIONS.find(o=>o.id===search)?.name+". Отправим запрос «курс доллара сегодня».")+" Сервис может списать плату за запрос."}
      confirmLabel="Отправить тест" cancelLabel="Отмена" onCancel={()=>ask(null)}
      onConfirm={()=>{if(probe==="model")void runCheck();if(probe==="search")void runSearchCheck();ask(null);}}/>
    <NebulaConfirmSheet visible={confirmation !== null}
      title={confirmation?.kind === "leave" ? "Изменения не сохранены" : "Убрать подключение?"}
      message={confirmation?.kind === "leave"
        ? "Несохранённые изменения настроек будут потеряны. Выйти без сохранения?"
        : `Убрать подключение «${confirmation?.name || ""}» из списка? Оно будет удалено с телефона только после «Сохранить настройки».`}
      cancelLabel={confirmation?.kind === "leave" ? "Продолжить редактирование" : "Оставить подключение"}
      confirmLabel={confirmation?.kind === "leave" ? "Выйти без сохранения" : "Убрать из списка"}
      danger={confirmation?.kind === "leave"} disabled={busy}
      onCancel={() => {exitAction.current=undefined;setConfirmation(null);}} onConfirm={finishConfirmation} />
    </>
  );
}



