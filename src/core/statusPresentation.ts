import type { ServiceSnapshot } from "./types";

export interface StatusBarModel {
  text: string;
  tooltip: string;
  visible: boolean;
  kind: "off" | "watching" | "on" | "error";
}

export function buildStatusBarModel(
  snapshot: ServiceSnapshot,
  showStatusBarWhenIdle: boolean
): StatusBarModel {
  if (snapshot.state.lastError) {
    return {
      kind: "error",
      text: "$(error) ADB Keep Alive: Error",
      tooltip: [
        "ADB Keep Alive hit an error.",
        snapshot.state.lastError,
        "Click to open the action menu.",
        "Use the action menu to restart adb, open the output log, or copy diagnostics."
      ].join("\n"),
      visible: true
    };
  }

  if (!snapshot.state.enabled) {
    return {
      kind: "off",
      text: "$(debug-disconnect) ADB Keep Alive: Off",
      tooltip: [
        "ADB Keep Alive is stopped.",
        "Click to open the action menu."
      ].join("\n"),
      visible: true
    };
  }

  if (snapshot.state.activeDeviceCount > 0) {
    const overrideText = snapshot.sessionOverrideEnabled
      ? "Session override is on for all wireless devices."
      : "Only remembered or session-approved devices are being kept alive.";

    return {
      kind: "on",
      text: `$(plug) ADB Keep Alive: On (${snapshot.state.activeDeviceCount})`,
      tooltip: [
        `${snapshot.state.activeDeviceCount} wireless device(s) are actively being kept alive.`,
        overrideText,
        `Remembered devices: ${snapshot.rememberedDeviceCount}.`,
        "Click to open the action menu."
      ].join("\n"),
      visible: true
    };
  }

  return {
    kind: "watching",
    text: "$(pulse) ADB Keep Alive: Watching",
    tooltip: [
      "ADB Keep Alive is watching for wireless ADB connections.",
      snapshot.sessionOverrideEnabled
        ? "Session override is on, so newly connected wireless devices will auto-start."
        : "New devices will prompt unless they were previously remembered.",
      `Wireless devices connected now: ${snapshot.connectedEligibleCount}.`,
      "Click to open the action menu."
    ].join("\n"),
    visible: showStatusBarWhenIdle || snapshot.connectedEligibleCount > 0
  };
}
