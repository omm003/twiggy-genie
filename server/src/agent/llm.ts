/**
 * Provider-agnostic LLM client with failover across free models.
 *
 * Candidates are tried in order: the primary model, the other models the
 * primary key can use (auto-discovered on Groq), then Gemini and OpenRouter
 * free models if those keys are set. A 429 puts a model on cooldown for its
 * retry-after; a missing model or a bad key disables it for hours. So a free
 * tier running out on one model moves Genie to the next instead of failing.
 */
import OpenAI from "openai";
import { config } from "../config.js";

export type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;
export type ChatTool = OpenAI.Chat.Completions.ChatCompletionTool;

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: string;
  /** Provider data that must be sent back with the call (Gemini's thought_signature). */
  extra_content?: unknown;
}

export interface LlmResult {
  content: string;
  toolCalls: LlmToolCall[];
  usage: { input: number; output: number };
  model?: string;
}

export interface Llm {
  readonly model: string;
  chat(input: { messages: ChatMessage[]; tools: ChatTool[]; onText?: (delta: string) => void }): Promise<LlmResult>;
}

export class LlmNotConfiguredError extends Error {
  constructor() {
    super("Genie needs an LLM: set LLM_API_KEY (and optionally GEMINI_API_KEY / OPENROUTER_API_KEY) in .env");
  }
}

export class AllModelsBusyError extends Error {
  constructor(public retryInSeconds: number) {
    super(
      retryInSeconds > 3600
        ? "No model is available right now: every configured model failed or ran out of quota. Check the API keys in .env (GET /api/chat/models shows details)."
        : `All configured models are rate-limited right now. Try again in about ${retryInSeconds}s.`,
    );
  }
}

interface Provider {
  name: string;
  baseURL: string;
  apiKey: string;
  client: OpenAI;
}

interface Candidate {
  provider: Provider;
  model: string;
}

function estimateTokens(messages: ChatMessage[]): number {
  return Math.ceil(JSON.stringify(messages).length / 4);
}

/** Hides <think>…</think> blocks some models (e.g. Qwen3) put in content, across streamed chunks. */
class ThinkFilter {
  private inThink = false;
  private buf = "";
  push(delta: string): string {
    this.buf += delta;
    let out = "";
    while (this.buf) {
      if (this.inThink) {
        const end = this.buf.indexOf("</think>");
        if (end < 0) {
          this.buf = this.buf.slice(-8);
          return out;
        }
        this.buf = this.buf.slice(end + 8);
        this.inThink = false;
      } else {
        const start = this.buf.indexOf("<think>");
        if (start < 0) {
          // keep a possible partial "<think" tag for the next chunk
          const keep = this.buf.lastIndexOf("<");
          if (keep >= 0 && "<think>".startsWith(this.buf.slice(keep))) {
            out += this.buf.slice(0, keep);
            this.buf = this.buf.slice(keep);
          } else {
            out += this.buf;
            this.buf = "";
          }
          return out;
        }
        out += this.buf.slice(0, start);
        this.buf = this.buf.slice(start + 7);
        this.inThink = true;
      }
    }
    return out;
  }
  flush(): string {
    const rest = this.inThink ? "" : this.buf;
    this.buf = "";
    return rest;
  }
}

/**
 * Gemini 3+ rejects tool-call history without a thought_signature. Calls that
 * came from another provider (after a failover) get Google's documented
 * placeholder; other providers get the field stripped.
 */
function forProvider(provider: Provider, messages: ChatMessage[]): ChatMessage[] {
  const gemini = provider.name === "gemini";
  return messages.map((m) => {
    if (m.role !== "assistant" || !m.tool_calls?.length) return m;
    return {
      ...m,
      tool_calls: m.tool_calls.map((tc) => {
        const { extra_content, ...rest } = tc as typeof tc & { extra_content?: unknown };
        if (!gemini) return rest;
        return { ...rest, extra_content: extra_content ?? { google: { thought_signature: "skip_thought_signature_validator" } } };
      }),
    } as ChatMessage;
  });
}

