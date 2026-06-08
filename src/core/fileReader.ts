/**
 * Task-aware file reading.
 *
 * Reads either an explicit candidate list or, absent one, ranks project files
 * by lexical relevance to the task description. Output is bounded per-file and
 * in aggregate, sensitive files are skipped unless explicitly allowed, and all
 * content is secret-masked.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { walkProject } from "./walk.js";
import {
  assertAbsoluteProjectPath,
  isSensitiveFile,
  LIMITS,
  maskSecrets,
  resolveWithinRoot,
} from "./security.js";
import type { ReadFileResult } from "../types.js";

export interface ReadRelevantOptions {
  projectPath: string;
  taskDescription: string;
  candidateFiles?: string[];
  maxFiles?: number;
  maxBytesPerFile?: number;
  /** Opt-in to reading sensitive files (.env, keys). Off by default. */
  allowSensitive?: boolean;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "add", "fix",
  "use", "using", "make", "code", "file", "files", "function", "please",
  "should", "would", "could", "need", "want", "create", "update", "change",
  "les", "des", "une", "pour", "avec", "dans", "que", "qui", "sur", "est",
  "ajoute", "corrige", "puis", "test", "tests",
]);

const SOURCE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".rs", ".go", ".php", ".java", ".rb",
  ".vue", ".svelte", ".css", ".scss", ".json",
  ".md", ".yml", ".yaml", ".toml",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOP_WORDS.has(t));
}

/** Heuristic relevance score of a file path against task tokens. */
function scoreFile(relPath: string, tokens: string[], rawTask: string): number {
  const lowerPath = relPath.toLowerCase();
  const base = (relPath.split("/").pop() ?? "").toLowerCase();
  let score = 0;

  for (const token of tokens) {
    if (base.includes(token)) score += 5;
    else if (lowerPath.includes(token)) score += 3;
  }

  // Direct mention of the path/filename in the task wins big.
  if (rawTask.toLowerCase().includes(lowerPath)) score += 20;
  else if (rawTask.toLowerCase().includes(base) && base.length > 3) score += 10;

  // Prefer source under common roots.
  if (/^(src|lib|app|pkg|internal)\//.test(lowerPath)) score += 2;

  // Slightly deprioritize tests, lockfiles and generated docs unless mentioned.
  if (/\.(test|spec)\./.test(base)) score -= 1;
  if (base.endsWith(".lock") || base === "package-lock.json") score -= 5;

  const ext = path.extname(base);
  if (!SOURCE_EXTENSIONS.has(ext)) score -= 2;

  return score;
}

export function readRelevantFiles(
  options: ReadRelevantOptions,
): { files: ReadFileResult[]; strategy: string } {
  const projectPath = assertAbsoluteProjectPath(options.projectPath);
  if (!existsSync(projectPath)) {
    throw new Error(`Project path does not exist: ${projectPath}`);
  }

  const maxFiles = Math.max(1, Math.min(options.maxFiles ?? 15, 60));
  const maxBytesPerFile = Math.max(
    1000,
    Math.min(options.maxBytesPerFile ?? 60_000, LIMITS.maxFileBytes),
  );
  const allowSensitive = options.allowSensitive ?? false;

  let ranked: Array<{ rel: string; reason: string }>;
  let strategy: string;

  if (options.candidateFiles && options.candidateFiles.length > 0) {
    strategy = "explicit candidate list";
    ranked = options.candidateFiles.map((c) => ({
      rel: c.split(path.sep).join("/"),
      reason: "Provided as a candidate file.",
    }));
  } else {
    strategy = "lexical relevance ranking against the task description";
    const tokens = tokenize(options.taskDescription);
    const walk = walkProject({
      root: projectPath,
      maxDepth: 8,
      includeHidden: false,
      maxEntries: 6000,
    });
    const scored = walk.files
      .map((rel) => ({ rel, score: scoreFile(rel, tokens, options.taskDescription) }))
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxFiles);

    // If nothing matched, fall back to a few likely entrypoints/configs.
    const chosen = scored.length > 0
      ? scored
      : walk.files
          .filter((f) => /^(src|lib|app)\//.test(f) || /^(package\.json|README)/i.test(f))
          .slice(0, maxFiles)
          .map((rel) => ({ rel, score: 0 }));

    ranked = chosen.map((s) => ({
      rel: s.rel,
      reason: s.score > 0
        ? `Lexical relevance score ${s.score} against the task description.`
        : "Fallback selection (no strong lexical match found).",
    }));
  }

  const results: ReadFileResult[] = [];
  let totalBytes = 0;

  for (const { rel, reason } of ranked.slice(0, maxFiles)) {
    if (isSensitiveFile(rel) && !allowSensitive) {
      results.push({
        path: rel,
        bytes: 0,
        truncated: false,
        content: "",
        reason,
        skipped: true,
        skipReason: "Sensitive file skipped (set allowSensitive=true to read).",
      });
      continue;
    }

    let absolute: string;
    try {
      absolute = resolveWithinRoot(projectPath, rel);
    } catch (err) {
      results.push({
        path: rel,
        bytes: 0,
        truncated: false,
        content: "",
        reason,
        skipped: true,
        skipReason: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    if (!existsSync(absolute) || !statSync(absolute).isFile()) {
      results.push({
        path: rel,
        bytes: 0,
        truncated: false,
        content: "",
        reason,
        skipped: true,
        skipReason: "File not found.",
      });
      continue;
    }

    if (totalBytes >= LIMITS.maxTotalReadBytes) {
      results.push({
        path: rel,
        bytes: 0,
        truncated: false,
        content: "",
        reason,
        skipped: true,
        skipReason: "Aggregate read budget exhausted.",
      });
      continue;
    }

    const raw = readFileSync(absolute);
    const slice = raw.subarray(0, maxBytesPerFile);
    const truncated = raw.length > slice.length;
    const content = maskSecrets(slice.toString("utf8"));
    totalBytes += slice.length;

    results.push({
      path: rel,
      bytes: raw.length,
      truncated,
      content: truncated
        ? `${content}\n\n…[truncated at ${maxBytesPerFile} bytes; file is ${raw.length} bytes]…`
        : content,
      reason,
    });
  }

  return { files: results, strategy };
}
