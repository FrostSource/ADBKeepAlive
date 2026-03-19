import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { Logger } from "./core/interfaces";
import type { ProcessRunner } from "./processRunner";

export interface AdbLocatorConfig {
  adbPath: string;
}

export interface ResolvedAdb {
  executable: string;
  source: "configuration" | "path" | "sdk";
}

export class AdbLocator {
  private cached: ResolvedAdb | undefined;

  public constructor(
    private readonly runner: ProcessRunner,
    private readonly logger: Logger,
    private readonly getConfig: () => AdbLocatorConfig
  ) {}

  public invalidate(): void {
    this.cached = undefined;
    this.logger.debug("ADB locator cache invalidated.");
  }

  public async resolve(forceRefresh = false): Promise<ResolvedAdb | undefined> {
    if (!forceRefresh && this.cached) {
      this.logger.debug(
        `Using cached adb executable from ${this.cached.source}: ${this.cached.executable}`
      );
      return this.cached;
    }

    const candidates = this.collectCandidates();
    this.logger.debug(
      `Probing adb candidates: ${candidates.map((candidate) => `${candidate.source}:${candidate.executable}`).join(", ")}`
    );

    for (const candidate of candidates) {
      if (!(await this.probe(candidate.executable))) {
        continue;
      }

      this.cached = candidate;
      this.logger.info(
        `Using adb from ${candidate.source}: ${candidate.executable}`
      );
      return candidate;
    }

    this.logger.error("Failed to resolve a working adb executable.");
    return undefined;
  }

  private collectCandidates(): ResolvedAdb[] {
    const configuredPath = this.getConfig().adbPath.trim();
    const candidates: ResolvedAdb[] = [];

    if (configuredPath) {
      candidates.push({
        executable: configuredPath,
        source: "configuration"
      });
    }

    candidates.push({
      executable: "adb",
      source: "path"
    });

    for (const executable of getSdkCandidates()) {
      candidates.push({
        executable,
        source: "sdk"
      });
    }

    return deduplicateCandidates(candidates);
  }

  private async probe(executable: string): Promise<boolean> {
    if (looksLikeFilesystemPath(executable) && !fs.existsSync(executable)) {
      this.logger.debug(`Skipping missing adb candidate: ${executable}`);
      return false;
    }

    const result = await this.runner.run(executable, ["version"], {
      timeoutMs: 4000
    });

    if (result.exitCode === 0) {
      const versionLine = firstNonEmptyLine(result.stdout) ?? firstNonEmptyLine(result.stderr);
      if (versionLine) {
        this.logger.debug(`adb probe succeeded for ${executable}: ${versionLine}`);
      }
      return true;
    }

    const details = [result.stderr, result.error?.message]
      .filter(Boolean)
      .join(" | ");
    if (details) {
      this.logger.warn(`ADB probe failed for ${executable}: ${details}`);
    }

    return false;
  }
}

function getSdkCandidates(): string[] {
  const executableName = process.platform === "win32" ? "adb.exe" : "adb";
  const candidates = new Set<string>();
  const env = process.env;

  for (const sdkRoot of [env.ANDROID_SDK_ROOT, env.ANDROID_HOME]) {
    if (sdkRoot) {
      candidates.add(path.join(sdkRoot, "platform-tools", executableName));
    }
  }

  if (process.platform === "win32") {
    if (env.LOCALAPPDATA) {
      candidates.add(
        path.join(env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", executableName)
      );
    }

    if (env.USERPROFILE) {
      candidates.add(
        path.join(env.USERPROFILE, "AppData", "Local", "Android", "Sdk", "platform-tools", executableName)
      );
    }
  } else if (process.platform === "darwin") {
    candidates.add(
      path.join(os.homedir(), "Library", "Android", "sdk", "platform-tools", executableName)
    );
  } else {
    candidates.add(
      path.join(os.homedir(), "Android", "Sdk", "platform-tools", executableName)
    );
  }

  return Array.from(candidates);
}

function deduplicateCandidates(candidates: ResolvedAdb[]): ResolvedAdb[] {
  const seen = new Set<string>();
  const deduplicated: ResolvedAdb[] = [];

  for (const candidate of candidates) {
    const key = candidate.executable.toLowerCase();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    deduplicated.push(candidate);
  }

  return deduplicated;
}

function looksLikeFilesystemPath(executable: string): boolean {
  return executable.includes("/") || executable.includes("\\") || path.isAbsolute(executable);
}

function firstNonEmptyLine(value: string): string | undefined {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
}
