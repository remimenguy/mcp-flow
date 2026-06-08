import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { buildUnifiedDiff } from "../core/patchManager.js";
import { readRelevantFiles } from "../core/fileReader.js";
import { guarded, ok } from "../core/toolResult.js";

const editSchema = z
  .object({
    path: z.string().describe("Project-relative file path."),
    content: z.string().optional().describe("Full new file content (create or rewrite)."),
    find: z.string().optional().describe("Literal text to locate for a targeted edit."),
    replace: z.string().optional().describe("Replacement for `find`."),
    delete: z.boolean().optional().describe("Delete the file."),
  })
  .describe("One file edit. Provide exactly one of: content, find(+replace), or delete.");

const inputSchema = {
  projectPath: z.string().describe("Absolute path to the project root."),
  taskDescription: z.string().describe("What the patch should accomplish."),
  plan: z.string().optional().describe("Optional plan text for context."),
  relevantFiles: z
    .array(z.string())
    .optional()
    .describe("Files to include as context when no edits are supplied yet."),
  edits: z
    .array(editSchema)
    .optional()
    .describe("Concrete edits to turn into a unified diff. Omit to get a generation brief instead."),
  confidence: z
    .enum(["low", "medium", "high"])
    .optional()
    .describe("Your confidence in these edits."),
  risks: z.array(z.string()).optional().describe("Known risks of this patch."),
};

export function registerGeneratePatch(server: McpServer): void {
  server.registerTool(
    "generate_patch",
    {
      title: "Generate patch",
      description:
        "Turn concrete `edits` into a guaranteed-valid unified diff that " +
        "apply_patch can consume. If `edits` is omitted, returns a generation " +
        "brief (relevant file contents + the exact edit format to use) so you " +
        "can produce the edits. Does not write to disk. Read-only.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded("generate_patch", async ({ projectPath, taskDescription, plan, relevantFiles, edits, confidence, risks }) => {
      if (!edits || edits.length === 0) {
        // No edits yet: hand back the context needed to author them.
        const context = readRelevantFiles({
          projectPath,
          taskDescription,
          candidateFiles: relevantFiles,
          maxFiles: 10,
        });
        const brief = {
          mode: "brief",
          task: taskDescription,
          plan: plan ?? null,
          editFormat:
            "Call generate_patch again with `edits`: an array where each item has " +
            "`path` plus exactly one of {content} (full new file), {find, replace} " +
            "(targeted literal edit), or {delete:true}.",
          context: context.files,
          guidance:
            "Read the context, decide the minimal set of edits, then re-call this " +
            "tool with `edits` to obtain a clean unified diff.",
        };
        return ok(
          `No edits supplied — returning a generation brief with ${context.files.length} context file(s). ` +
            `Re-call generate_patch with \`edits\` to produce the diff.`,
          brief,
        );
      }

      const built = buildUnifiedDiff(projectPath, edits);
      const result = {
        mode: "patch",
        patch: built.patch,
        modifiedFiles: built.modifiedFiles,
        addedLines: built.addedLines,
        removedLines: built.removedLines,
        explanation: `Patch for: ${taskDescription}.`,
        confidence: confidence ?? "medium",
        risks: risks ?? [],
        nextStep:
          "Review the diff, then call apply_patch (dryRun=true first) to validate it applies cleanly.",
      };

      const summary = [
        `Generated unified diff touching ${built.modifiedFiles.length} file(s): ${built.modifiedFiles.join(", ")}.`,
        `+${built.addedLines} / -${built.removedLines} lines. Confidence: ${result.confidence}.`,
      ].join("\n");

      return ok(summary, result);
    }),
  );
}
