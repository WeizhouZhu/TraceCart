import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const projects = ["commerce-platform", "task-platform", "data-platform"];
function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? (entry.name === "public" ? [] : sources(file))
      : /\.tsx?$/.test(file) && !file.endsWith(".test.ts") ? [file] : [];
  });
}

describe("三个项目的生产代码边界", () => {
  for (const name of projects) {
    it(`${name} 只加载自身实现和公共契约`, () => {
      const projectRoot = path.resolve(name);
      const violations: string[] = [];
      for (const file of sources(projectRoot)) {
        const content = readFileSync(file, "utf8");
        const imports = content.matchAll(/(?:from\s+|import\s*\(?\s*)["'](\.[^"']+)["']/g);
        for (const match of imports) {
          const destination = path.resolve(path.dirname(file), match[1]);
          const inside = (root: string) => destination === root || destination.startsWith(root + path.sep);
          if (!inside(projectRoot) && !inside(path.resolve("contracts"))) {
            violations.push(`${path.relative(process.cwd(), file)} -> ${match[1]}`);
          }
        }
      }
      expect(violations).toEqual([]);
    });
  }
});
