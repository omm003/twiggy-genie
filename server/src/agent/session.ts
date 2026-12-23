/**
 * Per-conversation state that Genie's code (not the model) owns: the pending
 * preview and its confirmation id, whether the ₹2,000 second confirmation was
 * asked, and constraints the user stated in chat.
 */
import type OpenAI from "openai";
import type { Allergen, Diet } from "../domain/diet.js";

export interface PendingPreview {
  confirmation_id: string;
  total: number;
  high_value: boolean;
  restaurant_name: string;
  expires_at: string;
}

export interface Session {
  id: string;
  userId: string;
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  pending: PendingPreview | null;
  /** True only when Genie's last reply ended on the order summary (or the ₹2,000 re-ask), i.e. a yes now means "place it". */
  awaitingYes: boolean;
  highValueAsked: boolean;
  avoid: Allergen[];
  diet?: Diet;
  maxTotal?: number;
  maxEta?: number;
  updatedAt: number;
}

const sessions = new Map<string, Session>();
const TTL_MS = 6 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;

export function getSession(userId: string, conversationId: string): Session {
  const key = `${userId}:${conversationId}`;
  let s = sessions.get(key);
  if (!s) {
    if (sessions.size >= MAX_SESSIONS) prune(true);
    s = { id: conversationId, userId, messages: [], pending: null, awaitingYes: false, highValueAsked: false, avoid: [], updatedAt: Date.now() };
    sessions.set(key, s);
  }
  s.updatedAt = Date.now();
  return s;
}

export function resetSession(userId: string, conversationId: string) {
  sessions.delete(`${userId}:${conversationId}`);
}

function prune(force = false) {
  const cutoff = Date.now() - TTL_MS;
  for (const [k, s] of sessions) if (s.updatedAt < cutoff) sessions.delete(k);
  if (force && sessions.size >= MAX_SESSIONS) {
    const oldest = [...sessions.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt).slice(0, 500);
    for (const [k] of oldest) sessions.delete(k);
  }
}
setInterval(() => prune(), 10 * 60_000).unref();
