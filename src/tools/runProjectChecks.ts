import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { scanProject } from "../core/projectScanner.js";
import { detectChecks } from "../core/checkDetector.js";
import { runCommand } from "../core/commandRunner.js";
import { guarded, ok } from "../core/toolResult.js";
import { LIMITS } from "../core/security.js";
import type { CheckRunResult, CheckType, PackageManager } from "../types.js";

const inputSchema = {
  projectPath: z.string().describe("Absolute path to the project root."),
  checks: z
    .array(z.enum(["test", "lint", "typecheck", "build"]))
    .optional()
    .describe("Which checks to run. Defaults to all detected/available checks."),
  timeoutMs: z
    .number()
    .int()
    .min(1000)
    .max(LIMITS.maxCommandTimeoutMs)
    .default(LIMITS.defaultCommandTimeoutMs)
    .describe("Per-command timeout."),
  packageManager: z
    .enum(["npm", "pnpm", "yarn", "bun"])
    .optional()
    .describe("Override the auto-detected package manager."),
};

export function registerRunProjectChecks(server: McpServer): void {
  server.registerTool(
    "run_project_checks",
    {
      title: "Run project checks",
      description:
        "Auto-detect and run the project's test / lint / typecheck / build " +
        "commands. Only allowlisted base commands are spawned; each runs in the " +
        "project dir with a timeout, bounded and secret-masked output.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guarded("run_project_checks", async ({ projectPath, checks, timeoutMs, packageManager }) => {
      const scan = scanProject({ projectPath, maxDepth: 4 });
      if (packageManager) {
        scan.packageManager = packageManager as PackageManager;
      }

      const plans = detectChecks(scan, checks as CheckType[] | undefined);
      const results: CheckRunResult[] = [];
      const unavailable = plans.filter((p) => !p.available);

      for (const plan of plans.filter((p) => p.available)) {
        const cmd = await runCommand({
          projectPath: scan.projectPath,
          command: plan.command,
          args: plan.args,
          timeoutMs,
        });
        results.push({
          ...cmd,
          type: plan.type,
          success: cmd.exitCode === 0 && !cmd.timedOut,
        });
      }

      const overallSuccess =
        results.length > 0 && results.every((r) => r.success);

      const payload = {
        ranChecks: results.map((r) => r.type),
        skippedChecks: unavailable.map((p) => ({ type: p.type, reason: p.reason })),
        results,
        overallSuccess,
      };

      const summary = [
        results.length === 0
          ? "No runnable checks were detected."
          : `Ran ${results.length} check(s); overall ${overallSuccess ? "PASS ✅" : "FAIL ❌"}.`,
        ...results.map(
          (r) =>
            `  • ${r.type}: ${r.success ? "pass" : "fail"} (exit ${r.exitCode ?? "null"}${r.timedOut ? ", timed out" : ""}) — ${r.command} ${r.args.join(" ")}`.trim(),
        ),
        ...unavailable.map((p) => `  – ${p.type}: skipped — ${p.reason}`),
      ].join("\n");

      return ok(summary, payload);
    }),
  );
}
