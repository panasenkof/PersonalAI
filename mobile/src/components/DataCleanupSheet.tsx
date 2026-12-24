import Feather from "@expo/vector-icons/Feather";
import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { NebulaAction } from "../design/nebula/components";
import { useDirectChat } from "../direct-agent/ChatContext";
import { hasConversationContent } from "../direct-agent/chat-store";
import { deleteDiagnosticFiles } from "../direct-agent/diagnostics";
import { memoryErrorMessage } from "../local-memory/errors";
import { localMemoryRepository } from "../local-memory/repository";
import { localMemorySessionUnlocked, onLocalMemorySessionChange } from "../local-memory/storage";
import { purgeConfirmedTrash, trashPurgeCountLabel, type PurgeScope, type PurgeSnapshot } from "../local-memory/trash-clear";
import { clearAttachmentPreviews } from "../media/attachments";
import { useProfile } from "../profile/ProfileContext";
import { resetSettings } from "../setup/reset";
import { saveTelegramTargetId } from "../telegram/settings";
import { useTheme } from "../theme";
import { BottomSheet } from "./BottomSheet";
import { NebulaConfirmSheet } from "./NebulaConfirmSheet";

export type CleanupPart = "chats" | "notes" | "trash" | "settings";
type Plan = { chats: boolean; settings: boolean; scope?: PurgeScope; snapshot?: PurgeSnapshot; message: string };

/** The only bulk deletion dialog: settings and the trash open the same one.
 * Available to the owner only; there is no agent tool for it. */
