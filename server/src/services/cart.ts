import { createHash } from "node:crypto";
import { db, type Queryable } from "../db/index.js";
import { config } from "../config.js";
import { AppError } from "../domain/errors.js";
import { checkDish, normalizeAllergens, type Allergen } from "../domain/diet.js";
import { haversineKm } from "../domain/geo.js";
import {
  avoidSet,
  getDish,
  getRestaurant,
  isOpenNow,
  publicDish,
  publicRestaurant,
  type DishRow,
  type RestaurantRow,
} from "./catalog.js";
import type { User } from "./users.js";

export const MAX_ITEM_QUANTITY = 50;

interface CartRow {
  user_id: string;
  restaurant_id: string | null;
  avoid_allergens: string[];
  version: number;
}

async function loadCart(q: Queryable, userId: string) {
  const carts = await q.query<CartRow>("SELECT * FROM carts WHERE user_id = $1", [userId]);
  const items = await q.query<DishRow & { quantity: number; added_by: string | null }>(
    `SELECT d.*, ci.quantity, ci.added_by FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id
     WHERE ci.user_id = $1 ORDER BY ci.added_at, d.id`,
    [userId],
  );
  return { cart: carts[0] ?? null, items };
}

/** Stable fingerprint of everything an order depends on. preview_order binds its confirmation id to it. */
export function cartHash(user: User, restaurantId: string, items: Array<{ id: string; quantity: number; price: number }>) {
  const lines = items.map((i) => `${i.id}:${i.quantity}:${i.price}`).sort();
  return createHash("sha256")
    .update(JSON.stringify([user.id, restaurantId, lines, user.address_line, user.lat, user.lng, user.diet, [...user.allergens].sort()]))
    .digest("hex");
}

export async function viewCart(user: User, q: Queryable = db()) {
  const { cart, items } = await loadCart(q, user.id);
  if (!cart?.restaurant_id || items.length === 0) {
    return {
      restaurant: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      total: 0,
      eta_minutes: null,
      budget: user.budget,
      warnings: [] as string[],
      avoid_allergens: avoidSet(user, cart?.avoid_allergens),
    };
  }
  const r = await getRestaurant(cart.restaurant_id);
  const distance = haversineKm(user, r);
  const extra = normalizeAllergens(cart.avoid_allergens);
  const lines = items.map((d) => {
    const dish = publicDish(d, user, distance, extra);
    return { ...dish, quantity: d.quantity, line_total: d.price * d.quantity, ...(d.added_by ? { added_by: d.added_by } : {}) };
  });
  const subtotal = lines.reduce((s, l) => s + l.line_total, 0);
  const delivery_fee = 0;
  const total = subtotal + delivery_fee;
  const warnings: string[] = [];
  if (!isOpenNow(r)) warnings.push("RESTAURANT_CLOSED: this restaurant is closed and cannot take orders.");
  if (lines.some((l) => !l.suitable_for_you)) warnings.push("UNSUITABLE_ITEMS: some items no longer fit your diet or allergens and must be removed.");
  if (total > user.budget) warnings.push(`OVER_BUDGET: total ₹${total} is above your default budget of ₹${user.budget}.`);
  if (total > config.highValueThreshold) warnings.push(`HIGH_VALUE: total is above ₹${config.highValueThreshold}; placing it needs a second explicit confirmation.`);
  return {
    restaurant: publicRestaurant(r, user),
    items: lines,
    item_count: lines.reduce((s, l) => s + l.quantity, 0),
    subtotal,
    delivery_fee,
    total,
    eta_minutes: Math.max(...lines.map((l) => l.eta_minutes)),
    budget: user.budget,
    warnings,
    avoid_allergens: avoidSet(user, extra),
  };
}

export type CartView = Awaited<ReturnType<typeof viewCart>>;

/** Up to three dishes from the same restaurant that do fit the user, closest in name first. */
async function alternativesFor(user: User, dish: DishRow, avoid: Allergen[], r: RestaurantRow) {
  const all = await db().query<DishRow>("SELECT * FROM dishes WHERE restaurant_id = $1", [dish.restaurant_id]);
  const words = dish.name.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  const distance = haversineKm(user, r);
  return all
    .filter((d) => d.id !== dish.id && checkDish(d, user.diet, avoid).ok)
    .map((d) => ({ d, overlap: words.filter((w) => d.name.toLowerCase().includes(w)).length }))
    .sort((a, b) => b.overlap - a.overlap || b.d.rating - a.d.rating)
    .slice(0, 3)
    .map(({ d }) => {
      const p = publicDish(d, user, distance, avoid);
      return { id: p.id, name: p.name, price: p.price, spice_level: p.spice_level, allergens: p.allergens, veg_type: p.veg_type };
    });
}

