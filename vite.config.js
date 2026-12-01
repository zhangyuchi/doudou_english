import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: { target: "safari16.4" },
  server: {
    host: "0.0.0.0",
    proxy: {
      "/api/ciba": {
        target: `http://127.0.0.1:${process.env.CIBA_PORT ?? 18769}`,
        // Keep the browser-facing host for the API's same-origin check.
        changeOrigin: false,
      },
    },
  },
});
