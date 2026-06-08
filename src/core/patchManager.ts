/**
 * Unified-diff generation and safe application.
 *
 * Generation turns a set of intended edits into a guaranteed-valid unified diff
 * (so apply never fails on formatting). Application parses a diff, confines all
 * targets to the project root, rejects suspicious mass deletions, optionally
 * backs up touched files, and supports dry-run (the default elsewhere).
 */

import {
  applyPatch,
  createTwoFilesPatch,
  parsePatch,
  type StructuredPatch,
} from "diff";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  assertAbsoluteProjectPath,
  LIMITS,
  resolveWithinRoot,
  SecurityError,
} from "./security.js";
import type {
  ApplyPatchResult,
  PatchBuildResult,
  PatchEditInput,
} from "../types.js";

const DEV_NULL = "/dev/null";

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

/** Remove a/ or b/ prefixes; return null for /dev/null. */
function stripPrefix(name: string): string | null {
  if (!name || name === DEV_NULL) return null;
  let n = name.trim();
  // Drop a trailing tab-delimited header (timestamp) if present.
  const tab = n.indexOf("\t");
  if (tab >= 0) n = n.slice(0, tab);
  if (n === DEV_NULL) return null;
  if (n.startsWith("a/") || n.startsWith("b/")) n = n.slice(2);
  if (n.startsWith("./")) n = n.slice(2);
  return n;
}

/** Count + / - lines in a unified diff body. */
function countDiffLines(patch: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}

/**
 * Build a unified diff from a list of edits. Each edit either supplies full new
 * `content`, a `find`/`replace` pair, or a `delete` flag.
 */
export function buildUnifiedDiff(
  projectPath: string,
  edits: PatchEditInput[],
): PatchBuildResult {
  const root = assertAbsoluteProjectPath(projectPath);
  if (!edits || edits.length === 0) {
    throw new Error("No edits provided.");
  }

  const parts: string[] = [];
  const modifiedFiles: string[] = [];

  for (const edit of edits) {
    const rel = toPosix(edit.path);
    const absolute = resolveWithinRoot(root, rel); // throws if outside root
    const exists = existsSync(absolute) && statSync(absolute).isFile();
    const oldContent = exists ? readFileSync(absolute, "utf8") : "";

    let newContent: string;
    let oldName: string;
    let newName: string;

    if (edit.delete) {
      if (!exists) {
        throw new Error(`Cannot delete missing file: ${rel}`);
      }
      newContent = "";
      oldName = `a/${rel}`;
      newName = DEV_NULL;
    } else if (typeof edit.content === "string") {
      newContent = edit.content;
      oldName = exists ? `a/${rel}` : DEV_NULL;
      newName = `b/${rel}`;
    } else if (typeof edit.find === "string") {
      if (!exists) {
        throw new Error(`Cannot apply find/replace to missing file: ${rel}`);
      }
      if (!oldContent.includes(edit.find)) {
        throw new Error(
          `find text not present in ${rel}; cannot build a reliable patch.`,
        );
      }
      newContent = oldContent.split(edit.find).join(edit.replace ?? "");
      oldName = `a/${rel}`;
      newName = `b/${rel}`;
    } else {
      throw new Error(
        `Edit for ${rel} must include one of: content, find(+replace), or delete.`,
      );
    }

    if (newContent === oldContent && !edit.delete) {
      // No-op edit; skip it rather than emitting an empty patch.
      continue;
    }

    const filePatch = createTwoFilesPatch(
      oldName,
      newName,
      oldContent,
      newContent,
    );
    parts.push(filePatch);
    modifiedFiles.push(rel);
  }

  if (parts.length === 0) {
    throw new Error("All edits were no-ops; nothing to patch.");
  }

  const patch = parts.join("\n");
  const { added, removed } = countDiffLines(patch);
  return { patch, modifiedFiles, addedLines: added, removedLines: removed };
}

interface FileOperation {
  rel: string;
  absolute: string;
  parsed: StructuredPatch;
  kind: "create" | "modify" | "delete";
  exists: boolean;
}

function planOperations(root: string, parsed: StructuredPatch[]): FileOperation[] {
  const ops: FileOperation[] = [];
  for (const p of parsed) {
    const oldRel = stripPrefix(p.oldFileName ?? "");
    const newRel = stripPrefix(p.newFileName ?? "");
    const rel = newRel ?? oldRel;
    if (!rel) {
      throw new Error("Patch hunk has no resolvable file name.");
    }

    const absolute = resolveWithinRoot(root, rel); // confine to project
    const exists = existsSync(absolute) && statSync(absolute).isFile();

    let kind: FileOperation["kind"];
    if (newRel === null) kind = "delete";
    else if (oldRel === null) kind = "create";
    else kind = "modify";

    ops.push({ rel, absolute, parsed: p, kind, exists });
  }
  return ops;
}

