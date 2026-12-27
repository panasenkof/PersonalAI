import React, { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { useProfile } from "../profile/ProfileContext";
import { DirectChatStore } from "./chat-store";
import { scheduleIndexTerms } from "./enrich-runner";
import {setupReport} from "../setup/status";
import { schedulePhotoIndex } from "../media/photo-index-runner";
import { scheduleVectors } from "../media/vector-runner";

const ChatContext = createContext<DirectChatStore | null>(null);
export function DirectChatProvider({ children }: { children: React.ReactNode }) {
  const profile = useProfile();
  const store = useMemo(() => new DirectChatStore(profile, undefined, undefined, () => { scheduleIndexTerms(profile); scheduleVectors(profile); },setupReport), [profile]);
  useEffect(() => {
    void store.initialize();
    // Older records get index words in the background after the app opens.
    scheduleIndexTerms(profile, 8000);
    scheduleVectors(profile, 10000);
    schedulePhotoIndex(profile, 12000);
    const subscription = AppState.addEventListener("change", state => {
      if (state !== "active") { store.flushDraft(); store.dismissPrivateOverlays(); }
    });
    return () => { subscription.remove(); store.dispose(); };
  }, [store]);
  return <ChatContext.Provider value={store}>{children}</ChatContext.Provider>;
}
export const useOptionalChatStore=()=>useContext(ChatContext);
export function useDirectChat() {
  const store = useContext(ChatContext);
  if (!store) throw new Error("DirectChatProvider missing");
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { store, ...snapshot, active: snapshot.conversations.find(c => c.id === snapshot.activeId) };
}
