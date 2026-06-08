/**
 * Optional MCP sampling support.
 *
 * The MCP protocol lets a server ask the *client's* LLM to generate text
 * (`sampling/createMessage`). When the connected client advertises that
 * capability, fix_loop uses it to obtain corrective edits and close the loop
 * autonomously. When it does not (e.g. some desktop clients), every helper
 * here degrades gracefully to `null` and the orchestrating client LLM drives
 * the loop instead. No embedded model is assumed.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PatchEditInput, ReadFileResult, AnalyzedIssue } from "../types.js";

export function clientSupportsSampling(server: McpServer): boolean {
  try {
    return Boolean(server.server.getClientCapabilities()?.sampling);
  } catch {
    return false;
  }
}

/** Extract a JSON array of edits from a possibly-fenced model response. */
function parseEdits(text: string): PatchEditInput[] | null {
  let body = text.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(body);
  if (fence?.[1]) body = fence[1].trim();

  const start = body.indexOf("[");
  const end = body.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  const edits: PatchEditInput[] = [];
  for (const item of parsed) {
    if (item && typeof item === "object" && typeof (item as Record<string, unknown>).path === "string") {
      const obj = item as Record<string, unknown>;
      edits.push({
        path: obj.path as string,
        content: typeof obj.content === "string" ? obj.content : undefined,
        find: typeof obj.find === "string" ? obj.find : undefined,
        replace: typeof obj.replace === "string" ? obj.replace : undefined,
        delete: obj.delete === true ? true : undefined,
      });
    }
  }
  return edits.length > 0 ? edits : null;
}

export interface RequestFixInput {
  taskDescription: string;
  issues: AnalyzedIssue[];
  files: ReadFileResult[];
}

/**
 * Ask the client's LLM for corrective edits as strict JSON. Returns parsed
 * edits, or null if sampling is unavailable or the response is unusable.
 */
export async function requestCorrectiveEdits(
  server: McpServer,
  input: RequestFixInput,
): Promise<PatchEditInput[] | null> {
  if (!clientSupportsSampling(server)) return null;

  const fileBlocks = input.files
    .filter((f) => !f.skipped)
    .map((f) => `--- FILE: ${f.path} ---\n${f.content}`)
    .join("\n\n");

  const issueLines = input.issues
    .map((i) => `- [${i.priority}] ${i.file ?? "?"}${i.line ? `:${i.line}` : ""} ${i.code ?? ""} ${i.message}`)
    .join("\n");

  const prompt = [
    `Task: ${input.taskDescription}`,
    "",
    "The following check failures must be fixed:",
    issueLines,
    "",
    "Relevant files:",
    fileBlocks,
    "",
    "Return ONLY a JSON array of edits. Each edit is an object with `path` and " +
      "exactly one of: `content` (full new file content), `find`+`replace` " +
      "(targeted literal replacement), or `delete: true`. No prose, no fences.",
  ].join("\n");

  try {
    const response = await server.server.createMessage({
      messages: [{ role: "user", content: { type: "text", text: prompt } }],
      systemPrompt:
        "You are a precise software-fixing assistant. You make the minimal edits " +
        "needed to fix the reported failures and you reply with JSON only.",
      maxTokens: 2000,
      temperature: 0,
    });

    if (response.content.type === "text") {
      return parseEdits(response.content.text);
    }
    return null;
  } catch {
    return null;
  }
}
