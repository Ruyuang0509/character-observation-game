import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/v1": {
        target: process.env["COG_SERVER_URL"] ?? "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
});
