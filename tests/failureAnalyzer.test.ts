import { describe, it, expect } from "vitest";
import { analyzeFailures } from "../src/core/failureAnalyzer.js";

describe("analyzeFailures", () => {
  it("parses TypeScript compiler errors", () => {
    const out = "src/index.ts(12,5): error TS2345: Argument of type 'string' is not assignable.";
    const { issues, affectedFiles } = analyzeFailures(out);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.file).toBe("src/index.ts");
    expect(issues[0]?.line).toBe(12);
    expect(issues[0]?.code).toBe("TS2345");
    expect(issues[0]?.priority).toBe("high");
    expect(affectedFiles).toContain("src/index.ts");
  });

  it("parses mypy errors", () => {
    const out = "app/main.py:7: error: Incompatible return value type";
    const { issues } = analyzeFailures(out);
    expect(issues[0]?.file).toBe("app/main.py");
    expect(issues[0]?.line).toBe(7);
    expect(issues[0]?.source).toBe("typecheck");
  });

  it("parses ruff lint findings", () => {
    const out = "app/main.py:3:1: F401 'os' imported but unused";
    const { issues } = analyzeFailures(out);
    expect(issues[0]?.code).toBe("F401");
    expect(issues[0]?.source).toBe("lint");
  });

  it("parses pytest FAILED lines", () => {
    const out = "FAILED tests/test_x.py::test_add - assert 3 == 4";
    const { issues } = analyzeFailures(out);
    expect(issues[0]?.file).toBe("tests/test_x.py");
    expect(issues[0]?.source).toBe("test");
  });

  it("parses eslint stylish output", () => {
    const out = [
      "/repo/src/a.ts",
      "  10:7  error  'x' is assigned a value but never used  no-unused-vars",
      "",
    ].join("\n");
    const { issues } = analyzeFailures(out);
    expect(issues[0]?.file).toBe("/repo/src/a.ts");
    expect(issues[0]?.line).toBe(10);
    expect(issues[0]?.code).toBe("no-unused-vars");
  });

  it("falls back to generic error lines", () => {
    const out = "Something went wrong: Error: boom happened";
    const { issues } = analyzeFailures(out);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]?.source).toBe("unknown");
  });

  it("returns an empty analysis for clean output", () => {
    const { issues, summary } = analyzeFailures("All good. 10 passed.");
    expect(issues).toHaveLength(0);
    expect(summary).toMatch(/No structured issues/);
  });
});
