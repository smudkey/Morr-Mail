import { defineConfig } from "vite";
import { readFileSync, writeFileSync } from "node:fs";

// Keep the shared React runtime in a static preload so the offline shell caches it.
export default defineConfig(({ mode }) => ({
  plugins:
    mode === "morr"
      ? [
          {
            name: "morr-local-client",
            enforce: "pre",
            transform(source, id) {
              if (!/\/src\/[^/]+\.tsx?$/.test(id)) return;
              return source
                .replaceAll("回电脑处理", "稍后处理")
                .replaceAll("NAS Mail", "Morr Mail")
                .replace(/\bNAS\b/g, "本机");
            },
            transformIndexHtml(html) {
              return html.replaceAll("NAS Mail", "Morr Mail");
            },
            writeBundle(options) {
              for (const file of ["manifest.webmanifest", "sw.js"]) {
                const path = options.dir + "/" + file;
                writeFileSync(
                  path,
                  readFileSync(path, "utf8").replaceAll(
                    "NAS Mail",
                    "Morr Mail",
                  ),
                );
              }
            },
          },
        ]
      : [],
  build: {
    outDir: mode === "morr" ? "build/client" : "dist",
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-dom/client"],
        },
      },
    },
  },
}));
