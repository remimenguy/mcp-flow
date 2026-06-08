import { describe, it, expect, afterEach } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import {
  buildUnifiedDiff,
  applyPatchToProject,
} from "../src/core/patchManager.js";
import { SecurityError } from "../src/core/security.js";
import { createTempProject, cleanupTempProjects } from "./helpers.js";

afterEach(cleanupTempProjects);

describe("buildUnifiedDiff", () => {
  it("creates a diff for a brand new file", () => {
    const root = createTempProject({ "package.json": "{}" });
    const { patch, modifiedFiles } = buildUnifiedDiff(root, [
      { path: "src/new.ts", content: "export const a = 1;\n" },
    ]);
    expect(modifiedFiles).toEqual(["src/new.ts"]);
    expect(patch).toContain("+++ b/src/new.ts");
    expect(patch).toContain("+export const a = 1;");
  });

  it("builds a find/replace diff", () => {
    const root = createTempProject({ "a.txt": "hello world\n" });
    const { patch } = buildUnifiedDiff(root, [
      { path: "a.txt", find: "world", replace: "there" },
    ]);
    expect(patch).toContain("-hello world");
    expect(patch).toContain("+hello there");
  });

  it("throws when find text is absent", () => {
    const root = createTempProject({ "a.txt": "hello\n" });
    expect(() =>
      buildUnifiedDiff(root, [{ path: "a.txt", find: "nope", replace: "x" }]),
    ).toThrow(/not present/);
  });

  it("refuses to build a diff that escapes the root", () => {
    const root = createTempProject({ "a.txt": "x\n" });
    expect(() =>
      buildUnifiedDiff(root, [{ path: "../escape.txt", content: "bad" }]),
    ).toThrow(SecurityError);
  });
});

describe("applyPatchToProject", () => {
  it("dry-run does not modify files", () => {
    const root = createTempProject({ "a.txt": "one\n" });
    const { patch } = buildUnifiedDiff(root, [
      { path: "a.txt", content: "one\ntwo\n" },
    ]);
    const result = applyPatchToProject({ projectPath: root, patch, dryRun: true });
    expect(result.applied).toBe(false);
    expect(result.dryRun).toBe(true);
    expect(readFileSync(path.join(root, "a.txt"), "utf8")).toBe("one\n");
  });

  it("applies a modification for real and writes a backup", () => {
    const root = createTempProject({ "a.txt": "one\n" });
    const { patch } = buildUnifiedDiff(root, [
      { path: "a.txt", content: "one\ntwo\n" },
    ]);
    const result = applyPatchToProject({
      projectPath: root,
      patch,
      dryRun: false,
      createBackup: true,
    });
    expect(result.applied).toBe(true);
    expect(readFileSync(path.join(root, "a.txt"), "utf8")).toBe("one\ntwo\n");
    expect(result.backupDir).not.toBeNull();
    expect(existsSync(result.backupDir as string)).toBe(true);
  });

  it("creates a new file from a patch", () => {
    const root = createTempProject({ "package.json": "{}" });
    const { patch } = buildUnifiedDiff(root, [
      { path: "src/added.ts", content: "export const x = 42;\n" },
    ]);
    const result = applyPatchToProject({ projectPath: root, patch, dryRun: false, createBackup: false });
    expect(result.createdFiles).toContain("src/added.ts");
    expect(readFileSync(path.join(root, "src/added.ts"), "utf8")).toBe("export const x = 42;\n");
  });

  it("deletes a file via a deletion patch", () => {
    const root = createTempProject({ "gone.txt": "remove me\n" });
    const { patch } = buildUnifiedDiff(root, [{ path: "gone.txt", delete: true }]);
    const result = applyPatchToProject({ projectPath: root, patch, dryRun: false, createBackup: true });
    expect(result.deletedFiles).toContain("gone.txt");
    expect(existsSync(path.join(root, "gone.txt"))).toBe(false);
  });

  it("rejects a patch that targets a path outside the project", () => {
    const root = createTempProject({ "a.txt": "x\n" });
    const evilPatch = [
      "--- a/../../evil.txt",
      "+++ b/../../evil.txt",
      "@@ -1 +1 @@",
      "-x",
      "+y",
      "",
    ].join("\n");
    expect(() =>
      applyPatchToProject({ projectPath: root, patch: evilPatch, dryRun: true }),
    ).toThrow(SecurityError);
  });

  it("fails clearly when a hunk does not apply", () => {
    const root = createTempProject({ "a.txt": "actual content\n" });
    const stalePatch = [
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1 @@",
      "-different content",
      "+changed",
      "",
    ].join("\n");
    expect(() =>
      applyPatchToProject({ projectPath: root, patch: stalePatch, dryRun: true }),
    ).toThrow(/context mismatch|does not apply/i);
  });
});