async function streamOnce(c: Candidate, messages: ChatMessage[], tools: ChatTool[], onText?: (d: string) => void): Promise<LlmResult> {
  const stream = await c.provider.client.chat.completions.create({
    model: c.model,
    messages: forProvider(c.provider, messages),
    tools: tools.length ? tools : undefined,
    tool_choice: tools.length ? "auto" : undefined,
    temperature: 0.2,
    stream: true,
    stream_options: { include_usage: true },
  });
  let content = "";
  const filter = new ThinkFilter();
  const calls = new Map<number, LlmToolCall>();
  let usage: { input: number; output: number } | null = null;
  const emit = (t: string) => {
    if (!t) return;
    // gpt-oss likes narrow no-break spaces and non-breaking hyphens; plain ones render everywhere.
    t = t.replace(/[\u202f\u00a0\u2009\u2007]/g, " ").replace(/[\u2011\u2010]/g, "-");
    content += t;
    onText?.(t);
  };
  for await (const chunk of stream) {
    const ch = chunk as typeof chunk & { x_groq?: { usage?: OpenAI.CompletionUsage } };
    const u = ch.usage ?? ch.x_groq?.usage;
    if (u) usage = { input: u.prompt_tokens, output: u.completion_tokens };
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) continue;
    if (delta.content) emit(filter.push(delta.content));
    for (const tc of delta.tool_calls ?? []) {
      const idx = tc.index ?? calls.size;
      const cur = calls.get(idx) ?? { id: tc.id || `call_${idx}_${Date.now()}`, name: "", arguments: "" };
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) cur.name += tc.function.name;
      if (tc.function?.arguments) cur.arguments += tc.function.arguments;
      const extra = (tc as typeof tc & { extra_content?: unknown }).extra_content;
      if (extra) cur.extra_content = extra;
      calls.set(idx, cur);
    }
  }
  emit(filter.flush());
  return {
    content: content.trim(),
    toolCalls: [...calls.values()].filter((x) => x.name),
    usage: usage ?? { input: estimateTokens(messages), output: Math.ceil((content.length + JSON.stringify([...calls.values()]).length) / 4) },
    model: `${c.provider.name}:${c.model}`,
  };
}

/** Models on Groq that are known to do chat + tool calling, best first. */
const GROQ_PREFERENCE = [/gpt-oss-120b/, /llama-3\.3-70b/, /llama-4-maverick/, /kimi-k2/, /qwen3?.*(32b|27b|235b)/, /llama-4-scout/, /gpt-oss-20b/, /qwen/, /deepseek/];
const GROQ_EXCLUDE = /(guard|whisper|orpheus|tts|allam|playai|compound)/i;

export class FailoverLlm implements Llm {
  private candidates: Candidate[] | null = null;
  private discovering: Promise<Candidate[]> | null = null;
  private blockedUntil = new Map<string, number>();
  private lastModel = "none";

  constructor(private providers: Array<{ name: string; baseURL: string; apiKey: string; models: string[]; discover?: "groq" | "openrouter" | "gemini" }>) {
    if (!providers.length) throw new LlmNotConfiguredError();
  }

  get model() {
    return this.lastModel;
  }

