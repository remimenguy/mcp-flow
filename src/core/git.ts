/**
 * Read-only Git helpers built on top of the safe command runner.
 *
 * Only inspection commands are used (status, branch, log, diff). The runner's
 * allowlist and dangerous-pattern checks already block force-push / hard-reset
 * style commands.
 */

import { runCommand } from "./commandRunner.js";
import { assertAbsoluteProjectPath } from "./security.js";
import type { GitStatusResult } from "../types.js";

async function git(projectPath: string, args: string[]): Promise<{ stdout: string; exitCode: number | null }> {
  const result = await runCommand({
    projectPath,
    command: "git",
    args,
    timeoutMs: 20_000,
  });
  return { stdout: result.stdout, exitCode: result.exitCode };
}

export async function getGitStatus(projectPath: string): Promise<GitStatusResult> {
  const root = assertAbsoluteProjectPath(projectPath);

  const inside = await git(root, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.exitCode !== 0 || inside.stdout.trim() !== "true") {
    return {
      isGitRepo: false,
      branch: null,
      modified: [],
      staged: [],
      untracked: [],
      lastCommit: null,
      clean: true,
    };
  }

  const branchRes = await git(root, ["branch", "--show-current"]);
  const branch = branchRes.stdout.trim() || null;

  const statusRes = await git(root, ["status", "--porcelain=v1"]);
  const modified: string[] = [];
  const staged: string[] = [];
  const untracked: string[] = [];

  for (const line of statusRes.stdout.split("\n")) {
    if (!line.trim()) continue;
    const x = line[0] ?? " "; // staged column
    const y = line[1] ?? " "; // worktree column
    const file = line.slice(3).trim();
    if (x === "?" && y === "?") {
      untracked.push(file);
      continue;
    }
    if (x !== " " && x !== "?") staged.push(file);
    if (y !== " " && y !== "?") modified.push(file);
  }

  const logRes = await git(root, ["log", "-1", "--pretty=%h %s (%an, %ar)"]);
  const lastCommit = logRes.exitCode === 0 ? logRes.stdout.trim() || null : null;

  const clean =
    modified.length === 0 && staged.length === 0 && untracked.length === 0;

  return {
    isGitRepo: true,
    branch,
    modified,
    staged,
    untracked,
    lastCommit,
    clean,
  };
}

/** Current working-tree diff (unstaged + staged) and a diffstat summary. */
export async function getGitDiff(
  projectPath: string,
): Promise<{ diff: string; stat: string; isGitRepo: boolean }> {
  const root = assertAbsoluteProjectPath(projectPath);
  const inside = await git(root, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.exitCode !== 0 || inside.stdout.trim() !== "true") {
    return { diff: "", stat: "", isGitRepo: false };
  }
  const diffRes = await git(root, ["diff", "HEAD"]);
  const statRes = await git(root, ["diff", "HEAD", "--stat"]);
  return {
    diff: diffRes.stdout,
    stat: statRes.stdout,
    isGitRepo: true,
  };
}
