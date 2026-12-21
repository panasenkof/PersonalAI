import {createContext,useContext} from "react";
import type {NebulaThemeName} from "./tokens";

// The native shell always uses the approved dark scene. QA can render the other palette.
export const NebulaScheme=createContext<NebulaThemeName>("dark");
export function useAppScheme(){return useContext(NebulaScheme);}
