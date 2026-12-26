import { readFile } from "fs/promises";
import { defineConfig, type Plugin } from "vite";
import path from "path";

const WASM_URL = ".wasm?url";

/**
 * Writes `*.wasm?url` imports as data URLs, like Vite's library mode does, but each to a module of its own.
 *
 * The binaries are more than 50 MB as base64. In one file with the code, they took both this build and
 * the build of the app that uses the package past Node's 2 GB heap limit on CI.
 */
function wasmModules(): Plugin {
  const files = new Set<string>();
  const moduleName = (id: string, format: string) => `${path.basename(id, "?url")}.${format === "es" ? "js" : "cjs"}`;

  return {
    name: "wasm-modules",
    apply: "build",
    enforce: "pre",
    async resolveId(source, importer) {
      if (!source.endsWith(WASM_URL)) return;
      const resolved = await this.resolve(source, importer, { skipSelf: true });
      if (!resolved) return;
      files.add(resolved.id);
      return { id: resolved.id, external: true };
    },
    outputOptions(options) {
      return { ...options, paths: (id) => (files.has(id) ? `./${moduleName(id, options.format!)}` : id) };
    },
    async generateBundle({ format }) {
      for (const id of files) {
        const data = JSON.stringify(`data:application/wasm;base64,${await readFile(id.slice(0, -"?url".length), "base64")}`);
        this.emitFile({
          type: "asset",
          fileName: moduleName(id, format),
          source: format === "es" ? `export default ${data};\n` : `module.exports = ${data};\n`,
        });
      }
    },
  };
}

export default defineConfig({
  plugins: [wasmModules()],
  build: {
    lib: {
      entry: path.resolve(__dirname, "./src/index.ts"),
      name: "DuckdbComputation",
      formats: ["es", "cjs"],
    },
    minify: "esbuild",
    sourcemap: true,
  },
});