/** Throws DIET_VIOLATION / ALLERGEN_VIOLATION (with alternatives) if the dish does not fit. */
export async function assertDishAllowed(user: User, dish: DishRow, avoid: Allergen[], r: RestaurantRow) {
  const check = checkDish(dish, user.diet, avoid);
  if (check.ok) return;
  const alternatives = await alternativesFor(user, dish, avoid, r);
  const code = check.diet_ok ? "ALLERGEN_VIOLATION" : "DIET_VIOLATION";
  throw new AppError(code, `Blocked: ${check.reasons.join("; ")}. It was not added to the cart.`, {
    dish_id: dish.id,
    diet: user.diet,
    avoid_allergens: avoid,
    conflicting_allergens: check.conflicting_allergens,
    alternatives,
  });
}

export async function addToCart(
  user: User,
  input: { dish_id: string; quantity?: number; replace_cart?: boolean; avoid_allergens?: string[]; added_by?: string },
) {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
    throw new AppError("VALIDATION", `Quantity must be a whole number from 1 to ${MAX_ITEM_QUANTITY}.`);
  }
  const dish = await getDish(input.dish_id);
  const r = await getRestaurant(dish.restaurant_id);
  if (!isOpenNow(r)) {
    throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed right now and cannot take orders.`, { restaurant_id: r.id });
  }
  return db().tx(async (q) => {
    const { cart, items } = await loadCart(q, user.id);
    const extra = normalizeAllergens([...(cart?.avoid_allergens ?? []), ...(input.avoid_allergens ?? [])]);
    const avoid = avoidSet(user, extra);
    await assertDishAllowed(user, dish, avoid, r);

    if (cart?.restaurant_id && items.length && cart.restaurant_id !== r.id) {
      if (!input.replace_cart) {
        throw new AppError(
          "CART_RESTAURANT_MISMATCH",
          `Your cart has items from another restaurant (${cart.restaurant_id}). A cart holds one restaurant; pass replace_cart: true to start a new cart.`,
          { cart_restaurant_id: cart.restaurant_id, dish_restaurant_id: r.id },
        );
      }
      await q.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    }
    const existing = cart?.restaurant_id === r.id ? items.find((i) => i.id === dish.id) : undefined;
    const newQty = (existing?.quantity ?? 0) + quantity;
    if (newQty > MAX_ITEM_QUANTITY) throw new AppError("VALIDATION", `At most ${MAX_ITEM_QUANTITY} of one dish per order.`);

    await q.query(
      `INSERT INTO carts (user_id, restaurant_id, avoid_allergens, version, updated_at) VALUES ($1,$2,$3::text[],1,now())
       ON CONFLICT (user_id) DO UPDATE SET restaurant_id = EXCLUDED.restaurant_id, avoid_allergens = EXCLUDED.avoid_allergens,
         version = carts.version + 1, updated_at = now()`,
      [user.id, r.id, extra],
    );
    await q.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity, added_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = $3`,
      [user.id, dish.id, newQty, input.added_by ?? null],
    );
    return viewCart(user, q);
  });
}

export async function updateCartItem(user: User, input: { dish_id: string; quantity: number }) {
  const { dish_id, quantity } = input;
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_ITEM_QUANTITY) {
    throw new AppError("VALIDATION", `Quantity must be a whole number from 0 to ${MAX_ITEM_QUANTITY} (0 removes the item).`);
  }
  const id = dish_id.trim().toUpperCase();
  return db().tx(async (q) => {
    const { cart, items } = await loadCart(q, user.id);
    const line = items.find((i) => i.id === id);
    if (!line) throw new AppError("NOT_FOUND", `Dish ${id} is not in your cart.`);
    if (quantity === 0) {
      await q.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, id]);
    } else {
      if (quantity > line.quantity) {
        const r = await getRestaurant(line.restaurant_id);
        await assertDishAllowed(user, line, avoidSet(user, cart?.avoid_allergens), r);
      }
      await q.query("UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND dish_id = $2", [user.id, id, quantity]);
    }
    await q.query("UPDATE carts SET version = version + 1, updated_at = now() WHERE user_id = $1", [user.id]);
    return viewCart(user, q);
  });
}

export async function clearCart(user: User, q: Queryable = db()) {
  await q.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
  await q.query(
    "UPDATE carts SET restaurant_id = NULL, avoid_allergens = '{}', version = version + 1, updated_at = now() WHERE user_id = $1",
    [user.id],
  );
  return viewCart(user, q);
}
