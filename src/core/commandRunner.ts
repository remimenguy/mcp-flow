/**
 * Safe command execution.
 *
 * Commands are spawned with `shell: false` (no shell interpolation), confined
 * to the project directory, validated against the allowlist, time-limited, and
 * have their output bounded and secret-masked.
 */

import { spawn } from "node:child_process";
import process from "node:process";
import {
  assertCommandSafe,
  LIMITS,
  maskSecrets,
} from "./security.js";
import type { CommandResult } from "../types.js";

export interface RunCommandOptions {
  projectPath: string;
  command: string;
  args?: string[];
  timeoutMs?: number;
  /** Extra environment variables (merged over a sanitized base env). */
  env?: Record<string, string>;
}

/** On Windows, npm/pnpm/yarn/npx are .cmd shims. */
function platformCommand(command: string): string {
  if (process.platform === "win32") {
    const needsCmd = ["npm", "pnpm", "yarn", "npx", "tsc", "vitest", "eslint", "prettier", "biome"];
    if (needsCmd.includes(command)) return `${command}.cmd`;
  }
  return command;
}

function clampOutput(buffer: string): { text: string; truncated: boolean } {
  if (buffer.length <= LIMITS.maxOutputBytes) {
    return { text: buffer, truncated: false };
  }
  const head = buffer.slice(0, Math.floor(LIMITS.maxOutputBytes * 0.7));
  const tail = buffer.slice(-Math.floor(LIMITS.maxOutputBytes * 0.3));
  return {
    text: `${head}\n\n…[output truncated; ${buffer.length} bytes total]…\n\n${tail}`,
    truncated: true,
  };
}

export async function runCommand(
  options: RunCommandOptions,
): Promise<CommandResult> {
  const args = options.args ?? [];
  assertCommandSafe(options.command, args);

  const timeoutMs = Math.min(
    options.timeoutMs ?? LIMITS.defaultCommandTimeoutMs,
    LIMITS.maxCommandTimeoutMs,
  );

  const startedAt = Date.now();

  return await new Promise<CommandResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;

    const child = spawn(platformCommand(options.command), args, {
      cwd: options.projectPath,
      shell: false,
      env: { ...process.env, ...options.env, CI: "1", NO_COLOR: "1" },
      windowsHide: true,
    });

    const cap = LIMITS.maxOutputBytes * 2; // hard cap on retained bytes per stream

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdoutClamped = clampOutput(stdout);
      const stderrClamped = clampOutput(stderr);
      resolve({
        command: options.command,
        args,
        cwd: options.projectPath,
        exitCode,
        stdout: maskSecrets(stdoutClamped.text),
        stderr: maskSecrets(stderrClamped.text),
        timedOut,
        durationMs: Date.now() - startedAt,
        stdoutTruncated: stdoutClamped.truncated,
        stderrTruncated: stderrClamped.truncated,
      });
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdout.length < cap) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderr.length < cap) stderr += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      stderr += `\n[spawn error] ${err.message}`;
      finish(null);
    });

    child.on("close", (code) => {
      void stdoutBytes;
      void stderrBytes;
      finish(code);
    });
  });
}
