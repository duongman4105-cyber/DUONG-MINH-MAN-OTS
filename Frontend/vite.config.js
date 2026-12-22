import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Use the team's same-origin routes only for its Vercel previews.
const teamPreview = process.env.VERCEL_ENV === "preview"
  && process.env.VITE_API_URL?.replace(/\/$/, "") === "https://g310-mtmct-api.duckdns.org";
if (process.env.VERCEL === "1") {
  const api = new URL(process.env.VITE_API_URL || "about:blank");
  if (api.protocol !== "https:" || api.pathname !== "/" || api.search || api.hash || api.username || api.password) {
    throw new Error("Đặt VITE_API_URL thành địa chỉ HTTPS của Backend (không thêm /api) trước khi build Vercel.");
  }
}

export default defineConfig({
  plugins: [react()],
  define: { "import.meta.env.G310_PREVIEW": JSON.stringify(String(teamPreview)) },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/health": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
    },
  },
});
