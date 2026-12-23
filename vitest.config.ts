import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["server/test/**/*.test.ts"],
    environment: "node",
    // A shared real Postgres (TEST_DATABASE_URL) is used by one file at a time.
    fileParallelism: !process.env.TEST_DATABASE_URL,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      DATABASE_URL: "",
      PGLITE_DIR: "memory",
      SIM_STAGE_SECONDS: "20",
      CONFIRMATION_TTL_SECONDS: "300",
      LLM_API_KEY: "",
    },
  },
});
