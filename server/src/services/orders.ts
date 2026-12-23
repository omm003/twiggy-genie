import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { db } from "../db/index.js";
import { config } from "../config.js";
import { AppError } from "../domain/errors.js";
import { cartHash, clearCart, viewCart, type CartView } from "./cart.js";
import { getRestaurant, isOpenNow } from "./catalog.js";
import type { User } from "./users.js";

export const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof LIFECYCLE)[number] | "CANCELLED";
export const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];
const TERMINAL: OrderStatus[] = ["DELIVERED", "CANCELLED"];

export interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  confirmation_id: string;
  items: Array<{ dish_id: string; name: string; quantity: number; price: number; line_total: number }>;
  subtotal: number;
  delivery_fee: number;
  total: number;
  delivery_address: { line: string; city: string; lat: number; lng: number };
  eta_minutes: number;
  status: OrderStatus;
  status_changed_at: Date;
  placed_at: Date;
  cancel_reason: string | null;
}

interface ConfirmationRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  cart_hash: string;
  total: number;
  high_value: boolean;
  expires_at: Date;
  used_at: Date | null;
  invalidated_at: Date | null;
}

/** Status changes are published here; the SSE endpoint and Genie's chat stream subscribe. */
export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(1000);
export interface OrderEvent {
  order_id: string;
  user_id: string;
  status: OrderStatus;
  at: string;
}

const ID_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function orderId() {
  const bytes = randomBytes(8);
  return "TW-" + [...bytes].map((b) => ID_ALPHABET[b % ID_ALPHABET.length]).join("");
}

function snapshotItems(cart: CartView) {
  return cart.items.map((i) => ({ dish_id: i.id, name: i.name, quantity: i.quantity, price: i.price, line_total: i.line_total }));
}

function assertOrderable(cart: CartView) {
  if (!cart.restaurant || cart.items.length === 0) {
    throw new AppError("CART_EMPTY", "Your cart is empty. Add dishes with add_to_cart first.");
  }
  if (!cart.restaurant.is_open) {
    throw new AppError("RESTAURANT_CLOSED", `${cart.restaurant.name} is closed right now and cannot take orders.`);
  }
  const bad = cart.items.filter((i) => !i.suitable_for_you);
  if (bad.length) {
    const allergen = bad.some((b) => (b.unsuitable_reasons ?? []).some((r) => r.includes("contains")));
    throw new AppError(
      allergen ? "ALLERGEN_VIOLATION" : "DIET_VIOLATION",
      `These items do not fit your profile and must be removed first: ${bad.map((b) => `${b.name} (${b.id})`).join(", ")}.`,
      { items: bad.map((b) => ({ id: b.id, reasons: b.unsuitable_reasons })) },
    );
  }
}

export async function previewOrder(user: User) {
  return db().tx(async (q) => {
    const cart = await viewCart(user, q);
    assertOrderable(cart);
    const restaurantId = cart.restaurant!.id;
    const hash = cartHash(user, restaurantId, cart.items);
    const high_value = cart.total > config.highValueThreshold;
    const id = "cnf_" + randomBytes(18).toString("base64url");
    const expires_at = new Date(Date.now() + config.confirmationTtlSeconds * 1000);

    // Only the latest preview is valid: older, unused ids for this user stop working.
    await q.query(
      "UPDATE confirmations SET invalidated_at = now() WHERE user_id = $1 AND used_at IS NULL AND invalidated_at IS NULL",
      [user.id],
    );
    const items = snapshotItems(cart);
    await q.query(
      `INSERT INTO confirmations (id, user_id, restaurant_id, cart_hash, snapshot, total, high_value, expires_at)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)`,
      [id, user.id, restaurantId, hash, JSON.stringify({ items, total: cart.total }), cart.total, high_value, expires_at],
    );
    return {
      confirmation_id: id,
      expires_at: expires_at.toISOString(),
      expires_in_seconds: config.confirmationTtlSeconds,
      restaurant: { id: restaurantId, name: cart.restaurant!.name },
      items,
      subtotal: cart.subtotal,
      delivery_fee: cart.delivery_fee,
      total: cart.total,
      eta_minutes: cart.eta_minutes!,
      delivery_address: { line: user.address_line, city: user.city },
      budget: user.budget,
      over_budget: cart.total > user.budget,
      requires_high_value_confirmation: high_value,
      warnings: cart.warnings,
      next_step: high_value
        ? `Total is above ₹${config.highValueThreshold}. Show this summary, ask the user to confirm the amount explicitly a second time, then call place_order with confirmation_id and high_value_confirmed: true.`
        : "Show this summary to the user and ask them to confirm. Call place_order with this confirmation_id only after they say yes.",
    };
  });
}

