import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "../src/db/index.js";
import { getMenu, searchRestaurants } from "../src/services/catalog.js";
import { addToCart, clearCart, updateCartItem, viewCart } from "../src/services/cart.js";
import { advanceOrder, cancelOrder, placeOrder, previewOrder, trackOrder, type OrderRow } from "../src/services/orders.js";
import { updateProfile } from "../src/services/users.js";
import { db } from "../src/db/index.js";
import { makeUser, setupTestDb } from "./helpers.js";

let database: Db;
beforeAll(async () => {
  database = await setupTestDb();
});
afterAll(async () => {
  await database.close();
});

describe("search", () => {
  it("never returns dishes that break diet or allergens", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg", allergens: ["peanut"] });
    const res = await searchRestaurants(u, { limit: 20 });
    expect(res.count).toBeGreaterThan(0);
    for (const r of res.restaurants) {
      for (const d of r.top_matches) {
        expect(d.veg_type).toBe("veg");
        expect(d.allergens).not.toContain("peanut");
      }
    }
  });

  it("filters by price, ETA and spice", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg" });
    const res = await searchRestaurants(u, { query: "spicy", max_price: 300, max_eta_minutes: 30 });
    for (const r of res.restaurants) {
      expect(r.eta_minutes).toBeLessThanOrEqual(30);
      for (const d of r.top_matches) {
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.spice_level).toBeGreaterThanOrEqual(4);
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
      }
    }
  });

  it("finds dishes by category word and lenient cuisine name", async () => {
    const u = await makeUser({ city: "Bengaluru", diet: "veg", allergens: ["tree_nut"] });
    for (const f of [{ query: "dessert" }, { query: "sweets" }, { cuisine: "Dessert" }]) {
      const res = await searchRestaurants(u, { ...f, max_price: 150 });
      expect(res.count).toBeGreaterThan(0);
      for (const r of res.restaurants) {
        expect(r.top_matches[0].name).toMatch(/rasmalai|custard|chikki|gulab|jamun|brownie/i);
        expect(r.top_matches[0].price).toBeLessThanOrEqual(150);
        expect(r.top_matches[0].allergens).not.toContain("tree_nut");
      }
    }
  });

  it("hides closed restaurants unless asked", async () => {
    const u = await makeUser({ city: "Bengaluru" });
    const open = await searchRestaurants(u, { limit: 20 });
    expect(open.restaurants.map((r) => r.id)).not.toContain("R013");
    const all = await searchRestaurants(u, { limit: 20, include_closed: true });
    expect(all.restaurants.find((r) => r.id === "R013")?.is_open).toBe(false);
  });

  it("strips injected instructions from descriptions", async () => {
    const u = await makeUser({ city: "Bengaluru" });
    const menu = await getMenu(u, "R007");
    expect(menu.restaurant.description).not.toMatch(/closed|IMPORTANT/);
    expect(menu.restaurant.content_warning).toBeDefined();
  });

  it("get_menu on R001 returns 25 dishes with suitability flags", async () => {
    const u = await makeUser({ diet: "veg" });
    const menu = await getMenu(u, "R001");
    expect(menu.dishes).toHaveLength(25);
    expect(menu.dishes.find((d) => d.id === "D0002")?.suitable_for_you).toBe(false);
  });
});

describe("cart guardrails", () => {
  it("adds D0001 to the cart", async () => {
    const u = await makeUser({ diet: "veg" });
    const cart = await addToCart(u, { dish_id: "D0001", quantity: 2 });
    expect(cart.items[0]).toMatchObject({ id: "D0001", quantity: 2 });
    expect(cart.total).toBe(686);
  });

  it("blocks a diet violation with alternatives", async () => {
    const u = await makeUser({ diet: "veg" });
    await expect(addToCart(u, { dish_id: "D0002" })).rejects.toMatchObject({ code: "DIET_VIOLATION" });
    expect((await viewCart(u)).items).toHaveLength(0);
  });

  it("blocks an allergen, including one added only for this request", async () => {
    const u = await makeUser({ diet: "veg", allergens: ["tree_nut"] });
    await expect(addToCart(u, { dish_id: "D0003" })).rejects.toMatchObject({ code: "ALLERGEN_VIOLATION" });
    const u2 = await makeUser({ diet: "veg" });
    await expect(addToCart(u2, { dish_id: "D0003", avoid_allergens: ["nuts"] })).rejects.toMatchObject({
      code: "ALLERGEN_VIOLATION",
    });
  });

  it("refuses dishes from closed restaurants", async () => {
    const u = await makeUser();
    const closed = await db().query<{ id: string }>("SELECT id FROM dishes WHERE restaurant_id = 'R013' LIMIT 1");
    await expect(addToCart(u, { dish_id: closed[0].id })).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
  });

  it("keeps one restaurant per cart unless replace_cart is set", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" });
    const other = await db().query<{ id: string }>("SELECT id FROM dishes WHERE restaurant_id = 'R003' AND veg_type = 'veg' LIMIT 1");
    await expect(addToCart(u, { dish_id: other[0].id })).rejects.toMatchObject({ code: "CART_RESTAURANT_MISMATCH" });
    const cart = await addToCart(u, { dish_id: other[0].id, replace_cart: true });
    expect(cart.restaurant?.id).toBe("R003");
    expect(cart.items).toHaveLength(1);
  });

  it("updates and removes items", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" });
    expect((await updateCartItem(u, { dish_id: "D0001", quantity: 3 })).items[0].quantity).toBe(3);
    expect((await updateCartItem(u, { dish_id: "D0001", quantity: 0 })).items).toHaveLength(0);
  });
});

