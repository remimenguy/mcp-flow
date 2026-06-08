import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getGitDiff, getGitStatus } from "../core/git.js";
import { guarded, ok } from "../core/toolResult.js";

const checkResultSchema = z.object({
  type: z.string().optional(),
  success: z.boolean().optional(),
  command: z.string().optional(),
});

const inputSchema = {
  projectPath: z.string().describe("Absolute path to the project root."),
  diff: z
    .string()
    .optional()
    .describe("Diff to summarize. If omitted, the current git diff is used."),
  checkResults: z
    .array(checkResultSchema)
    .optional()
    .describe("Results from run_project_checks to record as tests performed."),
  taskDescription: z.string().optional().describe("The original task, for the summary."),
};

function guessCommitType(files: string[], task: string): string {
  const t = task.toLowerCase();
  if (/\b(fix|bug|correct|repair)\b/.test(t)) return "fix";
  if (/\b(test|spec)\b/.test(t) || files.every((f) => /\.(test|spec)\./.test(f))) return "test";
  if (/\b(doc|readme)\b/.test(t) || files.every((f) => /\.md$/i.test(f))) return "docs";
  if (/\b(refactor)\b/.test(t)) return "refactor";
  if (/\b(add|implement|feature|create|new)\b/.test(t)) return "feat";
  return "chore";
}

export function registerSummarizeChanges(server: McpServer): void {
  server.registerTool(
    "summarize_changes",
    {
      title: "Summarize changes",
      description:
        "Produce a clean summary of changes: a user-facing summary, a technical " +
        "summary, a suggested conventional-commit message, the checks performed, " +
        "and known limitations. Uses the current git diff when none is supplied. " +
        "Read-only.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded("summarize_changes", async ({ projectPath, diff, checkResults, taskDescription }) => {
      const status = await getGitStatus(projectPath);
      let diffText = diff ?? "";
      let stat = "";
      if (!diffText && status.isGitRepo) {
        const g = await getGitDiff(projectPath);
        diffText = g.diff;
        stat = g.stat;
      }

      const changedFiles = [
        ...new Set([...status.staged, ...status.modified, ...status.untracked]),
      ];

      const task = taskDescription ?? "(unspecified)";
      const commitType = guessCommitType(changedFiles, task);
      const subject =
        taskDescription && taskDescription.length <= 60
          ? taskDescription.replace(/[.\n]+$/, "")
          : changedFiles.length === 1
            ? `update ${changedFiles[0]}`
            : `update ${changedFiles.length} files`;

      const testsPerformed = (checkResults ?? []).map((r) => ({
        type: r.type ?? "unknown",
        passed: r.success ?? null,
      }));

      const knownLimitations: string[] = [];
      if (!status.isGitRepo) knownLimitations.push("Not a git repository — diff context is limited.");
      if (testsPerformed.length === 0) knownLimitations.push("No checks were recorded for this change.");
      if (testsPerformed.some((t) => t.passed === false)) {
        knownLimitations.push("Some checks did not pass — review before committing.");
      }

      const payload = {
        userSummary:
          changedFiles.length === 0
            ? "No changed files were detected in the working tree."
            : `${changedFiles.length} file(s) changed to address: ${task}.`,
        technicalSummary: {
          changedFiles,
          diffstat: stat || "(diff supplied directly or unavailable)",
        },
        suggestedCommitMessage: `${commitType}: ${subject}`,
        testsPerformed,
        knownLimitations,
        guidance:
          "Refine the prose summary and commit subject as needed. The diffstat and " +
          "file list are derived deterministically from git.",
      };

      const summary = [
        payload.userSummary,
        `Changed files: ${changedFiles.join(", ") || "(none)"}`,
        `Suggested commit: ${payload.suggestedCommitMessage}`,
        `Checks: ${testsPerformed.map((t) => `${t.type}=${t.passed}`).join(", ") || "(none)"}`,
      ].join("\n");

      return ok(summary, payload);
    }),
  );
}
