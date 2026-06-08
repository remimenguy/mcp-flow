/**
 * Helpers for building MCP tool results.
 *
 * Every tool returns a readable text summary followed by a fenced ```json block
 * holding the structured payload. This is the most broadly compatible shape:
 * humans read the summary, and clients can parse the JSON without relying on a
 * particular client's `structuredContent` support.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { maskSecrets, SecurityError } from "./security.js";

function jsonBlock(data: unknown): string {
  const serialized = JSON.stringify(data, null, 2);
  return "```json\n" + serialized + "\n```";
}

/** A successful tool result: human summary + structured JSON payload. */
export function ok(summary: string, data?: unknown): CallToolResult {
  const text =
    data === undefined ? summary : `${summary}\n\n${jsonBlock(data)}`;
  return {
    content: [{ type: "text", text: maskSecrets(text) }],
  };
}

/** An error tool result. Never throws; always returns a clean message. */
export function fail(error: unknown, context?: string): CallToolResult {
  const prefix = context ? `${context}: ` : "";
  let message: string;

  if (error instanceof SecurityError) {
    message = `Security check failed — ${error.message}`;
  } else if (error instanceof Error) {
    message = error.message;
  } else {
    message = String(error);
  }

  return {
    isError: true,
    content: [{ type: "text", text: maskSecrets(`${prefix}${message}`) }],
  };
}

/**
 * Wrap an async tool handler so that any thrown error is converted into a clean
 * error result instead of crashing the server.
 */
export function guarded<A>(
  context: string,
  handler: (args: A) => Promise<CallToolResult>,
): (args: A) => Promise<CallToolResult> {
  return async (args: A) => {
    try {
      return await handler(args);
    } catch (error) {
      return fail(error, context);
    }
  };
}
