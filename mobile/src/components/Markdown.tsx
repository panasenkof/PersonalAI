import React from "react";
import { Animated, Linking, Platform, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { tableLayout } from "./table-layout";
import { BottomSheet } from "./BottomSheet";
import { NebulaAction } from "../design/nebula/components";
import type { TextStyle } from "react-native";
import { hasMarkdown, parseMarkdown, tableParts, parseInline } from "./markdown-parse";
import type { Span } from "./markdown-parse";
import { useTheme } from "../theme";
import { resolveArticleCitation } from "../direct-agent/article-citations";
import type { ChatArticleReadReport } from "../direct-agent/conversations";

/** Only completed chat replies opt in. Other views keep one selectable text. */
type MarkdownProps = { tables?:boolean;
  text:string; style?:TextStyle; numberOfLines?:number; onPress?:()=>void;
  articleReadReport?:ChatArticleReadReport; onArticleSourcePress?:(id:string,source:import("../local-memory/types").NoteSource)=>void;
};
export function MarkdownText({ text, style, numberOfLines, onPress, articleReadReport, onArticleSourcePress, tables }:MarkdownProps) {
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
  if (!hasMarkdown(text,citationMode)) return <Text selectable onPress={onPress} numberOfLines={numberOfLines} style={style}>{text}</Text>;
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
  return <Text selectable onPress={onPress} numberOfLines={numberOfLines} style={style}>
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

type TableProps=Omit<MarkdownProps,"text">&{rows:string[][]};
function TableGrid({rows,style,articleReadReport,onArticleSourcePress,expanded}:TableProps & {expanded:boolean}){
  const t=useTheme();
  const {fontScale}=useWindowDimensions();
  const [size,setSize]=React.useState({width:0,height:0});
  const [header,setHeader]=React.useState(0);
  const scrollX=React.useRef(new Animated.Value(0)).current;
  const {total,widths,overflow,pin}=React.useMemo(()=>tableLayout(rows,size.width,fontScale,style?.fontSize),
    [rows,size.width,fontScale,style?.fontSize]);
  const sticky=expanded && header>0 && header<=size.height/2;
  const body=rows.map((row,i)=>{
    const fill=i%2?t.panel:t.soft;
    const line=<View key={i} testID={"table-row-"+i}
        style={{flexDirection:"row",width:total,backgroundColor:fill,borderBottomWidth:1,borderColor:t.line}}
        onLayout={!i && expanded?e=>setHeader(e.nativeEvent.layout.height):undefined}>
      {row.map((cell,j)=><Animated.View key={j} style={[{width:widths[j],padding:9,justifyContent:"center"},
        expanded && pin && !j ? {backgroundColor:fill,zIndex:1,transform:[{translateX:scrollX}]}:null]}>
        <MarkdownText text={cell} style={{...style,fontWeight:i?"400":"700"}}
          articleReadReport={articleReadReport} onArticleSourcePress={onArticleSourcePress}/>
      </Animated.View>)}
    </View>;
    // React Native moves the direct sticky child's style to an animated
    // wrapper. Own the row layout one level lower so its cells stay siblings
    // on a horizontal axis even when the sticky header toggles on rotation.
    return !i && expanded ? <View key={i} testID="table-header-slot">{line}</View> : line;
  });
  return <View style={expanded?{flex:1,minHeight:0}:undefined} testID={expanded?"table-expanded":"table-inline"}
      onLayout={({nativeEvent:{layout}})=>setSize({width:Math.floor(layout.width),height:expanded?layout.height:0})}>
    {overflow && <Text style={{color:t.secondary,paddingHorizontal:9,paddingVertical:5,fontSize:13}}>
      Прокрутите по горизонтали, чтобы увидеть все столбцы
    </Text>}
    <Animated.ScrollView horizontal nestedScrollEnabled style={expanded?{flex:1}:{flexGrow:0}}
        scrollEventThrottle={16} onScroll={expanded?Animated.event([{nativeEvent:{contentOffset:{x:scrollX}}}],
          {useNativeDriver:Platform.OS!=="web"}):undefined}
        accessibilityLabel={"Таблица, строк данных "+(rows.length-1)+", столбцов "+rows[0].length}>
      {expanded ? <ScrollView style={{width:total}} nestedScrollEnabled stickyHeaderIndices={sticky?[0]:undefined}>
        {body}
      </ScrollView> : <View style={{width:total}}>{body}</View>}
    </Animated.ScrollView>
  </View>;
}

function AnswerTable({rows,style,articleReadReport,onArticleSourcePress}:TableProps){
  const t=useTheme();
  const [mode,setMode]=React.useState<"grid"|"text">();
  const close=()=>setMode(undefined);
  const grid=(expanded:boolean)=><TableGrid {...{expanded,rows,style,articleReadReport}}
    onArticleSourcePress={onArticleSourcePress && ((id,source)=>{close();onArticleSourcePress(id,source);})}/>;
  return <View style={{borderRadius:12,overflow:"hidden",borderWidth:1,borderColor:t.line}}>
    {grid(false)}
    <NebulaAction icon="maximize-2" label="Развернуть таблицу" onPress={()=>setMode("grid")}/>
    {mode && <BottomSheet visible fullScreen title="Таблица" onClose={close}>
        <View style={{flexDirection:"row",justifyContent:"space-between",flexWrap:"wrap",paddingHorizontal:8,paddingVertical:4,gap:4}}>
          <NebulaAction label={mode==="grid"?"Текст для копирования":"Таблица"}
            onPress={()=>setMode(mode==="grid"?"text":"grid")}/>
          <NebulaAction icon="x" label="Закрыть" onPress={close}/>
        </View>
        {mode==="grid"?grid(true):<ScrollView contentContainerStyle={{padding:16}}>
          <Text selectable style={style}>{rows.map(row=>row.map(cell=>parseInline(cell,{},true).map(s=>
            s.citation ? (resolveArticleCitation(articleReadReport,s.citation)?"〔"+s.citation.index+"〕":"〔источник не проверен〕")
            : s.text).join("")).join("\t")).join("\n")}</Text>
        </ScrollView>}
    </BottomSheet>}
  </View>;
}
