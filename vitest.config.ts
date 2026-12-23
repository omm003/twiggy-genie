import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["server/test/**/*.test.ts"],
    environment: "node",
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
