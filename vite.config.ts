import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // MuPDF ships its own WebAssembly loader; let Vite serve it as-is.
  optimizeDeps: { exclude: ["mupdf"] },
  worker: { format: "es" },
  build: { target: "esnext" },
  server: { port: 5320, strictPort: true },
  preview: { port: 5321 },
});
