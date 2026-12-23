import { Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { z } from "zod";
import { runTurn, type GenieEvent } from "../agent/genie.js";
import { AllModelsBusyError, LlmNotConfiguredError, getDefaultLlm } from "../agent/llm.js";
import { resetSession } from "../agent/session.js";
import { requireUser, user } from "./auth.js";

const chatSchema = z.object({
  conversation_id: z.string().min(1).max(64).regex(/^[\w-]+$/),
  message: z.string().trim().min(1).max(2000),
});

/** Genie chat. Streams GenieEvents as SSE: text deltas, tool calls/results, cart, preview, order, done. */
export function chatRouter() {
  const r = Router();
  const limiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false, keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? "") });

  r.post("/", requireUser, limiter, async (req, res) => {
    const body = chatSchema.parse(req.body);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (e: GenieEvent | { type: "error"; message: string }) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    try {
      await runTurn({ user: user(req), conversationId: body.conversation_id, text: body.message, emit: send });
    } catch (err) {
      console.error("[genie]", err);
      send({
        type: "error",
        message:
          err instanceof LlmNotConfiguredError || err instanceof AllModelsBusyError
            ? err.message
            : (err as { status?: number }).status === 429
              ? "Genie is over the model provider's rate limit (free tier). Please wait a few seconds and try again."
              : "Genie hit a problem talking to the model. Please try again.",
      });
    }
    res.end();
  });

  r.get("/models", requireUser, async (_req, res) => {
    try {
      res.json({ chain: await getDefaultLlm().describe() });
    } catch (err) {
      res.json({ chain: [], error: (err as Error).message });
    }
  });

  r.post("/reset", requireUser, (req, res) => {
    const id = z.string().min(1).max(64).parse(req.body?.conversation_id);
    resetSession(user(req).id, id);
    res.status(204).end();
  });

  return r;
}
