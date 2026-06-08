import { describe, it, expect, afterEach } from "vitest";
import { readRelevantFiles } from "../src/core/fileReader.js";
import { createTempProject, cleanupTempProjects } from "./helpers.js";

afterEach(cleanupTempProjects);

describe("readRelevantFiles", () => {
  it("ranks files by relevance to the task", () => {
    const root = createTempProject({
      "src/userController.ts": "export function createUser() {}\n",
      "src/productController.ts": "export function createProduct() {}\n",
      "README.md": "# demo\n",
    });
    const { files } = readRelevantFiles({
      projectPath: root,
      taskDescription: "add an endpoint to create a user in the user controller",
    });
    const read = files.filter((f) => !f.skipped);
    expect(read[0]?.path).toBe("src/userController.ts");
  });

  it("reads explicit candidate files", () => {
    const root = createTempProject({ "a.ts": "const a = 1;\n", "b.ts": "const b = 2;\n" });
    const { files, strategy } = readRelevantFiles({
      projectPath: root,
      taskDescription: "whatever",
      candidateFiles: ["b.ts"],
    });
    expect(strategy).toMatch(/explicit/);
    expect(files[0]?.path).toBe("b.ts");
    expect(files[0]?.content).toContain("const b = 2;");
  });

  it("skips sensitive files by default", () => {
    const root = createTempProject({
      ".env": "SECRET=abcdef\n",
      "src/index.ts": "export const x = 1;\n",
    });
    const { files } = readRelevantFiles({
      projectPath: root,
      taskDescription: "read env config index",
      candidateFiles: [".env", "src/index.ts"],
    });
    const env = files.find((f) => f.path === ".env");
    expect(env?.skipped).toBe(true);
    expect(env?.skipReason).toMatch(/[Ss]ensitive/);
  });

  it("masks secrets inside file content", () => {
    const root = createTempProject({
      "config.ts": 'export const API_KEY = "sk-abcdefghijklmnopqrstuvwx";\n',
    });
    const { files } = readRelevantFiles({
      projectPath: root,
      taskDescription: "config api key",
      candidateFiles: ["config.ts"],
    });
    expect(files[0]?.content).toContain("***REDACTED***");
    expect(files[0]?.content).not.toContain("sk-abcdefghijklmnopqrstuvwx");
  });

  it("truncates large files", () => {
    const big = "x".repeat(5000) + "\n";
    const root = createTempProject({ "big.ts": big });
    const { files } = readRelevantFiles({
      projectPath: root,
      taskDescription: "big file",
      candidateFiles: ["big.ts"],
      maxBytesPerFile: 1000,
    });
    expect(files[0]?.truncated).toBe(true);
    expect(files[0]?.content).toMatch(/truncated/);
  });
});
