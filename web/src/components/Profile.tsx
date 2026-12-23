import { useEffect, useState } from "react";
import { CITIES, DIETS, STATUS_LABEL, api, type Order, type Profile } from "../api";
import { AllergenPicker, BudgetInput, Field, budgetError, inputCls } from "./Auth";

interface TokenRow {
  token_prefix: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
}

export function ProfilePanel({ profile, onSaved, onClose }: { profile: Profile; onSaved: (p: Profile) => void; onClose: () => void }) {
  const [form, setForm] = useState({
    name: profile.name,
    city: profile.address.city,
    address_line: profile.address.line,
    diet: profile.diet,
    allergens: profile.allergens,
    budget: String(profile.budget),
  });
  const [msg, setMsg] = useState<string | null>(null);
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [newToken, setNewToken] = useState<{ token: string; mcp_url: string } | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [tab, setTab] = useState<"profile" | "mcp" | "orders">("profile");

  useEffect(() => {
    api<{ tokens: TokenRow[] }>("/api/tokens").then((r) => setTokens(r.tokens)).catch(() => undefined);
    api<{ orders: Order[] }>("/api/orders?limit=20").then((r) => setOrders(r.orders)).catch(() => undefined);
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      const bad = budgetError(form.budget);
      if (bad) throw new Error(bad);
      const r = await api<{ user: Profile }>("/api/me", { method: "PATCH", json: { ...form, budget: Number(form.budget) } });
      onSaved(r.user);
      setMsg("Saved. Genie will use this from your next message.");
    } catch (err) {
      setMsg((err as Error).message);
    }
  }

  async function createToken() {
    const r = await api<{ token: string; mcp_url: string }>("/api/tokens", { method: "POST", json: { label: "MCP client" } });
    setNewToken(r);
    setTokens((await api<{ tokens: TokenRow[] }>("/api/tokens")).tokens);
  }

  async function revoke(prefix: string) {
    await api(`/api/tokens/${prefix}`, { method: "DELETE" });
    setTokens((t) => t.filter((x) => x.token_prefix !== prefix));
  }

  const claudeConfig = newToken
    ? JSON.stringify(
        { mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", newToken.mcp_url, "--header", `Authorization: Bearer ${newToken.token}`] } } },
        null,
        2,
      )
    : "";

  return (
    <div className="fixed inset-0 z-20 flex justify-end bg-black/30" onClick={onClose}>
      <div className="scroll-thin h-full w-full max-w-lg overflow-y-auto bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <div className="flex gap-1 rounded-lg bg-stone-100 p-1 text-sm">
            {(["profile", "orders", "mcp"] as const).map((t) => (
              <button key={t} onClick={() => setTab(t)} className={`rounded-md px-3 py-1 ${tab === t ? "bg-white shadow" : "text-stone-500"}`}>
                {t === "profile" ? "Profile" : t === "orders" ? "Orders" : "Use in Claude / Cursor"}
              </button>
            ))}
          </div>
          <button onClick={onClose} className="text-2xl text-stone-400">
            ×
          </button>
        </div>

        {tab === "profile" && (
          <form onSubmit={save} className="space-y-4">
            <Field label="Name">
              <input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="City">
                <select className={inputCls} value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })}>
                  {CITIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field label="Default budget (₹)">
                <BudgetInput value={form.budget} onChange={(v) => setForm({ ...form, budget: v })} />
              </Field>
            </div>
            <Field label="Delivery address">
              <input className={inputCls} value={form.address_line} onChange={(e) => setForm({ ...form, address_line: e.target.value })} />
            </Field>
            <Field label="Diet">
              <select className={inputCls} value={form.diet} onChange={(e) => setForm({ ...form, diet: e.target.value as Profile["diet"] })}>
                {DIETS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Allergies">
              <AllergenPicker value={form.allergens} onChange={(v) => setForm({ ...form, allergens: v })} />
            </Field>
            {msg && <p className="text-sm text-stone-600">{msg}</p>}
            <button className="w-full rounded-lg bg-brand py-2.5 font-semibold text-white">Save profile</button>
          </form>
        )}

        {tab === "orders" && (
          <ul className="space-y-2">
            {orders.length === 0 && <li className="text-sm text-stone-500">No orders yet.</li>}
            {orders.map((o) => (
              <li key={o.order_id} className="rounded-lg border border-stone-200 p-3 text-sm">
                <div className="flex justify-between font-medium">
                  <span>{o.restaurant.name}</span>
                  <span>₹{o.total}</span>
                </div>
                <div className="text-xs text-stone-500">
                  {o.order_id} · {new Date(o.placed_at).toLocaleString()} · {STATUS_LABEL[o.status]}
                </div>
                <div className="mt-1 text-xs">{o.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}</div>
              </li>
            ))}
          </ul>
        )}

        {tab === "mcp" && (
          <div className="space-y-4 text-sm">
            <p>
              Order from any MCP-capable assistant. Create a personal token; it acts as you (your diet, allergens and address apply) and can be revoked any
              time.
            </p>
            <button onClick={createToken} className="rounded-lg bg-stone-900 px-4 py-2 font-medium text-white">
              Create MCP token
            </button>
            {newToken && (
              <div className="space-y-2 rounded-lg bg-amber-50 p-3">
                <div className="font-medium">Copy it now, it won't be shown again:</div>
                <code className="block break-all rounded bg-white p-2 text-xs">{newToken.token}</code>
                <div className="font-medium">Endpoint</div>
                <code className="block rounded bg-white p-2 text-xs">{newToken.mcp_url}</code>
                <div className="font-medium">Claude Desktop (claude_desktop_config.json)</div>
                <pre className="overflow-x-auto rounded bg-white p-2 text-xs">{claudeConfig}</pre>
              </div>
            )}
            <ul className="space-y-1">
              {tokens.map((t) => (
                <li key={t.token_prefix} className="flex items-center justify-between rounded border border-stone-200 px-3 py-2 text-xs">
                  <span className="font-mono">{t.token_prefix}…</span>
                  <span className="text-stone-500">{t.last_used_at ? `used ${new Date(t.last_used_at).toLocaleString()}` : "never used"}</span>
                  <button onClick={() => revoke(t.token_prefix)} className="text-red-600 underline">
                    revoke
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