  private async discover(): Promise<Candidate[]> {
    const out: Candidate[] = [];
    for (const p of this.providers) {
      const provider: Provider = { ...p, client: new OpenAI({ apiKey: p.apiKey, baseURL: p.baseURL, maxRetries: 0, timeout: 25_000 }) };
      let models = [...p.models];
      try {
        if (p.discover === "groq") {
          const list = (await provider.client.models.list()).data.map((m) => m.id).filter((id) => !GROQ_EXCLUDE.test(id));
          const ranked = list
            .map((id) => ({ id, rank: GROQ_PREFERENCE.findIndex((re) => re.test(id)) }))
            .filter((x) => x.rank >= 0)
            .sort((a, b) => a.rank - b.rank)
            .map((x) => x.id);
          models = [...new Set([...models.filter((m) => list.includes(m)), ...ranked])];
        } else if (p.discover === "gemini") {
          // Add the newest stable text Flash models after the aliases (no previews, TTS, image or audio models).
          const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(p.apiKey)}`, {
            signal: AbortSignal.timeout(8000),
          });
          const j = (await res.json()) as { models?: Array<{ name: string; supportedGenerationMethods?: string[] }> };
          const flash = (j.models ?? [])
            .map((m) => ({ id: m.name.replace(/^models\//, ""), gen: m.supportedGenerationMethods ?? [] }))
            .filter((m) => m.gen.includes("generateContent") && /^gemini-[\d.]+-flash(-lite)?$/.test(m.id))
            .map((m) => m.id)
            .sort((a, b) => parseFloat(b.slice(7)) - parseFloat(a.slice(7)) || a.length - b.length)
            .slice(0, 3);
          models = [...new Set([...models, ...flash])];
        } else if (p.discover === "openrouter" && !models.length) {
          const res = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(8000) });
          const j = (await res.json()) as { data: Array<{ id: string; pricing?: { prompt?: string; completion?: string }; supported_parameters?: string[]; context_length?: number }> };
          models = j.data
            .filter((m) => m.id.endsWith(":free") && m.supported_parameters?.includes("tools") && (m.context_length ?? 0) >= 32_000)
            .sort((a, b) => (b.context_length ?? 0) - (a.context_length ?? 0))
            .slice(0, 5)
            .map((m) => m.id);
        }
      } catch (err) {
        console.warn(`[llm] could not list models for ${p.name}: ${(err as Error).message}`);
      }
      for (const m of models) out.push({ provider, model: m });
    }
    if (!out.length) throw new LlmNotConfiguredError();
    console.log(`[llm] model chain: ${out.map((c) => `${c.provider.name}:${c.model}`).join(" → ")}`);
    return out;
  }

  private async chain(): Promise<Candidate[]> {
    if (this.candidates) return this.candidates;
    this.discovering ??= this.discover();
    this.candidates = await this.discovering;
    return this.candidates;
  }

  /** The current chain, for /api/llm/status and the README. */
  async describe() {
    const now = Date.now();
    return (await this.chain()).map((c) => {
      const key = `${c.provider.name}:${c.model}`;
      const until = this.blockedUntil.get(key) ?? 0;
      return { model: key, available: until <= now, ...(until > now ? { retry_in_s: Math.ceil((until - now) / 1000) } : {}) };
    });
  }

  async chat({ messages, tools, onText }: { messages: ChatMessage[]; tools: ChatTool[]; onText?: (d: string) => void }): Promise<LlmResult> {
    const chain = await this.chain();
    let lastErr: unknown = null;
    for (let round = 0; round < 3; round++) {
      for (const c of chain) {
        const key = `${c.provider.name}:${c.model}`;
        if ((this.blockedUntil.get(key) ?? 0) > Date.now()) continue;
        try {
          const res = await streamOnce(c, messages, tools, onText);
          this.lastModel = key;
          return res;
        } catch (err) {
          lastErr = err;
          const e = err as { status?: number; message?: string; headers?: Record<string, string> };
          const msg = String(e.message ?? "");
          const status = e.status;
          let blockMs: number;
          if (status === 429) {
            const ra = Number(e.headers?.["retry-after"]);
            const daily = /per day|RPD|TPD|daily/i.test(msg);
            blockMs = daily ? 60 * 60_000 : (Number.isFinite(ra) && ra > 0 ? ra : 20) * 1000;
          } else if (status === 401 || status === 403) {
            blockMs = 6 * 60 * 60_000;
          } else if (status === 404 || (status === 400 && /model.*(not found|does not exist|decommission|no longer available|not supported)/i.test(msg))) {
            blockMs = 6 * 60 * 60_000;
          } else if (/Failed to parse tool call|tool_use_failed|failed_generation/i.test(msg)) {
            blockMs = 0; // the model produced bad tool JSON once; the next candidate (or a retry) usually works
          } else if (status === 413 || (status === 400 && /context|too long|maximum/i.test(msg))) {
            blockMs = 5 * 60_000;
          } else {
            blockMs = 30_000; // 5xx, timeouts, network
          }
          this.blockedUntil.set(key, Date.now() + blockMs);
          console.warn(`[llm] ${key} failed (${status ?? "network"}): ${msg.slice(0, 140)}; skipping it for ${Math.round(blockMs / 1000)}s`);
        }
      }
      // Everything is cooling down: wait for the soonest one if it is close, otherwise give up.
      const soonest = Math.min(...chain.map((c) => this.blockedUntil.get(`${c.provider.name}:${c.model}`) ?? 0));
      const wait = soonest - Date.now();
      if (wait > 35_000) throw new AllModelsBusyError(Math.ceil(wait / 1000));
      if (wait > 0) await new Promise((r) => setTimeout(r, wait + 250));
    }
    throw lastErr ?? new AllModelsBusyError(30);
  }
}

function list(env: string | undefined): string[] {
  return (env ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function buildDefaultLlm(): FailoverLlm {
  const providers: ConstructorParameters<typeof FailoverLlm>[0] = [];
  const l = config.llm;
  if (l.apiKey) {
    providers.push({
      name: /groq\.com/.test(l.baseUrl) ? "groq" : /generativelanguage/.test(l.baseUrl) ? "gemini" : /openrouter/.test(l.baseUrl) ? "openrouter" : "primary",
      baseURL: l.baseUrl,
      apiKey: l.apiKey,
      models: [l.model, ...list(process.env.LLM_FALLBACK_MODELS)],
      discover: /groq\.com/.test(l.baseUrl) && process.env.LLM_DISCOVER_MODELS !== "false" ? "groq" : undefined,
    });
  }
  if (process.env.GEMINI_API_KEY) {
    providers.push({
      name: "gemini",
      baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
      apiKey: process.env.GEMINI_API_KEY,
      // The "-latest" aliases follow Google's current Flash models, so retired versions don't break us.
      models: list(process.env.GEMINI_MODELS).length ? list(process.env.GEMINI_MODELS) : ["gemini-flash-latest", "gemini-flash-lite-latest"],
      discover: list(process.env.GEMINI_MODELS).length ? undefined : "gemini",
    });
  }
  if (process.env.OPENROUTER_API_KEY) {
    providers.push({
      name: "openrouter",
      baseURL: "https://openrouter.ai/api/v1",
      apiKey: process.env.OPENROUTER_API_KEY,
      models: list(process.env.OPENROUTER_MODELS),
      discover: "openrouter",
    });
  }
  return new FailoverLlm(providers);
}

let defaultLlm: FailoverLlm | null = null;
export function getDefaultLlm(): FailoverLlm {
  if (!defaultLlm) defaultLlm = buildDefaultLlm();
  return defaultLlm;
}

/**
 * Cost at each model's paid list price (USD per 1M tokens), so the eval can
 * report what the run would cost on a paid tier. On free tiers the actual
 * charge is $0. Unknown models use LLM_PRICE_*_PER_M.
 */
const PRICES: Array<[RegExp, number, number]> = [
  [/gpt-oss-120b/, 0.15, 0.6],
  [/gpt-oss-20b/, 0.075, 0.3],
  [/llama-3\.3-70b/, 0.59, 0.79],
  [/qwen/, 0.29, 0.59],
  [/gemini-2\.5-flash-lite/, 0.1, 0.4],
  [/gemini-2\.5-flash/, 0.3, 2.5],
  [/gemini-2\.0-flash/, 0.1, 0.4],
  [/:free$/, 0, 0],
];

export function costUsd(usage: { input: number; output: number }, model = ""): number {
  const hit = PRICES.find(([re]) => re.test(model));
  const [inP, outP] = hit ? [hit[1], hit[2]] : [config.llm.priceInputPerM, config.llm.priceOutputPerM];
  return (usage.input * inP + usage.output * outP) / 1_000_000;
}
