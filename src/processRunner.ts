import { execFile } from "node:child_process";

export interface CommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export interface ProcessRunner {
  run(
    executable: string,
    args: readonly string[],
    options?: CommandOptions
  ): Promise<CommandResult>;
}

export class NodeProcessRunner implements ProcessRunner {
  public async run(
    executable: string,
    args: readonly string[],
    options: CommandOptions = {}
  ): Promise<CommandResult> {
    return new Promise<CommandResult>((resolve) => {
      execFile(
        executable,
        [...args],
        {
          cwd: options.cwd,
          env: options.env,
          timeout: options.timeoutMs,
          windowsHide: true,
          maxBuffer: 1024 * 1024
        },
        (error, stdout, stderr) => {
          resolve({
            exitCode:
              error && typeof (error as { code?: unknown }).code === "number"
                ? (error as { code: number }).code
                : error
                  ? null
                  : 0,
            stdout: stdout?.toString() ?? "",
            stderr: stderr?.toString() ?? "",
            error: error ?? undefined
          });
        }
      );
    });
  }
}
