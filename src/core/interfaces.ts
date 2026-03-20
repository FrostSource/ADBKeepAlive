import type {
  ConnectionType,
  ParsedAdbDevice,
  PromptChoice,
  ServiceConfig,
  ServiceSnapshot,
  TrackedDevice
} from "./types";

export interface AdbFacade {
  listDevices(): Promise<ParsedAdbDevice[]>;
  resolveStableId(
    transportSerial: string,
    connectionType: ConnectionType
  ): Promise<string | undefined>;
  sendKeepAlive(transportSerial: string): Promise<void>;
}

export interface Notifier {
  promptKeepAlive(device: TrackedDevice): Promise<PromptChoice | undefined>;
  showWarningOnce(key: string, message: string): void;
  clearWarningState(prefix?: string): void;
}

export interface RememberedDeviceStore {
  load(): Promise<string[]>;
  save(deviceIds: readonly string[]): Promise<void>;
}

export interface DisposableHandle {
  dispose(): void;
}

export interface Scheduler {
  setInterval(callback: () => void, delayMs: number): DisposableHandle;
}

export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface KeepAliveServiceDependencies {
  adb: AdbFacade;
  notifier: Notifier;
  store: RememberedDeviceStore;
  scheduler: Scheduler;
  logger: Logger;
  getConfig: () => ServiceConfig;
  onStateChanged: (snapshot: ServiceSnapshot) => void;
}
