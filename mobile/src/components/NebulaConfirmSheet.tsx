import React, { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { BottomSheet } from "./BottomSheet";
import { NebulaAction } from "../design/nebula/components";
import { useTheme } from "../theme";

type ConfirmProps = {
  message: string; confirmLabel: string; cancelLabel?: string;
  onConfirm: () => void; onCancel: () => void; danger?: boolean; disabled?: boolean;
  /** Time to reconsider. BottomSheet unmounts its content when the app is
   * covered, so leaving the app starts the countdown again. */
  delaySeconds?: number;
};

/** Single app-owned confirmation surface; all actions are visible, labelled
 * Nebula buttons. Native system dialogs (permissions/pickers) are not replaced. */
export function NebulaConfirmSheet({ visible, title, ...body }: ConfirmProps & { visible: boolean; title: string }) {
  return <BottomSheet visible={visible} title={title} onClose={body.onCancel}>
    <ConfirmBody key={body.message} {...body} />
  </BottomSheet>;
}

function ConfirmBody({ message, confirmLabel, cancelLabel = "Отмена",
  onConfirm, onCancel, danger = false, disabled = false, delaySeconds = 0 }: ConfirmProps) {
  const t = useTheme();
  const [left, setLeft] = useState(delaySeconds);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  return <>
    <Text style={{ color: t.text, fontSize: 16, lineHeight: 24 }}>{message}</Text>
    <View style={{ gap: 10, marginTop: 4 }}>
      <NebulaAction icon="x" label={cancelLabel} disabled={disabled} onPress={onCancel} />
      <NebulaAction icon={danger ? "alert-triangle" : "check"} label={left > 0 ? `${confirmLabel} через ${left}…` : confirmLabel}
        variant={danger ? "danger-solid" : "primary"} disabled={disabled || left > 0} onPress={onConfirm} />
    </View>
  </>;
}
