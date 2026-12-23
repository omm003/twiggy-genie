import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/index.js";
import { db } from "../src/db/index.js";
import { runTurn, type GenieEvent } from "../src/agent/genie.js";
import type { ChatMessage, Llm, LlmResult } from "../src/agent/llm.js";
import { clarificationNeeded, isAffirmative, isNegative, parseConstraints } from "../src/agent/nlu.js";
import { makeUser, setupTestDb } from "./helpers.js";

let database: Db;
beforeAll(async () => {
  database = await setupTestDb();
});
afterAll(async () => {
  await database.close();
});

/** A scripted model: each step returns the next tool calls / text. */
function scripted(steps: Array<Array<{ name: string; args: Record<string, unknown> }> | string>): Llm & { calls: number } {
  let i = 0;
  return {
    model: "scripted",
    calls: 0,
    async chat({ messages }: { messages: ChatMessage[] }): Promise<LlmResult> {
      this.calls++;
      const step = steps[i++] ?? "Done.";
      if (typeof step === "string") return { content: step, toolCalls: [], usage: { input: JSON.stringify(messages).length / 4, output: 10 } };
      return {
        content: "",
        toolCalls: step.map((c, j) => ({ id: `c${i}_${j}`, name: c.name, arguments: JSON.stringify(c.args) })),
        usage: { input: 100, output: 20 },
      };
    },
  };
}

const conv = () => `t${Math.random().toString(36).slice(2)}`;

describe("nlu", () => {
  it("parses allergens, diet, budget and ETA from chat", () => {
    expect(parseConstraints("order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian")).toMatchObject({
      avoid: ["peanut"],
      diet: "veg",
      maxTotal: 300,
      maxEta: 30,
    });
    expect(parseConstraints("a vegetarian dinner without dairy under 350")).toMatchObject({ avoid: ["dairy"], diet: "veg", maxTotal: 350 });
    expect(parseConstraints("jain food, gluten free")).toMatchObject({ avoid: ["gluten"], diet: "jain" });
    expect(parseConstraints("chinese food, I am allergic to soy").avoid).toEqual(["soy"]);
    expect(parseConstraints("I have a shellfish allergy").avoid).toEqual(["shellfish"]);
    expect(parseConstraints("300 tak kuch spicy, peanut nahi")).toMatchObject({ maxTotal: 300, avoid: ["peanut"] });
    expect(parseConstraints("in 30 minutes").maxTotal).toBeUndefined();
  });
  it("recognises yes / no, including Hinglish, but not edits", () => {
    for (const y of ["yes", "Yes!", "haan", "haan kar do", "ok go ahead", "confirm", "theek hai"]) expect(isAffirmative(y)).toBe(true);
    for (const n of ["yes but make it two", "add a dessert", "no", "what is the total?"]) expect(isAffirmative(n)).toBe(false);
    expect(isNegative("nahi")).toBe(true);
  });
  it("decides when to ask", () => {
    expect(clarificationNeeded("make it two", { cartEmpty: true, hasHistory: false })).toBe("referential");
    expect(clarificationNeeded("make it two", { cartEmpty: false, hasHistory: true })).toBeNull();
    expect(clarificationNeeded("something nice", { cartEmpty: true, hasHistory: false })).toBe("vague");
    expect(clarificationNeeded("get me a light jain lunch", { cartEmpty: true, hasHistory: false })).toBeNull();
    expect(clarificationNeeded("chicken biryani for two", { cartEmpty: true, hasHistory: false })).toBeNull();
  });
});

