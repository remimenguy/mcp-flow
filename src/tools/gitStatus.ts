import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getGitStatus } from "../core/git.js";
import { guarded, ok } from "../core/toolResult.js";

const inputSchema = {
  projectPath: z.string().describe("Absolute path to the project root."),
};

export function registerGitStatus(server: McpServer): void {
  server.registerTool(
    "git_status",
    {
      title: "Git status",
      description:
        "Report the Git state: current branch, staged/modified/untracked " +
        "files, last commit, and whether the working tree is clean. Read-only.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded("git_status", async ({ projectPath }) => {
      const status = await getGitStatus(projectPath);
      if (!status.isGitRepo) {
        return ok("Not a Git repository.", status);
      }
      const summary = [
        `Branch: ${status.branch ?? "(detached)"}`,
        `Working tree: ${status.clean ? "clean" : "dirty"}`,
        `Staged: ${status.staged.join(", ") || "(none)"}`,
        `Modified: ${status.modified.join(", ") || "(none)"}`,
        `Untracked: ${status.untracked.join(", ") || "(none)"}`,
        `Last commit: ${status.lastCommit ?? "(none)"}`,
      ].join("\n");
      return ok(summary, status);
    }),
  );
}
