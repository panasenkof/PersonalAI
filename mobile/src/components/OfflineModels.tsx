import React, { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import Feather from "@expo/vector-icons/Feather";
import { NebulaAction } from "../design/nebula/components";
import { nebulaRadii, nebulaSpacing, nebulaTouch } from "../design/nebula/tokens";
import { cancelOffline, downloadOffline, removeOffline, useOfflineModels, useOfflineQueue, type OfflineId, type OfflineModel } from "../media/offline-models";
import { usePhotoIndexState } from "../media/photo-index-runner";
import { refreshVectorStatus, useVectorState } from "../media/vector-runner";
import { useProfile } from "../profile/ProfileContext";
import { Card, Copy, Link } from "../setup/Surface";
import { useTheme } from "../theme";
import { NebulaConfirmSheet } from "./NebulaConfirmSheet";

const size = (mb: number) => String(mb).replace(".", ",") + " МБ";

/** One list of downloads for the settings and the setup wizard. */
export function OfflineModels() {
  const t = useTheme(), profile = useProfile();
  const models = useOfflineModels(), queue = useOfflineQueue();
  const vectors = useVectorState(), photos = usePhotoIndexState();
  const [chosen, choose] = useState<OfflineId[]>([]);
  const [removing, remove] = useState<OfflineModel>();
  const searchReady = models.some(m => m.id === "search" && m.state === "ready");
  useEffect(() => { if (profile && searchReady) void refreshVectorStatus(profile); }, [profile, searchReady]);
  const picked = models.filter(m => m.state === "absent" && chosen.includes(m.id));
  const total = Math.ceil(picked.reduce((sum, m) => sum + (m.approxMb ?? 0), 0));
  const detail = (m: OfflineModel) => m.state === "checking" ? "Проверяем…"
    : m.state === "unsupported" ? "Недоступно на этом телефоне"
    : m.state === "downloading" ? m.approxMb ? "Скачивается: " + m.percent + "%" : "Скачивается…"
    : m.state === "absent" ? queue.includes(m.id) ? "Ждёт очереди" : m.purpose + (m.approxMb ? " · " + size(m.approxMb) : " · загрузит система Android")
    : m.id === "search" && vectors.total > vectors.done ? "Скачано · готово " + vectors.done + " из " + vectors.total
    : m.id === "photos" && photos.running ? "Скачано · готовлю фото, осталось " + photos.left
    : "Скачано";
  return <Card icon="download" title="Для работы офлайн">
    <Copy>Отметьте, что скачать. Всё работает на телефоне, ваши данные никуда не уходят. Интернет нужен только для загрузки.</Copy>
    {models.map(m => {
      const on = chosen.includes(m.id), free = m.state === "absent" && !queue.length;
      return <View key={m.id} style={{ gap: nebulaSpacing.xs }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: nebulaSpacing.sm }}>
          <Pressable accessibilityRole="checkbox" accessibilityLabel={m.title} accessibilityHint={detail(m)}
            aria-checked={m.state === "ready" || on} accessibilityState={{ checked: m.state === "ready" || on, disabled: !free }} disabled={!free}
            onPress={() => choose(list => on ? list.filter(id => id !== m.id) : [...list, m.id])}
            style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: nebulaSpacing.md, minHeight: nebulaTouch.minimum,
              padding: nebulaSpacing.sm, borderWidth: 1, borderRadius: nebulaRadii.field, borderColor: on && free ? t.secondary : t.line }}>
            <Feather name={m.state === "ready" ? "check-circle" : on ? "check-square" : "square"} size={22} color={m.state === "ready" ? t.ok : t.secondary} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.text, fontWeight: "600" }}>{m.title}</Text>
              <Text accessibilityLiveRegion="polite" style={{ color: t.muted }}>{detail(m)}</Text>
            </View>
          </Pressable>
          {m.state === "ready" && m.removable && !queue.length ? <Link label="Удалить" onPress={() => remove(m)} /> : null}
        </View>
        {m.error ? <Copy alert>{m.error}</Copy> : null}
      </View>;
    })}
    {vectors.error ? <Copy alert>{vectors.error}</Copy> : null}
    {photos.failed ? <Copy>Не удалось подготовить фото для поиска: {photos.failed}. Попробую ещё раз при следующем запуске.</Copy> : null}
    {queue.length ? <NebulaAction icon="x" label="Остановить загрузку" onPress={cancelOffline} />
      : picked.length ? <NebulaAction icon="download" variant="primary" label={total ? "Скачать · " + total + " МБ" : "Скачать"}
        onPress={() => { choose([]); void downloadOffline(profile, picked.map(m => m.id)); }} /> : null}
    {total > 50 && !queue.length ? <Copy>Лучше скачивать по Wi-Fi.</Copy> : null}
    <NebulaConfirmSheet visible={Boolean(removing)} title={"Удалить «" + (removing?.title || "") + "»?"}
      message="Освободится место. Записи, фото и найденный текст останутся, скачать можно снова."
      confirmLabel="Удалить" cancelLabel="Отмена" danger onCancel={() => remove(undefined)}
      onConfirm={() => { if (removing) void removeOffline(removing.id); remove(undefined); }} />
  </Card>;
}