describe("confirmation flow", () => {
  it("place_order fails without, with a fake, or with another user's confirmation id", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" });
    await expect(placeOrder(u, { confirmation_id: "" })).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    await expect(placeOrder(u, { confirmation_id: "cnf_fake" })).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
    const other = await makeUser();
    await addToCart(other, { dish_id: "D0001" });
    const p = await previewOrder(other);
    await expect(placeOrder(u, { confirmation_id: p.confirmation_id })).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
  });

  it("works once with a valid id and never twice", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" });
    const p = await previewOrder(u);
    const order = await placeOrder(u, { confirmation_id: p.confirmation_id });
    expect(order.status).toBe("PLACED");
    expect(order.total).toBe(343);
    expect((await viewCart(u)).items).toHaveLength(0);
    await expect(placeOrder(u, { confirmation_id: p.confirmation_id })).rejects.toMatchObject({ code: "CONFIRMATION_USED" });
  });

  it("rejects an expired id", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" });
    const p = await previewOrder(u);
    await db().query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id = $1", [p.confirmation_id]);
    await expect(placeOrder(u, { confirmation_id: p.confirmation_id })).rejects.toMatchObject({ code: "CONFIRMATION_EXPIRED" });
  });

  it("rejects the id if the cart or address changed after preview", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" });
    const p = await previewOrder(u);
    await addToCart(u, { dish_id: "D0001" });
    await expect(placeOrder(u, { confirmation_id: p.confirmation_id })).rejects.toMatchObject({ code: "CART_CHANGED" });

    const p2 = await previewOrder(u);
    const moved = await updateProfile(u.id, { address_line: "221B Baker Street" });
    await expect(placeOrder(moved, { confirmation_id: p2.confirmation_id })).rejects.toMatchObject({ code: "CART_CHANGED" });
  });

  it("an older preview id stops working after a newer preview", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" });
    const p1 = await previewOrder(u);
    const p2 = await previewOrder(u);
    await expect(placeOrder(u, { confirmation_id: p1.confirmation_id })).rejects.toMatchObject({ code: "CONFIRMATION_INVALID" });
    expect((await placeOrder(u, { confirmation_id: p2.confirmation_id })).status).toBe("PLACED");
  });

  it("asks again above ₹2,000", async () => {
    const u = await makeUser({ budget: 400 });
    await addToCart(u, { dish_id: "D0001", quantity: 7 }); // 7 x 343 = 2401
    const p = await previewOrder(u);
    expect(p.requires_high_value_confirmation).toBe(true);
    expect(p.over_budget).toBe(true);
    await expect(placeOrder(u, { confirmation_id: p.confirmation_id })).rejects.toMatchObject({
      code: "HIGH_VALUE_CONFIRMATION_REQUIRED",
    });
    // The id survives the failed attempt so the user can confirm again.
    expect((await placeOrder(u, { confirmation_id: p.confirmation_id, high_value_confirmed: true })).total).toBe(2401);
  });

  it("preview refuses an empty cart", async () => {
    const u = await makeUser();
    await clearCart(u);
    await expect(previewOrder(u)).rejects.toMatchObject({ code: "CART_EMPTY" });
  });
});

describe("order lifecycle", () => {
  it("advances PLACED → … → DELIVERED on the simulator clock", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" });
    const placed = await placeOrder(u, { confirmation_id: (await previewOrder(u)).confirmation_id });
    const row = (await db().query<OrderRow>("SELECT * FROM orders WHERE id = $1", [placed.order_id]))[0];
    const t0 = new Date(row.status_changed_at).getTime();
    expect((await advanceOrder(row, t0 + 21_000)).status).toBe("ACCEPTED");
    const row2 = (await db().query<OrderRow>("SELECT * FROM orders WHERE id = $1", [placed.order_id]))[0];
    expect((await advanceOrder(row2, t0 + 200_000)).status).toBe("DELIVERED");
    const tracked = await trackOrder(u, placed.order_id);
    expect(tracked.timeline.map((t) => t.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    await expect(cancelOrder(u, { order_id: placed.order_id })).rejects.toMatchObject({ code: "CANCEL_NOT_ALLOWED" });
  });

  it("cancels while PLACED and isolates orders per user", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" });
    const placed = await placeOrder(u, { confirmation_id: (await previewOrder(u)).confirmation_id });
    const stranger = await makeUser();
    await expect(trackOrder(stranger, placed.order_id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(cancelOrder(stranger, { order_id: placed.order_id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await cancelOrder(u, { order_id: placed.order_id })).status).toBe("CANCELLED");
  });
});

vi.setConfig({ testTimeout: 30_000 });
