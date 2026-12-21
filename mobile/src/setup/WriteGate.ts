import {createContext} from "react";

/** A settings host supplies the same first-write decision to both Telegram channels. */
export const WriteGate=createContext<(write:()=>void)=>void>(write=>write());
