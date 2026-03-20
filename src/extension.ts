import * as vscode from "vscode";

import { AdbClient } from "./adbClient";
import { AdbLocator } from "./adbLocator";
import { KeepAliveService } from "./core/keepAliveService";
import { buildStatusBarModel } from "./core/statusPresentation";
import type { ServiceConfig, ServiceSnapshot } from "./core/types";
import { NodeProcessRunner } from "./processRunner";
import { NodeScheduler } from "./scheduler";
import {
  GlobalStateRememberedDeviceStore,
  OutputChannelLogger,
  VSCodeNotifier
} from "./vscodeAdapters";

let service: KeepAliveService | undefined;

type StatusMenuAction =
  | "toggle"
  | "start"
  | "stop"
  | "restartAdb"
  | "openOutput"
  | "copyDiagnostics"
  | "clearRemembered";

interface StatusMenuItem extends vscode.QuickPickItem {
  action: StatusMenuAction;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const outputChannel = vscode.window.createOutputChannel("ADB Keep Alive");
  const statusBar = vscode.window.createStatusBarItem(
    "adbKeepAlive.status",
    vscode.StatusBarAlignment.Left,
    100
  );
  statusBar.name = "ADB Keep Alive";
  statusBar.command = "adbKeepAlive.showMenu";

  let latestSnapshot: ServiceSnapshot = {
    state: {
      enabled: true,
      activeDeviceCount: 0
    },
    sessionOverrideEnabled: false,
    connectedEligibleCount: 0,
    rememberedDeviceCount: 0,
    activeDevices: []
  };

  const logger = new OutputChannelLogger(outputChannel);
  const runner = new NodeProcessRunner();
  const locator = new AdbLocator(runner, logger, () => ({
    adbPath: readConfiguration().adbPath
  }));
  const scheduler = new NodeScheduler();
  const store = new GlobalStateRememberedDeviceStore(context.globalState);

  const syncLoggingSettings = (): void => {
    logger.setVerboseEnabled(readConfiguration().verboseLogging);
  };

  const copyDiagnostics = async (): Promise<void> => {
    const config = readConfiguration();
    const report = logger.buildDiagnosticReport({
      "Extension Version": String(context.extension.packageJSON.version ?? "unknown"),
      "VS Code Version": vscode.version,
      Platform: `${process.platform} ${process.arch}`,
      Workspace:
        vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath).join(", ") ??
        "(none)",
      Configuration: JSON.stringify({
        adbPath: config.adbPath || "(PATH / auto-detect)",
        keepAliveIntervalSeconds: config.keepAliveIntervalSeconds,
        devicePollIntervalSeconds: config.devicePollIntervalSeconds,
        showStatusBarWhenIdle: config.showStatusBarWhenIdle,
        verboseLogging: config.verboseLogging,
        revealOutputOnError: config.revealOutputOnError
      }),
      Snapshot: JSON.stringify({
        ...latestSnapshot,
        activeDevices: latestSnapshot.activeDevices.map((device) => ({
          displayName: device.displayName,
          transportSerial: device.transportSerial,
          stableId: device.stableId,
          state: device.state,
          connectionType: device.connectionType
        }))
      })
    });

