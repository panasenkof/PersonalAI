import React from "react";
import { Modal, ScrollView, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useApplicationVisible, registerApplicationModal } from "../security/visibility";
import { NebulaAction } from "../design/nebula/components";
import { Linking, Platform, Text } from "react-native";
import type { TextStyle } from "react-native";
import { hasMarkdown, parseMarkdown, tableParts, parseInline } from "./markdown-parse";
import type { Span } from "./markdown-parse";
import { useTheme } from "../theme";
import { resolveArticleCitation } from "../direct-agent/article-citations";
import type { ChatArticleReadReport } from "../direct-agent/conversations";

/** Only completed chat replies opt in. Other views keep one selectable text. */
type MarkdownProps = { tables?:boolean;
  text:string; style?:TextStyle; numberOfLines?:number;
  articleReadReport?:ChatArticleReadReport; onArticleSourcePress?:(id:string,source:import("../local-memory/types").NoteSource)=>void;
};
export function MarkdownText({ text, style, numberOfLines, articleReadReport, onArticleSourcePress, tables }:MarkdownProps) {
  const t = useTheme();
  if(tables && text.includes("|") && !numberOfLines){
    const parts=tableParts(text);
    const props={style,articleReadReport,onArticleSourcePress};
    if(parts.length)return <View style={{gap:8}}>{parts.map((part,index)=>typeof part==="string"
      ? !!part.trim() && <MarkdownText key={index} {...props} text={part}/>
      : <AnswerTable key={index} rows={part} {...props}/>)}</View>;
  }
  const mono = Platform.OS === "ios" ? "Menlo" : "monospace";
  // Even without a trusted report, an invented marker must not look clickable.
  const citationMode=!!onArticleSourcePress;
  if (!hasMarkdown(text,citationMode)) return <Text selectable numberOfLines={numberOfLines} style={style}>{text}</Text>;
  const plain = (s: Span) => !s.bold && !s.italic && !s.code && !s.url && !s.citation;
  const spans = (items: Span[], prefix: string) => items.length === 1 && plain(items[0]) ? items[0].text : items.map((s, i) => {
    if (s.citation) {
      const verified=resolveArticleCitation(articleReadReport,s.citation);
      return <Text key={prefix+i} accessibilityRole={verified?"link":undefined}
        accessibilityLabel={verified ?
          "Открыть сохранённую заметку "+verified.title+", прочитанный диапазон "+
          verified.startChar+"–"+verified.endChar : "Источник не проверен"}
        onPress={verified ? ()=>onArticleSourcePress?.(verified.id,{id:verified.id,version:verified.version,
          range:{startChar:verified.startChar,endChar:verified.endChar}}) : undefined}
        style={verified ? {color:t.accent,textDecorationLine:"underline" as const} : {color:t.muted}}>
        {verified ? "〔"+verified.index+"〕" : "〔источник не проверен〕"}
      </Text>;
    }
    return plain(s) ? s.text : <Text key={prefix + i}
    onPress={s.url ? () => void Linking.openURL(s.url!).catch(() => undefined) : undefined}
    style={{ ...(s.bold ? { fontWeight: "700" as const } : {}), ...(s.italic ? { fontStyle: "italic" as const } : {}),
      ...(s.code ? { fontFamily: mono, backgroundColor: t.soft } : {}), ...(s.url ? { color: t.accent, textDecorationLine: "underline" as const } : {}) }}>{s.text}</Text>;
  });
  const blocks = parseMarkdown(text,citationMode);
  return <Text selectable numberOfLines={numberOfLines} style={style}>
    {blocks.map((b, i) => {
      const nl = i < blocks.length - 1 ? "\n" : "";
      const key = "b" + i;
      switch (b.kind) {
        case "blank": return <Text key={key}>{nl}</Text>;
        case "rule": return <Text key={key} style={{ color: t.muted }}>{"──────────" + nl}</Text>;
        case "code": return <Text key={key} style={{ fontFamily: mono, backgroundColor: t.soft }}>{b.text + nl}</Text>;
        case "heading": return <Text key={key} style={{ fontWeight: "800", fontSize: b.level <= 2 ? 19 : 17 }}>{spans(b.spans, key)}{nl}</Text>;
        case "bullet": return <Text key={key}>{"   ".repeat(b.depth) + "•  "}{spans(b.spans, key)}{nl}</Text>;
        case "numbered": return <Text key={key}>{"   ".repeat(b.depth) + b.number + ".  "}{spans(b.spans, key)}{nl}</Text>;
        case "quote": return <Text key={key} style={{ color: t.muted, fontStyle: "italic" }}>{"│ "}{spans(b.spans, key)}{nl}</Text>;
        default: return <Text key={key}>{spans(b.spans, key)}{nl}</Text>;
      }
    })}
  </Text>;
}

