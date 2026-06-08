/**
 * Decide which concrete commands implement test / lint / typecheck / build for
 * a given project, based on its detected stack, scripts, and config files.
 *
 * Only allowlisted base commands are ever proposed.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import type {
  CheckPlanEntry,
  CheckType,
  PackageManager,
  ProjectScan,
} from "../types.js";

function pmRun(pm: PackageManager, script: string): { command: string; args: string[] } {
  // `test` has a first-class shorthand on every manager.
  if (script === "test") {
    switch (pm) {
      case "pnpm": return { command: "pnpm", args: ["test"] };
      case "yarn": return { command: "yarn", args: ["test"] };
      case "bun": return { command: "bun", args: ["test"] };
      default: return { command: "npm", args: ["test"] };
    }
  }
  switch (pm) {
    case "pnpm": return { command: "pnpm", args: ["run", script] };
    case "yarn": return { command: "yarn", args: [script] };
    case "bun": return { command: "bun", args: ["run", script] };
    default: return { command: "npm", args: ["run", script] };
  }
}

function has(projectPath: string, file: string): boolean {
  return existsSync(path.join(projectPath, file));
}

function nodeCheck(
  type: CheckType,
  scan: ProjectScan,
): CheckPlanEntry {
  const pm = scan.packageManager === "unknown" ? "npm" : scan.packageManager;
  const scripts = scan.scripts;

  const scriptNames: Record<CheckType, string[]> = {
    test: ["test"],
    lint: ["lint"],
    typecheck: ["typecheck", "type-check", "tsc"],
    build: ["build"],
  };

  for (const name of scriptNames[type]) {
    if (name in scripts) {
      const { command, args } = pmRun(pm, name);
      return {
        type,
        command,
        args,
        available: true,
        source: `package.json script "${name}"`,
        reason: `Runs the "${name}" script via ${pm}.`,
      };
    }
  }

  // Fallbacks that do not require a script.
  if (type === "typecheck" && has(scan.projectPath, "tsconfig.json")) {
    return {
      type,
      command: "npx",
      args: ["--no-install", "tsc", "--noEmit"],
      available: true,
      source: "tsconfig.json",
      reason: "No typecheck script; falling back to `tsc --noEmit`.",
    };
  }

  return {
    type,
    command: "",
    args: [],
    available: false,
    source: "package.json",
    reason: `No "${scriptNames[type].join('"/"')}" script found.`,
  };
}

function pythonCheck(type: CheckType, scan: ProjectScan): CheckPlanEntry {
  const root = scan.projectPath;
  switch (type) {
    case "test":
      if (
        has(root, "pytest.ini") ||
        has(root, "pyproject.toml") ||
        has(root, "tox.ini") ||
        scan.testIndicators.length > 0
      ) {
        return {
          type,
          command: "python",
          args: ["-m", "pytest", "-q"],
          available: true,
          source: "pytest",
          reason: "Runs pytest via `python -m pytest`.",
        };
      }
      break;
    case "lint":
      if (has(root, "ruff.toml") || has(root, ".ruff.toml") || has(root, "pyproject.toml")) {
        return {
          type,
          command: "ruff",
          args: ["check", "."],
          available: true,
          source: "ruff",
          reason: "Runs `ruff check .`.",
        };
      }
      break;
    case "typecheck":
      if (has(root, "mypy.ini") || has(root, ".mypy.ini") || has(root, "pyproject.toml")) {
        return {
          type,
          command: "mypy",
          args: ["."],
          available: true,
          source: "mypy",
          reason: "Runs `mypy .`.",
        };
      }
      break;
    case "build":
      break;
  }
  return {
    type,
    command: "",
    args: [],
    available: false,
    source: "python",
    reason: `No Python ${type} tool detected.`,
  };
}

/** Produce a plan for each requested check (default: all four). */
export function detectChecks(
  scan: ProjectScan,
  requested?: CheckType[],
): CheckPlanEntry[] {
  const types: CheckType[] = requested && requested.length > 0
    ? requested
    : ["test", "lint", "typecheck", "build"];

  const isNode = scan.detectedStacks.includes("node") ||
    scan.detectedStacks.includes("typescript");
  const isPython = scan.detectedStacks.includes("python");

  const plans: CheckPlanEntry[] = [];
  for (const type of types) {
    let entry: CheckPlanEntry | null = null;

    if (isNode) {
      entry = nodeCheck(type, scan);
    }
    if ((!entry || !entry.available) && isPython) {
      const py = pythonCheck(type, scan);
      if (py.available || !entry) entry = py;
    }
    if (!entry) {
      entry = {
        type,
        command: "",
        args: [],
        available: false,
        source: "unknown",
        reason: `No tooling detected for ${type} in this stack.`,
      };
    }
    plans.push(entry);
  }
  return plans;
}
