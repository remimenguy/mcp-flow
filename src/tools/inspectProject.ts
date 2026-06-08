import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { scanProject } from "../core/projectScanner.js";
import { guarded, ok } from "../core/toolResult.js";

const inputSchema = {
  projectPath: z.string().describe("Absolute path to the project root."),
  maxDepth: z
    .number()
    .int()
    .min(1)
    .max(12)
    .default(4)
    .describe("Maximum directory depth to analyze."),
  includeHidden: z
    .boolean()
    .default(false)
    .describe("Include dot-files and dot-directories."),
};

export function registerInspectProject(server: McpServer): void {
  server.registerTool(
    "inspect_project",
    {
      title: "Inspect project",
      description:
        "Analyze a project's structure: directory tree, detected stack(s), " +
        "package manager, available scripts, presence of tests/linter/" +
        "typechecker, and notable config files. Read-only.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded("inspect_project", async ({ projectPath, maxDepth, includeHidden }) => {
      const scan = scanProject({ projectPath, maxDepth, includeHidden });

      const summary = [
        `Project: ${scan.projectPath}`,
        `Stacks: ${scan.detectedStacks.join(", ")}`,
        `Package manager: ${scan.packageManager}`,
        `Scripts: ${Object.keys(scan.scripts).join(", ") || "(none)"}`,
        `Tests detected: ${scan.hasTests ? "yes" : "no"}`,
        `Linter: ${scan.hasLinter ? "yes" : "no"} · Typechecker: ${scan.hasTypechecker ? "yes" : "no"}`,
        `Config files: ${scan.configFiles.length}`,
        scan.truncated ? "Note: scan was truncated (large project)." : "",
        "",
        "Tree:",
        scan.tree,
      ]
        .filter(Boolean)
        .join("\n");

      return ok(summary, scan);
    }),
  );
}
