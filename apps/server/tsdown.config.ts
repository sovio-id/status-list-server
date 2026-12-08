import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "./src/index.ts",
    "backfill-list-meta": "./src/scripts/backfill-list-meta.ts",
  },
  format: "esm",
  outDir: "./dist",
  clean: true,
  noExternal: [/@status-list-server\/.*/],
});
