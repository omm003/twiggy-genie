/**
 * Remote MCP endpoint (Streamable HTTP, stateless). Every request must carry
 * `Authorization: Bearer <twiggy token>`; the token decides which user's cart
 * and orders the tools operate on.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { verifyToken } from "../services/users.js";
import { createMcpServer } from "./server.js";

const FAR_FUTURE = 4102444800; // 2100-01-01, for tokens without an expiry

export async function verifyAccessToken(token: string): Promise<AuthInfo> {
  const info = await verifyToken(token);
  if (!info) throw new InvalidTokenError("Invalid, revoked or expired Twiggy token");
  return {
    token,
    clientId: info.user.id,
    scopes: ["twiggy:order"],
    expiresAt: info.expires_at ? Math.floor(new Date(info.expires_at).getTime() / 1000) : FAR_FUTURE,
    extra: { userId: info.user.id, kind: info.kind },
  };
}

function cors(req: Request, res: Response, next: NextFunction) {
  // Bearer tokens, no cookies: a wildcard origin is safe and lets browser-based clients connect.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID");
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id, WWW-Authenticate");
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
}

function methodNotAllowed(_req: Request, res: Response) {
  res.status(405).set("Allow", "POST").json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed. This server is stateless: send JSON-RPC with POST." },
    id: null,
  });
}

export function mcpRouter() {
  const r = Router();
  r.use(cors);
  const auth = requireBearerAuth({ verifier: { verifyAccessToken } });

  r.post("/", auth, async (req, res) => {
    const userId = String(req.auth!.extra!.userId);
    const server = createMcpServer(userId);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("[mcp]", err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });
  r.get("/", auth, methodNotAllowed);
  r.delete("/", auth, methodNotAllowed);
  return r;
}
