/**
 * Group orders (bonus). The host opens a group cart for one restaurant and
 * shares the link; friends add dishes without an account. The host's diet and
 * allergens apply to every item (the host's account places the order), plus
 * any allergens a friend declares for themselves. When the host is ready the
 * items move into the host's own cart and go through the normal preview /
 * confirmation flow; nothing is ordered from the shared link.
 */
import { randomBytes } from "node:crypto";
import { db } from "../db/index.js";
import { AppError } from "../domain/errors.js";
import { checkDish, normalizeAllergens } from "../domain/diet.js";
import { haversineKm } from "../domain/geo.js";
import { addToCart, viewCart } from "./cart.js";
import { getDish, getRestaurant, isOpenNow, publicDish, publicRestaurant, type DishRow } from "./catalog.js";
import { getUser, type User } from "./users.js";

const GROUP_TTL_MS = 2 * 60 * 60 * 1000;

interface GroupRow {
  code: string;
  host_user_id: string;
  restaurant_id: string;
  status: "OPEN" | "LOCKED";
  expires_at: Date;
}

async function loadGroup(code: string): Promise<GroupRow> {
  const rows = await db().query<GroupRow>("SELECT * FROM group_carts WHERE code = $1", [code.trim()]);
  if (!rows[0]) throw new AppError("NOT_FOUND", "This group order link is not valid.");
  return rows[0];
}

function assertOpen(g: GroupRow) {
  if (g.status !== "OPEN") throw new AppError("CONFLICT", "The host has closed this group order.");
  if (new Date(g.expires_at).getTime() < Date.now()) throw new AppError("CONFLICT", "This group order link has expired.");
}

export async function createGroup(host: User, restaurantId: string) {
  const r = await getRestaurant(restaurantId);
  if (!isOpenNow(r)) throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed right now.`);
  const code = randomBytes(9).toString("base64url");
  await db().query("INSERT INTO group_carts (code, host_user_id, restaurant_id, expires_at) VALUES ($1,$2,$3,$4)", [
    code,
    host.id,
    r.id,
    new Date(Date.now() + GROUP_TTL_MS),
  ]);
  return getGroupView(code);
}

/** Public view for anyone holding the link: no host personal data beyond first name and diet rules. */
export async function getGroupView(code: string) {
  const g = await loadGroup(code);
  const host = await getUser(g.host_user_id);
  const r = await getRestaurant(g.restaurant_id);
  const distance = haversineKm(host, r);
  const dishes = await db().query<DishRow>("SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id", [r.id]);
  const items = await db().query<{ id: number; guest_name: string; dish_id: string; quantity: number; name: string; price: number }>(
    `SELECT gi.id, gi.guest_name, gi.dish_id, gi.quantity, d.name, d.price FROM group_cart_items gi
     JOIN dishes d ON d.id = gi.dish_id WHERE gi.code = $1 ORDER BY gi.id`,
    [code],
  );
  return {
    code,
    status: g.status,
    expires_at: new Date(g.expires_at).toISOString(),
    host: { first_name: (host.name || "Your friend").split(" ")[0], diet: host.diet, avoid_allergens: host.allergens },
    restaurant: publicRestaurant(r, host),
    menu: dishes.map((d) => publicDish(d, host, distance)).filter((d) => d.suitable_for_you),
    items,
    total: items.reduce((s, i) => s + i.price * i.quantity, 0),
  };
}

export async function addGroupItem(
  code: string,
  input: { guest_name: string; dish_id: string; quantity?: number; guest_allergens?: string[] },
) {
  const g = await loadGroup(code);
  assertOpen(g);
  const name = input.guest_name.trim().slice(0, 40);
  if (!name) throw new AppError("VALIDATION", "Tell us your name so the host knows who added what.");
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new AppError("VALIDATION", "Quantity must be 1 to 10.");
  const dish = await getDish(input.dish_id);
  if (dish.restaurant_id !== g.restaurant_id) throw new AppError("VALIDATION", "That dish is from a different restaurant.");
  const host = await getUser(g.host_user_id);
  const avoid = [...new Set([...host.allergens, ...normalizeAllergens(input.guest_allergens ?? [])])];
  const check = checkDish(dish, host.diet, avoid);
  if (!check.ok) {
    throw new AppError(check.diet_ok ? "ALLERGEN_VIOLATION" : "DIET_VIOLATION", `Blocked: ${check.reasons.join("; ")}.`);
  }
  const count = await db().query<{ n: number }>("SELECT count(*)::int AS n FROM group_cart_items WHERE code = $1", [code]);
  if (count[0].n >= 60) throw new AppError("VALIDATION", "This group order is full.");
  await db().query("INSERT INTO group_cart_items (code, guest_name, dish_id, quantity) VALUES ($1,$2,$3,$4)", [
    code,
    name,
    dish.id,
    quantity,
  ]);
  return getGroupView(code);
}

export async function removeGroupItem(code: string, itemId: number, guestName: string) {
  const g = await loadGroup(code);
  assertOpen(g);
  const rows = await db().query("DELETE FROM group_cart_items WHERE code = $1 AND id = $2 AND guest_name = $3 RETURNING id", [
    code,
    itemId,
    guestName.trim(),
  ]);
  if (!rows.length) throw new AppError("NOT_FOUND", "Only the person who added an item can remove it.");
  return getGroupView(code);
}

/** Host only: lock the group and move its items into the host's cart for the normal preview + confirm flow. */
export async function mergeGroup(host: User, code: string) {
  const g = await loadGroup(code);
  if (g.host_user_id !== host.id) throw new AppError("FORBIDDEN", "Only the host can check out this group order.");
  const items = await db().query<{ guest_name: string; dish_id: string; quantity: number }>(
    "SELECT guest_name, dish_id, quantity FROM group_cart_items WHERE code = $1 ORDER BY id",
    [code],
  );
  if (!items.length) throw new AppError("CART_EMPTY", "Nobody has added anything yet.");
  const merged = new Map<string, { quantity: number; names: Set<string> }>();
  for (const i of items) {
    const m = merged.get(i.dish_id) ?? { quantity: 0, names: new Set<string>() };
    m.quantity += i.quantity;
    m.names.add(i.guest_name);
    merged.set(i.dish_id, m);
  }
  await db().tx(async () => {
    // Host's own items at the same restaurant stay; a cart from another restaurant is replaced.
    for (const [dish_id, m] of merged) {
      await addToCart(host, { dish_id, quantity: m.quantity, replace_cart: true, added_by: [...m.names].join(", ").slice(0, 120) });
    }
    await db().query("UPDATE group_carts SET status = 'LOCKED' WHERE code = $1", [code]);
  });
  return viewCart(host);
}

export async function listHostGroups(host: User) {
  return db().query<{ code: string; restaurant_id: string; status: string; expires_at: Date }>(
    "SELECT code, restaurant_id, status, expires_at FROM group_carts WHERE host_user_id = $1 AND expires_at > now() ORDER BY created_at DESC LIMIT 5",
    [host.id],
  );
}
