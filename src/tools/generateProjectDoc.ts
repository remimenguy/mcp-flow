import { z } from "zod";
import { existsSync, writeFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { scanProject } from "../core/projectScanner.js";
import { renderProjectDoc } from "../core/projectDoc.js";
import {
  assertAbsoluteProjectPath,
  resolveWithinRoot,
} from "../core/security.js";
import { guarded, ok } from "../core/toolResult.js";

const inputSchema = {
  projectPath: z.string().describe("Absolute path to the project root."),
  fileName: z
    .string()
    .default("project.md")
    .describe("Doc file name to write inside the project (relative to the root)."),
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
  write: z
    .boolean()
    .default(true)
    .describe("Write the file to disk. If false, only return the rendered Markdown."),
  overwrite: z
    .boolean()
    .default(true)
    .describe("Overwrite an existing doc file when write is true."),
};

export function registerGenerateProjectDoc(server: McpServer): void {
  server.registerTool(
    "generate_project_doc",
    {
      title: "Generate project.md",
      description:
        "Scan a project and write a compact project.md (structure, stack, " +
        "scripts, check availability, the mcp-flow workflow, and ready-to-run " +
        "helper scripts) so an agent reads one file instead of re-inspecting " +
        "the project on every session — saving tokens. Path-confined writes.",
      inputSchema,
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    guarded(
      "generate_project_doc",
      async ({ projectPath, fileName, maxDepth, includeHidden, write, overwrite }) => {
        const root = assertAbsoluteProjectPath(projectPath);
        const scan = scanProject({ projectPath: root, maxDepth, includeHidden });
        const markdown = renderProjectDoc(scan);
        const target = resolveWithinRoot(root, fileName);
        const bytes = Buffer.byteLength(markdown, "utf8");

        let written = false;
        const messages: string[] = [];
        if (write) {
          if (existsSync(target) && !overwrite) {
            messages.push(
              `File exists and overwrite=false; not written: ${fileName}`,
            );
          } else {
            writeFileSync(target, markdown, "utf8");
            written = true;
          }
        }

        const summary = [
          written
            ? `Wrote ${fileName} (${bytes} bytes).`
            : `Rendered ${fileName} (${bytes} bytes, not written).`,
          ...messages,
        ].join("\n");

        // Only echo the full Markdown back when it was not written, to keep the
        // tool result token-light in the common (written) case.
        const payload = {
          path: fileName,
          absolutePath: target,
          bytes,
          written,
          ...(written ? {} : { markdown }),
        };

        return ok(summary, payload);
      },
    ),
  );
}
