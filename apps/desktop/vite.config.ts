import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Tauri expects a fixed dev port and handles its own screen clearing.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // apps/web has its own copy. With two, Escape in a picker would also close the dialog around it.
    dedupe: ["radix-ui"],
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  clearScreen: false,
  server: {
    port: 1430,
    strictPort: true,
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
});