export async function placeOrder(user: User, input: { confirmation_id: string; high_value_confirmed?: boolean }) {
  const confirmationId = (input.confirmation_id ?? "").trim();
  if (!confirmationId) {
    throw new AppError("CONFIRMATION_REQUIRED", "place_order needs the confirmation_id returned by preview_order.");
  }
  const result = await db().tx(async (q) => {
    const rows = await q.query<ConfirmationRow>("SELECT * FROM confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE", [
      confirmationId,
      user.id,
    ]);
    const c = rows[0];
    // Unknown id and another user's id get the same answer, so ids cannot be probed.
    if (!c) throw new AppError("CONFIRMATION_INVALID", "This confirmation id is not valid. Call preview_order to get a new one.");
    if (c.used_at) {
      const existing = await q.query<{ id: string }>("SELECT id FROM orders WHERE confirmation_id = $1", [c.id]);
      throw new AppError("CONFIRMATION_USED", "This confirmation id was already used to place an order.", { order_id: existing[0]?.id });
    }
    if (c.invalidated_at) {
      throw new AppError("CONFIRMATION_INVALID", "This confirmation id was replaced by a newer preview or the cart changed. Call preview_order again.");
    }
    if (new Date(c.expires_at).getTime() <= Date.now()) {
      throw new AppError("CONFIRMATION_EXPIRED", "This confirmation id has expired. Call preview_order again and re-confirm with the user.");
    }
    const cart = await viewCart(user, q);
    if (!cart.restaurant || cartHash(user, cart.restaurant.id, cart.items) !== c.cart_hash) {
      await q.query("UPDATE confirmations SET invalidated_at = now() WHERE id = $1", [c.id]);
      return { error: new AppError("CART_CHANGED", "The cart or delivery details changed after preview. Call preview_order again and re-confirm with the user.") };
    }
    assertOrderable(cart);
    const restaurant = await getRestaurant(cart.restaurant.id);
    if (!isOpenNow(restaurant)) throw new AppError("RESTAURANT_CLOSED", `${restaurant.name} is closed right now.`);
    if (c.high_value && input.high_value_confirmed !== true) {
      throw new AppError(
        "HIGH_VALUE_CONFIRMATION_REQUIRED",
        `This order is ₹${c.total}, above ₹${config.highValueThreshold}. Ask the user to confirm the amount again, then retry with high_value_confirmed: true.`,
        { total: c.total, threshold: config.highValueThreshold },
      );
    }

    const used = await q.query("UPDATE confirmations SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id", [c.id]);
    if (!used[0]) throw new AppError("CONFIRMATION_USED", "This confirmation id was already used.");

    const id = orderId();
    const address = { line: user.address_line, city: user.city, lat: user.lat, lng: user.lng };
    const orders = await q.query<OrderRow>(
      `INSERT INTO orders (id, user_id, restaurant_id, confirmation_id, items, subtotal, delivery_fee, total, delivery_address, eta_minutes, status)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9::jsonb,$10,'PLACED') RETURNING *`,
      [id, user.id, cart.restaurant.id, c.id, JSON.stringify(snapshotItems(cart)), cart.subtotal, cart.delivery_fee, cart.total, JSON.stringify(address), cart.eta_minutes],
    );
    await q.query("INSERT INTO order_events (order_id, status) VALUES ($1, 'PLACED')", [id]);
    await clearCart(user, q);
    return { order: orders[0], restaurantName: restaurant.name };
  });
  if ("error" in result) throw result.error;
  publish(result.order, "PLACED", new Date(result.order.placed_at));
  return orderView(result.order, result.restaurantName);
}

function publish(order: Pick<OrderRow, "id" | "user_id">, status: OrderStatus, at: Date) {
  orderEvents.emit("status", { order_id: order.id, user_id: order.user_id, status, at: at.toISOString() } satisfies OrderEvent);
}

/**
 * Order-status simulator. Each status lasts SIM_STAGE_SECONDS. Progress is
 * computed from timestamps, so it is correct after restarts and works whether
 * it is driven by the background ticker or by a read.
 */
export async function advanceOrder(order: OrderRow, now = Date.now()): Promise<OrderRow> {
  if (TERMINAL.includes(order.status)) return order;
  const stageMs = config.simStageSeconds * 1000;
  let idx = LIFECYCLE.indexOf(order.status as (typeof LIFECYCLE)[number]);
  let changedAt = new Date(order.status_changed_at).getTime();
  const transitions: Array<{ status: OrderStatus; at: Date }> = [];
  while (idx < LIFECYCLE.length - 1 && now - changedAt >= stageMs) {
    idx++;
    changedAt += stageMs;
    transitions.push({ status: LIFECYCLE[idx], at: new Date(changedAt) });
  }
  if (!transitions.length) return order;
  const last = transitions[transitions.length - 1];
  const updated = await db().tx(async (q) => {
    // Guard on the old status so two concurrent advancers cannot double-write.
    const rows = await q.query<OrderRow>(
      "UPDATE orders SET status = $2, status_changed_at = $3 WHERE id = $1 AND status = $4 RETURNING *",
      [order.id, last.status, last.at, order.status],
    );
    if (!rows[0]) return null;
    for (const t of transitions) {
      await q.query("INSERT INTO order_events (order_id, status, at) VALUES ($1,$2,$3)", [order.id, t.status, t.at]);
    }
    return rows[0];
  });
  if (!updated) return (await db().query<OrderRow>("SELECT * FROM orders WHERE id = $1", [order.id]))[0];
  for (const t of transitions) publish(order, t.status, t.at);
  return updated;
}

