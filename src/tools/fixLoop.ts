import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { scanProject } from "../core/projectScanner.js";
import { detectChecks } from "../core/checkDetector.js";
import { runCommand } from "../core/commandRunner.js";
import { analyzeFailures } from "../core/failureAnalyzer.js";
import { readRelevantFiles } from "../core/fileReader.js";
import { buildUnifiedDiff, applyPatchToProject } from "../core/patchManager.js";
import { clientSupportsSampling, requestCorrectiveEdits } from "../core/sampling.js";
import { guarded, ok } from "../core/toolResult.js";
import { LIMITS } from "../core/security.js";
import type { CheckType } from "../types.js";

const inputSchema = {
  projectPath: z.string().describe("Absolute path to the project root."),
  taskDescription: z.string().describe("What to accomplish / keep green."),
  maxIterations: z.number().int().min(1).max(10).default(3),
  checks: z
    .array(z.enum(["test", "lint", "typecheck", "build"]))
    .optional()
    .describe("Checks to run each iteration. Defaults to all available."),
  allowApply: z
    .boolean()
    .default(false)
    .describe("Apply corrective patches for real. If false, patches are only proposed."),
  stopOnFirstSuccess: z.boolean().default(true),
  timeoutMs: z
    .number()
    .int()
    .min(1000)
    .max(LIMITS.maxCommandTimeoutMs)
    .default(LIMITS.defaultCommandTimeoutMs),
};

export function registerFixLoop(server: McpServer): void {
  server.registerTool(
    "fix_loop",
    {
      title: "Fix loop",
      description:
        "Run a controlled verify→analyze→fix loop. Each iteration runs the " +
        "project checks; on failure it analyzes errors and, when the client " +
        "supports MCP sampling, requests corrective edits and applies them " +
        "(if allowApply=true), then re-checks — up to maxIterations. Every " +
        "action taken is reported. When sampling is unavailable it returns a " +
        "precise advisory so the calling assistant can drive the loop.",
      inputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    guarded("fix_loop", async ({ projectPath, taskDescription, maxIterations, checks, allowApply, stopOnFirstSuccess, timeoutMs }) => {
      const scan = scanProject({ projectPath, maxDepth: 4 });
      const plans = detectChecks(scan, checks as CheckType[] | undefined).filter((p) => p.available);

      if (plans.length === 0) {
        return ok(
          "No runnable checks were detected; cannot run a fix loop. Configure test/lint/typecheck first.",
          { status: "no_checks", iterations: [], scannedStacks: scan.detectedStacks },
        );
      }

      const samplingAvailable = clientSupportsSampling(server);
      const iterations: unknown[] = [];
      const appliedDiffs: string[] = [];
      const modifiedFiles = new Set<string>();
      let status:
        | "success"
        | "needs_client"
        | "patch_proposed"
        | "max_iterations_reached" = "max_iterations_reached";
      let remainingIssues: unknown[] = [];

      for (let i = 1; i <= maxIterations; i++) {
        // 1. Run checks.
        const results = [];
        for (const plan of plans) {
          const cmd = await runCommand({
            projectPath: scan.projectPath,
            command: plan.command,
            args: plan.args,
            timeoutMs,
          });
          results.push({
            type: plan.type,
            command: `${plan.command} ${plan.args.join(" ")}`.trim(),
            exitCode: cmd.exitCode,
            success: cmd.exitCode === 0 && !cmd.timedOut,
            stdout: cmd.stdout,
            stderr: cmd.stderr,
          });
        }
        const overallSuccess = results.every((r) => r.success);

        const record: Record<string, unknown> = {
          iteration: i,
          checks: results.map((r) => ({ type: r.type, success: r.success, exitCode: r.exitCode, command: r.command })),
          overallSuccess,
        };

        if (overallSuccess) {
          status = "success";
          iterations.push(record);
          if (stopOnFirstSuccess) break;
          continue;
        }

        // 2. Analyze failures.
        const text = results.flatMap((r) => [r.stdout, r.stderr]).join("\n");
        const analysis = analyzeFailures(text);
        record.analysis = {
          summary: analysis.summary,
          affectedFiles: analysis.affectedFiles,
          topIssues: analysis.issues.slice(0, 8),
        };
        remainingIssues = analysis.issues.slice(0, 20);

        // 3. Gather context for a fix.
        const context = readRelevantFiles({
          projectPath: scan.projectPath,
          taskDescription,
          candidateFiles: analysis.affectedFiles.length > 0 ? analysis.affectedFiles : undefined,
          maxFiles: 8,
        });

        // 4. Request corrective edits (sampling) — may be unavailable.
        const edits = await requestCorrectiveEdits(server, {
          taskDescription,
          issues: analysis.issues,
          files: context.files,
        });

        if (!edits) {
          record.action = "advisory";
          record.note = samplingAvailable
            ? "Sampling produced no usable edits."
            : "Client does not support MCP sampling; cannot auto-generate a fix.";
          status = "needs_client";
          iterations.push(record);
          break;
        }

        // 5. Build the corrective patch.
        let patch: string;
        try {
          const built = buildUnifiedDiff(scan.projectPath, edits);
          patch = built.patch;
          built.modifiedFiles.forEach((f) => modifiedFiles.add(f));
        } catch (err) {
          record.action = "patch_build_failed";
          record.note = err instanceof Error ? err.message : String(err);
          status = "needs_client";
          iterations.push(record);
          break;
        }

        // 6. Apply (or propose).
        if (allowApply) {
          const applied = applyPatchToProject({
            projectPath: scan.projectPath,
            patch,
            dryRun: false,
            createBackup: true,
          });
          record.action = "applied";
          record.diff = patch;
          record.applyMessages = applied.messages;
          appliedDiffs.push(patch);
          iterations.push(record);
          // loop continues → re-run checks next iteration
        } else {
          // Validate it would apply, but do not write.
          const dry = applyPatchToProject({
            projectPath: scan.projectPath,
            patch,
            dryRun: true,
          });
          record.action = "proposed";
          record.diff = patch;
          record.dryRunMessages = dry.messages;
          status = "patch_proposed";
          iterations.push(record);
          break;
        }
      }

      const nextActions: Record<typeof status, string> = {
        success: "All checks pass. Call summarize_changes to wrap up.",
        needs_client:
          "Auto-fix unavailable. Use read_relevant_files → generate_patch (with edits) → " +
          "apply_patch on the affected files, then re-run fix_loop or run_project_checks.",
        patch_proposed:
          "A corrective patch was proposed (not written). Review the diff, then call " +
          "apply_patch with dryRun=false, and re-run fix_loop.",
        max_iterations_reached:
          "Reached maxIterations with failures remaining. Inspect remainingIssues; manual help may be needed.",
      };

      const payload = {
        status,
        iterationsRun: iterations.length,
        maxIterations,
        samplingAvailable,
        modifiedFiles: [...modifiedFiles],
        appliedDiffs,
        iterations,
        remainingIssues,
        nextActions: nextActions[status],
      };

      const summary = [
        `Fix loop finished with status: ${status.toUpperCase()}.`,
        `Iterations run: ${iterations.length}/${maxIterations}. Sampling available: ${samplingAvailable}.`,
        `Files modified: ${[...modifiedFiles].join(", ") || "(none)"}.`,
        `Next: ${nextActions[status]}`,
      ].join("\n");

      return ok(summary, payload);
    }),
  );
}
