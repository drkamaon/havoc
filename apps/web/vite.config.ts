import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 40,
            },
            {
              name: "yjs",
              test: /node_modules[\\/](yjs|y-websocket|lib0)[\\/]/,
              priority: 25,
            },
            {
              name: "script-engine",
              test: /(?:node_modules[\\/]yaml[\\/]|packages[\\/]shared[\\/]dist[\\/](?:script-format|typer)\.js)/,
              priority: 22,
            },
            {
              name: "ui-sdk",
              test: /node_modules[\\/]@ui-sdk[\\/]/,
              minShareCount: 2,
              priority: 20,
            },
            {
              name: "icons",
              test: /node_modules[\\/](lucide-react|@vscode[\\/]codicons)[\\/]/,
              priority: 15,
            },
            {
              name: "lexical",
              test: /node_modules[\\/](@lexical|lexical)[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    allowedHosts: ["imazise.tail3be15.ts.net"],
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
      "/collab": {
        target: "ws://127.0.0.1:3001",
        ws: true,
      },
    },
  },
})
