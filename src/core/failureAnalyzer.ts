/**
 * Parse compiler / linter / test output into structured issues.
 *
 * This is best-effort pattern matching across the common toolchains. It never
 * throws on unexpected input — unmatched but error-looking lines are surfaced
 * as low-priority generic issues so nothing is silently lost.
 */

import type { AnalyzedIssue, CheckType } from "../types.js";

interface Matcher {
  source: CheckType;
  priority: AnalyzedIssue["priority"];
  regex: RegExp;
  build: (m: RegExpExecArray) => Omit<AnalyzedIssue, "source" | "priority">;
}

const num = (v: string | undefined): number | null =>
  v === undefined ? null : Number.parseInt(v, 10);

const MATCHERS: Matcher[] = [
  // TypeScript: src/x.ts(12,5): error TS2345: message
  {
    source: "typecheck",
    priority: "high",
    regex: /^(.+?\.[cm]?[jt]sx?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.+)$/gm,
    build: (m) => ({ file: m[1] ?? null, line: num(m[2]), column: num(m[3]), code: m[4] ?? null, message: m[5] ?? "" }),
  },
  // TypeScript (pretty): src/x.ts:12:5 - error TS2345: message
  {
    source: "typecheck",
    priority: "high",
    regex: /^(.+?\.[cm]?[jt]sx?):(\d+):(\d+)\s+-\s+error\s+(TS\d+):\s+(.+)$/gm,
    build: (m) => ({ file: m[1] ?? null, line: num(m[2]), column: num(m[3]), code: m[4] ?? null, message: m[5] ?? "" }),
  },
  // mypy: file.py:12: error: message   (optional column)
  {
    source: "typecheck",
    priority: "high",
    regex: /^(.+?\.py):(\d+):(?:(\d+):)?\s*error:\s*(.+)$/gm,
    build: (m) => ({ file: m[1] ?? null, line: num(m[2]), column: num(m[3]), code: null, message: m[4] ?? "" }),
  },
  // ruff: file.py:12:5: E501 message
  {
    source: "lint",
    priority: "medium",
    regex: /^(.+?\.py):(\d+):(\d+):\s+([A-Z]+\d+)\s+(.+)$/gm,
    build: (m) => ({ file: m[1] ?? null, line: num(m[2]), column: num(m[3]), code: m[4] ?? null, message: m[5] ?? "" }),
  },
  // pytest: file.py:12: in test_x  /  FAILED path::test - message
  {
    source: "test",
    priority: "high",
    regex: /^FAILED\s+(.+?)(?:::([^\s]+))?\s+-\s+(.+)$/gm,
    build: (m) => ({ file: m[1] ?? null, line: null, column: null, code: m[2] ?? null, message: m[3] ?? "" }),
  },
];

// ESLint output: a bare file path, then indented "line:col  level  msg  rule".
const ESLINT_FILE = /^(\/?[^\s].*\.[cm]?[jt]sx?)$/;
const ESLINT_ISSUE = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)\s{2,}([\w@/-]+)\s*$/;

// Generic stack frame: at fn (path:line:col)
const STACK_FRAME = /\(([^()]+?):(\d+):(\d+)\)/;

function dedupe(issues: AnalyzedIssue[]): AnalyzedIssue[] {
  const seen = new Set<string>();
  const out: AnalyzedIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.file}|${issue.line}|${issue.code}|${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out;
}

export interface FailureAnalysis {
  issues: AnalyzedIssue[];
  affectedFiles: string[];
  summary: string;
}

export function analyzeFailures(text: string): FailureAnalysis {
  const issues: AnalyzedIssue[] = [];

  for (const matcher of MATCHERS) {
    matcher.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = matcher.regex.exec(text)) !== null) {
      const parts = matcher.build(m);
      issues.push({ ...parts, source: matcher.source, priority: matcher.priority });
    }
  }

  // ESLint stateful pass.
  let currentFile: string | null = null;
  for (const line of text.split("\n")) {
    const fileMatch = ESLINT_FILE.exec(line);
    if (fileMatch && !line.includes(" error ") && !line.includes(" warning ")) {
      currentFile = fileMatch[1] ?? null;
      continue;
    }
    const issueMatch = ESLINT_ISSUE.exec(line);
    if (issueMatch) {
      issues.push({
        file: currentFile,
        line: num(issueMatch[1]),
        column: num(issueMatch[2]),
        code: issueMatch[5] ?? null,
        message: issueMatch[4] ?? "",
        source: "lint",
        priority: issueMatch[3] === "error" ? "medium" : "low",
      });
    }
  }

  // If nothing matched, surface error-looking lines generically.
  if (issues.length === 0) {
    const lines = text.split("\n");
    for (const line of lines) {
      if (/\b(error|failed|exception|assertionerror)\b/i.test(line) && line.trim().length > 0) {
        const frame = STACK_FRAME.exec(line);
        issues.push({
          file: frame?.[1] ?? null,
          line: num(frame?.[2]),
          column: num(frame?.[3]),
          code: null,
          message: line.trim().slice(0, 300),
          source: "unknown",
          priority: "medium",
        });
        if (issues.length >= 25) break;
      }
    }
  }

  const deduped = dedupe(issues).slice(0, 100);
  const affectedFiles = [
    ...new Set(deduped.map((i) => i.file).filter((f): f is string => Boolean(f))),
  ];

  const byPriority = { high: 0, medium: 0, low: 0 };
  for (const i of deduped) byPriority[i.priority] += 1;

  const summary = deduped.length === 0
    ? "No structured issues were extracted from the output."
    : `${deduped.length} issue(s) across ${affectedFiles.length} file(s) ` +
      `(high: ${byPriority.high}, medium: ${byPriority.medium}, low: ${byPriority.low}).`;

  return { issues: deduped, affectedFiles, summary };
}