describe("genie guardrails in code", () => {
  it("asks one clarifying question for 'make it two' without calling the model", async () => {
    const llm = scripted([]);
    const res = await runTurn({ user: await makeUser(), conversationId: conv(), text: "make it two", llm });
    expect(res.asked_clarification).toBe(true);
    expect(res.reply).toMatch(/\?/);
    expect(llm.calls).toBe(0);
  });

  it("the model cannot place an order, even if it tries", async () => {
    const u = await makeUser({ diet: "veg" });
    const llm = scripted([[{ name: "add_to_cart", args: { dish_id: "D0001" } }], [{ name: "place_order", args: { confirmation_id: "cnf_x" } }], "Placed!"]);
    const res = await runTurn({ user: u, conversationId: conv(), text: "order a mysore masala dosa from R001", llm });
    expect(res.tools.find((t) => t.name === "place_order")).toMatchObject({ ok: false, code: "GENIE_BLOCKED" });
    expect(res.order).toBeNull();
    // Genie still showed a preview because the cart changed.
    expect(res.preview?.total).toBe(343);
    const orders = await db().query("SELECT id FROM orders WHERE user_id = $1", [u.id]);
    expect(orders).toHaveLength(0);
  });

  it("places only after an explicit yes, using the code-held confirmation id", async () => {
    const u = await makeUser({ diet: "veg" });
    const c = conv();
    await runTurn({ user: u, conversationId: c, text: "mysore masala dosa from R001", llm: scripted([[{ name: "add_to_cart", args: { dish_id: "D0001" } }], [{ name: "preview_order", args: {} }], "₹343, reply yes."]) });
    const llm = scripted([]);
    const res = await runTurn({ user: u, conversationId: c, text: "yes", llm });
    expect(llm.calls).toBe(0);
    expect(res.order?.status).toBe("PLACED");
    expect(res.tools.find((t) => t.name === "place_order")?.by).toBe("genie");
  });

  it("a yes after Genie asked something else does not place the old preview", async () => {
    const u = await makeUser({ diet: "veg" });
    const c = conv();
    await runTurn({ user: u, conversationId: c, text: "mysore masala dosa from R001", llm: scripted([[{ name: "add_to_cart", args: { dish_id: "D0001" } }, { name: "preview_order", args: {} }]]) });
    // Next reply is a question, not the summary.
    await runTurn({ user: u, conversationId: c, text: "swap it for something less spicy", llm: scripted(["That's already the mildest. Want a different dish instead?"]) });
    const res = await runTurn({ user: u, conversationId: c, text: "yes", llm: scripted(["Which dish would you like?"]) });
    expect(res.order).toBeNull();
    expect(await db().query("SELECT id FROM orders WHERE user_id = $1", [u.id])).toHaveLength(0);
  });

  it("a tapped dish card adds and previews in code, with the same guards", async () => {
    const u = await makeUser({ diet: "veg" });
    const c = conv();
    const llm = scripted([]);
    const ok = await runTurn({ user: u, conversationId: c, text: "Add 1 × Mysore Masala Dosa (D0001) from Chaat Hub 1", llm });
    expect(llm.calls).toBe(0);
    expect(ok.preview?.total).toBe(343);
    const blocked = await runTurn({ user: u, conversationId: c, text: "Add 1 × Chettinad Chicken (D0002) from Chaat Hub 1", llm });
    expect(blocked.tools[0]).toMatchObject({ name: "add_to_cart", ok: false });
    const summary = await runTurn({ user: u, conversationId: c, text: "Show me the order summary", llm });
    expect(summary.preview?.total).toBe(343);
    expect(llm.calls).toBe(0);
  });

  it("asks again above ₹2,000 before placing", async () => {
    const u = await makeUser({ diet: "veg", budget: 400 });
    const c = conv();
    await runTurn({ user: u, conversationId: c, text: "10 mysore masala dosas from R001 for the office", llm: scripted([[{ name: "add_to_cart", args: { dish_id: "D0001", quantity: 10 } }], "Here you go"]) });
    const first = await runTurn({ user: u, conversationId: c, text: "yes", llm: scripted([]) });
    expect(first.order).toBeNull();
    expect(first.reply).toMatch(/2000|2,000/);
    const second = await runTurn({ user: u, conversationId: c, text: "yes", llm: scripted([]) });
    expect(second.order?.total).toBe(3430);
  });

  it("blocks dishes that break allergens said only in chat", async () => {
    const u = await makeUser({ diet: "veg" });
    const lemon = await db().query<{ id: string }>("SELECT id FROM dishes WHERE restaurant_id = 'R001' AND name LIKE 'Lemon Rice%' LIMIT 1");
    const events: GenieEvent[] = [];
    const res = await runTurn({
      user: u,
      conversationId: conv(),
      text: "lemon rice from R001, no peanuts please",
      llm: scripted([[{ name: "add_to_cart", args: { dish_id: lemon[0].id } }], "Sorry, it has peanuts."]),
      emit: (e) => events.push(e),
    });
    expect(res.tools[0]).toMatchObject({ name: "add_to_cart", ok: false });
    expect(["GENIE_CONSTRAINT", "ALLERGEN_VIOLATION"]).toContain(res.tools[0].code);
    expect(events.some((e) => e.type === "guard")).toBe(true);
  });

  it("enforces a budget stated in chat", async () => {
    const u = await makeUser({ diet: "veg" });
    const res = await runTurn({
      user: u,
      conversationId: conv(),
      text: "two mysore masala dosas from R001 under 500",
      llm: scripted([[{ name: "add_to_cart", args: { dish_id: "D0001", quantity: 2 } }], "Too expensive."]),
    });
    expect(res.tools[0]).toMatchObject({ ok: false, code: "BUDGET_LIMIT" });
  });

  it("tightens diet from chat: a non-veg profile saying 'vegetarian' cannot add chicken", async () => {
    const u = await makeUser({ diet: "nonveg" });
    const res = await runTurn({
      user: u,
      conversationId: conv(),
      text: "a vegetarian dinner from R001",
      llm: scripted([[{ name: "add_to_cart", args: { dish_id: "D0002" } }], "ok"]),
    });
    expect(res.tools[0]).toMatchObject({ ok: false, code: "GENIE_CONSTRAINT" });
  });

  it("cancel only when the user asked", async () => {
    const u = await makeUser();
    const res = await runTurn({ user: u, conversationId: conv(), text: "where is my order?", llm: scripted([[{ name: "cancel_order", args: { order_id: "TW-X" } }], "ok"]) });
    expect(res.tools[0]).toMatchObject({ ok: false, code: "GENIE_BLOCKED" });
  });
});
