import assert from "node:assert/strict";
import test from "node:test";

import { KeepAliveService } from "../src/core/keepAliveService";
import type {
  AdbFacade,
  DisposableHandle,
  Logger,
  Notifier,
  RememberedDeviceStore,
  Scheduler
} from "../src/core/interfaces";
import type {
  ConnectionType,
  ParsedAdbDevice,
  PromptChoice,
  ServiceSnapshot,
  TrackedDevice
} from "../src/core/types";

class FakeAdb implements AdbFacade {
  public readonly keepAliveCalls: string[] = [];
  public readonly stableIds = new Map<string, string>();
  public readonly snapshots: ParsedAdbDevice[][] = [];
  public listError: Error | undefined;

  public async listDevices(): Promise<ParsedAdbDevice[]> {
    if (this.listError) {
      throw this.listError;
    }

    return this.snapshots.shift() ?? [];
  }

  public async resolveStableId(
    transportSerial: string,
    _connectionType: ConnectionType
  ): Promise<string | undefined> {
    return this.stableIds.get(transportSerial);
  }

  public async sendKeepAlive(transportSerial: string): Promise<void> {
    this.keepAliveCalls.push(transportSerial);
  }
}

class FakeNotifier implements Notifier {
  public readonly prompts: TrackedDevice[] = [];
  public readonly warnings: string[] = [];
  public readonly warningKeys: string[] = [];
  public promptChoices: Array<PromptChoice | undefined> = [];
  private readonly shownWarnings = new Set<string>();

  public async promptKeepAlive(
    device: TrackedDevice
  ): Promise<PromptChoice | undefined> {
    this.prompts.push(device);
    return this.promptChoices.shift();
  }

  public showWarningOnce(key: string, message: string): void {
    if (this.shownWarnings.has(key)) {
      return;
    }

    this.shownWarnings.add(key);
    this.warningKeys.push(key);
    this.warnings.push(message);
  }

  public clearWarningState(prefix?: string): void {
    if (!prefix) {
      this.shownWarnings.clear();
      return;
    }

    for (const key of Array.from(this.shownWarnings)) {
      if (key.startsWith(prefix)) {
        this.shownWarnings.delete(key);
      }
    }
  }
}

class MemoryStore implements RememberedDeviceStore {
  public ids: string[] = [];
  public readonly saves: string[][] = [];

  public async load(): Promise<string[]> {
    return [...this.ids];
  }

  public async save(deviceIds: readonly string[]): Promise<void> {
    this.ids = [...deviceIds];
    this.saves.push([...deviceIds]);
  }
}

class FakeScheduler implements Scheduler {
  private nextId = 1;
  private readonly tasks = new Map<number, { delayMs: number; callback: () => void }>();

  public setInterval(callback: () => void, delayMs: number): DisposableHandle {
    const id = this.nextId++;
    this.tasks.set(id, { delayMs, callback });
    return {
      dispose: () => {
        this.tasks.delete(id);
      }
    };
  }

  public runDelay(delayMs: number): void {
    for (const task of Array.from(this.tasks.values())) {
      if (task.delayMs === delayMs) {
        task.callback();
      }
    }
  }

  public countDelay(delayMs: number): number {
    return Array.from(this.tasks.values()).filter((task) => task.delayMs === delayMs)
      .length;
  }
}

class MemoryLogger implements Logger {
  public readonly debugs: string[] = [];
  public readonly infos: string[] = [];
  public readonly warns: string[] = [];
  public readonly errors: string[] = [];

  public debug(message: string): void {
    this.debugs.push(message);
  }

  public info(message: string): void {
    this.infos.push(message);
  }

  public warn(message: string): void {
    this.warns.push(message);
  }

  public error(message: string): void {
    this.errors.push(message);
  }
}

