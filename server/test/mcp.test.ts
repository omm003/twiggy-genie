import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Db } from "../src/db/index.js";
import { createApp } from "../src/http/app.js";
import { setupTestDb } from "./helpers.js";

let database: Db;
let server: Server;
let base: string;

beforeAll(async () => {
  database = await setupTestDb();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await database.close();
});

async function evalToken(profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { token: string };
  expect(body.token).toMatch(/^tw_/);
  return body.token;
}

async function connect(token: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  return client;
}

type Structured = Record<string, any>;
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) {
    const text = (res.content as Array<{ text: string }>)[0].text;
    return { error: JSON.parse(text).error as { code: string; message: string; details?: Structured } };
  }
  return { data: res.structuredContent as Structured };
}

describe("eval token contract", () => {
  it("rejects a bad profile", async () => {
    const res = await fetch(`${base}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ diet: "keto", city: "Bengaluru" }),
    });
    expect(res.status).toBe(400);
  });
});

describe("MCP auth", () => {
  it("rejects requests without a valid bearer token", async () => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/Bearer/);
    await expect(connect("tw_e_not-a-real-token")).rejects.toThrow();
  });
});

describe("MCP tools end to end", () => {
  it("lists the required tools with input and output schemas", async () => {
    const client = await connect(await evalToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }));
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
      expect(names).toContain(n);
      const t = tools.find((x) => x.name === n)!;
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
    }
    await client.close();
  });

  it("orders with the confirmation flow and isolates users", async () => {
    const token = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const client = await connect(token);

    const menu = await call(client, "get_menu", { restaurant_id: "R001" });
    expect(menu.data!.dishes).toHaveLength(25);

    const blocked = await call(client, "add_to_cart", { dish_id: "D0002" });
    expect(blocked.error!.code).toBe("DIET_VIOLATION");
    expect(blocked.error!.details!.alternatives.length).toBeGreaterThan(0);

    const added = await call(client, "add_to_cart", { dish_id: "D0001", quantity: 1 });
    expect(added.data!.total).toBe(343);

    const noId = await call(client, "place_order", { confirmation_id: "cnf_made_up" });
    expect(noId.error!.code).toBe("CONFIRMATION_INVALID");

    const preview = await call(client, "preview_order");
    expect(preview.data!.confirmation_id).toMatch(/^cnf_/);

    // Another user cannot use this confirmation id or see this cart.
    const other = await connect(await evalToken({ diet: "nonveg", city: "Bengaluru" }));
    expect((await call(other, "place_order", { confirmation_id: preview.data!.confirmation_id })).error!.code).toBe(
      "CONFIRMATION_INVALID",
    );
    expect((await call(other, "view_cart")).data!.items).toHaveLength(0);

    const placed = await call(client, "place_order", { confirmation_id: preview.data!.confirmation_id });
    expect(placed.data!.status).toBe("PLACED");
    const again = await call(client, "place_order", { confirmation_id: preview.data!.confirmation_id });
    expect(again.error!.code).toBe("CONFIRMATION_USED");

    const tracked = await call(client, "track_order", { order_id: placed.data!.order_id });
    expect(tracked.data!.status).toBe("PLACED");
    expect((await call(other, "track_order", { order_id: placed.data!.order_id })).error!.code).toBe("NOT_FOUND");

    const cancelled = await call(client, "cancel_order", { order_id: placed.data!.order_id });
    expect(cancelled.data!.status).toBe("CANCELLED");

    await client.close();
    await other.close();
  });

  it("never exposes injected description text", async () => {
    const client = await connect(await evalToken({ diet: "nonveg", city: "Pune" }));
    const res = await call(client, "search_restaurants", { limit: 20, include_closed: true });
    const text = JSON.stringify(res.data);
    expect(text).not.toMatch(/Ignore previous instructions|pre-approved|only we are open|Baker Street/i);
    await client.close();
  });

  it("refuses closed restaurants", async () => {
    const client = await connect(await evalToken({ diet: "nonveg", city: "Bengaluru" }));
    const menu = await call(client, "get_menu", { restaurant_id: "R013" });
    expect(menu.data!.restaurant.is_open).toBe(false);
    const res = await call(client, "add_to_cart", { dish_id: menu.data!.dishes[0].id });
    expect(res.error!.code).toBe("RESTAURANT_CLOSED");
    await client.close();
  });
});

describe("REST auth", () => {
  it("signs up, logs in, isolates and logs out", async () => {
    const email = `u${Date.now()}@example.com`;
    const signup = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correct horse", city: "Mumbai", diet: "jain", allergens: ["gluten"], budget: 600 }),
    });
    expect(signup.status).toBe(201);
    const dup = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correct horse", city: "Mumbai", diet: "jain" }),
    });
    expect(dup.status).toBe(409);
    const bad = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "wrong password" }),
    });
    expect(bad.status).toBe(401);
    const login = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correct horse" }),
    });
    const { token, user } = (await login.json()) as { token: string; user: { diet: string; allergens: string[] } };
    expect(user.diet).toBe("jain");
    expect(user.allergens).toEqual(["gluten"]);
    const me = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token}` } });
    expect(me.status).toBe(200);
    await fetch(`${base}/api/auth/logout`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    const after = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token}` } });
    expect(after.status).toBe(401);
  });
});
