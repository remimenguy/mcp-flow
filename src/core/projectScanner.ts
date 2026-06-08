/**
 * Deterministic project inspection: structure, stack, package manager,
 * scripts, and the presence of tests / linters / typecheckers.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderTree, walkProject } from "./walk.js";
import { assertAbsoluteProjectPath } from "./security.js";
import type {
  DetectedConfigFile,
  PackageManager,
  ProjectScan,
  StackKind,
} from "../types.js";

export interface ScanOptions {
  projectPath: string;
  maxDepth?: number;
  includeHidden?: boolean;
}

interface ConfigSignature {
  match: (relPath: string) => boolean;
  kind: string;
}

const CONFIG_SIGNATURES: ConfigSignature[] = [
  { match: (p) => p === "package.json", kind: "Node.js manifest" },
  { match: (p) => /^tsconfig(\..*)?\.json$/.test(p), kind: "TypeScript config" },
  { match: (p) => /^vite\.config\.(ts|js|mjs|cjs)$/.test(p), kind: "Vite config" },
  { match: (p) => /^next\.config\.(ts|js|mjs|cjs)$/.test(p), kind: "Next.js config" },
  { match: (p) => /^vitest\.config\.(ts|js|mjs|cjs)$/.test(p), kind: "Vitest config" },
  { match: (p) => /^jest\.config\.(ts|js|mjs|cjs|json)$/.test(p), kind: "Jest config" },
  { match: (p) => /^(\.eslintrc(\..*)?|eslint\.config\.(ts|js|mjs|cjs))$/.test(p), kind: "ESLint config" },
  { match: (p) => /^(biome\.json|\.biome\.json)$/.test(p), kind: "Biome config" },
  { match: (p) => /^\.prettierrc(\..*)?$/.test(p), kind: "Prettier config" },
  { match: (p) => p === "pyproject.toml", kind: "Python project (PEP 621)" },
  { match: (p) => p === "requirements.txt", kind: "Python requirements" },
  { match: (p) => p === "setup.cfg" || p === "setup.py", kind: "Python setup" },
  { match: (p) => p === "mypy.ini" || p === ".mypy.ini", kind: "mypy config" },
  { match: (p) => p === "ruff.toml" || p === ".ruff.toml", kind: "Ruff config" },
  { match: (p) => p === "pytest.ini" || p === "tox.ini", kind: "pytest/tox config" },
  { match: (p) => p === "Cargo.toml", kind: "Rust crate manifest" },
  { match: (p) => p === "go.mod", kind: "Go module" },
  { match: (p) => p === "composer.json", kind: "PHP Composer manifest" },
  { match: (p) => /^readme(\.[a-z]+)?$/i.test(p), kind: "README" },
  { match: (p) => /^dockerfile$/i.test(p), kind: "Dockerfile" },
  { match: (p) => p === "docker-compose.yml" || p === "docker-compose.yaml", kind: "Docker Compose" },
  { match: (p) => /^\.env\.(example|sample|template)$/.test(p), kind: "Env template" },
  { match: (p) => p === ".github/workflows" , kind: "GitHub Actions" },
];

const LOCKFILE_TO_PM: Array<[string, PackageManager]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lockb", "bun"],
  ["bun.lock", "bun"],
  ["package-lock.json", "npm"],
];

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function detectPackageManager(
  root: string,
  pkg: Record<string, unknown> | null,
): PackageManager {
  for (const [lock, pm] of LOCKFILE_TO_PM) {
    if (existsSync(path.join(root, lock))) return pm;
  }
  const declared = pkg?.["packageManager"];
  if (typeof declared === "string") {
    if (declared.startsWith("pnpm")) return "pnpm";
    if (declared.startsWith("yarn")) return "yarn";
    if (declared.startsWith("bun")) return "bun";
    if (declared.startsWith("npm")) return "npm";
  }
  if (pkg) return "npm";
  return "unknown";
}

function looksLikeTestFile(relPath: string): boolean {
  const base = relPath.split("/").pop() ?? relPath;
  return (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(base) ||
    /^test_.*\.py$/.test(base) ||
    /_test\.py$/.test(base) ||
    /_test\.go$/.test(base) ||
    /(^|\/)(tests?|__tests__)\//.test(relPath) ||
    base === "conftest.py"
  );
}

export function scanProject(options: ScanOptions): ProjectScan {
  const projectPath = assertAbsoluteProjectPath(options.projectPath);
  if (!existsSync(projectPath)) {
    throw new Error(`Project path does not exist: ${projectPath}`);
  }

  const walk = walkProject({
    root: projectPath,
    maxDepth: options.maxDepth ?? 4,
    includeHidden: options.includeHidden ?? false,
    maxEntries: 6000,
  });

  const allRel = new Set([...walk.files, ...walk.directories]);
  const pkgPath = path.join(projectPath, "package.json");
  const pkg = existsSync(pkgPath) ? readJsonSafe(pkgPath) : null;

  // Stack detection.
  const stacks = new Set<StackKind>();
  if (pkg) stacks.add("node");
  if (existsSync(path.join(projectPath, "tsconfig.json")) || walk.files.some((f) => f.endsWith(".ts") || f.endsWith(".tsx"))) {
    stacks.add("typescript");
  }
  if (
    existsSync(path.join(projectPath, "pyproject.toml")) ||
    existsSync(path.join(projectPath, "requirements.txt")) ||
    walk.files.some((f) => f.endsWith(".py"))
  ) {
    stacks.add("python");
  }
  if (existsSync(path.join(projectPath, "Cargo.toml"))) stacks.add("rust");
  if (existsSync(path.join(projectPath, "go.mod"))) stacks.add("go");
  if (existsSync(path.join(projectPath, "composer.json"))) stacks.add("php");
  if (stacks.size === 0) stacks.add("unknown");

  // Config files.
  const configFiles: DetectedConfigFile[] = [];
  const seen = new Set<string>();
  for (const rel of allRel) {
    for (const sig of CONFIG_SIGNATURES) {
      if (sig.match(rel) && !seen.has(rel)) {
        configFiles.push({ path: rel, kind: sig.kind });
        seen.add(rel);
      }
    }
  }

  // Scripts.
  const scripts: Record<string, string> = {};
  const pkgScripts = pkg?.["scripts"];
  if (pkgScripts && typeof pkgScripts === "object") {
    for (const [k, v] of Object.entries(pkgScripts as Record<string, unknown>)) {
      if (typeof v === "string") scripts[k] = v;
    }
  }

  // Tests.
  const testIndicators: string[] = [];
  for (const f of walk.files) {
    if (looksLikeTestFile(f)) testIndicators.push(f);
    if (testIndicators.length >= 20) break;
  }
  const hasTests =
    testIndicators.length > 0 ||
    "test" in scripts ||
    configFiles.some((c) => /pytest|Jest|Vitest/.test(c.kind));

  // Linter / typechecker.
  const hasLinter =
    configFiles.some((c) => /ESLint|Biome|Ruff/.test(c.kind)) ||
    "lint" in scripts;
  const hasTypechecker =
    stacks.has("typescript") ||
    configFiles.some((c) => /mypy|TypeScript/.test(c.kind)) ||
    "typecheck" in scripts ||
    "type-check" in scripts;

  // Important files (configs + common entrypoints).
  const entrypointCandidates = [
    "src/index.ts",
    "src/index.js",
    "src/main.ts",
    "src/main.py",
    "index.ts",
    "index.js",
    "main.py",
    "app.py",
    "src/main.rs",
    "main.go",
  ];
  const importantFiles = [
    ...configFiles.map((c) => c.path),
    ...entrypointCandidates.filter((e) => existsSync(path.join(projectPath, e))),
  ];

  const packageManager = detectPackageManager(projectPath, pkg);
  const tree = renderTree(projectPath, walk.files, walk.directories, 250);

  return {
    projectPath,
    tree,
    importantFiles: [...new Set(importantFiles)].sort(),
    detectedStacks: [...stacks],
    packageManager,
    scripts,
    hasTests,
    testIndicators,
    hasLinter,
    hasTypechecker,
    configFiles,
    entriesScanned: walk.entriesVisited,
    truncated: walk.truncated,
  };
}