function assertNotMassDeletion(patch: string, ops: FileOperation[]): void {
  const { added, removed } = countDiffLines(patch);
  const deletions = ops.filter((o) => o.kind === "delete").length;

  if (removed > LIMITS.massDeletionLineThreshold && added === 0) {
    throw new SecurityError(
      `Refusing patch: removes ${removed} lines while adding none (threshold ${LIMITS.massDeletionLineThreshold}).`,
    );
  }
  if (deletions > LIMITS.massDeletionFileThreshold) {
    throw new SecurityError(
      `Refusing patch: deletes ${deletions} files at once (threshold ${LIMITS.massDeletionFileThreshold}).`,
    );
  }
}

export interface ApplyPatchOptions {
  projectPath: string;
  patch: string;
  dryRun?: boolean;
  createBackup?: boolean;
}

export function applyPatchToProject(
  options: ApplyPatchOptions,
): ApplyPatchResult {
  const root = assertAbsoluteProjectPath(options.projectPath);
  if (!existsSync(root)) {
    throw new Error(`Project path does not exist: ${root}`);
  }
  const dryRun = options.dryRun ?? true;
  const createBackup = options.createBackup ?? true;

  const parsed = parsePatch(options.patch);
  const usable = parsed.filter((p) => p.hunks && p.hunks.length > 0);
  if (usable.length === 0) {
    throw new Error("Patch contains no applicable hunks.");
  }

  const ops = planOperations(root, usable);
  assertNotMassDeletion(options.patch, ops);

  const messages: string[] = [];
  const computed = new Map<string, string | null>(); // rel -> newContent (null = delete)

  // Validate that every hunk applies cleanly before touching disk.
  for (const op of ops) {
    if (op.kind === "create") {
      if (op.exists) {
        messages.push(`Note: ${op.rel} already exists; it will be rewritten.`);
      }
      const result = applyPatch("", op.parsed);
      if (result === false) {
        throw new Error(`Failed to construct new file ${op.rel} from patch.`);
      }
      computed.set(op.rel, result);
    } else if (op.kind === "delete") {
      if (!op.exists) {
        messages.push(`Note: ${op.rel} already absent; deletion is a no-op.`);
        computed.set(op.rel, null);
        continue;
      }
      computed.set(op.rel, null);
    } else {
      if (!op.exists) {
        throw new Error(
          `Patch targets ${op.rel} but the file does not exist.`,
        );
      }
      const current = readFileSync(op.absolute, "utf8");
      const result = applyPatch(current, op.parsed);
      if (result === false) {
        throw new Error(
          `Hunk does not apply to ${op.rel} (context mismatch). The file may have changed.`,
        );
      }
      computed.set(op.rel, result);
    }
  }

  const modifiedFiles = ops.filter((o) => o.kind === "modify").map((o) => o.rel);
  const createdFiles = ops.filter((o) => o.kind === "create").map((o) => o.rel);
  const deletedFiles = ops
    .filter((o) => o.kind === "delete" && o.exists)
    .map((o) => o.rel);

  if (dryRun) {
    messages.unshift("Dry run: no files were modified.");
    return {
      applied: false,
      dryRun: true,
      modifiedFiles,
      createdFiles,
      deletedFiles,
      backupDir: null,
      diff: options.patch,
      messages,
    };
  }

  // Apply for real.
  let backupDir: string | null = null;
  if (createBackup) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    backupDir = path.join(root, ".mcp-flow-backups", stamp);
    mkdirSync(backupDir, { recursive: true });
  }

  for (const op of ops) {
    const newContent = computed.get(op.rel);

    if (createBackup && backupDir && op.exists) {
      const backupTarget = path.join(backupDir, op.rel);
      mkdirSync(path.dirname(backupTarget), { recursive: true });
      copyFileSync(op.absolute, backupTarget);
    }

    if (newContent === null) {
      if (op.exists) {
        rmSync(op.absolute, { force: true });
        messages.push(`Deleted ${op.rel}.`);
      }
    } else if (newContent !== undefined) {
      mkdirSync(path.dirname(op.absolute), { recursive: true });
      writeFileSync(op.absolute, newContent, "utf8");
      messages.push(
        `${op.kind === "create" ? "Created" : "Updated"} ${op.rel}.`,
      );
    }
  }

  if (createBackup && backupDir) {
    messages.push(`Backups written to ${toPosix(path.relative(root, backupDir))}.`);
  }

  return {
    applied: true,
    dryRun: false,
    modifiedFiles,
    createdFiles,
    deletedFiles,
    backupDir,
    diff: options.patch,
    messages,
  };
}
