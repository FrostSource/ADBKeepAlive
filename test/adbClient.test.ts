import assert from "node:assert/strict";
import test from "node:test";

import { AdbClient, AdbCommandError } from "../src/adbClient";
import type { Logger } from "../src/core/interfaces";
import type { CommandResult, ProcessRunner } from "../src/processRunner";

class FakeRunner implements ProcessRunner {
  public readonly calls: Array<{ executable: string; args: readonly string[] }> = [];
  public readonly results: CommandResult[] = [];

  public async run(
    executable: string,
    args: readonly string[]
  ): Promise<CommandResult> {
    this.calls.push({ executable, args });
    return this.results.shift() ?? {
      exitCode: 0,
      stdout: "",
      stderr: ""
    };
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

function createClient(runner: FakeRunner, logger: MemoryLogger): AdbClient {
  const locator = {
    resolve: async () => ({ executable: "adb", source: "path" as const })
  };
  return new AdbClient(locator as never, runner, logger);
}

test("resolveStableId falls back from ro.serialno to ro.boot.serialno", async () => {
  const runner = new FakeRunner();
  const logger = new MemoryLogger();
  const client = createClient(runner, logger);
  runner.results.push(
    {
      exitCode: 0,
      stdout: "\n",
      stderr: ""
    },
    {
      exitCode: 0,
      stdout: "ABC123\n",
      stderr: ""
    }
  );

  const stableId = await client.resolveStableId(
    "192.168.0.10:5555",
    "wireless-legacy"
  );

  assert.equal(stableId, "serial:abc123");
  assert.deepEqual(
    runner.calls.map((call) => call.args),
    [
      ["-s", "192.168.0.10:5555", "shell", "getprop", "ro.serialno"],
      ["-s", "192.168.0.10:5555", "shell", "getprop", "ro.boot.serialno"]
    ]
  );
});

test("resolveStableId returns undefined when no serial-based property is available", async () => {
  const runner = new FakeRunner();
  const logger = new MemoryLogger();
  const client = createClient(runner, logger);
  runner.results.push(
    {
      exitCode: 0,
      stdout: "\n",
      stderr: ""
    },
    {
      exitCode: 0,
      stdout: "\n",
      stderr: ""
    }
  );

  const stableId = await client.resolveStableId(
    "adb-phone-abc123._adb-tls-connect._tcp",
    "wireless-tls"
  );

  assert.equal(stableId, undefined);
});

test("sendKeepAlive runs shell true against the device transport", async () => {
  const runner = new FakeRunner();
  const logger = new MemoryLogger();
  const client = createClient(runner, logger);
  runner.results.push({
    exitCode: 0,
    stdout: "",
    stderr: ""
  });

  await client.sendKeepAlive("192.168.0.10:5555");

  assert.deepEqual(runner.calls[0]?.args, ["-s", "192.168.0.10:5555", "shell", "true"]);
});

test("command failures surface detailed adb diagnostics", async () => {
  const runner = new FakeRunner();
  const logger = new MemoryLogger();
  const client = createClient(runner, logger);
  runner.results.push({
    exitCode: 1,
    stdout: "partial output\n",
    stderr: "permission denied\n"
  });

  await assert.rejects(
    () => client.listDevices(),
    (error: unknown) => {
      assert.ok(error instanceof AdbCommandError);
      assert.match(error.message, /adb path: adb/);
      assert.match(error.message, /args: devices -l/);
      assert.match(error.message, /stderr: permission denied/);
      assert.match(error.message, /stdout: partial output/);
      return true;
    }
  );
  assert.ok(logger.errors.some((message) => message.includes("ADB command failed.")));
});
