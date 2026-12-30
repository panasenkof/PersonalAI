import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { BottomSheet } from "../components/BottomSheet";
import { NebulaAction } from "../design/nebula/components";
import { nebulaSpacing } from "../design/nebula/tokens";
import { memoryErrorMessage } from "../local-memory/errors";
import type { SetupNav } from "../setup/features";
import { useTheme } from "../theme";
import { inspectDisk } from "../yandex-disk/account";
import { materializeAttachment, type Attachment } from "./attachments";
import { removeCopy, SAVE_PLACES, saveOriginal, type SavePlace } from "./save-file";

/** The owner's own action on a saved original. It needs neither a model nor a chat. */
export function SaveFileButton({ profile, attachment }: { profile: string; attachment: Attachment }) {
  const t = useTheme(), navigation = useNavigation<SetupNav>();
  const [choosing, setChoosing] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const alive = useRef(true), running = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function save(place: SavePlace) {
    if (running.current) return;
    running.current = true; setChoosing(false); setBusy(true); setError(""); setNotice("");
    try {
      if (place === "disk" && !(await inspectDisk(profile)).connected) { navigation.navigate("SettingsDetail", { topic: "disk" }); return; }
      await saveOriginal(profile, place, attachment, async () => {
        const uri = await materializeAttachment(profile, attachment);
        return { uri, close: () => removeCopy(uri) };
      });
      if (alive.current) setNotice(place === "disk" ? "Сохранено на Яндекс Диск, в папку приложения." : "Файл сохранён в выбранном месте.");
    } catch (reason) { if (alive.current) setError(memoryErrorMessage(reason)); }
    finally { running.current = false; if (alive.current) setBusy(false); }
  }
  return <View style={{ gap: nebulaSpacing.xs, alignItems: "flex-start" }}>
    <NebulaAction icon="download" size="compact" label={busy ? "Сохраняю…" : "Сохранить файл"} accessibilityLabel={"Сохранить файл " + attachment.name}
      disabled={busy} onPress={() => setChoosing(true)} />
    {error ? <Text accessibilityRole="alert" style={{ color: t.err }}>{error}</Text> : null}
    {notice ? <Text accessibilityLiveRegion="polite" style={{ color: t.ok }}>{notice}</Text> : null}
    <BottomSheet visible={choosing} title="Куда сохранить файл?" onClose={() => setChoosing(false)}>
      <Text style={{ color: t.muted }}>Копия будет без шифрования. Её увидит каждый, у кого есть доступ к выбранному месту.</Text>
      {SAVE_PLACES.map(place => <NebulaAction key={place.id} icon={place.icon} label={place.label} onPress={() => void save(place.id)} />)}
    </BottomSheet>
  </View>;
}
