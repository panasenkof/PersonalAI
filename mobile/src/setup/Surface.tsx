import React from "react";
import { Pressable, Text, View } from "react-native";
import Feather from "@expo/vector-icons/Feather";
import { NebulaSurface } from "../design/nebula/components";
import { useTheme } from "../theme";
export type Icon = React.ComponentProps<typeof Feather>["name"];

export function Copy({children, prominent=false, alert=false}:React.PropsWithChildren<{prominent?:boolean;alert?:boolean}>) {
  const t=useTheme();
  return <Text accessibilityRole={alert?"alert":undefined} style={{color:alert?t.err:prominent?t.text:t.muted,
    fontWeight:prominent?"600":"400",fontSize:15,lineHeight:22}}>{children}</Text>;
}

export function Badge({icon}:{icon:Icon}) {
  const t=useTheme();
  return <View style={{backgroundColor:t.glow,padding:9,borderRadius:12}}>
    <Feather name={icon} size={20} color={t.secondary} />
  </View>;
}

export function Card({icon,title,children,hero=false}:React.PropsWithChildren<{title:string;icon?:Icon;hero?:boolean}>) {
  const t=useTheme();
  return <NebulaSurface elevated={hero} style={{gap:12}}>
    <View style={{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:10}}>
      {icon && <Badge icon={icon}/>}
      <Text accessibilityRole="header" style={{fontWeight:"700",flexGrow:1,flexShrink:1,
        color:t.text,fontSize:hero?20:17}}>{title}</Text>
    </View>{children}
  </NebulaSurface>;
}

export function Link({label,onPress,disabled=false}:{label:string;onPress:()=>void;disabled?:boolean}) {
  const t=useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
    style={{minWidth:48,minHeight:48,paddingHorizontal:8,alignItems:"center",justifyContent:"center"}}>
    <Text style={{color:t.secondary,fontWeight:"600",fontSize:15,textAlign:"center"}}>{label}</Text>
  </Pressable>;
}
