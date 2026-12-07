import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // 商品静态资源由商城项目拥有；发布URL保持 /products 不变。
  publicDir: "commerce-platform/frontend/public",
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:3100",
      "/collect": "http://localhost:3100",
    },
  },
  build: {
    outDir: "dist/client",
    sourcemap: false,
  },
});