    await vscode.env.clipboard.writeText(report);
    void vscode.window.showInformationMessage(
      "ADB Keep Alive diagnostics copied to the clipboard."
    );
  };

  const notifier = new VSCodeNotifier(
    outputChannel,
    () => outputChannel.show(true),
    () => {
      void copyDiagnostics();
    },
    () => readConfiguration().revealOutputOnError
  );
  const adb = new AdbClient(locator, runner, logger);

  const restartAdb = async (): Promise<void> => {
    try {
      outputChannel.show(true);
      logger.info("User requested an adb server restart.");
      await adb.restartServer();
      locator.invalidate();
      await service?.refreshConfiguration();
      await service?.pollOnce();
      void vscode.window.showInformationMessage("ADB server restarted.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(`ADB restart failed: ${message}`);
      void vscode.window.showErrorMessage(`ADB restart failed: ${message}`);
    }
  };

  const showStatusMenu = async (): Promise<void> => {
    const snapshot = latestSnapshot;
    const items: StatusMenuItem[] = [];

    if (!snapshot.state.enabled) {
      items.push({
        label: "$(play) Start Service",
        description: "Start monitoring and enable the session override",
        action: "start"
      });
    } else {
      items.push({
        label: snapshot.sessionOverrideEnabled
          ? "$(circle-slash) Disable Session Override"
          : "$(play) Enable Session Override",
        description: snapshot.sessionOverrideEnabled
          ? "Stop forcing keep-alive for all wireless devices in this session"
          : "Force keep-alive for all connected wireless devices in this session",
        action: "toggle"
      });
      items.push({
        label: "$(stop) Stop Service",
        description: "Stop monitoring and clear active session approvals",
        action: "stop"
      });
    }

    items.push(
      {
        label: "$(debug-restart) Restart ADB Server",
        description: "Kill and restart the adb server, then refresh device state",
        action: "restartAdb"
      },
      {
        label: "$(output) Open Output",
        description: "Show the ADB Keep Alive output channel",
        action: "openOutput"
      },
      {
        label: "$(clippy) Copy Diagnostics",
        description: "Copy current extension state and recent logs to the clipboard",
        action: "copyDiagnostics"
      },
      {
        label: "$(trash) Clear Remembered Devices",
        description: "Forget all saved always-keep-alive approvals",
        action: "clearRemembered"
      }
    );

    const selection = await vscode.window.showQuickPick(items, {
      title: "ADB Keep Alive",
      placeHolder: "Choose an action"
    });

    switch (selection?.action) {
      case "toggle":
        await service?.toggle();
        break;
      case "start":
        await service?.start();
        break;
      case "stop":
        await service?.stop();
        break;
      case "restartAdb":
        await restartAdb();
        break;
      case "openOutput":
        outputChannel.show(true);
        break;
      case "copyDiagnostics":
        await copyDiagnostics();
        break;
      case "clearRemembered":
        await service?.clearRememberedDevices();
        void vscode.window.showInformationMessage(
          "ADB Keep Alive cleared all remembered device approvals."
        );
        break;
      default:
        break;
    }
  };

  const renderStatusBar = (snapshot: ServiceSnapshot): void => {
    latestSnapshot = snapshot;
    const presentation = buildStatusBarModel(
      snapshot,
      readConfiguration().showStatusBarWhenIdle
    );

    statusBar.text = presentation.text;
    statusBar.tooltip = presentation.tooltip;
    statusBar.backgroundColor =
      presentation.kind === "error"
        ? new vscode.ThemeColor("statusBarItem.warningBackground")
        : undefined;

    if (presentation.visible) {
      statusBar.show();
      return;
    }

    statusBar.hide();
  };

  syncLoggingSettings();
  logger.info(
    `Activating ADB Keep Alive ${String(context.extension.packageJSON.version ?? "unknown")} on VS Code ${vscode.version}.`
  );
  logger.debug(`Initial configuration: ${describeConfiguration(readConfiguration())}`);

  service = new KeepAliveService({
    adb,
    notifier,
    store,
    scheduler,
    logger,
    getConfig: () => ({
      devicePollIntervalSeconds: readConfiguration().devicePollIntervalSeconds,
      keepAliveIntervalSeconds: readConfiguration().keepAliveIntervalSeconds
    }),
    onStateChanged: renderStatusBar
  });

  context.subscriptions.push(
    outputChannel,
    statusBar,
    vscode.commands.registerCommand("adbKeepAlive.showMenu", async () => {
      await showStatusMenu();
    }),
    vscode.commands.registerCommand("adbKeepAlive.toggle", async () => {
      await service?.toggle();
    }),
    vscode.commands.registerCommand("adbKeepAlive.start", async () => {
      await service?.start();
    }),
    vscode.commands.registerCommand("adbKeepAlive.stop", async () => {
      await service?.stop();
    }),
    vscode.commands.registerCommand("adbKeepAlive.restartAdb", async () => {
      await restartAdb();
    }),
    vscode.commands.registerCommand("adbKeepAlive.clearRememberedDevices", async () => {
      await service?.clearRememberedDevices();
      void vscode.window.showInformationMessage(
        "ADB Keep Alive cleared all remembered device approvals."
      );
    }),
    vscode.commands.registerCommand("adbKeepAlive.openOutput", () => {
      outputChannel.show(true);
    }),
    vscode.commands.registerCommand("adbKeepAlive.copyDiagnostics", async () => {
      await copyDiagnostics();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("adbKeepAlive")) {
        return;
      }

      syncLoggingSettings();
      logger.info(`Configuration changed: ${describeConfiguration(readConfiguration())}`);
      locator.invalidate();
      void service?.refreshConfiguration();
    }),
    {
      dispose: () => {
        logger.info("Disposing VS Code extension host bindings.");
        service?.dispose();
        service = undefined;
      }
    }
  );

  await service.initialize();
}

export function deactivate(): void {
  service?.dispose();
  service = undefined;
}

interface ExtensionConfiguration extends ServiceConfig {
  adbPath: string;
  showStatusBarWhenIdle: boolean;
  verboseLogging: boolean;
  revealOutputOnError: boolean;
}

function readConfiguration(): ExtensionConfiguration {
  const config = vscode.workspace.getConfiguration("adbKeepAlive");
  return {
    adbPath: config.get<string>("adbPath", ""),
    keepAliveIntervalSeconds: config.get<number>("keepAliveIntervalSeconds", 30),
    devicePollIntervalSeconds: config.get<number>("devicePollIntervalSeconds", 5),
    showStatusBarWhenIdle: config.get<boolean>("showStatusBarWhenIdle", true),
    verboseLogging: config.get<boolean>("verboseLogging", true),
    revealOutputOnError: config.get<boolean>("revealOutputOnError", true)
  };
}

function describeConfiguration(config: ExtensionConfiguration): string {
  return JSON.stringify({
    adbPath: config.adbPath || "(PATH / auto-detect)",
    keepAliveIntervalSeconds: config.keepAliveIntervalSeconds,
    devicePollIntervalSeconds: config.devicePollIntervalSeconds,
    showStatusBarWhenIdle: config.showStatusBarWhenIdle,
    verboseLogging: config.verboseLogging,
    revealOutputOnError: config.revealOutputOnError
  });
}
