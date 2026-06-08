import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { analyzeFailures } from "../core/failureAnalyzer.js";
import { guarded, ok } from "../core/toolResult.js";

const checkResultSchema = z.object({
  type: z.string().optional(),
  command: z.string().optional(),
  exitCode: z.number().nullable().optional(),
  success: z.boolean().optional(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
});

const inputSchema = {
  projectPath: z.string().describe("Absolute path to the project root."),
  taskDescription: z.string().describe("The task being worked on (for context)."),
  checkResults: z
    .array(checkResultSchema)
    .optional()
    .describe("Structured results from run_project_checks."),
  rawOutput: z
    .string()
    .optional()
    .describe("Raw tool output to analyze when structured results are unavailable."),
  recentDiff: z.string().optional().describe("The most recently applied diff, for correlation."),
};

export function registerAnalyzeCheckFailures(server: McpServer): void {
  server.registerTool(
    "analyze_check_failures",
    {
      title: "Analyze check failures",
      description:
        "Parse test / lint / typecheck / build output into structured issues " +
        "(file, line, code, message, priority), identify affected files, and " +
        "return guidance for producing a corrective patch. Read-only.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded("analyze_check_failures", async ({ taskDescription, checkResults, rawOutput, recentDiff }) => {
      const fragments: string[] = [];
      for (const r of checkResults ?? []) {
        if (r.stdout) fragments.push(r.stdout);
        if (r.stderr) fragments.push(r.stderr);
      }
      if (rawOutput) fragments.push(rawOutput);
      const text = fragments.join("\n");

      if (text.trim() === "") {
        return ok(
          "No output was provided to analyze. Pass run_project_checks results or rawOutput.",
          { issues: [], affectedFiles: [], probableCause: null, prioritizedIssues: [] },
        );
      }

      const analysis = analyzeFailures(text);
      const sorted = [...analysis.issues].sort((a, b) => {
        const order = { high: 0, medium: 1, low: 2 };
        return order[a.priority] - order[b.priority];
      });

      const failedTypes = (checkResults ?? [])
        .filter((r) => r.success === false)
        .map((r) => r.type)
        .filter(Boolean);

      const probableCause =
        sorted.length === 0
          ? "Could not extract a specific cause; inspect the raw output manually."
          : `${sorted[0]?.source ?? "unknown"} issue: ${sorted[0]?.message ?? ""}`.trim();

      const payload = {
        summary: analysis.summary,
        probableCause,
        failedChecks: failedTypes,
        affectedFiles: analysis.affectedFiles,
        prioritizedIssues: sorted,
        correlatedWithRecentDiff: Boolean(recentDiff),
        guidance:
          "Address high-priority issues first. For each affected file, prepare a " +
          "minimal edit and pass it to generate_patch (as `edits`), then apply_patch " +
          `and re-run the relevant checks. Task context: ${taskDescription}.`,
      };

      const summary = [
        analysis.summary,
        `Probable cause: ${probableCause}`,
        `Affected files: ${analysis.affectedFiles.join(", ") || "(none identified)"}`,
        ...sorted.slice(0, 10).map(
          (i) =>
            `  • [${i.priority}] ${i.file ?? "?"}${i.line ? `:${i.line}` : ""} ${i.code ? `(${i.code}) ` : ""}${i.message}`,
        ),
      ].join("\n");

      return ok(summary, payload);
    }),
  );
}
