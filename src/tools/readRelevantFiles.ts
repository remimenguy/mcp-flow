import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readRelevantFiles } from "../core/fileReader.js";
import { guarded, ok } from "../core/toolResult.js";

const inputSchema = {
  projectPath: z.string().describe("Absolute path to the project root."),
  taskDescription: z
    .string()
    .describe("What you are trying to do; used to rank file relevance."),
  candidateFiles: z
    .array(z.string())
    .optional()
    .describe("Optional explicit list of project-relative files to read."),
  maxFiles: z.number().int().min(1).max(60).default(15),
  maxBytesPerFile: z.number().int().min(1000).max(200_000).default(60_000),
  allowSensitive: z
    .boolean()
    .default(false)
    .describe("Allow reading sensitive files (.env, keys). Off by default."),
};

export function registerReadRelevantFiles(server: McpServer): void {
  server.registerTool(
    "read_relevant_files",
    {
      title: "Read relevant files",
      description:
        "Read the files most relevant to a task without loading the whole " +
        "project. Either pass candidateFiles, or let the tool rank files by " +
        "lexical relevance. Content is truncated, secret-masked, and sensitive " +
        "files are skipped by default. Read-only.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded("read_relevant_files", async (args) => {
      const result = readRelevantFiles(args);
      const read = result.files.filter((f) => !f.skipped);
      const skipped = result.files.filter((f) => f.skipped);

      const summary = [
        `Selection strategy: ${result.strategy}.`,
        `Read ${read.length} file(s); skipped ${skipped.length}.`,
        ...read.map((f) => `  • ${f.path} (${f.bytes} bytes${f.truncated ? ", truncated" : ""})`),
        ...skipped.map((f) => `  – ${f.path} — ${f.skipReason}`),
      ].join("\n");

      return ok(summary, result);
    }),
  );
}
