import React,{useCallback,useRef,useState} from "react";
import {useFocusEffect,type RouteProp,useNavigation,useRoute} from "@react-navigation/native";
import {BackHandler,Linking,ScrollView,Text,View,useWindowDimensions} from "react-native";
import {useSafeAreaInsets} from "react-native-safe-area-context";
import Constants from "expo-constants";
import {useDirectChat} from "../direct-agent/ChatContext";
import {PROVIDER_PRESETS} from "../direct-agent/settings";
import {useProfile} from "../profile/ProfileContext";
import {SetupOrb as Orb} from "../setup/SetupOrb";
import {NebulaSurface,NebulaSettingRow as Row,NebulaAction} from "../design/nebula/components";
import {OfflineModels} from "../components/OfflineModels";
import {BottomSheet} from "../components/BottomSheet";
import {TransferPromptsCard} from "../components/TransferPromptsCard";
import {useTransferPrompts} from "../direct-agent/transfer-prompts";
import {Card,Copy,Link} from "../setup/Surface";
import {calendarSupported} from "../calendar/access";
import {features,featureIds,options,openSetup,type Feature,type SetupNav} from "../setup/features";
import {inFirstRun,updateFlags} from "../setup/preferences";
import {useSetup} from "../setup/useSetup";
import {useLocalRead} from "../setup/useLocalRead";
import {emptyForRestore} from "../local-memory/storage";
import type {SetupFacts} from "../setup/status";
import type {RootStackParams} from "../navigation";
import {useTheme} from "../theme";

// The licence asks for the source of this very build.
const buildSha=Constants.expoConfig?.extra?.buildSha;
const SOURCE_URL="https://github.com/panasenkof/PersonalAI"+(buildSha?"/tree/"+buildSha:"");
const examples=[
  "Запомни, что запасные ключи лежат в верхнем ящике.",
  "Что ты помнишь о моих планах на отпуск?",
  "Посмотри этот документ и объясни главное.",
  "Помоги сравнить несколько вариантов покупки."
];

function Examples({connected,help}:{connected:boolean;help:boolean}){
  const n=useNavigation<SetupNav>(),profile=useProfile();
  const {store,active}=useDirectChat();
  const [choice,choose]=useState<{id:string;original:string;text:string}>();
  const [notice,setNotice]=useState("");
  const first=useRef(active?.id);
  function insert(item:NonNullable<typeof choice>,append=false){
    choose(undefined);
    if(first.current!==item.id || !store.previewExample(item.id,item.original,append?item.original+"\n"+item.text:item.text)){
      setNotice("Чат или черновик изменился. Вернитесь в чат и проверьте текст.");return;
    }
    n.popToTop();
  }
  return <>
    <Copy>{connected?"Выберите пример. В чате вы сможете изменить текст и сами его отправить.":"Для ответа на примеры нужна подключённая модель. Записи можно искать на телефоне."}</Copy>
    {!connected && <NebulaAction label="Подключить модель" onPress={()=>openSetup(n,"connect")}/>}
    {examples.map((text,i)=><Row key={text} title={text} icon={(["key","search","file-text","layers"] as const)[i]}
      summary={i===2?"Файл вы выберете сами.":undefined} disabled={!connected||!active||active.busy}
      onPress={()=>{
        if(!active)return;
        const item={id:active.id,original:active.question,text};
        if(active.question || store.exampleText())choose(item);else insert(item);
      }}/>)}
    {help && <NebulaAction label="Показать подсказки заново" onPress={()=>void updateFlags(profile,f=>({...f,seen:[]}))
      .then(()=>setNotice("Подсказки снова появятся при подходящих действиях."),()=>setNotice("Не удалось сбросить подсказки."))}/>}
    {!!notice && <Copy>{notice}</Copy>}
    {choice && <BottomSheet title="В чате есть черновик" visible onClose={()=>choose(undefined)}>
      <NebulaAction label="Добавить с новой строки" onPress={()=>insert(choice,true)}/>
      <NebulaAction label="Заменить текст" onPress={()=>insert(choice)}/>
      <Link label="Отмена" onPress={()=>choose(undefined)}/>
    </BottomSheet>}
  </>;
}

