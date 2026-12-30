import React,{useState} from "react";
import {ScrollView,Text,Pressable,View} from "react-native";
import {useNavigation} from "@react-navigation/native";
import {useSafeAreaInsets} from "react-native-safe-area-context";
import Constants from "expo-constants";
import Feather from "@expo/vector-icons/Feather";
import {DataCleanupSheet} from "../components/DataCleanupSheet";
import {SetupOrb} from "../setup/SetupOrb";
import {NebulaSurface,NebulaAction} from "../design/nebula/components";
import {useTheme} from "../theme";
import {Badge,type Icon} from "../setup/Surface";
import {calendarSupported} from "../calendar/access";
import {features,openSetup,type Feature,type SetupNav} from "../setup/features";
import {useSetup} from "../setup/useSetup";

export function DeviceSettingsScreen(){
  const n=useNavigation<SetupNav>(),t=useTheme(),insets=useSafeAreaInsets();
  const {data,failed,refresh}=useSetup();
  const [cleanup,openCleanup]=useState(false);
  const pending=failed?"Не удалось проверить":"Проверяем…";
  const row=(title:string,icon:Icon,summary:string,onPress:()=>void,entry=false)=>
    <Pressable key={title} accessibilityRole="button" accessibilityLabel={title} accessibilityHint={summary}
      onPress={onPress} style={({pressed})=>({flexDirection:"row",alignItems:"center",minHeight:70,gap:12,
        paddingVertical:14,opacity:pressed?0.65:1})}>
      {entry?<SetupOrb size={44} backdrop={t.soft}/>:<Badge icon={icon}/>}
      <View style={{flex:1,gap:5}}>
        <Text style={{color:t.text,fontWeight:"700",fontSize:16}}>{title}</Text>
        <Text style={{color:t.muted,fontSize:14,lineHeight:20}}>{summary}</Text>
      </View>
      <Feather name="chevron-right" size={18} color={t.muted}/>
    </Pressable>;
  const item=(id:Feature)=>row(features[id].title,features[id].icon,data?.states[id].text||pending,()=>features[id].open(n));
  const group=(title:string,...items:React.ReactNode[])=><View style={{gap:9}}>
    <Text accessibilityRole="header" style={{color:t.muted,fontSize:13,fontWeight:"700",letterSpacing:0.6}}>{title.toUpperCase()}</Text>
    <NebulaSurface style={{paddingVertical:0}}>{items.map((child,i)=>
      <View key={i} style={{borderTopWidth:i?1:0,borderTopColor:t.line}}>{child}</View>)}</NebulaSurface>
  </View>;
  return <ScrollView testID="settings-overview" style={{backgroundColor:t.bg}} contentContainerStyle={{
    padding:16,gap:24,width:"100%",maxWidth:720,alignSelf:"center",paddingBottom:24+insets.bottom}}>
    <NebulaSurface elevated style={{paddingVertical:4}}>{row("Начальная настройка","star",
      "Пройти настройку и проверить возможности",()=>openSetup(n,"overview"),true)}</NebulaSurface>
    {failed && <NebulaAction label="Повторить проверку" onPress={refresh}/>}
    {group("Искусственный интеллект",item("model"),item("web"),row("Лимиты и расходы","bar-chart-2",
      data?.limit?"До "+data.limit+" обращений на сообщение":data?"Не удалось проверить":pending,
      ()=>n.navigate("SettingsDetail",{topic:"limits"})))}
    {group("Память и данные",row("Обо мне и указания","user","Что помощник учитывает в каждом разговоре",()=>n.navigate("SettingsDetail",{topic:"profile"})),
      row("Управление памятью","database","Память открыта",()=>n.navigate("LocalMemory")),
      item("memory"),item("backup"),
      row("Очистить данные","trash-2","Диалоги, заметки, корзина или настройки",()=>openCleanup(true)))}
    {group("Голос и материалы",item("files"),item("offline"),item("voice"),item("photos"))}
    {group("Подключённые сервисы",item("telegram"),item("disk"),...(calendarSupported()?[item("calendar")]:[]))}
    {group("Приложение",
      row("Оформление","moon","Вид чата и анимация",()=>n.navigate("SettingsDetail",{topic:"appearance"})),
      row("Конфиденциальность и безопасность","shield",data?.recipients?
        data.recipients.some(c=>c.history)?"Доступ к беседам разрешён":"Доступ к беседам выключен":data?"Не удалось проверить":pending,
        ()=>openSetup(n,"privacy")),
      row("Помощь и примеры","book-open","Примеры сообщений и подсказки",()=>openSetup(n,"help")),
      row("Диагностика","activity","Отчёты на устройстве",()=>n.navigate("DiagnosticLogs")),
      row("О приложении","info","PersAI · "+(Constants.expoConfig?.version||"Версия неизвестна"),()=>openSetup(n,"about")))}
    <DataCleanupSheet visible={cleanup} onClose={()=>openCleanup(false)} onChanged={refresh}
      onBackup={()=>n.navigate("MemoryBackup")}/>
  </ScrollView>;
}
