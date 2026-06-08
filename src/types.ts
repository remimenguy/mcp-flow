/**
 * Shared types for mcp-flow.
 *
 * These describe the JSON structures embedded in tool results. Every tool
 * returns a human-readable text summary followed by a fenced ```json block so
 * that both humans and MCP clients can consume the output.
 */

export type StackKind =
  | "node"
  | "typescript"
  | "python"
  | "rust"
  | "go"
  | "php"
  | "unknown";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun" | "unknown";

export type CheckType = "test" | "lint" | "typecheck" | "build";

export interface DetectedConfigFile {
  /** Relative path from the project root. */
  path: string;
  /** What this file indicates (e.g. "TypeScript config"). */
  kind: string;
}

export interface ProjectScan {
  projectPath: string;
  /** Rendered, depth-limited directory tree. */
  tree: string;
  /** Files considered notable (configs, entrypoints, manifests). */
  importantFiles: string[];
  detectedStacks: StackKind[];
  packageManager: PackageManager;
  /** npm/pnpm/yarn scripts when a package.json is present. */
  scripts: Record<string, string>;
  hasTests: boolean;
  testIndicators: string[];
  hasLinter: boolean;
  hasTypechecker: boolean;
  configFiles: DetectedConfigFile[];
  /** Total files/dirs visited (after applying ignore rules). */
  entriesScanned: number;
  truncated: boolean;
}

export interface ReadFileResult {
  path: string;
  bytes: number;
  truncated: boolean;
  /** Possibly truncated and secret-masked content. */
  content: string;
  /** Why this file was selected. */
  reason: string;
  skipped?: boolean;
  skipReason?: string;
}

export interface CommandResult {
  command: string;
  args: string[];
  cwd: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

export interface CheckPlanEntry {
  type: CheckType;
  command: string;
  args: string[];
  available: boolean;
  source: string;
  reason: string;
}

export interface CheckRunResult extends CommandResult {
  type: CheckType;
  success: boolean;
}

export interface PatchEditInput {
  /** Relative path inside the project. */
  path: string;
  /** Full new content (for create or full-rewrite). */
  content?: string;
  /** Targeted edit: literal text to find. */
  find?: string;
  /** Replacement for `find`. */
  replace?: string;
  /** Mark the file for deletion. */
  delete?: boolean;
}

export interface PatchBuildResult {
  patch: string;
  modifiedFiles: string[];
  addedLines: number;
  removedLines: number;
}

export interface ApplyPatchResult {
  applied: boolean;
  dryRun: boolean;
  modifiedFiles: string[];
  deletedFiles: string[];
  createdFiles: string[];
  backupDir: string | null;
  diff: string;
  messages: string[];
}

export interface GitStatusResult {
  isGitRepo: boolean;
  branch: string | null;
  modified: string[];
  staged: string[];
  untracked: string[];
  lastCommit: string | null;
  clean: boolean;
}

export interface AnalyzedIssue {
  file: string | null;
  line: number | null;
  column: number | null;
  code: string | null;
  message: string;
  source: CheckType | "unknown";
  priority: "high" | "medium" | "low";
}