function Privacy({facts}:{facts:SetupFacts}){
  const prompts=useTransferPrompts(useProfile());
  const n=useNavigation<SetupNav>();
  const action=(id:Feature)=><Link label={features[id].title} onPress={()=>features[id].open(n)}/>;
  return <>
    <Copy>Что может покинуть телефон и кто это увидит. Разрешение само по себе не означает, что данные уже передавались.</Copy>
    <TransferPromptsCard/>
    {!facts.recipients ? <Copy alert>Не удалось проверить получателей</Copy>:
      !facts.recipients.length && <Copy>Нет подключённых моделей</Copy>}
    {facts.recipients?.map((c,i)=><Card key={i} title={c.label} icon="cpu">
      <Copy>{c.local?"В вашей сети. ":""}{c.active?"При отправке — ваше сообщение и разрешённые сведения из памяти.":"Подключение не активно."} Дальнейший получатель запроса может зависеть от сервиса.</Copy>
      <Copy>Прошлые беседы · {c.history?"Разрешён поиск по сообщениям":"Выключены"}</Copy>
      {c.active && <Copy>Автоматический подбор слов · {facts.terms===undefined?"Не удалось проверить":facts.terms?"Разрешены обычные записи, в том числе новые":"Выключен"}</Copy>}
      {action("memory")}
      <Copy>Поисковая фраза и возможное чтение страниц {prompts==="all"?"после согласия":"без вопроса"} · {c.web}</Copy>
      {action("web")}
      {c.reads && <Copy>Читает фото, аудио и сканы обычных записей</Copy>}
    </Card>)}
    <Card icon="mic" title="Речь и файлы">
      <Copy>{facts.system?"Системная диктовка может передать речь внешней службе.":"TinyASR обрабатывает речь на телефоне."} Доступ к микрофону · {facts.mic===undefined?"Не удалось проверить":facts.mic?"разрешён":"не выдан"}.</Copy>
      {action("voice")}
      <Copy>Поиск по фото работает на телефоне. Сохранённые файлы уходят в сервис ИИ, только если вы выбрали это в настройке чтения, личные записи не уходят никогда.</Copy>
      {action("files")}
    </Card>
    <Card icon="send" title="Telegram"><Copy>{facts.account} · {facts.channel}. Импорт из «Избранного» и сообщения боту настраиваются отдельно.</Copy>{action("telegram")}</Card>
    <Card icon="hard-drive" title="Яндекс Диск"><Copy>{facts.states.disk.text}. Названия файлов и текст открытого файла получает выбранная модель, когда вы спрашиваете о Диске.</Copy>{action("disk")}</Card>
    {calendarSupported() && <Card icon="calendar" title="Календарь телефона"><Copy>Доступ выключен, пока вы его не включите. Нужные для ответа события уходят в сервис ИИ, список участников не передаётся.</Copy>{action("calendar")}</Card>}
    <Card icon="archive" title="Получатель копии"><Copy>Вы выбираете назначение зашифрованного файла. С файлом и кодом можно получить записи, вложения, диалоги и ключи.</Copy>{action("backup")}</Card>
    <Card icon="lock" title="Защита приложения"><Copy>Сейчас приложение разблокировано. Системные разрешения можно изменить на телефоне.</Copy>
      <Link label="Открыть настройки телефона" onPress={()=>void Linking.openSettings().catch(()=>{})}/>
    </Card>
  </>;
}

