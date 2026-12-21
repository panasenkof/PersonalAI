import React from "react";
import {View} from "react-native";
import {useIsFocused} from "@react-navigation/native";
import {ArtworkVisibility,useHomeVisuals} from "../design/nebula/homeVisuals";
import {NebulaHomeArtwork} from "../design/nebula/NebulaHomeArtwork";

/** The native artwork is hidden outside a visibility provider. Honour the
 * same focus, foreground, appearance and reduced-motion policy as Home. */
export function SetupOrb({size,backdrop}:{size:number;backdrop:string}){
  const scene=useHomeVisuals("idle",useIsFocused(),false,false);
  const diameter=Math.round(size*0.82);
  return <ArtworkVisibility.Provider value={{...scene,animate:size>=96&&scene.animate,status:null}}>
    <View style={{width:diameter,height:diameter,overflow:"hidden",alignItems:"center",justifyContent:"center"}}>
      <NebulaHomeArtwork size={size} backdrop={backdrop}/>
    </View>
  </ArtworkVisibility.Provider>;
}
