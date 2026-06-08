import { describe, it, expect, afterEach } from "vitest";
import { scanProject } from "../src/core/projectScanner.js";
import { createTempProject, cleanupTempProjects } from "./helpers.js";

afterEach(cleanupTempProjects);

describe("scanProject", () => {
  it("detects a TypeScript Node project with pnpm and scripts", () => {
    const root = createTempProject({
      "package.json": JSON.stringify({
        name: "demo",
        scripts: { test: "vitest run", lint: "eslint .", build: "tsc" },
      }),
      "pnpm-lock.yaml": "lockfileVersion: 9.0\n",
      "tsconfig.json": "{}",
      "src/index.ts": "export const x = 1;\n",
      "src/index.test.ts": "test('x', () => {});\n",
    });

    const scan = scanProject({ projectPath: root });
    expect(scan.detectedStacks).toContain("node");
    expect(scan.detectedStacks).toContain("typescript");
    expect(scan.packageManager).toBe("pnpm");
    expect(Object.keys(scan.scripts)).toEqual(
      expect.arrayContaining(["test", "lint", "build"]),
    );
    expect(scan.hasTests).toBe(true);
    expect(scan.hasLinter).toBe(true);
    expect(scan.hasTypechecker).toBe(true);
    expect(scan.configFiles.some((c) => c.kind === "TypeScript config")).toBe(true);
  });

  it("detects a Python project", () => {
    const root = createTempProject({
      "pyproject.toml": "[project]\nname = 'demo'\n",
      "app/main.py": "print('hi')\n",
      "tests/test_main.py": "def test_x():\n    assert True\n",
    });
    const scan = scanProject({ projectPath: root });
    expect(scan.detectedStacks).toContain("python");
    expect(scan.hasTests).toBe(true);
  });

  it("ignores node_modules and .git", () => {
    const root = createTempProject({
      "package.json": "{}",
      "node_modules/dep/index.js": "module.exports = {};\n",
      "src/a.ts": "export const a = 1;\n",
    });
    const scan = scanProject({ projectPath: root });
    expect(scan.tree).not.toContain("node_modules");
    expect(scan.tree).toContain("a.ts");
  });
});
