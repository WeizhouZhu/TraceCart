import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({ plugins: [react()], publicDir: false, build: { outDir: "dist/control", sourcemap: false,
  rollupOptions: { input: "control.html" } } });
