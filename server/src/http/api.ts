import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { config } from "../config.js";
import { AppError } from "../domain/errors.js";
import * as s from "../schemas.js";
import { getMenu, searchRestaurants } from "../services/catalog.js";
import { addToCart, clearCart, updateCartItem, viewCart } from "../services/cart.js";
import { cancelOrder, listOrders, orderEvents, placeOrder, previewOrder, trackOrder, type OrderEvent } from "../services/orders.js";
import {
  createUser,
  issueToken,
  listTokens,
  publicProfile,
  revokeToken,
  revokeTokenByPrefix,
  updateProfile,
  verifyPassword,
} from "../services/users.js";
import { requireUser, user } from "./auth.js";
import { z } from "zod";
import { getUsual } from "../services/memory.js";
import { getSuggestions } from "../services/suggestions.js";
import { addGroupItem, createGroup, getGroupView, mergeGroup, removeGroupItem } from "../services/groups.js";
import { withShareUrl } from "../mcp/server.js";

const authLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false });
const evalLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-7", legacyHeaders: false });

export function apiRouter() {
  const r = Router();

  // ---- Auth ----
  r.post("/auth/signup", authLimiter, async (req, res) => {
    const body = s.signupSchema.parse(req.body);
    const u = await createUser(body);
    const { token } = await issueToken(u.id, "session", "web");
    res.status(201).json({ token, user: publicProfile(u) });
  });

  r.post("/auth/login", authLimiter, async (req, res) => {
    const body = s.loginSchema.parse(req.body);
    const u = await verifyPassword(body.email, body.password);
    const { token } = await issueToken(u.id, "session", "web");
    res.json({ token, user: publicProfile(u) });
  });

  r.post("/auth/logout", requireUser, async (req, res) => {
    await revokeToken(req.bearer!);
    res.status(204).end();
  });

  /**
   * Graders' contract: create a fresh user with this profile and return a
   * bearer token usable on /mcp. Disable with EVAL_TOKEN_ENABLED=false.
   */
  r.post("/eval/token", evalLimiter, async (req, res) => {
    if (!config.evalTokenEnabled) throw new AppError("FORBIDDEN", "Eval tokens are disabled on this deployment.");
    const body = s.evalTokenSchema.parse(req.body ?? {});
    const u = await createUser({ ...body, name: body.name ?? "Eval user", is_eval: true });
    const { token, expires_at } = await issueToken(u.id, "eval", "eval", 7);
    res.status(201).json({
      token,
      user_id: u.id,
      profile: publicProfile(u),
      expires_at,
      mcp_url: `${config.publicUrl}/mcp`,
    });
  });

  // ---- Profile and MCP tokens ----
  r.get("/me", requireUser, (req, res) => {
    res.json({ user: publicProfile(user(req)) });
  });

  r.patch("/me", requireUser, async (req, res) => {
    const body = s.profileSchema.parse(req.body);
    res.json({ user: publicProfile(await updateProfile(user(req).id, body)) });
  });

  r.get("/tokens", requireUser, async (req, res) => {
    res.json({ tokens: await listTokens(user(req).id) });
  });

  r.post("/tokens", requireUser, async (req, res) => {
    const label = typeof req.body?.label === "string" ? req.body.label : "MCP client";
    const { token, expires_at } = await issueToken(user(req).id, "mcp", label, 90);
    res.status(201).json({ token, expires_at, mcp_url: `${config.publicUrl}/mcp` });
  });

  r.delete("/tokens/:prefix", requireUser, async (req, res) => {
    const n = await revokeTokenByPrefix(user(req).id, String(req.params.prefix));
    if (!n) throw new AppError("NOT_FOUND", "No such token.");
    res.status(204).end();
  });

  // ---- Catalogue ----
  r.get("/restaurants", requireUser, async (req, res) => {
    const q = req.query;
    const num = (v: unknown) => (v === undefined || v === "" ? undefined : Number(v));
    const filters = s.searchSchema.parse({
      query: q.query,
      cuisine: q.cuisine,
      city: q.city,
      veg_only: q.veg_only === undefined ? undefined : q.veg_only === "true",
      max_price: num(q.max_price),
      min_rating: num(q.min_rating),
      max_eta_minutes: num(q.max_eta_minutes),
      min_spice: num(q.min_spice),
      max_spice: num(q.max_spice),
      avoid_allergens: typeof q.avoid_allergens === "string" ? q.avoid_allergens.split(",").filter(Boolean) : undefined,
      include_closed: q.include_closed === "true" ? true : undefined,
      sort: q.sort,
      limit: num(q.limit),
    });
    res.json(await searchRestaurants(user(req), filters));
  });

  r.get("/restaurants/:id/menu", requireUser, async (req, res) => {
    const input = s.menuSchema.parse({
      restaurant_id: req.params.id,
      suitable_only: req.query.suitable_only === "true" ? true : undefined,
    });
    res.json(await getMenu(user(req), input.restaurant_id, input));
  });

  // ---- Cart ----
  r.get("/cart", requireUser, async (req, res) => {
    res.json(await viewCart(user(req)));
  });
  r.post("/cart/items", requireUser, async (req, res) => {
    res.json(await addToCart(user(req), s.addToCartSchema.parse(req.body)));
  });
  r.patch("/cart/items/:dishId", requireUser, async (req, res) => {
    const input = s.updateCartItemSchema.parse({ dish_id: req.params.dishId, quantity: req.body?.quantity });
    res.json(await updateCartItem(user(req), input));
  });
  r.delete("/cart", requireUser, async (req, res) => {
    res.json(await clearCart(user(req)));
  });

  // ---- Orders ----
  r.post("/orders/preview", requireUser, async (req, res) => {
    res.json(await previewOrder(user(req)));
  });
  r.post("/orders", requireUser, async (req, res) => {
    res.status(201).json(await placeOrder(user(req), s.placeOrderSchema.parse(req.body)));
  });
  r.get("/orders", requireUser, async (req, res) => {
    res.json({ orders: await listOrders(user(req), Number(req.query.limit ?? 10)) });
  });

  /** Live order status (SSE). The client reads it with fetch so the token stays in a header. */
  r.get("/orders/events", requireUser, (req, res) => {
    const me = user(req);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`event: ready\ndata: {}\n\n`);
    const onStatus = (e: OrderEvent) => {
      if (e.user_id !== me.id) return;
      res.write(`event: status\ndata: ${JSON.stringify({ order_id: e.order_id, status: e.status, at: e.at })}\n\n`);
    };
    orderEvents.on("status", onStatus);
    const ping = setInterval(() => res.write(`: ping\n\n`), 15_000);
    req.on("close", () => {
      clearInterval(ping);
      orderEvents.off("status", onStatus);
    });
  });

  r.get("/orders/:id", requireUser, async (req, res) => {
    res.json(await trackOrder(user(req), String(req.params.id)));
  });
  r.post("/orders/:id/cancel", requireUser, async (req, res) => {
    res.json(await cancelOrder(user(req), { order_id: String(req.params.id), reason: req.body?.reason }));
  });

  // ---- Memory and suggestions ----
  r.get("/usual", requireUser, async (req, res) => {
    res.json(await getUsual(user(req)));
  });
  r.get("/suggestions", requireUser, async (req, res) => {
    res.json(await getSuggestions(user(req)));
  });

  // ---- Group orders: the share code is the capability for guests ----
  const groupLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: "draft-7", legacyHeaders: false });
  r.post("/groups", requireUser, async (req, res) => {
    const { restaurant_id } = z.object({ restaurant_id: s.restaurantId }).parse(req.body);
    res.status(201).json(withShareUrl(await createGroup(user(req), restaurant_id)));
  });
  r.get("/groups/:code", groupLimiter, async (req, res) => {
    res.json(withShareUrl(await getGroupView(String(req.params.code))));
  });
  r.post("/groups/:code/items", groupLimiter, async (req, res) => {
    const body = z
      .object({ guest_name: z.string().min(1).max(40), dish_id: s.dishId, quantity: z.number().int().min(1).max(10).optional(), guest_allergens: s.allergenList.optional() })
      .parse(req.body);
    res.json(withShareUrl(await addGroupItem(String(req.params.code), body)));
  });
  r.delete("/groups/:code/items/:id", groupLimiter, async (req, res) => {
    const guest = z.string().min(1).max(40).parse(req.query.guest_name);
    res.json(withShareUrl(await removeGroupItem(String(req.params.code), Number(req.params.id), guest)));
  });
  r.post("/groups/:code/checkout", requireUser, async (req, res) => {
    res.json(await mergeGroup(user(req), String(req.params.code)));
  });

  return r;
}
