export type DeviceState =
  | "device"
  | "offline"
  | "unauthorized"
  | "recovery"
  | "bootloader"
  | "sideload"
  | "host"
  | "unknown";

export type ConnectionType =
  | "usb"
  | "wireless-tls"
  | "wireless-legacy"
  | "emulator"
  | "unknown";

export interface TrackedDevice {
  transportSerial: string;
  stableId: string;
  displayName: string;
  connectionType: ConnectionType;
  state: DeviceState;
  transportId?: string;
  model?: string;
  product?: string;
  deviceName?: string;
}

export interface ParsedAdbDevice {
  transportSerial: string;
  displayName: string;
  connectionType: ConnectionType;
  state: DeviceState;
  metadata: Record<string, string>;
  eligibleForKeepAlive: boolean;
  transportId?: string;
  model?: string;
  product?: string;
  deviceName?: string;
}

export interface ServiceState {
  enabled: boolean;
  activeDeviceCount: number;
  lastError?: string;
}

export interface ServiceSnapshot {
  state: ServiceState;
  sessionOverrideEnabled: boolean;
  connectedEligibleCount: number;
  rememberedDeviceCount: number;
  activeDevices: readonly TrackedDevice[];
}

export type PromptChoice = "keepAlive" | "always" | "notNow";

export interface ServiceConfig {
  devicePollIntervalSeconds: number;
  keepAliveIntervalSeconds: number;
}
