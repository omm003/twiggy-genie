import "dotenv/config";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Env ${name} must be a number, got "${raw}"`);
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw.toLowerCase() === "true" || raw === "1";
}

export const config = {
  port: num("PORT", 3000),
  publicUrl: process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${num("PORT", 3000)}`,
  databaseUrl: process.env.DATABASE_URL || "",
  pgliteDir: process.env.PGLITE_DIR || ".pglite",
  evalTokenEnabled: bool("EVAL_TOKEN_ENABLED", true),
  simStageSeconds: num("SIM_STAGE_SECONDS", 20),
  confirmationTtlSeconds: num("CONFIRMATION_TTL_SECONDS", 300),
  highValueThreshold: num("HIGH_VALUE_THRESHOLD", 2000),
  enforceOpenHours: bool("ENFORCE_OPEN_HOURS", false),
  sessionTtlDays: num("SESSION_TTL_DAYS", 30),
  llm: {
    baseUrl: process.env.LLM_BASE_URL || "https://api.groq.com/openai/v1",
    apiKey: process.env.LLM_API_KEY || "",
    model: process.env.LLM_MODEL || "openai/gpt-oss-120b",
    priceInputPerM: num("LLM_PRICE_INPUT_PER_M", 0.59),
    priceOutputPerM: num("LLM_PRICE_OUTPUT_PER_M", 0.79),
  },
};

export type Config = typeof config;
