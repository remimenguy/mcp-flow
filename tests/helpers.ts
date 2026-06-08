import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const created: string[] = [];

/** Create a temporary project directory populated with the given files. */
export function createTempProject(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "mcp-flow-test-"));
  created.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return root;
}

/** Remove every temp project created during the run. */
export function cleanupTempProjects(): void {
  while (created.length > 0) {
    const dir = created.pop();
    if (dir) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  }
}
