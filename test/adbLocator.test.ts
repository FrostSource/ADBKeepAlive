import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AdbLocator } from "../src/adbLocator";
import type { Logger } from "../src/core/interfaces";
import type { CommandResult, ProcessRunner } from "../src/processRunner";

class FakeRunner implements ProcessRunner {
  public readonly calls: Array<{ executable: string; args: readonly string[] }> = [];
  public responses = new Map<string, CommandResult>();

  public async run(
    executable: string,
    args: readonly string[]
  ): Promise<CommandResult> {
    this.calls.push({ executable, args });
    return (
      this.responses.get(executable) ?? {
        exitCode: 1,
        stdout: "",
        stderr: `${executable} failed`
      }
    );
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

function makeSuccessfulProbe(stdout = "Android Debug Bridge version 1.0.41"): CommandResult {
  return {
    exitCode: 0,
    stdout,
    stderr: ""
  };
}

test("locator prefers configured path and caches the resolved adb", async () => {
  const runner = new FakeRunner();
  const logger = new MemoryLogger();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "adb-locator-"));
  const configuredAdb = path.join(tempDir, "adb.exe");
  fs.writeFileSync(configuredAdb, "adb");
  runner.responses.set(configuredAdb, makeSuccessfulProbe());
  runner.responses.set("adb", makeSuccessfulProbe("PATH adb"));

  const locator = new AdbLocator(runner, logger, () => ({
    adbPath: configuredAdb
  }));

  const first = await locator.resolve();
  const second = await locator.resolve();

  assert.equal(first?.executable, configuredAdb);
  assert.equal(first?.source, "configuration");
  assert.equal(second?.executable, configuredAdb);
  assert.deepEqual(runner.calls.map((call) => call.executable), [configuredAdb]);
});

test("locator invalidate re-probes and can fall back to PATH adb", async () => {
  const runner = new FakeRunner();
  const logger = new MemoryLogger();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "adb-locator-"));
  const configuredAdb = path.join(tempDir, "adb.exe");
  fs.writeFileSync(configuredAdb, "adb");
  runner.responses.set(configuredAdb, makeSuccessfulProbe());
  runner.responses.set("adb", makeSuccessfulProbe("PATH adb"));

  const locator = new AdbLocator(runner, logger, () => ({
    adbPath: configuredAdb
  }));

  const first = await locator.resolve();
  assert.equal(first?.executable, configuredAdb);

  runner.responses.set(configuredAdb, {
    exitCode: 1,
    stdout: "",
    stderr: "configured adb failed"
  });
  locator.invalidate();

  const second = await locator.resolve();
  assert.equal(second?.executable, "adb");
  assert.equal(second?.source, "path");
  assert.deepEqual(
    runner.calls.map((call) => call.executable),
    [configuredAdb, configuredAdb, "adb"]
  );
});

test("locator skips missing configured filesystem paths without probing them", async () => {
  const runner = new FakeRunner();
  const logger = new MemoryLogger();
  const missingPath = path.join(os.tmpdir(), `missing-adb-${Date.now()}.exe`);
  runner.responses.set("adb", makeSuccessfulProbe("PATH adb"));

  const locator = new AdbLocator(runner, logger, () => ({
    adbPath: missingPath
  }));

  const resolved = await locator.resolve();

  assert.equal(resolved?.executable, "adb");
  assert.deepEqual(runner.calls.map((call) => call.executable), ["adb"]);
  assert.ok(logger.debugs.some((message) => message.includes("Skipping missing adb candidate")));
});

test("locator returns undefined when every probe fails", async () => {
  const runner = new FakeRunner();
  const logger = new MemoryLogger();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "adb-locator-"));
  const configuredAdb = path.join(tempDir, "adb.exe");
  fs.writeFileSync(configuredAdb, "adb");
  runner.responses.set(configuredAdb, {
    exitCode: 1,
    stdout: "",
    stderr: "configured adb failed"
  });
  runner.responses.set("adb", {
    exitCode: 1,
    stdout: "",
    stderr: "PATH adb failed"
  });

  const locator = new AdbLocator(runner, logger, () => ({
    adbPath: configuredAdb
  }));

  const resolved = await locator.resolve();

  assert.equal(resolved, undefined);
  assert.ok(logger.warns.some((message) => message.includes("configured adb failed")));
  assert.ok(logger.errors.some((message) => message.includes("Failed to resolve a working adb executable")));
});
