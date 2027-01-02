import React from "react";
import { Text } from "react-native";
import { NebulaAction } from "../design/nebula/components";
import type { CalendarUndoReview } from "../direct-agent/calendar-change";
import { useTheme } from "../theme";
import { BottomSheet } from "./BottomSheet";

export function CalendarUndoSheet({ review, visible }: {
  review: CalendarUndoReview & { decide: (allow: boolean) => void }; visible: boolean;
}) {
  const t = useTheme();
  const keep = () => review.decide(false);
  return <BottomSheet visible={visible} title={review.heading} onClose={keep}>
    <Text selectable style={{color:t.text, fontSize:16, lineHeight:23}}>{review.body}</Text>
    <NebulaAction label="Оставить в календаре" onPress={keep} />
    <NebulaAction variant="danger" icon="trash-2" label={review.confirmLabel} onPress={() => review.decide(true)} />
  </BottomSheet>;
}
