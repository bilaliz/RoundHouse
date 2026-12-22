import { bindings, defineConfig } from "cf/config";

// The public collection of RoundHouse's shared results: one Worker, one D1 database (its tables are made on first use).
export default defineConfig({
  worker: {
    name: "roundhouse-shared",
    entrypoint: "./src/index.js",
    compatibilityDate: "2026-12-01",
    env: {
      DB: bindings.d1({ name: "roundhouse-shared" }),
    },
  },
});
