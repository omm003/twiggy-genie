import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/index.js";
import { addToCart } from "../src/services/cart.js";
import { placeOrder, previewOrder } from "../src/services/orders.js";
import { getUsual } from "../src/services/memory.js";
import { addGroupItem, createGroup, getGroupView, mergeGroup } from "../src/services/groups.js";
import { daypart } from "../src/services/suggestions.js";
import { updateProfile } from "../src/services/users.js";
import { makeUser, setupTestDb } from "./helpers.js";

let database: Db;
beforeAll(async () => {
  database = await setupTestDb();
});
afterAll(async () => {
  await database.close();
});

async function order(u: Awaited<ReturnType<typeof makeUser>>, dish: string, qty = 1) {
  await addToCart(u, { dish_id: dish, quantity: qty });
  return placeOrder(u, { confirmation_id: (await previewOrder(u)).confirmation_id });
}

describe("preference memory", () => {
  it("finds the usual restaurant and dishes", async () => {
    const u = await makeUser({ diet: "nonveg" });
    expect((await getUsual(u)).has_history).toBe(false);
    await order(u, "D0001", 2);
    await order(u, "D0001", 2);
    await order(u, "D0002");
    const usual = await getUsual(u);
    expect(usual.usual?.restaurant_id).toBe("R001");
    expect(usual.usual?.dishes[0]).toMatchObject({ dish_id: "D0001", times_ordered: 2, usual_quantity: 2, still_suitable: true });
  });

  it("marks a past favourite unsuitable after the profile changes", async () => {
    const u = await makeUser({ diet: "nonveg" });
    await order(u, "D0002");
    const veg = await updateProfile(u.id, { diet: "veg" });
    const usual = await getUsual(veg);
    expect(usual.usual?.dishes[0]).toMatchObject({ dish_id: "D0002", still_suitable: false });
  });
});

describe("group orders", () => {
  it("guests add items under the host's rules and the host checks out", async () => {
    const host = await makeUser({ diet: "veg", allergens: ["tree_nut"] });
    const g = await createGroup(host, "R001");
    expect(g.menu.every((d) => d.suitable_for_you)).toBe(true);
    await expect(addGroupItem(g.code, { guest_name: "Asha", dish_id: "D0002" })).rejects.toMatchObject({ code: "DIET_VIOLATION" });
    await expect(addGroupItem(g.code, { guest_name: "Asha", dish_id: "D0003" })).rejects.toMatchObject({ code: "ALLERGEN_VIOLATION" });
    await addGroupItem(g.code, { guest_name: "Asha", dish_id: "D0001" });
    await addGroupItem(g.code, { guest_name: "Ravi", dish_id: "D0001", quantity: 2 });
    expect((await getGroupView(g.code)).total).toBe(343 * 3);

    const stranger = await makeUser();
    await expect(mergeGroup(stranger, g.code)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const cart = await mergeGroup(host, g.code);
    expect(cart.items[0]).toMatchObject({ id: "D0001", quantity: 3, added_by: "Asha, Ravi" });
    await expect(addGroupItem(g.code, { guest_name: "Late", dish_id: "D0001" })).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("suggestions", () => {
  it("maps IST hours to dayparts", () => {
    expect(daypart(new Date("2026-01-01T02:30:00Z"))).toBe("breakfast"); // 08:00 IST
    expect(daypart(new Date("2026-01-01T07:30:00Z"))).toBe("lunch"); // 13:00 IST
    expect(daypart(new Date("2026-01-01T15:30:00Z"))).toBe("dinner"); // 21:00 IST
    expect(daypart(new Date("2026-01-01T20:30:00Z"))).toBe("late_night"); // 02:00 IST
  });
});
