import {
  fallbackStableIdFromTransport,
  isWirelessConnectionType
} from "./deviceParser";
import type {
  DisposableHandle,
  KeepAliveServiceDependencies
} from "./interfaces";
import type {
  ParsedAdbDevice,
  ServiceSnapshot,
  TrackedDevice
} from "./types";

interface ActiveKeepAliveTask {
  device: TrackedDevice;
  handle: DisposableHandle;
}

interface StableIdCacheEntry {
  stableId: string;
  isCanonical: boolean;
}

const ADB_ERROR_WARNING_PREFIX = "adb-error:";

export class KeepAliveService {
  private readonly rememberedDeviceIds = new Set<string>();
  private readonly sessionApprovedDeviceIds = new Set<string>();
  private readonly dismissedUntilDisconnect = new Set<string>();
  private readonly stableIdCacheByTransport = new Map<string, StableIdCacheEntry>();
  private readonly activeTasks = new Map<string, ActiveKeepAliveTask>();

  private currentDevices = new Map<string, TrackedDevice>();
  private connectedEligibleIds = new Set<string>();

  private serviceEnabled = true;
  private sessionOverrideEnabled = false;
  private lastError: string | undefined;
  private polling = false;
  private queuedPoll = false;
  private disposed = false;
  private monitorHandle: DisposableHandle | undefined;
  private pollSequence = 0;

  public constructor(private readonly deps: KeepAliveServiceDependencies) {}

  public async initialize(): Promise<void> {
    this.deps.logger.info("Initializing ADB Keep Alive service.");
    const remembered = await this.deps.store.load();
    for (const stableId of remembered) {
      this.rememberedDeviceIds.add(stableId);
    }
    this.deps.logger.debug(
      `Loaded ${this.rememberedDeviceIds.size} remembered device approval(s).`
    );

    this.restartMonitor();
    await this.pollOnce();
  }

  public dispose(): void {
    this.deps.logger.info("Disposing ADB Keep Alive service.");
    this.disposed = true;
    this.deps.notifier.clearWarningState(ADB_ERROR_WARNING_PREFIX);
    this.monitorHandle?.dispose();
    this.monitorHandle = undefined;
    this.stopAllKeepAliveTasks();
  }

  public async refreshConfiguration(): Promise<void> {
    this.deps.logger.info("Refreshing ADB Keep Alive configuration.");
    if (this.serviceEnabled) {
      this.restartMonitor();
      this.restartKeepAliveIntervals();
      await this.pollOnce();
      return;
    }

    this.emitState();
  }

  public async start(): Promise<void> {
    this.deps.logger.info("Starting service and enabling session override.");
    this.serviceEnabled = true;
    this.sessionOverrideEnabled = true;
    this.lastError = undefined;
    this.deps.notifier.clearWarningState(ADB_ERROR_WARNING_PREFIX);
    this.restartMonitor();
    await this.pollOnce();
  }

  public async stop(): Promise<void> {
    this.deps.logger.info("Stopping service and clearing session approvals.");
    this.serviceEnabled = false;
    this.sessionOverrideEnabled = false;
    this.lastError = undefined;
    this.deps.notifier.clearWarningState(ADB_ERROR_WARNING_PREFIX);
    this.monitorHandle?.dispose();
    this.monitorHandle = undefined;
    this.connectedEligibleIds.clear();
    this.currentDevices.clear();
    this.dismissedUntilDisconnect.clear();
    this.sessionApprovedDeviceIds.clear();
    this.stopAllKeepAliveTasks();
    this.emitState();
  }

  public async toggle(): Promise<void> {
    if (!this.serviceEnabled) {
      await this.start();
      return;
    }

    this.sessionOverrideEnabled = !this.sessionOverrideEnabled;
    this.deps.logger.info(
      `Session override ${this.sessionOverrideEnabled ? "enabled" : "disabled"}.`
    );
    await this.reconcileKeepAliveTargets();
    this.emitState();
  }

  public async clearRememberedDevices(): Promise<void> {
    this.deps.logger.info("Clearing remembered device approvals.");
    this.rememberedDeviceIds.clear();
    await this.deps.store.save([]);
    await this.reconcileKeepAliveTargets();
    this.emitState();
  }

  public getSnapshot(): ServiceSnapshot {
    return {
      state: {
        enabled: this.serviceEnabled,
        activeDeviceCount: this.activeTasks.size,
        lastError: this.lastError
      },
      sessionOverrideEnabled: this.sessionOverrideEnabled,
      connectedEligibleCount: this.connectedEligibleIds.size,
      rememberedDeviceCount: this.rememberedDeviceIds.size,
      activeDevices: Array.from(this.activeTasks.values()).map((task) => task.device)
    };
  }

