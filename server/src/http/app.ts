import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { ZodError } from "zod";
import { AppError } from "../domain/errors.js";
import { apiRouter } from "./api.js";
import { mcpRouter } from "../mcp/http.js";
import { chatRouter } from "./chat.js";

const WEB_DIST = fileURLToPath(new URL("../../../dist/", import.meta.url));

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          "default-src": ["'self'"],
          "script-src": ["'self'"],
          "style-src": ["'self'", "'unsafe-inline'"],
          "img-src": ["'self'", "data:"],
          "connect-src": ["'self'"],
          "media-src": ["'self'", "blob:"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", (_req, res) => res.json({ ok: true }));
  app.use("/api/chat", chatRouter());
  app.use("/api", apiRouter());
  app.use("/mcp", mcpRouter());

  if (existsSync(WEB_DIST)) {
    app.use(express.static(WEB_DIST, { index: false, maxAge: "1h" }));
    app.get(/^\/(?!api|mcp|health).*/, (_req, res) => res.sendFile(WEB_DIST + "index.html"));
  }

  app.use((_req, res) => {
    res.status(404).json({ error: { code: "NOT_FOUND", message: "Not found" } });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) return res.status(err.status).json(err.toJSON());
    if (err instanceof ZodError) {
      return res.status(400).json({
        error: { code: "VALIDATION", message: "Invalid request", details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) },
      });
    }
    if ((err as { type?: string }).type === "entity.parse.failed") {
      return res.status(400).json({ error: { code: "VALIDATION", message: "Body must be valid JSON" } });
    }
    console.error(err);
    res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong" } });
  });

  return app;
}
