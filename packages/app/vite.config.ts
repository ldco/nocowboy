import { defineConfig } from "vite"
import solid from "vite-plugin-solid"

export default defineConfig(({ command }) => ({
  plugins: [solid({ dev: command === "serve" })],
  server: {
    port: 3000,
  },
  build: {
    target: "esnext",
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    assetsDir: "assets",
  },
}))