export function SetupScreen(){
  const n=useNavigation<SetupNav>(),t=useTheme();
  const {page,help}=useRoute<RouteProp<RootStackParams,"Setup">>().params;
  const {data,failed,refresh}=useSetup();
  const isWelcome=page==="welcome";
  const canRestore=useLocalRead(useCallback((p:string)=>isWelcome||page==="overview"?emptyForRestore(p):Promise.resolve(false),[page]));
  const [document,show]=useState(false);
  const {width,height,fontScale}=useWindowDimensions(),insets=useSafeAreaInsets();
  const compact=isWelcome && height<780;
  const first=inFirstRun(n),connected=!!data?.recipients?.some(c=>c.active);
  useFocusEffect(useCallback(()=>{
    if(!isWelcome)return;
    const sub=BackHandler.addEventListener("hardwareBackPress",()=>{BackHandler.exitApp();return true;});
    return ()=>sub.remove();
  },[isWelcome]));
  const title=(s:string,center=false)=><Text accessibilityRole="header" style={{fontWeight:"700",fontSize:24,
    color:t.text,textAlign:center?"center":"left"}}>{s}</Text>;
  const items=(ids:Feature[]|readonly Feature[])=>ids.map(id=><Row key={id} title={features[id].goal}
    icon={features[id].icon} summary={data?.states[id].text||"Проверяем…"} onPress={()=>features[id].open(n)}/>);
  const restore=canRestore.data?<Link label="Восстановить из резервной копии" onPress={()=>n.push("MemoryBackup",{restore:true})}/>:null;
  const chat=<Link label="Перейти в чат" onPress={()=>n.popToTop()}/>;
  const next=()=>openSetup(n,!connected?"connect":data?.states.memory.kind==="verified"?"options":"memory");
  const button=(label:string,onPress:()=>void)=><NebulaAction label={label} variant="primary" onPress={onPress}/>;
  const local=<Row title="Открыть память" icon="database" summary="Добавлять записи и искать на телефоне" onPress={()=>{
    if(n.isFocused()){if(first)n.popToTop();n.navigate("LocalMemory");}
  }}/>;
  return <ScrollView testID={"setup-"+page} style={{flex:1,backgroundColor:t.bg}} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{flexGrow:1,width:"100%",maxWidth:720,alignSelf:"center",paddingHorizontal:16,paddingTop:isWelcome?0:20,paddingBottom:16+insets.bottom,gap:compact?9:14}}>
    {failed && <NebulaAction label="Повторить проверку" onPress={refresh}/>}
    {isWelcome && <>
      <View style={{alignItems:"center",gap:compact?6:10}}>
        <Orb size={Math.min(width*0.61,height*(compact?0.2:0.28),240)/Math.max(1,fontScale)} backdrop={t.bg}/>
        {title("Здравствуйте! Я — PersAI",true)}
        {["Помогу запоминать важное, находить информацию, разбираться в документах и решать повседневные задачи.",
          "Просто рассказывайте мне о своих делах. Организацию информации я возьму на себя."].map(s=>
          <Text key={s} style={{color:t.muted,textAlign:"center",fontSize:compact?15:16,lineHeight:compact?20:22}}>{s}</Text>)}
      </View>
      <NebulaSurface style={{gap:10}}>
        <Text style={{color:t.muted,fontWeight:"700",letterSpacing:1,fontSize:12}}>ПРИМЕР ДИАЛОГА</Text>
        <View style={{alignSelf:"flex-end",backgroundColor:t.glow,borderRadius:14,padding:12}}>
          <Copy prominent>{document?"Когда внести платёж по договору?":"Где лежат запасные ключи?"}</Copy>
        </View>
        <View style={{flexDirection:"row",alignItems:"center",gap:8}}>
          <Orb size={28} backdrop={t.panel}/><View style={{flex:1}}><Copy prominent>{document?"До 15 мая. Срок указан в пункте 4.2 договора.":"Вы оставили их в прихожей, в верхнем ящике комода."}</Copy></View>
        </View>
        <Link label={document?"Пример с ключами":"Пример с документом"} onPress={()=>show(!document)}/>
      </NebulaSurface>
      {button("Начать настройку",next)}
      {restore}
      {restore && <Text style={{textAlign:"center",color:t.muted}}>Для переноса в пустую память</Text>}
    </>}
    {page==="overview" && <>
      {title("Проверить возможности")}
      {button("Продолжить настройку",next)}
      {restore}
      <Row title="Примеры" icon="message-square" onPress={()=>openSetup(n,"examples")}/>
      {items(featureIds)}
      <Link label="Готово" onPress={()=>n.goBack()}/>
    </>}
    {page==="connect" && <>
      {title("Давайте подключим помощника")}
      <Copy>Чтобы понимать ваши сообщения и отвечать на вопросы, мне нужна языковая модель.</Copy>
      <Row icon="headphones" title="Помогите получить ключ" summary="Покажу, где его создать, как платить и что увидит сервис." onPress={()=>openSetup(n,"services",true)}/>
      <Row icon="key" title="У меня уже есть API-ключ" summary="Выберите сервис и укажите ключ в защищённом поле." onPress={()=>openSetup(n,"services")}/>
      <Row icon="monitor" title="У меня есть локальная модель" summary="Подключите модель на вашем компьютере." onPress={()=>n.push("ModelConnections",{presetId:"local",guided:true,help:true})}/>
      <Card title="Работа без подключения">
        <Copy>Записи на телефоне доступны и без ИИ. Подключить модель можно позже.</Copy>
        <NebulaAction label="Пока пользоваться без ИИ" onPress={()=>openSetup(n,"local")}/>
      </Card>
    </>}
    {page==="services" && <>
      <Copy>Ключ даёт доступ к вашему счёту в сервисе. Не присылайте его в чат.</Copy>
      {PROVIDER_PRESETS.filter(p=>p.id!=="local").map(p=>
        <Row key={p.id} icon="cpu" title={p.name} summary={new URL(p.baseUrl).host}
          onPress={()=>n.push("ModelConnections",{presetId:p.id,guided:true,help})}/>)}
    </>}
    {page==="local" && <>
      {title("Записи на телефоне")}{local}
      <Copy>Без модели помощник не отвечает в чате. Подключиться можно позже в настройках.</Copy>
      {button("Продолжить настройку",()=>openSetup(n,"memory"))}{chat}
    </>}
    {page==="memory" && <>
      {title("Что скачать на телефон")}
      <OfflineModels/>
      <Row icon="sliders" title="Все настройки памяти" summary="Доступ к беседам и автоматический подбор слов."
        onPress={()=>n.getState().routes.some(r=>r.name==="SettingsDetail" && (r.params as {topic?:string})?.topic==="smart-search")?n.goBack():features.memory.open(n)}/>
      {button("Продолжить",()=>first||n.getState().routes.some(r=>r.name==="Setup" && (r.params as {page?:string})?.page==="overview")?openSetup(n,"options"):n.goBack())}
    </>}
    {page==="options" && <>
      {title("Что ещё вы хотите использовать?")}
      <Copy>Этот шаг можно пропустить. Всё останется в настройках.</Copy>
      {items(options)}
      {button("Продолжить",()=>openSetup(n,"examples"))}
      <Link label="Позже" onPress={()=>openSetup(n,"examples")}/>
    </>}
    {(page==="examples"||page==="help") && <>
      {title("Давайте попробуем")}
      {!connected && local}
      <Examples connected={connected} help={page==="help"}/>{chat}
    </>}
    {page==="privacy" && (data?<Privacy facts={data}/>:<Copy>{failed?"Не удалось проверить доступ":"Проверяем…"}</Copy>)}
    {page==="about" && <Card icon="info" title="PersAI">
      <Copy>Версия {Constants.expoConfig?.version||"неизвестна"} · Сборка {Constants.expoConfig?.android?.versionCode??"неизвестна"}</Copy>
      <Copy>Личный помощник для работы с записями, файлами и диалогами.</Copy>
      <Link label="Помощь и примеры" onPress={()=>openSetup(n,"help")}/>
      <Copy>© 2026 Panasenkof. Свободная программа по лицензии GNU GPL версии 3 или новее, без каких-либо гарантий. Её можно изменять и распространять на условиях этой лицензии.</Copy>
      <Link label="Исходный код и лицензия" onPress={()=>void Linking.openURL(SOURCE_URL).catch(()=>undefined)}/>
    </Card>}
  </ScrollView>;
}
