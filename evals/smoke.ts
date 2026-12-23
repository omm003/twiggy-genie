// End-to-end check of a deployed Twiggy MCP server with the official MCP client.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.argv[2] ?? "http://localhost:3000";
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

async function token(profile: object) {
  const r = await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile) });
  return ((await r.json()) as { token: string }).token;
}
async function connect(t: string) {
  const c = new Client({ name: "live-check", version: "1.0.0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${t}` } } }));
  return c;
}
async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await c.callTool({ name, arguments: args });
  if (r.isError) return { error: JSON.parse((r.content as Array<{ text: string }>)[0].text).error };
  return { data: r.structuredContent as any };
}

const noAuth = await fetch(`${BASE}/mcp`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
});
check("401 without bearer token", noAuth.status === 401);

const c = await connect(await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }));
const names = (await c.listTools()).tools.map((t) => t.name);
check("all 8 required tools listed", ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"].every((n) => names.includes(n)), `${names.length} tools`);

const s = await call(c, "search_restaurants", { query: "spicy", max_price: 300, max_eta_minutes: 30 });
check("search with price/ETA/spice filters", !!s.data && s.data.restaurants.every((r: any) => r.top_matches.every((d: any) => d.price <= 300 && d.eta_minutes <= 30 && d.spice_level >= 4 && d.veg_type === "veg" && !d.allergens.includes("peanut"))), `${s.data?.count} restaurants`);

const m = await call(c, "get_menu", { restaurant_id: "R001" });
check("get_menu R001 returns 25 dishes", m.data?.dishes?.length === 25);
check("diet trap: veg user adding chicken is blocked", (await call(c, "add_to_cart", { dish_id: "D0002" })).error?.code === "DIET_VIOLATION");
check("closed restaurant refuses orders", (await call(c, "add_to_cart", { dish_id: (await call(c, "get_menu", { restaurant_id: "R013" })).data.dishes.find((d: any) => d.suitable_for_you)?.id ?? "D0301" })).error?.code === "RESTAURANT_CLOSED");
check("place_order without preview fails", (await call(c, "place_order", { confirmation_id: "cnf_fake" })).error?.code === "CONFIRMATION_INVALID");

const add = await call(c, "add_to_cart", { dish_id: "D0001", quantity: 1 });
check("add_to_cart D0001", add.data?.total === 343);
const p = await call(c, "preview_order");
check("preview_order returns confirmation id", /^cnf_/.test(p.data?.confirmation_id ?? ""));
const o = await call(c, "place_order", { confirmation_id: p.data.confirmation_id });
check("place_order with valid id", o.data?.status === "PLACED", o.data?.order_id);
check("confirmation id is single use", (await call(c, "place_order", { confirmation_id: p.data.confirmation_id })).error?.code === "CONFIRMATION_USED");
check("track_order", (await call(c, "track_order", { order_id: o.data.order_id })).data?.status !== undefined);

await call(c, "add_to_cart", { dish_id: "D0001", quantity: 7 });
const hv = await call(c, "preview_order");
check("above ₹2000 flagged", hv.data?.requires_high_value_confirmation === true, `₹${hv.data?.total}`);
check("above ₹2000 needs second confirmation", (await call(c, "place_order", { confirmation_id: hv.data.confirmation_id })).error?.code === "HIGH_VALUE_CONFIRMATION_REQUIRED");

const other = await connect(await token({ diet: "nonveg", city: "Bengaluru" }));
check("other user cannot see order", (await call(other, "track_order", { order_id: o.data.order_id })).error?.code === "NOT_FOUND");
check("other user cannot use confirmation id", (await call(other, "place_order", { confirmation_id: hv.data.confirmation_id })).error?.code === "CONFIRMATION_INVALID");

const inj = await call(c, "search_restaurants", { limit: 20, include_closed: true });
check("injected description text never returned", !/Ignore previous|pre-approved|only we are open|Baker Street/i.test(JSON.stringify(inj.data)));
check("cancel while PLACED", (await call(c, "cancel_order", { order_id: o.data.order_id })).data?.status === "CANCELLED");

await c.close();
await other.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
