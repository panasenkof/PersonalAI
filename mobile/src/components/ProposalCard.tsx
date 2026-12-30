/** ARCH-4: one chat card for every explicit user-confirmed proposal.
 * All actions are callbacks into DirectChatStore; this component cannot write
 * memory or bypass ACL/version checks. Styling mirrors the legacy two cards.
 */
import React from "react";
import Feather from "@expo/vector-icons/Feather";
import { Pressable, Text, View } from "react-native";
import { NebulaAction } from "../design/nebula/components";
import type { ChatRow } from "../direct-agent/conversations";
import type { InboxTriageProposal } from "../direct-agent/inbox-triage-proposal";
import type { SavePlace } from "../media/save-file";
import { rowProposals, rowReceipts, type ProposalCardView, type ProposalKind, type ReceiptView } from "../direct-agent/proposals";
import { ChatAttachmentList } from "../media/ChatAttachmentList";
import { useTheme } from "../theme";

export function ProposalCard({ view, busy, working, onConfirm, onDismiss, onOpenNote }: {
  view: ProposalCardView;
  busy: boolean;
  working: boolean;
  onConfirm: (place?: SavePlace) => void;
  onDismiss: () => void;
  onOpenNote: (id: string) => void;
}) {
  const t = useTheme();
  const move = Boolean(view.openNoteId);
  return <View style={{
    borderWidth: 1, borderColor: t.line, borderRadius: 16,
    padding: 12, backgroundColor: t.panel, gap: 8,
  }}>
    <Text style={{ color: t.text, fontWeight: "700" }}>{view.heading}</Text>
    {move && view.openNoteId ? <Pressable
      accessibilityRole="link"
      accessibilityLabel={"Открыть запись " + (view.lines[0] || "")}
      onPress={() => onOpenNote(view.openNoteId!)}
      style={{ minHeight: 40, justifyContent: "center" }}>
      <Text style={{ color: t.accent, fontWeight: "600" }}>{view.lines[0]}</Text>
    </Pressable> : <Text style={{ color: t.text }}>{view.lines[0]}</Text>}
    {view.lines.slice(1).map((line, index) =>
      <Text key={index} style={index === 0 && move
        ? { color: t.text }
        : { color: t.muted, fontSize: 12 }}>{line}</Text>)}
    {view.photos?.length ? <ChatAttachmentList files={view.photos}/> : null}
    {view.note ? <Text style={{ color: t.muted, fontSize: 12 }}>{view.note}</Text> : null}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {view.places && !working ? view.places.map(place => <NebulaAction key={place.id} icon={place.icon} variant="primary"
        label={place.label} disabled={busy} onPress={() => onConfirm(place.id)} />) : <NebulaAction
        icon={view.confirmIcon as React.ComponentProps<typeof Feather>["name"]}
        variant={view.danger ? "danger" : "primary"}
        label={working ? view.workingLabel ?? (move ? "Переношу…" : "Проверяю…") : view.confirmLabel}
        disabled={busy} onPress={() => onConfirm()} />}
      <NebulaAction icon="x" label="Отмена" size="compact"
        disabled={busy} onPress={onDismiss} />
    </View>
  </View>;
}

/** Selectable Inbox review is a presentation of the same ARCH-4 proposal;
 * it cannot read hidden notes or write storage directly. */