let ticker: NodeJS.Timeout | null = null;
export function startSimulator(intervalMs = 2000) {
  if (ticker) return;
  ticker = setInterval(async () => {
    try {
      const due = await db().query<OrderRow>(
        `SELECT * FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED')
         AND status_changed_at <= now() - ($1 || ' seconds')::interval LIMIT 200`,
        [String(config.simStageSeconds)],
      );
      for (const o of due) await advanceOrder(o);
    } catch (err) {
      console.error("[simulator]", err);
    }
  }, intervalMs);
  ticker.unref();
}
export function stopSimulator() {
  if (ticker) clearInterval(ticker);
  ticker = null;
}

async function loadOrder(user: User, orderId?: string): Promise<OrderRow> {
  const rows = orderId
    ? await db().query<OrderRow>("SELECT * FROM orders WHERE id = $1 AND user_id = $2", [orderId.trim().toUpperCase(), user.id])
    : await db().query<OrderRow>("SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 1", [user.id]);
  if (!rows[0]) throw new AppError("NOT_FOUND", orderId ? `No order ${orderId} on your account.` : "You have no orders yet.");
  return advanceOrder(rows[0]);
}

async function orderView(o: OrderRow, restaurantName?: string) {
  const events = await db().query<{ status: OrderStatus; at: Date }>(
    "SELECT status, at FROM order_events WHERE order_id = $1 ORDER BY at, id",
    [o.id],
  );
  const name = restaurantName ?? (await getRestaurant(o.restaurant_id)).name;
  const placed = new Date(o.placed_at);
  return {
    order_id: o.id,
    status: o.status,
    restaurant: { id: o.restaurant_id, name },
    items: o.items,
    subtotal: o.subtotal,
    delivery_fee: o.delivery_fee,
    total: o.total,
    delivery_address: { line: o.delivery_address.line, city: o.delivery_address.city },
    eta_minutes: o.eta_minutes,
    estimated_delivery_at: new Date(placed.getTime() + o.eta_minutes * 60_000).toISOString(),
    placed_at: placed.toISOString(),
    timeline: events.map((e) => ({ status: e.status, at: new Date(e.at).toISOString() })),
    can_cancel: CANCELLABLE.includes(o.status),
    ...(o.cancel_reason ? { cancel_reason: o.cancel_reason } : {}),
    simulation: { seconds_per_stage: config.simStageSeconds },
  };
}

export type OrderView = Awaited<ReturnType<typeof orderView>>;

export async function trackOrder(user: User, orderId?: string) {
  return orderView(await loadOrder(user, orderId));
}

export async function cancelOrder(user: User, input: { order_id: string; reason?: string }) {
  const o = await loadOrder(user, input.order_id);
  if (!CANCELLABLE.includes(o.status)) {
    throw new AppError(
      "CANCEL_NOT_ALLOWED",
      o.status === "CANCELLED"
        ? "This order is already cancelled."
        : `This order is ${o.status} and can no longer be cancelled. Orders can be cancelled while PLACED or ACCEPTED.`,
      { status: o.status },
    );
  }
  const rows = await db().query<OrderRow>(
    `UPDATE orders SET status = 'CANCELLED', status_changed_at = now(), cancel_reason = $3
     WHERE id = $1 AND user_id = $2 AND status = ANY($4::text[]) RETURNING *`,
    [o.id, user.id, (input.reason ?? "Cancelled by user").slice(0, 200), CANCELLABLE],
  );
  if (!rows[0]) throw new AppError("CANCEL_NOT_ALLOWED", "The order moved on before it could be cancelled.");
  await db().query("INSERT INTO order_events (order_id, status) VALUES ($1, 'CANCELLED')", [o.id]);
  publish(rows[0], "CANCELLED", new Date());
  return orderView(rows[0]);
}

export async function listOrders(user: User, limit = 10) {
  const rows = await db().query<OrderRow>("SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2", [
    user.id,
    Math.min(Math.max(limit, 1), 50),
  ]);
  const advanced = await Promise.all(rows.map((o) => advanceOrder(o)));
  return Promise.all(advanced.map((o) => orderView(o)));
}
