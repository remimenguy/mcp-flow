import { describe, it, expect, afterEach } from "vitest";
import { scanProject } from "../src/core/projectScanner.js";
import { detectChecks } from "../src/core/checkDetector.js";
import { createTempProject, cleanupTempProjects } from "./helpers.js";

afterEach(cleanupTempProjects);

describe("detectChecks", () => {
  it("maps npm scripts to commands", () => {
    const root = createTempProject({
      "package.json": JSON.stringify({
        scripts: { test: "vitest run", lint: "eslint .", build: "tsc -b" },
      }),
      "package-lock.json": "{}",
    });
    const scan = scanProject({ projectPath: root });
    const checks = detectChecks(scan);

    const test = checks.find((c) => c.type === "test");
    expect(test?.available).toBe(true);
    expect(test?.command).toBe("npm");
    expect(test?.args).toEqual(["test"]);

    const lint = checks.find((c) => c.type === "lint");
    expect(lint?.args).toEqual(["run", "lint"]);
  });

  it("uses pnpm run for non-test scripts", () => {
    const root = createTempProject({
      "package.json": JSON.stringify({ scripts: { build: "tsc" } }),
      "pnpm-lock.yaml": "lockfileVersion: 9.0\n",
    });
    const scan = scanProject({ projectPath: root });
    const build = detectChecks(scan, ["build"])[0];
    expect(build?.command).toBe("pnpm");
    expect(build?.args).toEqual(["run", "build"]);
  });

  it("falls back to tsc --noEmit for typecheck when no script exists", () => {
    const root = createTempProject({
      "package.json": JSON.stringify({ scripts: {} }),
      "tsconfig.json": "{}",
    });
    const scan = scanProject({ projectPath: root });
    const typecheck = detectChecks(scan, ["typecheck"])[0];
    expect(typecheck?.available).toBe(true);
    expect(typecheck?.command).toBe("npx");
    expect(typecheck?.args).toContain("tsc");
  });

  it("detects pytest for a Python project", () => {
    const root = createTempProject({
      "pyproject.toml": "[project]\nname='x'\n",
      "tests/test_a.py": "def test_a():\n    assert True\n",
    });
    const scan = scanProject({ projectPath: root });
    const test = detectChecks(scan, ["test"])[0];
    expect(test?.available).toBe(true);
    expect(test?.command).toBe("python");
    expect(test?.args).toEqual(["-m", "pytest", "-q"]);
  });
});
