/**
 * Preference memory (G2): "your usual from Meghana's?". Derived from the user's
 * own past orders only, and re-checked against today's diet, allergens and
 * opening status so a stale favourite can never bypass a guardrail.
 */
import { db } from "../db/index.js";
import { getRestaurant, isOpenNow, publicDish, type DishRow } from "./catalog.js";
import { haversineKm } from "../domain/geo.js";
import type { User } from "./users.js";

interface PastOrder {
  id: string;
  restaurant_id: string;
  items: Array<{ dish_id: string; name: string; quantity: number }>;
  total: number;
  placed_at: Date;
  status: string;
}

export async function getUsual(user: User) {
  const orders = await db().query<PastOrder>(
    "SELECT id, restaurant_id, items, total, placed_at, status FROM orders WHERE user_id = $1 AND status <> 'CANCELLED' ORDER BY placed_at DESC LIMIT 50",
    [user.id],
  );
  if (!orders.length) return { has_history: false, order_count: 0, usual: null, last_order: null };

  const byRestaurant = new Map<string, PastOrder[]>();
  for (const o of orders) byRestaurant.set(o.restaurant_id, [...(byRestaurant.get(o.restaurant_id) ?? []), o]);
  const [topId, topOrders] = [...byRestaurant.entries()].sort(
    (a, b) => b[1].length - a[1].length || new Date(b[1][0].placed_at).getTime() - new Date(a[1][0].placed_at).getTime(),
  )[0];

  const counts = new Map<string, { times: number; quantity: number }>();
  for (const o of topOrders) {
    for (const i of o.items) {
      const c = counts.get(i.dish_id) ?? { times: 0, quantity: 0 };
      counts.set(i.dish_id, { times: c.times + 1, quantity: c.quantity + i.quantity });
    }
  }
  const r = await getRestaurant(topId);
  const dishIds = [...counts.keys()];
  const dishes = await db().query<DishRow>("SELECT * FROM dishes WHERE id = ANY($1::text[])", [dishIds]);
  const distance = haversineKm(user, r);
  const usualDishes = dishes
    .map((d) => {
      const c = counts.get(d.id)!;
      const p = publicDish(d, user, distance);
      return {
        dish_id: d.id,
        name: d.name,
        price: d.price,
        times_ordered: c.times,
        usual_quantity: Math.max(1, Math.round(c.quantity / c.times)),
        still_suitable: p.suitable_for_you,
        ...(p.unsuitable_reasons ? { unsuitable_reasons: p.unsuitable_reasons } : {}),
      };
    })
    .sort((a, b) => b.times_ordered - a.times_ordered)
    .slice(0, 5);

  const last = orders[0];
  return {
    has_history: true,
    order_count: orders.length,
    usual: {
      restaurant_id: r.id,
      restaurant_name: r.name,
      is_open: isOpenNow(r),
      times_ordered: topOrders.length,
      dishes: usualDishes,
    },
    last_order: {
      order_id: last.id,
      restaurant_id: last.restaurant_id,
      items: last.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity })),
      total: last.total,
      placed_at: new Date(last.placed_at).toISOString(),
    },
  };
}
