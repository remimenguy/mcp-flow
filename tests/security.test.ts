import { describe, it, expect } from "vitest";
import path from "node:path";
import {
  resolveWithinRoot,
  isInside,
  assertCommandSafe,
  maskSecrets,
  isSensitiveFile,
  assertAbsoluteProjectPath,
  SecurityError,
} from "../src/core/security.js";

describe("path confinement", () => {
  const root = path.resolve("/tmp/project-root");

  it("resolves a relative path inside the root", () => {
    expect(resolveWithinRoot(root, "src/index.ts")).toBe(
      path.join(root, "src/index.ts"),
    );
  });

  it("rejects traversal that escapes the root", () => {
    expect(() => resolveWithinRoot(root, "../../etc/passwd")).toThrow(SecurityError);
  });

  it("rejects an absolute path outside the root", () => {
    expect(() => resolveWithinRoot(root, "/etc/passwd")).toThrow(SecurityError);
  });

  it("isInside is true for nested paths and false for siblings", () => {
    expect(isInside(root, path.join(root, "a/b"))).toBe(true);
    expect(isInside(root, root)).toBe(true);
    expect(isInside(root, path.resolve("/tmp/other"))).toBe(false);
  });

  it("requires an absolute project path", () => {
    expect(() => assertAbsoluteProjectPath("relative/path")).toThrow(SecurityError);
    expect(assertAbsoluteProjectPath(root)).toBe(root);
  });
});

describe("command safety", () => {
  it("allows allowlisted commands", () => {
    expect(() => assertCommandSafe("npm", ["test"])).not.toThrow();
    expect(() => assertCommandSafe("git", ["status"])).not.toThrow();
    expect(() => assertCommandSafe("python", ["-m", "pytest"])).not.toThrow();
  });

  it("rejects non-allowlisted commands", () => {
    expect(() => assertCommandSafe("rm", ["-rf", "/"])).toThrow(SecurityError);
    expect(() => assertCommandSafe("bash", ["-c", "echo hi"])).toThrow(SecurityError);
  });

  it("rejects dangerous patterns even on allowlisted base commands", () => {
    expect(() => assertCommandSafe("git", ["push", "--force"])).toThrow(SecurityError);
    expect(() => assertCommandSafe("git", ["reset", "--hard", "HEAD~3"])).toThrow(SecurityError);
  });

  it("rejects shell metacharacters in arguments", () => {
    expect(() => assertCommandSafe("npm", ["test", "&&", "rm"])).toThrow(SecurityError);
    expect(() => assertCommandSafe("npm", ["run", "build; echo pwned"])).toThrow(SecurityError);
    expect(() => assertCommandSafe("node", ["-e", "require('x')`$(whoami)`"])).toThrow(SecurityError);
  });
});

describe("secret masking", () => {
  it("masks KEY=VALUE secrets by key name", () => {
    const masked = maskSecrets("API_KEY=supersecretvalue123\nNAME=ok");
    expect(masked).toContain("API_KEY= ***REDACTED***");
    expect(masked).toContain("NAME=ok");
  });

  it("masks provider tokens and JWTs", () => {
    expect(maskSecrets("token sk-abcdefghijklmnopqrstuv")).toContain("***REDACTED***");
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV";
    expect(maskSecrets(`bearer ${jwt}`)).toContain("***REDACTED.JWT***");
  });
});

describe("sensitive files", () => {
  it("flags .env and key files", () => {
    expect(isSensitiveFile(".env")).toBe(true);
    expect(isSensitiveFile("config/secrets.json")).toBe(true);
    expect(isSensitiveFile("certs/server.key")).toBe(true);
  });

  it("does not flag templates and ordinary files", () => {
    expect(isSensitiveFile(".env.example")).toBe(false);
    expect(isSensitiveFile("src/index.ts")).toBe(false);
  });
});
