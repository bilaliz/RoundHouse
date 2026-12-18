import { bindings, defineConfig } from "cf/config";

// The public collection of Switchboard community benchmarks: one Worker, one D1 database (tables are made on first use).
export default defineConfig({
  worker: {
    name: "switchboard-bench",
    entrypoint: "./src/index.js",
    compatibilityDate: "2026-12-01",
    env: {
      DB: bindings.d1({ name: "switchboard-bench" }),
    },
  },
});
