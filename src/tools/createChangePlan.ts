import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { scanProject } from "../core/projectScanner.js";
import { readRelevantFiles } from "../core/fileReader.js";
import { detectChecks } from "../core/checkDetector.js";
import { guarded, ok } from "../core/toolResult.js";

const inputSchema = {
  projectPath: z.string().describe("Absolute path to the project root."),
  taskDescription: z.string().describe("The user request to plan for."),
  projectSummary: z
    .string()
    .optional()
    .describe("Optional summary from a prior inspect_project call."),
  relevantFiles: z
    .array(z.string())
    .optional()
    .describe("Optional known-relevant files to anchor the plan."),
};

export function registerCreateChangePlan(server: McpServer): void {
  server.registerTool(
    "create_change_plan",
    {
      title: "Create change plan",
      description:
        "Assemble a structured change plan from deterministic project context " +
        "(likely files, checks to run, detected risks) before writing code. " +
        "Returns a plan scaffold plus guidance for finalizing it. Makes a " +
        "reasonable assumption rather than asking unless something is truly " +
        "blocking. Read-only.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded("create_change_plan", async ({ projectPath, taskDescription, projectSummary, relevantFiles }) => {
      const scan = scanProject({ projectPath, maxDepth: 4 });

      const ranked = readRelevantFiles({
        projectPath,
        taskDescription,
        candidateFiles: relevantFiles,
        maxFiles: 8,
      });
      const likelyFiles = ranked.files
        .filter((f) => !f.skipped)
        .map((f) => ({ path: f.path, reason: f.reason }));

      const checks = detectChecks(scan).filter((c) => c.available);

      const risks: string[] = [];
      if (!scan.hasTests) {
        risks.push("No tests detected — changes can't be auto-verified by a test suite.");
      }
      if (!scan.hasTypechecker && scan.detectedStacks.includes("typescript")) {
        risks.push("TypeScript present but no typecheck script — consider `tsc --noEmit`.");
      }
      if (scan.detectedStacks.includes("unknown")) {
        risks.push("Stack could not be confidently detected; verify tooling manually.");
      }
      if (likelyFiles.length === 0) {
        risks.push("No strongly relevant files matched the task — locate targets before editing.");
      }

      // Only genuinely blocking ambiguities go here; otherwise stay silent.
      const blockingQuestions: string[] = [];
      if (scan.detectedStacks.length > 2) {
        blockingQuestions.push(
          `Multiple stacks detected (${scan.detectedStacks.join(", ")}). Which one does this task target?`,
        );
      }

      const plan = {
        understanding:
          `Task: ${taskDescription}. Stack: ${scan.detectedStacks.join(", ")}; ` +
          `package manager: ${scan.packageManager}.` +
          (projectSummary ? ` Prior summary supplied.` : ""),
        likelyFilesToModify: likelyFiles,
        suggestedSteps: [
          "Confirm the exact target file(s) and the current behavior.",
          "Make the minimal change required to satisfy the task.",
          "Add or update tests covering the new behavior.",
          `Run the relevant checks: ${checks.map((c) => c.type).join(", ") || "(none detected)"}.`,
          "Iterate on failures until checks pass, then summarize.",
        ],
        risks,
        testsToRun: checks.map((c) => ({ type: c.type, command: `${c.command} ${c.args.join(" ")}`.trim() })),
        blockingQuestions,
        guidance:
          "Use this scaffold to finalize a concrete plan. Refine likelyFilesToModify " +
          "after reading them with read_relevant_files, then call generate_patch with " +
          "explicit `edits`. Avoid asking the user questions unless blockingQuestions is non-empty.",
      };

      const summary = [
        `Plan for: ${taskDescription}`,
        `Likely files: ${likelyFiles.map((f) => f.path).join(", ") || "(none matched)"}`,
        `Checks to run: ${checks.map((c) => c.type).join(", ") || "(none)"}`,
        risks.length ? `Risks: ${risks.length}` : "No notable risks detected.",
        blockingQuestions.length ? `Blocking questions: ${blockingQuestions.length}` : "No blocking questions.",
      ].join("\n");

      return ok(summary, plan);
    }),
  );
}
