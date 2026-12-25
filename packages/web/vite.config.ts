import { defineConfig } from "vite";

const daemon = `http://127.0.0.1:${process.env.SF_PORT ?? 7411}`;

export default defineConfig({
  server: {
    proxy: {
      // The daemon accepts only its own Host and Origin.
      "/api": { target: daemon, ws: true, changeOrigin: true, headers: { origin: daemon } },
      "/login": { target: daemon, changeOrigin: true },
    },
  },
});
