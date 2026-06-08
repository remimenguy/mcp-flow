/**
 * Bounded, ignore-aware directory walking shared by the scanner and reader.
 */

import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { IGNORED_DIRECTORIES } from "./security.js";

export interface WalkOptions {
  root: string;
  maxDepth?: number;
  includeHidden?: boolean;
  /** Stop after visiting this many entries (safety bound). */
  maxEntries?: number;
}

export interface WalkResult {
  /** Relative file paths (posix-style separators). */
  files: string[];
  /** Relative directory paths. */
  directories: string[];
  entriesVisited: number;
  truncated: boolean;
}

function isHidden(name: string): boolean {
  return name.startsWith(".");
}

/** Recursively collect files and directories under `root`. */
export function walkProject(options: WalkOptions): WalkResult {
  const root = path.resolve(options.root);
  const maxDepth = options.maxDepth ?? 6;
  const includeHidden = options.includeHidden ?? false;
  const maxEntries = options.maxEntries ?? 8000;

  const files: string[] = [];
  const directories: string[] = [];
  let entriesVisited = 0;
  let truncated = false;

  const visit = (absolute: string, depth: number): void => {
    if (truncated || depth > maxDepth) return;

    let entries: string[];
    try {
      entries = readdirSync(absolute).sort();
    } catch {
      return;
    }

    for (const name of entries) {
      if (entriesVisited >= maxEntries) {
        truncated = true;
        return;
      }
      if (!includeHidden && isHidden(name)) continue;
      if (IGNORED_DIRECTORIES.has(name)) continue;

      const absChild = path.join(absolute, name);
      const relChild = path.relative(root, absChild).split(path.sep).join("/");

      let stats;
      try {
        stats = statSync(absChild);
      } catch {
        continue;
      }

      entriesVisited += 1;

      if (stats.isDirectory()) {
        directories.push(relChild);
        visit(absChild, depth + 1);
      } else if (stats.isFile()) {
        files.push(relChild);
      }
    }
  };

  visit(root, 0);
  return { files, directories, entriesVisited, truncated };
}

/** Render a compact tree string from collected relative paths. */
export function renderTree(
  root: string,
  files: string[],
  directories: string[],
  maxLines = 200,
): string {
  const all = [...directories.map((d) => `${d}/`), ...files].sort();
  const lines = [`${path.basename(root) || root}/`];
  for (const entry of all) {
    if (lines.length >= maxLines) {
      lines.push("  …(tree truncated)…");
      break;
    }
    const depth = entry.replace(/\/$/, "").split("/").length;
    const indent = "  ".repeat(depth);
    const name = entry.replace(/\/$/, "").split("/").pop() ?? entry;
    lines.push(`${indent}${name}${entry.endsWith("/") ? "/" : ""}`);
  }
  return lines.join("\n");
}
