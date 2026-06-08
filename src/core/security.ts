/**
 * Security primitives shared by every tool.
 *
 * The guarantees enforced here are the backbone of mcp-flow's safety model:
 *  - all filesystem access is confined to the resolved project root;
 *  - only an allowlist of base executables can ever be spawned;
 *  - obviously destructive command shapes are rejected outright;
 *  - sensitive files (.env, keys, …) are never read by default;
 *  - secrets are masked before anything leaves the process.
 */

import { realpathSync } from "node:fs";
import path from "node:path";

export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecurityError";
  }
}

/** Hard limits to keep the server responsive and bounded. */
export const LIMITS = {
  maxFileBytes: 200_000,
  maxTotalReadBytes: 2_000_000,
  maxOutputBytes: 200_000,
  defaultCommandTimeoutMs: 120_000,
  maxCommandTimeoutMs: 600_000,
  /** Refuse a patch that removes this many lines without adding any. */
  massDeletionLineThreshold: 800,
  /** Refuse a patch that fully deletes more than this many files at once. */
  massDeletionFileThreshold: 8,
} as const;

/** Directories that are never descended into during scans/reads. */
export const IGNORED_DIRECTORIES = new Set<string>([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  "coverage",
  ".cache",
  ".turbo",
  ".parcel-cache",
  ".venv",
  "venv",
  "env",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "target",
  "vendor",
  ".idea",
  ".vscode",
  ".mcp-flow-backups",
]);

/**
 * Base executables the command runner is allowed to spawn. Anything else is
 * rejected. Note these are *base* command names; arguments are validated
 * separately by {@link assertCommandSafe}.
 */
export const COMMAND_ALLOWLIST = new Set<string>([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "npx",
  "node",
  "tsc",
  "vitest",
  "jest",
  "eslint",
  "biome",
  "prettier",
  "python",
  "python3",
  "pytest",
  "ruff",
  "mypy",
  "git",
]);

/** Command fragments that always indicate a destructive or unsafe action. */
const DANGEROUS_PATTERNS: RegExp[] = [
  /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r/i, // rm -rf / -fr
  /\bsudo\b/i,
  /\bchmod\s+-r/i,
  /\bchown\s+-r/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\b(curl|wget)\b[^\n]*\|\s*(sh|bash|zsh)\b/i, // curl ... | bash
  /\bshutdown\b|\breboot\b|\bhalt\b/i,
  /:\(\)\s*\{.*\};:/, // fork bomb
  />\s*\/dev\/sd[a-z]/i,
  /\bgit\b[^\n]*\b(push)\b[^\n]*--force/i, // force push
  /\bgit\b[^\n]*\breset\b[^\n]*--hard/i,
  /\bgit\b[^\n]*\bclean\b[^\n]*-[a-z]*f/i,
];

