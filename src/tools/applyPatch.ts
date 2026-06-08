import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { applyPatchToProject } from "../core/patchManager.js";
import { guarded, ok } from "../core/toolResult.js";

const inputSchema = {
  projectPath: z.string().describe("Absolute path to the project root."),
  patch: z.string().describe("A unified diff to apply."),
  dryRun: z
    .boolean()
    .default(true)
    .describe("Validate without writing (default). Set false to actually apply."),
  createBackup: z
    .boolean()
    .default(true)
    .describe("Back up touched files under .mcp-flow-backups/ before writing."),
};

export function registerApplyPatch(server: McpServer): void {
  server.registerTool(
    "apply_patch",
    {
      title: "Apply patch",
      description:
        "Apply a unified diff to the project. Defaults to dryRun=true. All " +
        "target paths are confined to the project root, suspicious mass " +
        "deletions are refused, and touched files are backed up before " +
        "writing. Validates that every hunk applies cleanly first.",
      inputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    guarded("apply_patch", async ({ projectPath, patch, dryRun, createBackup }) => {
      const result = applyPatchToProject({ projectPath, patch, dryRun, createBackup });

      const summary = [
        result.dryRun
          ? "Dry run — no changes written."
          : result.applied
            ? "Patch applied."
            : "Patch not applied.",
        `Modified: ${result.modifiedFiles.join(", ") || "(none)"}`,
        `Created: ${result.createdFiles.join(", ") || "(none)"}`,
        `Deleted: ${result.deletedFiles.join(", ") || "(none)"}`,
        result.backupDir ? `Backup: ${result.backupDir}` : "",
        ...result.messages.map((m) => `  • ${m}`),
      ]
        .filter(Boolean)
        .join("\n");

      return ok(summary, result);
    }),
  );
}
