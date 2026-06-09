#!/usr/bin/env node
/**
 * mcp-flow — a safe, local MCP server for a controlled software development
 * workflow: inspect → read → plan → patch → apply → check → analyze → fix-loop
 * → summarize.
 *
 * Transport is stdio, so nothing must be written to stdout except the MCP
 * protocol itself — all diagnostics go to stderr.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { registerInspectProject } from "./tools/inspectProject.js";
import { registerReadRelevantFiles } from "./tools/readRelevantFiles.js";
import { registerCreateChangePlan } from "./tools/createChangePlan.js";
import { registerGeneratePatch } from "./tools/generatePatch.js";
import { registerApplyPatch } from "./tools/applyPatch.js";
import { registerRunProjectChecks } from "./tools/runProjectChecks.js";
import { registerAnalyzeCheckFailures } from "./tools/analyzeCheckFailures.js";
import { registerFixLoop } from "./tools/fixLoop.js";
import { registerGitStatus } from "./tools/gitStatus.js";
import { registerSummarizeChanges } from "./tools/summarizeChanges.js";

const VERSION = "1.0.0";

async function main(): Promise<void> {
  const server = new McpServer({
    name: "mcp-flow",
    version: VERSION,
  });

  registerInspectProject(server);
  registerReadRelevantFiles(server);
  registerCreateChangePlan(server);
  registerGeneratePatch(server);
  registerApplyPatch(server);
  registerRunProjectChecks(server);
  registerAnalyzeCheckFailures(server);
  registerFixLoop(server);
  registerGitStatus(server);
  registerSummarizeChanges(server);

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // stderr only — stdout is reserved for the MCP protocol.
  console.error(`[mcp-flow] v${VERSION} ready on stdio (11 tools).`);
}

main().catch((error: unknown) => {
  console.error("[mcp-flow] fatal:", error);
  process.exit(1);
});