/** Shell metacharacters that we never accept in command arguments. */
const SHELL_METACHARACTERS = /[;&|`$><\n\r\\]|\$\(|\&\&|\|\|/;

/**
 * Normalize and confine `target` to `root`. Returns the absolute resolved path.
 * Throws {@link SecurityError} if the path escapes the root.
 *
 * Resolution is done lexically first (so it works for not-yet-created paths),
 * then, when the target exists, its real path is also checked to defeat
 * symlink escapes.
 */
export function resolveWithinRoot(root: string, target: string): string {
  const absoluteRoot = path.resolve(root);
  const candidate = path.isAbsolute(target)
    ? path.resolve(target)
    : path.resolve(absoluteRoot, target);

  if (!isInside(absoluteRoot, candidate)) {
    throw new SecurityError(
      `Path escapes the project root: "${target}" resolves outside "${absoluteRoot}".`,
    );
  }

  // Defeat symlink-based escapes for paths that already exist.
  try {
    const realRoot = realpathSync(absoluteRoot);
    const realCandidate = realpathSync(candidate);
    if (!isInside(realRoot, realCandidate)) {
      throw new SecurityError(
        `Path escapes the project root via symlink: "${target}".`,
      );
    }
  } catch (err) {
    if (err instanceof SecurityError) throw err;
    // ENOENT etc. — the path does not exist yet; the lexical check above stands.
  }

  return candidate;
}

/** True when `candidate` is `root` itself or nested inside it. */
export function isInside(root: string, candidate: string): boolean {
  const normalizedRoot = path.resolve(root);
  const normalizedCandidate = path.resolve(candidate);
  if (normalizedCandidate === normalizedRoot) return true;
  const rel = path.relative(normalizedRoot, normalizedCandidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Validate that a project path is absolute (callers also check it exists). */
export function assertAbsoluteProjectPath(projectPath: string): string {
  if (typeof projectPath !== "string" || projectPath.trim() === "") {
    throw new SecurityError("projectPath must be a non-empty string.");
  }
  if (!path.isAbsolute(projectPath)) {
    throw new SecurityError(
      `projectPath must be an absolute path, received "${projectPath}".`,
    );
  }
  return path.resolve(projectPath);
}

/**
 * Reject command shapes that are destructive or that smuggle shell syntax.
 * `command` is the base executable; `args` are its arguments.
 */
export function assertCommandSafe(command: string, args: string[]): void {
  const base = path.basename(command).replace(/\.(cmd|exe|bat|ps1)$/i, "");
  if (!COMMAND_ALLOWLIST.has(base)) {
    throw new SecurityError(
      `Command "${command}" is not allowlisted. Allowed: ${[...COMMAND_ALLOWLIST].sort().join(", ")}.`,
    );
  }

  const full = [command, ...args].join(" ");
  for (const pattern of DANGEROUS_PATTERNS) {
    if (pattern.test(full)) {
      throw new SecurityError(
        `Refusing to run a command matching a dangerous pattern: "${full}".`,
      );
    }
  }

  for (const arg of args) {
    if (SHELL_METACHARACTERS.test(arg)) {
      throw new SecurityError(
        `Argument contains forbidden shell metacharacters: "${arg}".`,
      );
    }
  }
}

/** Patterns for files we never read unless the caller explicitly opts in. */
const SENSITIVE_FILE_PATTERNS: RegExp[] = [
  /(^|\/)\.env(\.[^/]*)?$/i, // .env, .env.local, .env.production
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.netrc$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i,
  /\.pem$/i,
  /\.pfx$/i,
  /\.p12$/i,
  /(^|\/).*\.key$/i,
  /(^|\/)credentials$/i,
  /(^|\/)secrets?\.(json|ya?ml|toml)$/i,
];

/** Files that look sensitive but are safe (templates/examples). */
const SENSITIVE_EXCEPTIONS: RegExp[] = [
  /(^|\/)\.env\.example$/i,
  /(^|\/)\.env\.sample$/i,
  /(^|\/)\.env\.template$/i,
];

export function isSensitiveFile(relativePath: string): boolean {
  const normalized = relativePath.split(path.sep).join("/");
  if (SENSITIVE_EXCEPTIONS.some((re) => re.test(normalized))) return false;
  return SENSITIVE_FILE_PATTERNS.some((re) => re.test(normalized));
}

/**
 * Replace obvious secrets in arbitrary text with a redaction marker so they
 * never leak through tool output.
 */
export function maskSecrets(text: string): string {
  if (!text) return text;
  let masked = text;

  const rules: Array<[RegExp, string]> = [
    // KEY=VALUE / KEY: VALUE where the key name implies a secret.
    [
      /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CLIENT[_-]?SECRET|AUTH)[A-Z0-9_]*)\s*([:=])\s*("?)([^\s"']+)\3/gi,
      "$1$2 ***REDACTED***",
    ],
    // Common provider tokens.
    [/\bsk-[A-Za-z0-9]{16,}\b/g, "***REDACTED***"],
    [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "***REDACTED***"],
    [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "***REDACTED***"],
    [/\bAKIA[0-9A-Z]{16}\b/g, "***REDACTED***"],
    [/\bAIza[0-9A-Za-z_-]{30,}\b/g, "***REDACTED***"],
    // JWTs.
    [
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      "***REDACTED.JWT***",
    ],
    // PEM private-key blocks.
    [
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      "***REDACTED.PRIVATE_KEY***",
    ],
  ];

  for (const [pattern, replacement] of rules) {
    masked = masked.replace(pattern, replacement);
  }
  return masked;
}