  public async pollOnce(): Promise<void> {
    if (!this.serviceEnabled || this.disposed) {
      this.emitState();
      return;
    }

    if (this.polling) {
      this.queuedPoll = true;
      this.deps.logger.debug("Poll already in progress; queueing another poll.");
      return;
    }

    this.polling = true;
    const pollNumber = ++this.pollSequence;
    this.deps.logger.debug(`Starting adb device poll #${pollNumber}.`);

    try {
      const parsedDevices = await this.deps.adb.listDevices();
      if (this.lastError) {
        this.deps.notifier.clearWarningState(ADB_ERROR_WARNING_PREFIX);
      }
      this.lastError = undefined;
      this.currentDevices = await this.buildTrackedDeviceMap(parsedDevices);
      this.deps.logger.debug(
        `Poll #${pollNumber} tracked wireless devices: ${describeTrackedDevices(this.currentDevices)}`
      );

      const nextConnectedEligibleIds = new Set<string>();
      for (const [stableId, device] of this.currentDevices) {
        if (
          device.state === "device" &&
          isWirelessConnectionType(device.connectionType)
        ) {
          nextConnectedEligibleIds.add(stableId);
        }
      }

      this.pruneDismissedIds(nextConnectedEligibleIds);
      await this.promptForNewConnections(nextConnectedEligibleIds);
      this.connectedEligibleIds = nextConnectedEligibleIds;
      await this.reconcileKeepAliveTargets();
      this.deps.logger.debug(
        `Completed poll #${pollNumber}. Connected eligible devices: ${this.connectedEligibleIds.size}. Active keepalive tasks: ${this.activeTasks.size}.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.lastError = message;
      this.deps.logger.error(`Poll #${pollNumber} failed: ${message}`);
      if (this.activeTasks.size > 0) {
        this.deps.logger.warn(
          `Keeping ${this.activeTasks.size} active keep-alive task(s) running despite the poll failure.`
        );
      }
      this.deps.notifier.showWarningOnce(`${ADB_ERROR_WARNING_PREFIX}${message}`, message);
    } finally {
      this.polling = false;
      this.emitState();

      if (this.queuedPoll) {
        this.queuedPoll = false;
        await this.pollOnce();
      }
    }
  }

  private restartMonitor(): void {
    this.monitorHandle?.dispose();
    this.monitorHandle = undefined;

    if (!this.serviceEnabled || this.disposed) {
      return;
    }

    const delayMs = Math.max(
      2,
      this.deps.getConfig().devicePollIntervalSeconds
    ) * 1000;

    this.deps.logger.info(`Starting monitor interval at ${delayMs}ms.`);
    this.monitorHandle = this.deps.scheduler.setInterval(() => {
      void this.pollOnce();
    }, delayMs);
  }

  private restartKeepAliveIntervals(): void {
    if (!this.activeTasks.size) {
      return;
    }

    const devices = Array.from(this.activeTasks.values()).map((task) => task.device);
    this.deps.logger.info(
      `Restarting ${devices.length} keep-alive interval(s) with updated configuration.`
    );
    this.stopAllKeepAliveTasks();

    for (const device of devices) {
      this.startKeepAliveTask(device);
    }
  }

  private stopAllKeepAliveTasks(): void {
    if (this.activeTasks.size > 0) {
      this.deps.logger.info(`Stopping ${this.activeTasks.size} keep-alive task(s).`);
    }

    for (const task of this.activeTasks.values()) {
      task.handle.dispose();
    }

    this.activeTasks.clear();
  }

  private async buildTrackedDeviceMap(
    parsedDevices: readonly ParsedAdbDevice[]
  ): Promise<Map<string, TrackedDevice>> {
    const tracked = new Map<string, TrackedDevice>();

    for (const device of parsedDevices) {
      if (!device.eligibleForKeepAlive) {
        continue;
      }

      const stableId = await this.resolveStableId(
        device.transportSerial,
        device.connectionType,
        device.state
      );

      const trackedDevice: TrackedDevice = {
        transportSerial: device.transportSerial,
        stableId,
        displayName: device.displayName,
        connectionType: device.connectionType,
        state: device.state,
        transportId: device.transportId,
        model: device.model,
        product: device.product,
        deviceName: device.deviceName
      };

      const existing = tracked.get(stableId);
      if (!existing || shouldReplaceTrackedDevice(existing, trackedDevice)) {
        tracked.set(stableId, trackedDevice);
      }
    }

    return tracked;
  }

  private async resolveStableId(
    transportSerial: string,
    connectionType: TrackedDevice["connectionType"],
    state: TrackedDevice["state"]
  ): Promise<string> {
    const cached = this.stableIdCacheByTransport.get(transportSerial);
    if (cached?.isCanonical) {
      this.deps.logger.debug(
        `Using cached stable ID for ${transportSerial}: ${cached.stableId}`
      );
      return cached.stableId;
    }

    const aliasStableId = fallbackStableIdFromTransport(transportSerial, connectionType);
    let canonicalStableId: string | undefined;
    if (state === "device") {
      try {
        canonicalStableId = await this.deps.adb.resolveStableId(
          transportSerial,
          connectionType
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.deps.logger.warn(
          `Stable-id lookup failed for ${transportSerial}: ${message}`
        );
      }
    }

    if (canonicalStableId) {
      if (cached?.stableId && cached.stableId !== canonicalStableId) {
        await this.promoteStableId(cached.stableId, canonicalStableId);
      }

      if (aliasStableId !== canonicalStableId) {
        await this.promoteStableId(aliasStableId, canonicalStableId);
      }

      this.stableIdCacheByTransport.set(transportSerial, {
        stableId: canonicalStableId,
        isCanonical: true
      });
      this.deps.logger.debug(`Stable ID for ${transportSerial}: ${canonicalStableId}`);
      return canonicalStableId;
    }

    const fallbackStableId = cached?.stableId ?? aliasStableId;
    this.stableIdCacheByTransport.set(transportSerial, {
      stableId: fallbackStableId,
      isCanonical: false
    });
    this.deps.logger.debug(`Stable ID for ${transportSerial}: ${fallbackStableId}`);
    return fallbackStableId;
  }

  private async promoteStableId(
    fromStableId: string,
    toStableId: string
  ): Promise<void> {
    if (fromStableId === toStableId) {
      return;
    }

    const movedRememberedDevice = moveSetEntry(
      this.rememberedDeviceIds,
      fromStableId,
      toStableId
    );
    const movedSessionApproval = moveSetEntry(
      this.sessionApprovedDeviceIds,
      fromStableId,
      toStableId
    );
    const movedDismissal = moveSetEntry(
      this.dismissedUntilDisconnect,
      fromStableId,
      toStableId
    );
    const movedConnectedEligible = moveSetEntry(
      this.connectedEligibleIds,
      fromStableId,
      toStableId
    );

    const currentDevice = this.currentDevices.get(fromStableId);
    if (currentDevice) {
      const promotedDevice = {
        ...currentDevice,
        stableId: toStableId
      };
      const existing = this.currentDevices.get(toStableId);
      if (!existing || shouldReplaceTrackedDevice(existing, promotedDevice)) {
        this.currentDevices.set(toStableId, promotedDevice);
      }
      this.currentDevices.delete(fromStableId);
    }

    const activeTask = this.activeTasks.get(fromStableId);
    if (activeTask) {
      activeTask.device = {
        ...activeTask.device,
        stableId: toStableId
      };

      const existingTask = this.activeTasks.get(toStableId);
      if (!existingTask) {
        this.activeTasks.set(toStableId, activeTask);
      } else {
        activeTask.handle.dispose();
      }

      this.activeTasks.delete(fromStableId);
    }

    for (const [cachedTransport, cachedStableId] of Array.from(
      this.stableIdCacheByTransport.entries()
    )) {
      if (cachedStableId.stableId !== fromStableId) {
        continue;
      }

      this.stableIdCacheByTransport.set(cachedTransport, {
        stableId: toStableId,
        isCanonical: cachedStableId.isCanonical || toStableId.startsWith("serial:")
      });
    }

    if (
      movedRememberedDevice ||
      movedSessionApproval ||
      movedDismissal ||
      movedConnectedEligible ||
      currentDevice ||
      activeTask
    ) {
      this.deps.logger.info(
        `Promoted device identity from ${fromStableId} to ${toStableId}.`
      );
    }

    if (movedRememberedDevice) {
      await this.deps.store.save(Array.from(this.rememberedDeviceIds).sort());
    }
  }

  private pruneDismissedIds(nextConnectedEligibleIds: ReadonlySet<string>): void {
    for (const stableId of Array.from(this.dismissedUntilDisconnect)) {
      if (!nextConnectedEligibleIds.has(stableId)) {
        this.dismissedUntilDisconnect.delete(stableId);
        this.deps.logger.debug(`Cleared dismissed state for disconnected device ${stableId}.`);
      }
    }
  }

  private async promptForNewConnections(
    nextConnectedEligibleIds: ReadonlySet<string>
  ): Promise<void> {
    const newlyConnected = Array.from(nextConnectedEligibleIds).filter(
      (stableId) => !this.connectedEligibleIds.has(stableId)
    );

    if (newlyConnected.length > 0) {
      this.deps.logger.info(
        `Detected ${newlyConnected.length} newly connected wireless device(s).`
      );
    }

    for (const stableId of newlyConnected) {
      const device = this.currentDevices.get(stableId);
      if (!device) {
        continue;
      }

      if (
        this.sessionOverrideEnabled ||
        this.sessionApprovedDeviceIds.has(stableId) ||
        this.rememberedDeviceIds.has(stableId) ||
        this.dismissedUntilDisconnect.has(stableId)
      ) {
        this.deps.logger.debug(
          `Skipping prompt for ${device.displayName}; device is already covered by current state.`
        );
        continue;
      }

      const choice = await this.deps.notifier.promptKeepAlive(device);
      if (choice === "keepAlive") {
        this.sessionApprovedDeviceIds.add(stableId);
        this.deps.logger.info(`Session-approved ${device.displayName}.`);
      } else if (choice === "always") {
        this.sessionApprovedDeviceIds.add(stableId);
        this.rememberedDeviceIds.add(stableId);
        await this.deps.store.save(Array.from(this.rememberedDeviceIds).sort());
        this.deps.logger.info(`Remembered ${device.displayName} for future sessions.`);
      } else {
        this.dismissedUntilDisconnect.add(stableId);
        this.deps.logger.info(`Dismissed keep-alive prompt for ${device.displayName}.`);
      }
    }
  }

  private async reconcileKeepAliveTargets(): Promise<void> {
    if (!this.serviceEnabled) {
      this.stopAllKeepAliveTasks();
      return;
    }

    const nextTargets = new Map<string, TrackedDevice>();
    for (const [stableId, device] of this.currentDevices) {
      if (
        device.state !== "device" ||
        !isWirelessConnectionType(device.connectionType) ||
        !this.shouldKeepAlive(device)
      ) {
        continue;
      }

      nextTargets.set(stableId, device);
    }

    for (const [stableId, task] of Array.from(this.activeTasks.entries())) {
      const nextDevice = nextTargets.get(stableId);
      if (
        !nextDevice ||
        nextDevice.transportSerial !== task.device.transportSerial
      ) {
        this.deps.logger.info(
          `Stopping keep-alive for ${task.device.displayName} (${task.device.transportSerial}).`
        );
        task.handle.dispose();
        this.activeTasks.delete(stableId);
      }
    }

    for (const [stableId, device] of nextTargets) {
      const existingTask = this.activeTasks.get(stableId);
      if (existingTask) {
        existingTask.device = device;
        continue;
      }

      this.startKeepAliveTask(device);
    }
  }

  private shouldKeepAlive(device: TrackedDevice): boolean {
    return (
      this.sessionOverrideEnabled ||
      this.sessionApprovedDeviceIds.has(device.stableId) ||
      this.rememberedDeviceIds.has(device.stableId)
    );
  }

  private startKeepAliveTask(device: TrackedDevice): void {
    const delayMs = Math.max(
      5,
      this.deps.getConfig().keepAliveIntervalSeconds
    ) * 1000;

    this.deps.logger.info(
      `Starting keep-alive for ${device.displayName} (${device.transportSerial}) every ${delayMs}ms.`
    );
    const handle = this.deps.scheduler.setInterval(() => {
      void this.performKeepAlive(device.stableId);
    }, delayMs);

    this.activeTasks.set(device.stableId, { device, handle });
    void this.performKeepAlive(device.stableId);
  }

  private async performKeepAlive(stableId: string): Promise<void> {
    const task = this.activeTasks.get(stableId);
    const currentDevice = this.currentDevices.get(stableId);

    if (!task || !currentDevice || currentDevice.state !== "device") {
      return;
    }

    task.device = currentDevice;
    this.deps.logger.debug(
      `Sending keep-alive to ${currentDevice.displayName} (${currentDevice.transportSerial}).`
    );

    try {
      await this.deps.adb.sendKeepAlive(currentDevice.transportSerial);
      this.deps.logger.debug(
        `Keep-alive succeeded for ${currentDevice.displayName} (${currentDevice.transportSerial}).`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.logger.warn(
        `Keep-alive failed for ${currentDevice.displayName}: ${message}`
      );
    }
  }

  private emitState(): void {
    this.deps.onStateChanged(this.getSnapshot());
  }
}

function shouldReplaceTrackedDevice(
  current: TrackedDevice,
  next: TrackedDevice
): boolean {
  if (current.state !== "device" && next.state === "device") {
    return true;
  }

  if (current.transportSerial !== next.transportSerial && next.state === "device") {
    return true;
  }

  return false;
}

function describeTrackedDevices(devices: ReadonlyMap<string, TrackedDevice>): string {
  const descriptions = Array.from(devices.values()).map(
    (device) => `${device.displayName} [${device.transportSerial}] state=${device.state} stableId=${device.stableId}`
  );
  return descriptions.join("; ") || "none";
}

function moveSetEntry(
  values: Set<string>,
  fromStableId: string,
  toStableId: string
): boolean {
  if (!values.has(fromStableId)) {
    return false;
  }

  values.delete(fromStableId);
  values.add(toStableId);
  return true;
}
