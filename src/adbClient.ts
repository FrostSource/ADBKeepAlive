import {
  normalizeStableValue,
  parseAdbDevicesList
} from "./core/deviceParser";
import type { AdbFacade, Logger } from "./core/interfaces";
import type { ConnectionType, ParsedAdbDevice } from "./core/types";
import { AdbLocator } from "./adbLocator";
import type { ProcessRunner } from "./processRunner";

const MISSING_ADB_MESSAGE =
  "ADB Keep Alive could not find a working adb executable. Set adbKeepAlive.adbPath or add adb to PATH.";

export class AdbCommandError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "AdbCommandError";
  }
}

export class AdbClient implements AdbFacade {
  public constructor(
    private readonly locator: AdbLocator,
    private readonly runner: ProcessRunner,
    private readonly logger: Logger
  ) {}

  public async listDevices(): Promise<ParsedAdbDevice[]> {
    const stdout = await this.runAdb(["devices", "-l"]);
    const devices = parseAdbDevicesList(stdout);
    this.logger.debug(
      `Parsed ${devices.length} adb device(s): ${devices.map(describeParsedDevice).join("; ") || "none"}`
    );
    return devices;
  }

  public async resolveStableId(
    transportSerial: string,
    _connectionType: ConnectionType
  ): Promise<string | undefined> {
    const properties = ["ro.serialno", "ro.boot.serialno"];

    for (const propertyName of properties) {
      try {
        this.logger.debug(
          `Resolving stable ID for ${transportSerial} via ${propertyName}.`
        );
        const stdout = await this.runAdb([
          "-s",
          transportSerial,
          "shell",
          "getprop",
          propertyName
        ]);

        const value = normalizeStableValue(stdout);
        if (value) {
          const stableId = `serial:${value}`;
          this.logger.debug(`Resolved stable ID for ${transportSerial}: ${stableId}`);
          return stableId;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Stable-id lookup failed for ${transportSerial} (${propertyName}): ${message}`
        );
      }
    }

    this.logger.debug(`No serial-based stable ID was available for ${transportSerial}.`);
    return undefined;
  }

  public async sendKeepAlive(transportSerial: string): Promise<void> {
    await this.runAdb(["-s", transportSerial, "shell", "true"]);
  }

  public async restartServer(): Promise<void> {
    this.logger.info("Restarting the adb server.");
    await this.runAdb(["kill-server"]);
    await this.runAdb(["start-server"]);
    this.logger.info("ADB server restart completed.");
  }

  private async runAdb(args: readonly string[]): Promise<string> {
    const resolved = await this.locator.resolve();
    if (!resolved) {
      throw new AdbCommandError(MISSING_ADB_MESSAGE);
    }

    this.logger.debug(`> ${resolved.executable} ${args.join(" ")}`);
    const result = await this.runner.run(resolved.executable, args, {
      timeoutMs: 8000
    });

    if (result.stdout.trim()) {
      this.logger.debug(`<stdout> ${summarizeForLog(result.stdout)}`);
    }

    if (result.stderr.trim()) {
      this.logger.warn(`<stderr> ${summarizeForLog(result.stderr)}`);
    }

    if (result.exitCode !== 0 || result.error) {
      const detailParts = [
        `adb path: ${resolved.executable}`,
        `args: ${args.join(" ")}`,
        `exitCode: ${result.exitCode ?? "unknown"}`,
        result.error?.message ? `error: ${result.error.message}` : undefined,
        result.stderr.trim() ? `stderr: ${summarizeForLog(result.stderr)}` : undefined,
        result.stdout.trim() ? `stdout: ${summarizeForLog(result.stdout)}` : undefined
      ].filter(Boolean);
      const detail = detailParts.join(" | ");
      this.logger.error(`ADB command failed. ${detail}`);
      throw new AdbCommandError(detail);
    }

    return result.stdout;
  }
}

function summarizeForLog(value: string): string {
  return value
    .trim()
    .replace(/\r/g, "")
    .replace(/\n/g, " \\n ");
}

function describeParsedDevice(device: ParsedAdbDevice): string {
  return `${device.displayName} [${device.transportSerial}] state=${device.state} type=${device.connectionType}`;
}