export function DataCleanupSheet({ visible, initial, onClose, onChanged, onBackup }: {
  visible: boolean; initial?: CleanupPart; onClose: () => void;
  /** Something may have been deleted; the caller rereads its own data. */
  onChanged?: () => void; onBackup: () => void;
}) {
  const t = useTheme(), profile = useProfile();
  const { store, conversations } = useDirectChat();
  const [chosen, choose] = useState<CleanupPart[]>([]);
  const [totals, setTotals] = useState<Record<PurgeScope, number>>();
  const [plan, setPlan] = useState<Plan>();
  const [report, setReport] = useState<string[]>();
  const [progress, setProgress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const live = useRef({ profile, mounted: true });
  live.current.profile = profile;
  useEffect(() => { live.current.mounted = true; return () => { live.current.mounted = false; }; }, []);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    choose(initial ? [initial] : []); setPlan(undefined); setReport(undefined); setError(""); setTotals(undefined);
    void (async () => {
      const db = await localMemoryRepository(profile);
      const all = await db.purgeSnapshot("all"), trash = await db.purgeSnapshot("trash");
      if (active) setTotals({ all: all.items.length, trash: trash.items.length });
    })().catch(e => { if (active) setError(memoryErrorMessage(e)); });
    return () => { active = false; };
  }, [visible, initial, profile]);

  const chats = chosen.includes("chats"), settings = chosen.includes("settings");
  const scope: PurgeScope | undefined = chosen.includes("notes") ? "all" : chosen.includes("trash") ? "trash" : undefined;
  const chatCount = conversations.filter(hasConversationContent).length;
  const toggle = (part: CleanupPart) => { setError(""); choose(chosen.includes(part) ? chosen.filter(p => p !== part) : [...chosen, part]); };
  /** A running answer or a draft being saved could write after the deletion and uses the connection. */
  const checkChats = () => { if ((chats || settings || scope === "all") && store.cleanupBlocked()) throw new Error("cleanup_chat_busy"); };

  async function review() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      checkChats();
      const snapshot = scope ? await (await localMemoryRepository(profile)).purgeSnapshot(scope) : undefined;
      if (!live.current.mounted || live.current.profile !== profile) return;
      if (!chats && !settings && scope === "trash" && !snapshot?.items.length) { setError("Корзина пуста. Удалять нечего."); return; }
      const deletes = chats || Boolean(scope);
      const lines = deletes ? ["Будет удалено безвозвратно:"] : [];
      if (chats) lines.push(`• Диалоги: ${chatCount}. Также удалятся черновики сообщений и журналы диагностики.`);
      if (snapshot) lines.push(
        `• ${scope === "all" ? "Все заметки, включая архив и корзину" : "Корзина"}: ${trashPurgeCountLabel(snapshot.items.length)}. ` +
        `Вложений: ${snapshot.originalCount}, связей: ${snapshot.affectedRelationCount}. ` +
        (scope === "all" ? "Также удалятся история изменений и созданные вами разделы."
          : "Действующие заметки останутся, но потеряют связи с удалёнными."));
      if (chats && scope !== "all") lines.push("Сведения из диалогов, сохранённые в заметках, останутся.");
      if (scope && !chats) lines.push("Содержание удалённых заметок может остаться в диалогах. Помощник сможет узнать его оттуда.");
      if (settings) lines.push("Настройки вернутся к начальным. Удалятся подключения моделей, ключи и разрешения, отключится бот, выполнится выход из Telegram. " +
        "Без подключения помощник не сможет отвечать. Блокировка приложения и загруженные модели останутся.");
      lines.push(!deletes ? "Настройки и ключи можно вернуть из резервной копии или ввести заново." : "Ранее сохранённые резервные копии, сообщения в Telegram и данные у поставщика модели не удаляются. Вернуть удалённое можно только из резервной копии.");
      setPlan({ chats, settings, scope, snapshot, message: lines.join("\n\n") });
    } catch (e) { if (live.current.mounted) setError(memoryErrorMessage(e)); }
    finally { if (live.current.mounted) setBusy(false); }
  }

  async function run() {
    if (!plan || running.current) return;
    running.current = true; setBusy(true); setProgress("Удаляю…");
    // A later unlock cannot renew consent to this irreversible operation.
    let interrupted = false;
    const unsubscribe = onLocalMemorySessionChange(unlocked => { if (!unlocked) interrupted = true; });
    const allowed = () => !interrupted && live.current.mounted && live.current.profile === profile && localMemorySessionUnlocked();
    const assertActive = () => { if (!allowed()) throw new Error("application_locked"); };
    const lines: string[] = [];
    let stage = "";
    try {
      assertActive();
      checkChats();
      if (plan.chats) {
        stage = "Диалоги";
        await store.removeAll(assertActive);
        lines.push("Диалоги удалены.");
        stage = "Журналы диагностики";
        assertActive();
        await deleteDiagnosticFiles(profile, assertActive);
        lines.push("Журналы диагностики удалены.");
      }
      if (plan.scope && plan.snapshot) {
        stage = plan.scope === "all" ? "Заметки" : "Корзина";
        assertActive();
        const target = plan.scope, total = plan.snapshot.items.length;
        const db = await localMemoryRepository(profile);
        const outcome = await purgeConfirmedTrash(plan.snapshot.items, batch => db.purgeNotes(batch, target, assertActive), allowed,
          count => { if (allowed()) setProgress(`Удалено ${count} из ${total}…`); });
        if (outcome.confirmed) lines.push(`${stage}: удалено ${outcome.confirmed} из ${total}.`);
        if (outcome.error) throw outcome.error;
        if (target === "all") {
          assertActive();
          await db.clearEmptyMemory(assertActive);
          // The chosen import sections no longer exist; imports go to the Inbox.
          assertActive();
          await saveTelegramTargetId(profile, "saved", "");
          assertActive();
          await saveTelegramTargetId(profile, "bot", "");
          // Disposable decrypted previews; the app also clears them at start.
          try { clearAttachmentPreviews(); } catch { /* next start */ }
          lines.push("Память очищена.");
        }
      }
      if (plan.settings) {
        stage = "Настройки";
        assertActive();
        setProgress("Сбрасываю настройки…");
        const failed = await resetSettings(profile, assertActive);
        lines.push(failed.length
          ? `Настройки сброшены не полностью. Осталось: ${failed.join(", ")}. Проверьте соединение и запустите сброс ещё раз.`
          : "Настройки сброшены.");
      }
    } catch (e) {
      lines.push(`${stage ? stage + ": очистка не завершена. " : ""}${memoryErrorMessage(e)}`,
        "Остальное не удалялось. Проверьте данные и при необходимости запустите очистку ещё раз.");
    } finally {
      unsubscribe();
      running.current = false;
      if (live.current.mounted) { setBusy(false); setProgress(""); setPlan(undefined); setReport(lines); onChanged?.(); }
    }
  }

  const row = (part: CleanupPart, title: string, summary: string, count?: number) => {
    const implied = part === "trash" && chosen.includes("notes");
    const checked = implied || chosen.includes(part);
    return <Pressable key={part} testID={"cleanup-" + part} accessibilityRole="checkbox" accessibilityLabel={title}
      accessibilityHint={summary} aria-checked={checked} accessibilityState={{ checked, disabled: busy || implied }}
      disabled={busy || implied} onPress={() => toggle(part)}
      style={{ flexDirection: "row", gap: 12, minHeight: 56, paddingVertical: 8, opacity: implied ? 0.6 : 1 }}>
      <Feather name={checked ? "check-square" : "square"} size={22} color={t.accent} />
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={{ color: t.text, fontSize: 16, fontWeight: "700" }}>{title}{count === undefined ? "" : ` · ${count}`}</Text>
        <Text style={{ color: t.muted, fontSize: 14, lineHeight: 20 }}>{summary}</Text>
      </View>
    </Pressable>;
  };
  return <>
    <BottomSheet visible={visible && !plan} title={report ? "Итог очистки" : "Очистить данные"} onClose={() => { if (!busy) onClose(); }}>
      {report ? <>
        {report.map(line => <Text key={line} accessibilityLiveRegion="polite" style={{ color: t.text, fontSize: 16, lineHeight: 24 }}>{line}</Text>)}
        <NebulaAction icon="check" label="Закрыть" accessibilityLabel="Закрыть итог очистки" onPress={onClose} />
      </> : <>
        <Text style={{ color: t.muted, lineHeight: 21 }}>Отметьте, что удалить. Перед удалением будет предупреждение.</Text>
        {row("chats", "Диалоги", "Все беседы, черновики сообщений и журналы диагностики", chatCount)}
        {row("notes", "Все заметки, включая архив и корзину", "Записи, вложения, история изменений, связи и созданные вами разделы", totals?.all)}
        {row("trash", "Только корзина", "Записи в корзине вместе со всеми их связями", totals?.trash)}
        {row("settings", "Настройки", "Подключения моделей и ключи, разрешения, лимиты, голос, оформление, бот и вход в Telegram")}
        <NebulaAction icon="check-square" size="compact" label="Выбрать всё" disabled={busy} onPress={() => choose(["chats", "notes", "settings"])} />
        <NebulaAction icon="shield" size="compact" label="Сначала сделать резервную копию" disabled={busy} onPress={() => { onClose(); onBackup(); }} />
        {error ? <Text accessibilityRole="alert" style={{ color: t.err, lineHeight: 21 }}>{error}</Text> : null}
        <NebulaAction icon="alert-triangle" variant="danger" label="Продолжить" accessibilityLabel="Продолжить к подтверждению очистки"
          disabled={busy || !chosen.length} onPress={() => void review()} />
      </>}
    </BottomSheet>
    <NebulaConfirmSheet visible={visible && Boolean(plan)} title={plan && !plan.chats && !plan.scope ? "Сбросить настройки?" : "Удалить навсегда?"} message={plan?.message || ""}
      confirmLabel={busy ? progress : plan && !plan.chats && !plan.scope ? "Сбросить" : "Удалить"} danger disabled={busy} delaySeconds={busy ? 0 : 5}
      onCancel={() => { if (!busy) setPlan(undefined); }} onConfirm={() => void run()} />
  </>;
}