function AnswerTable({rows,style,articleReadReport,onArticleSourcePress}:Omit<MarkdownProps,"text">&{rows:string[][]}){
  const t=useTheme(),visible=useApplicationVisible();
  const {fontScale}=useWindowDimensions();
  const [mode,setMode]=React.useState<"grid"|"text">();
  const [width,setWidth]=React.useState(0);
  const expanded=!!mode;
  React.useLayoutEffect(()=>{
    if(!visible){setMode(undefined);return;}
    if(expanded)return registerApplicationModal();
  },[visible,expanded]);
  const close=()=>setMode(undefined);
  const widths=rows[0].map((_,i)=>{
    const longest=Math.max(...rows.map(row=>row[i].length));
    return Math.max(56,Math.min(208,24+longest*9*Math.max(1,fontScale)));
  });
  const total=widths.reduce((a,b)=>a+b,0);
  const grid=(expanded:boolean)=>{
    const space=expanded ? 0 : Math.max(0,width-total)/widths.length;
    const body=rows.map((row,i)=><View key={i} style={{flexDirection:"row",
      backgroundColor:i%2?t.panel:t.soft,borderBottomWidth:1,borderColor:t.line}}>
      {row.map((cell,j)=><View key={j} style={{width:widths[j]+space,padding:9,justifyContent:"center"}}>
        <MarkdownText text={cell} style={{...style,fontWeight:i?"400":"700"}}
          articleReadReport={articleReadReport} onArticleSourcePress={onArticleSourcePress &&
            ((id,source)=>{close();onArticleSourcePress(id,source);})}/>
      </View>)}
    </View>);
    return <ScrollView horizontal nestedScrollEnabled style={{flex:expanded?1:undefined}}
        accessibilityLabel={"Таблица, строк данных "+(rows.length-1)+", столбцов "+rows[0].length}>
      {expanded ? <ScrollView nestedScrollEnabled stickyHeaderIndices={[0]}>{body}</ScrollView> : <View>{body}</View>}
    </ScrollView>;
  };
  return <View style={{borderRadius:12,overflow:"hidden",borderWidth:1,borderColor:t.line}}
      onLayout={e=>setWidth(Math.floor(e.nativeEvent.layout.width)-2)}>
    {grid(false)}
    <NebulaAction icon="maximize-2" label="Развернуть таблицу" onPress={()=>setMode("grid")}/>
    {visible && mode && <Modal visible onRequestClose={close} animationType="none">
      <SafeAreaView style={{flex:1,backgroundColor:t.bg}}>
        <View style={{flexDirection:"row",justifyContent:"space-between",flexWrap:"wrap"}}>
          <NebulaAction label={mode==="grid"?"Текст для копирования":"Таблица"}
            onPress={()=>setMode(mode==="grid"?"text":"grid")}/>
          <NebulaAction icon="x" label="Закрыть" onPress={close}/>
        </View>
        {mode==="grid"?grid(true):<ScrollView contentContainerStyle={{padding:16}}>
          <Text selectable style={style}>{rows.map(row=>row.map(cell=>parseInline(cell,{},true).map(s=>
            s.citation ? (resolveArticleCitation(articleReadReport,s.citation)?"〔"+s.citation.index+"〕":"〔источник не проверен〕")
            : s.text).join("")).join("\t")).join("\n")}</Text>
        </ScrollView>}
      </SafeAreaView>
    </Modal>}
  </View>;
}
