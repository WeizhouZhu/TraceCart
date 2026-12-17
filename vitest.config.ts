import { defineConfig } from "vitest/config";

// Unit tests own temporary databases, even when launched from a service shell.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("TRACECART_MYSQL_") || ["TRACECART_DB", "TRACECART_TEST_DB", "TRACECART_DATA_DIR"].includes(name)) {
    delete process.env[name];
  }
}
process.env.TRACECART_DB_DRIVER = "sqlite";

export default defineConfig({
  test: {
    environment: "node",
    include: ["contracts/**/*.test.ts", "runtime/**/*.test.ts", "commerce-platform/**/*.test.ts", "task-platform/**/*.test.ts", "data-platform/**/*.test.ts"],
  },
});
