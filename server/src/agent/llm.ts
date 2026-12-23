/**
 * Provider-agnostic LLM client: any OpenAI-compatible endpoint with tool
 * calling (Groq, Gemini, OpenRouter, OpenAI). Streams text deltas and
 * assembles streamed tool calls.
 */
import OpenAI from "openai";
import { config } from "../config.js";

export type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;
export type ChatTool = OpenAI.Chat.Completions.ChatCompletionTool;

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface LlmResult {
  content: string;
  toolCalls: LlmToolCall[];
  usage: { input: number; output: number };
}

export interface Llm {
  readonly model: string;
  chat(input: { messages: ChatMessage[]; tools: ChatTool[]; onText?: (delta: string) => void }): Promise<LlmResult>;
}

export class LlmNotConfiguredError extends Error {
  constructor() {
    super("Genie needs an LLM: set LLM_API_KEY (and optionally LLM_BASE_URL / LLM_MODEL) in .env");
  }
}

function estimateTokens(messages: ChatMessage[]): number {
  return Math.ceil(JSON.stringify(messages).length / 4);
}

export class OpenAICompatibleLlm implements Llm {
  private client: OpenAI;
  constructor(
    readonly model = config.llm.model,
    apiKey = config.llm.apiKey,
    baseURL = config.llm.baseUrl,
  ) {
    if (!apiKey) throw new LlmNotConfiguredError();
    this.client = new OpenAI({ apiKey, baseURL, maxRetries: 0, timeout: 60_000 });
  }

  async chat({ messages, tools, onText }: { messages: ChatMessage[]; tools: ChatTool[]; onText?: (d: string) => void }): Promise<LlmResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.once(messages, tools, onText);
      } catch (err) {
        const status = (err as { status?: number }).status;
        const retryable = status === 429 || (status !== undefined && status >= 500);
        if (!retryable || attempt >= 6) throw err;
        const retryAfter = Number((err as { headers?: Record<string, string> }).headers?.["retry-after"]);
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1500 * 2 ** attempt;
        await new Promise((r) => setTimeout(r, Math.min(wait + 500, 30_000)));
      }
    }
  }

  private async once(messages: ChatMessage[], tools: ChatTool[], onText?: (d: string) => void): Promise<LlmResult> {
    const stream = await this.client.chat.completions.create({
      model: this.model,
      messages,
      tools: tools.length ? tools : undefined,
      tool_choice: tools.length ? "auto" : undefined,
      temperature: 0.2,
      stream: true,
      stream_options: { include_usage: true },
    });
    let content = "";
    const calls = new Map<number, LlmToolCall>();
    let usage: { input: number; output: number } | null = null;
    for await (const chunk of stream) {
      const c = chunk as typeof chunk & { x_groq?: { usage?: OpenAI.CompletionUsage } };
      const u = c.usage ?? c.x_groq?.usage;
      if (u) usage = { input: u.prompt_tokens, output: u.completion_tokens };
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        content += delta.content;
        onText?.(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const idx = tc.index ?? calls.size;
        const cur = calls.get(idx) ?? { id: tc.id ?? `call_${idx}_${Date.now()}`, name: "", arguments: "" };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.arguments += tc.function.arguments;
        calls.set(idx, cur);
      }
    }
    return {
      content,
      toolCalls: [...calls.values()].filter((c) => c.name),
      usage: usage ?? { input: estimateTokens(messages), output: Math.ceil((content.length + JSON.stringify([...calls.values()]).length) / 4) },
    };
  }
}

let defaultLlm: Llm | null = null;
export function getDefaultLlm(): Llm {
  if (!defaultLlm) defaultLlm = new OpenAICompatibleLlm();
  return defaultLlm;
}

export function costUsd(usage: { input: number; output: number }): number {
  return (usage.input * config.llm.priceInputPerM + usage.output * config.llm.priceOutputPerM) / 1_000_000;
}