export function InboxTriageProposalCard({proposal,busy,working,onConfirm,onDismiss}:{
  proposal:InboxTriageProposal;
  busy:boolean;working:boolean;
  onConfirm:(selectedIds:readonly string[])=>void;
  onDismiss:()=>void;
}) {
  const t=useTheme();
  const [selected,setSelected]=React.useState<string[]>(()=>proposal.items.map(item=>item.noteId));
  const toggle=(id:string)=>setSelected(current=>current.includes(id)
    ?current.filter(value=>value!==id):[...current,id]);
  return <View testID="inbox-triage-proposal-card" style={{
    borderWidth:1,borderColor:t.line,borderRadius:16,
    padding:12,backgroundColor:t.panel,gap:10,
  }}>
    <Text style={{color:t.text,fontWeight:"700"}}>Разобрать «Входящие» — выберите записи</Text>
    {proposal.items.map(item=><Pressable
      key={item.noteId} testID={"inbox-triage-item-"+item.noteId}
      accessibilityRole="checkbox"
      accessibilityState={{checked:selected.includes(item.noteId),disabled:busy}}
      accessibilityLabel={(item.displayTitle||"Заметка")+" — раздел "+(item.targetSectionName||item.targetSectionSlug)}
      disabled={busy} onPress={()=>toggle(item.noteId)}
      style={{flexDirection:"row",alignItems:"flex-start",gap:10,minHeight:48,
        paddingVertical:7,borderBottomWidth:1,borderColor:t.line}}>
      <Feather name={selected.includes(item.noteId)?"check-square":"square"}
        size={22} color={selected.includes(item.noteId)?t.accent:t.muted}/>
      <View style={{flex:1,gap:3}}>
        <Text style={{color:t.text,fontWeight:"600"}}>{item.displayTitle||"Заметка"}</Text>
        <Text style={{color:t.muted,fontSize:12}}>
          {"→ "+(item.targetSectionName||item.targetSectionSlug)}
        </Text>
        <Text style={{color:t.muted,fontSize:12}}>{item.reason}</Text>
      </View>
    </Pressable>)}
    <Text style={{color:t.muted,fontSize:12}}>
      После переноса выбранные записи станут доступны помощнику.
      Перенос можно отменить.
    </Text>
    <View style={{flexDirection:"row",flexWrap:"wrap",gap:8}}>
      <NebulaAction icon="check" variant="primary"
        label={working?"Применяю…":"Применить выбранные ("+selected.length+")"}
        disabled={busy||selected.length===0} onPress={()=>onConfirm(selected)}/>
      <NebulaAction icon="x" label="Отклонить" size="compact"
        disabled={busy} onPress={onDismiss}/>
    </View>
  </View>;
}

export function ReceiptLine({ view, kind, busy, working, onUndo }: {
  view: ReceiptView;
  kind: ProposalKind;
  busy: boolean;
  working: boolean;
  onUndo: () => void;
}) {
  const t = useTheme();
  const [heading, ...details] = view.text.split("\n");
  return <View style={{
    borderWidth: 1, borderColor: t.line, borderRadius: 16,
    padding: 12, backgroundColor: t.panel, gap: kind === "section" ? 4 : 8,
  }}>
    <Text style={{ color: t.text, fontWeight: "700" }}>{heading}</Text>
    {details.map((line, index) => <Text key={index} style={{ color: t.muted }}>{line}</Text>)}
    {view.undoable && !view.undone ?
      <NebulaAction icon="rotate-ccw" label={working ? "Отмена…" : kind==="inbox_triage" ? "Отменить разбор" : kind==="merge_notes" ? "Отменить объединение" : kind==="correct_note" ? "Отменить правку" : kind==="calendar" ? "Убрать из календаря" : "Отменить перенос"}
        size="compact" disabled={busy} onPress={onUndo} /> : null}
  </View>;
}


/** One entry point for both persisted proposal kinds in every assistant row. */
export function ChatProposalCards({ row, busy, working, onConfirm, onDismiss, onUndo, onOpenNote }: {
  row: ChatRow;
  busy: boolean;
  working: boolean;
  onConfirm: (target:object, selectedIds?:readonly string[], place?:SavePlace) => void;
  onDismiss: (target:object) => void;
  onUndo: (target:object) => void;
  onOpenNote: (id: string) => void;
}) {
  const approval = row.inboxApproval;
  return <>
    {approval ? <ProposalCard
      view={{heading:"Разрешить разбор «Входящих»?",
        lines:[approval.label],
        note:"После подтверждения выбранной модели будет передано не более "+approval.limit+" записей: заголовок, до 600 символов текста каждой. Без вашего согласия записи не читаются. Сейчас никаких изменений в памяти не выполняется.",
        confirmLabel:"Разрешить разбор",confirmIcon:"check",danger:false}}
      busy={busy} working={working} onConfirm={()=>onConfirm(approval)} onDismiss={()=>onDismiss(approval)}
      onOpenNote={onOpenNote} /> : null}
    {rowProposals(row).map(({handler,proposal},index) =>
      handler.kind==="inbox_triage" ?
        <InboxTriageProposalCard key={row.id+handler.kind} proposal={proposal}
          busy={busy} working={working} onConfirm={ids=>onConfirm(proposal,ids)}
          onDismiss={()=>onDismiss(proposal)}/> :
        <ProposalCard key={handler.kind+(proposal.change?.id??index)} view={handler.present(proposal)}
          busy={busy} working={working} onConfirm={place=>place ? onConfirm(proposal,undefined,place) : onConfirm(proposal)}
          onDismiss={()=>onDismiss(proposal)} onOpenNote={onOpenNote} />)}
    {rowReceipts(row).map(({handler,receipt},index) =>
      <ReceiptLine key={handler.kind+(receipt.undoRevision??index)} view={handler.presentReceipt(receipt,row)}
        kind={handler.kind} busy={busy} working={working} onUndo={()=>onUndo(receipt)} />)}
  </>;
}
