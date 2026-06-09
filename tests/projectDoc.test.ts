import { describe, it, expect, afterEach } from "vitest";
import { scanProject } from "../src/core/projectScanner.js";
import { renderProjectDoc } from "../src/core/projectDoc.js";
import { createTempProject, cleanupTempProjects } from "./helpers.js";

afterEach(cleanupTempProjects);

describe("renderProjectDoc", () => {
  it("renders structure, scripts, and the mcp-flow workflow for a TS project", () => {
    const root = createTempProject({
      "package.json": JSON.stringify({
        name: "demo",
        scripts: { test: "vitest run", build: "tsc" },
      }),
      "package-lock.json": "{}",
      "tsconfig.json": "{}",
      "src/index.ts": "export const x = 1;\n",
      "src/index.test.ts": "test('x', () => {});\n",
    });
    const scan = scanProject({ projectPath: root });
    const md = renderProjectDoc(scan, {
      generatedAt: "2026-01-01T00:00:00.000Z",
      name: "demo",
    });

    expect(md).toContain("# demo");
    expect(md).toContain("2026-01-01");
    expect(md).toContain("vitest run");
    expect(md).toContain("typescript");
    expect(md).toContain("mcp-flow workflow");
    expect(md).toContain("npm run git:save");
  });

  it("handles a project with no package scripts", () => {
    const root = createTempProject({ "main.py": "print('hi')\n" });
    const scan = scanProject({ projectPath: root });
    const md = renderProjectDoc(scan);
    expect(md).toContain("No package scripts detected.");
  });
});
