import { useEffect, useState } from "react";
import { AccessibilityInfo, AppState } from "react-native";
import { addLowPowerModeListener, isLowPowerModeEnabledAsync } from "expo-battery";
import type { NebulaEnvironment } from "./motion";

/** Shared by every surface on Home. Stay still until both OS queries resolve.
 * A newer event must win over the same subscription's in-flight initial read. */
export function useMotionEnvironment(visible: boolean, enabled: boolean): NebulaEnvironment {
  const [active, setActive] = useState(AppState.currentState === "active");
  const [reduced, setReduced] = useState(true);
  const [savingPower, setSavingPower] = useState(true);
  const listen = visible && active && enabled;
  useEffect(() => {
    const subscription = AppState.addEventListener("change", state => setActive(state === "active"));
    setActive(AppState.currentState === "active");
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (!listen) {
      setReduced(true);
      setSavingPower(true);
      return;
    }
    let current = true, motionEvent = false, powerEvent = false;
    const motion = AccessibilityInfo.addEventListener("reduceMotionChanged", value => {
      motionEvent = true;
      if (current) setReduced(value);
    });
    const power = addLowPowerModeListener(({ lowPowerMode }) => {
      powerEvent = true;
      if (current) setSavingPower(lowPowerMode);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (current && !motionEvent) setReduced(value);
    }).catch(() => { /* Keep the static fallback. */ });
    void isLowPowerModeEnabledAsync().then(value => {
      if (current && !powerEvent) setSavingPower(value);
    }).catch(() => { /* Keep the static fallback. */ });
    return () => {
      current = false;
      motion.remove();
      power.remove();
    };
  }, [listen]);
  return { appActive: visible && active, reduceMotion: reduced, powerConstrained: savingPower,
    preferredQuality: enabled ? "full" : "static" };
}
