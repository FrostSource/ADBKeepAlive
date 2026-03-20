import * as vscode from "vscode";

import type { Logger, Notifier, RememberedDeviceStore } from "./core/interfaces";
import type { PromptChoice, TrackedDevice } from "./core/types";

const OPEN_OUTPUT = "Open Output";
const COPY_DIAGNOSTICS = "Copy Diagnostics";
const MAX_BUFFERED_LINES = 400;

export class OutputChannelLogger implements Logger {
  private readonly bufferedLines: string[] = [];
  private verboseEnabled = true;

  public constructor(private readonly channel: vscode.OutputChannel) {}

  public setVerboseEnabled(enabled: boolean): void {
    this.verboseEnabled = enabled;
    this.info(`Verbose logging ${enabled ? "enabled" : "disabled"}.`);
  }

  public debug(message: string): void {
    if (!this.verboseEnabled) {
      return;
    }

    this.write("debug", message);
  }

  public info(message: string): void {
    this.write("info", message);
  }

  public warn(message: string): void {
    this.write("warn", message);
  }

  public error(message: string): void {
    this.write("error", message);
  }

  public buildDiagnosticReport(sections: Record<string, string>): string {
    const lines = [
      "ADB Keep Alive Diagnostics",
      `Generated: ${new Date().toISOString()}`,
      ""
    ];

    for (const [label, value] of Object.entries(sections)) {
      lines.push(`${label}: ${value}`);
    }

    lines.push("", "Recent Log Lines:");
    lines.push(...this.bufferedLines);

    return lines.join("\n");
  }

  private write(level: "debug" | "info" | "warn" | "error", message: string): void {
    const line = `${new Date().toISOString()} [${level}] ${message}`;
    this.bufferedLines.push(line);
    if (this.bufferedLines.length > MAX_BUFFERED_LINES) {
      this.bufferedLines.splice(0, this.bufferedLines.length - MAX_BUFFERED_LINES);
    }

    this.channel.appendLine(line);
  }
}

export class GlobalStateRememberedDeviceStore implements RememberedDeviceStore {
  public static readonly storageKey = "rememberedStableIds";

  public constructor(private readonly globalState: vscode.Memento) {}

  public async load(): Promise<string[]> {
    return this.globalState.get<string[]>(
      GlobalStateRememberedDeviceStore.storageKey,
      []
    );
  }

  public async save(deviceIds: readonly string[]): Promise<void> {
    await this.globalState.update(
      GlobalStateRememberedDeviceStore.storageKey,
      Array.from(deviceIds)
    );
  }
}

export class VSCodeNotifier implements Notifier {
  private readonly shownWarnings = new Set<string>();

  public constructor(
    private readonly outputChannel: vscode.OutputChannel,
    private readonly onOpenOutput: () => void,
    private readonly onCopyDiagnostics: () => void,
    private readonly shouldRevealOutputOnError: () => boolean
  ) {}

  public async promptKeepAlive(
    device: TrackedDevice
  ): Promise<PromptChoice | undefined> {
    const choice = await vscode.window.showInformationMessage(
      `Keep wireless ADB alive for ${device.displayName}?`,
      {
        modal: false,
        detail:
          "ADB Keep Alive can run a lightweight background shell command while this device stays connected."
      },
      "Keep Alive",
      "Always for This Device",
      "Not Now"
    );

    switch (choice) {
      case "Keep Alive":
        return "keepAlive";
      case "Always for This Device":
        return "always";
      case "Not Now":
        return "notNow";
      default:
        return undefined;
    }
  }

  public showWarningOnce(key: string, message: string): void {
    if (this.shownWarnings.has(key)) {
      return;
    }

    this.shownWarnings.add(key);
    this.outputChannel.appendLine(`${new Date().toISOString()} [warn] ${message}`);

    if (this.shouldRevealOutputOnError()) {
      this.onOpenOutput();
    }

    void vscode.window
      .showWarningMessage(message, OPEN_OUTPUT, COPY_DIAGNOSTICS)
      .then((selection) => {
        if (selection === OPEN_OUTPUT) {
          this.onOpenOutput();
        } else if (selection === COPY_DIAGNOSTICS) {
          this.onCopyDiagnostics();
        }
      });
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
