import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["contracts/**/*.test.ts", "runtime/**/*.test.ts", "commerce-platform/**/*.test.ts", "task-platform/**/*.test.ts", "data-platform/**/*.test.ts"],
  },
});