function makeWirelessDevice(
  transportSerial: string,
  connectionType: ConnectionType = "wireless-tls",
  state: TrackedDevice["state"] = "device",
  displayName = "Pixel 7"
): ParsedAdbDevice {
  return {
    transportSerial,
    displayName,
    connectionType,
    state,
    metadata: {},
    eligibleForKeepAlive: true,
    transportId: "1",
    model: "Pixel_7",
    product: "panther",
    deviceName: "panther"
  };
}

function createServiceHarness() {
  const adb = new FakeAdb();
  const notifier = new FakeNotifier();
  const store = new MemoryStore();
  const scheduler = new FakeScheduler();
  const logger = new MemoryLogger();
  const snapshots: ServiceSnapshot[] = [];

  const service = new KeepAliveService({
    adb,
    notifier,
    store,
    scheduler,
    logger,
    getConfig: () => ({
      devicePollIntervalSeconds: 5,
      keepAliveIntervalSeconds: 30
    }),
    onStateChanged: (snapshot) => {
      snapshots.push(snapshot);
    }
  });

  return { adb, notifier, store, scheduler, logger, snapshots, service };
}

async function flushAsync(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

test("service prompts and starts keepalive for a session-approved device", async () => {
  const { adb, notifier, scheduler, service } = createServiceHarness();
  adb.snapshots.push([
    makeWirelessDevice("adb-phone-abc123._adb-tls-connect._tcp")
  ]);
  adb.stableIds.set("adb-phone-abc123._adb-tls-connect._tcp", "serial:pixel7");
  notifier.promptChoices = ["keepAlive"];

  await service.initialize();
  await flushAsync();

  assert.equal(notifier.prompts.length, 1);
  assert.equal(service.getSnapshot().state.activeDeviceCount, 1);
  assert.deepEqual(adb.keepAliveCalls, ["adb-phone-abc123._adb-tls-connect._tcp"]);

  scheduler.runDelay(30000);
  await flushAsync();

  assert.equal(adb.keepAliveCalls.length, 2);
});

test("service remembers a device and reconnects without prompting again", async () => {
  const { adb, notifier, scheduler, store, service } = createServiceHarness();
  const firstSerial = "adb-phone-abc123._adb-tls-connect._tcp";
  const secondSerial = "adb-phone-def456._adb-tls-connect._tcp";

  adb.snapshots.push([makeWirelessDevice(firstSerial)]);
  adb.snapshots.push([]);
  adb.snapshots.push([makeWirelessDevice(secondSerial)]);
  adb.stableIds.set(firstSerial, "serial:pixel7");
  adb.stableIds.set(secondSerial, "serial:pixel7");
  notifier.promptChoices = ["always"];

  await service.initialize();
  await flushAsync();
  await service.pollOnce();
  await flushAsync();
  await service.pollOnce();
  await flushAsync();

  assert.equal(notifier.prompts.length, 1);
  assert.deepEqual(store.ids, ["serial:pixel7"]);
  assert.equal(service.getSnapshot().state.activeDeviceCount, 1);
  assert.equal(scheduler.countDelay(30000), 1);
  assert.deepEqual(adb.keepAliveCalls.slice(0, 2), [firstSerial, secondSerial]);
});

test("service promotes remembered fallback ids to serial ids after recovery", async () => {
  const { adb, notifier, store, service } = createServiceHarness();
  const firstSerial = "adb-phone-abc123._adb-tls-connect._tcp";
  const secondSerial = "adb-phone-def456._adb-tls-connect._tcp";

  adb.snapshots.push([makeWirelessDevice(firstSerial)]);
  notifier.promptChoices = ["always"];

  await service.initialize();
  await flushAsync();

  assert.equal(notifier.prompts.length, 1);
  assert.equal(store.ids.length, 1);
  assert.match(store.ids[0], /^mdns:/);

  adb.snapshots.push([makeWirelessDevice(firstSerial)]);
  adb.stableIds.set(firstSerial, "serial:pixel7");
  await service.pollOnce();
  await flushAsync();

  assert.deepEqual(store.ids, ["serial:pixel7"]);

  adb.snapshots.push([]);
  await service.pollOnce();
  await flushAsync();

  adb.snapshots.push([makeWirelessDevice(secondSerial)]);
  adb.stableIds.set(secondSerial, "serial:pixel7");
  await service.pollOnce();
  await flushAsync();

  assert.equal(notifier.prompts.length, 1);
  assert.equal(service.getSnapshot().state.activeDeviceCount, 1);
  assert.ok(adb.keepAliveCalls.includes(secondSerial));
});

test("session override auto-starts new devices without prompting", async () => {
  const { adb, notifier, service } = createServiceHarness();
  const serial = "192.168.0.10:5555";

  adb.snapshots.push([]);
  adb.snapshots.push([makeWirelessDevice(serial, "wireless-legacy")]);
  adb.stableIds.set(serial, "serial:pixel7");

  await service.initialize();
  await flushAsync();
  await service.toggle();
  await service.pollOnce();
  await flushAsync();

  assert.equal(notifier.prompts.length, 0);
  assert.equal(service.getSnapshot().sessionOverrideEnabled, true);
  assert.equal(service.getSnapshot().state.activeDeviceCount, 1);
  assert.deepEqual(adb.keepAliveCalls, [serial]);
});

test("disconnect stops keepalive timers for an unremembered device", async () => {
  const { adb, notifier, scheduler, service } = createServiceHarness();
  const serial = "adb-phone-abc123._adb-tls-connect._tcp";

  adb.snapshots.push([makeWirelessDevice(serial)]);
  adb.snapshots.push([]);
  adb.stableIds.set(serial, "serial:pixel7");
  notifier.promptChoices = ["keepAlive"];

  await service.initialize();
  await flushAsync();
  assert.equal(scheduler.countDelay(30000), 1);

  await service.pollOnce();
  await flushAsync();

  assert.equal(service.getSnapshot().state.activeDeviceCount, 0);
  assert.equal(scheduler.countDelay(30000), 0);
});

test("transient poll failures keep existing keepalive timers alive", async () => {
  const { adb, notifier, scheduler, logger, service } = createServiceHarness();
  const serial = "adb-phone-abc123._adb-tls-connect._tcp";

  adb.snapshots.push([makeWirelessDevice(serial)]);
  adb.stableIds.set(serial, "serial:pixel7");
  notifier.promptChoices = ["keepAlive"];

  await service.initialize();
  await flushAsync();
  assert.equal(service.getSnapshot().state.activeDeviceCount, 1);

  adb.listError = new Error("adb devices failed");
  await service.pollOnce();
  await flushAsync();

  assert.equal(service.getSnapshot().state.activeDeviceCount, 1);
  assert.equal(service.getSnapshot().state.lastError, "adb devices failed");
  assert.deepEqual(notifier.warnings, ["adb devices failed"]);
  assert.equal(scheduler.countDelay(30000), 1);
  assert.ok(
    logger.warns.some((message) => message.includes("Keeping 1 active keep-alive task"))
  );
});

test("same adb error can warn again after a successful recovery", async () => {
  const { adb, notifier, service } = createServiceHarness();
  adb.listError = new Error("adb missing");

  await service.initialize();
  await flushAsync();

  await service.pollOnce();
  await flushAsync();
  assert.deepEqual(notifier.warnings, ["adb missing"]);

  adb.listError = undefined;
  adb.snapshots.push([]);
  await service.pollOnce();
  await flushAsync();
  assert.equal(service.getSnapshot().state.lastError, undefined);

  adb.listError = new Error("adb missing");
  await service.pollOnce();
  await flushAsync();

  assert.deepEqual(notifier.warnings, ["adb missing", "adb missing"]);
});

test("missing adb surfaces an error snapshot and warning", async () => {
  const { adb, notifier, service } = createServiceHarness();
  adb.listError = new Error("adb missing");

  await service.initialize();
  await flushAsync();

  assert.equal(service.getSnapshot().state.lastError, "adb missing");
  assert.deepEqual(notifier.warnings, ["adb missing"]);
});
