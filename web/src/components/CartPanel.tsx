import { useState } from "react";
import { api, type Cart } from "../api";

const VEG_DOT: Record<string, string> = { veg: "border-green-600 bg-green-600", egg: "border-amber-500 bg-amber-500", nonveg: "border-red-600 bg-red-600" };

export function VegMark({ type }: { type: string }) {
  return (
    <span className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border-2 ${VEG_DOT[type]?.split(" ")[0] ?? ""}`} title={type}>
      <span className={`h-1.5 w-1.5 rounded-full ${VEG_DOT[type]?.split(" ")[1] ?? ""}`} />
    </span>
  );
}

interface Props {
  cart: Cart | null;
  constraints: { avoid: string[]; diet: string; maxTotal?: number; maxEta?: number } | null;
  onCart: (c: Cart) => void;
  onAsk: (text: string) => void;
  busy: boolean;
}

export function CartPanel({ cart, constraints, onCart, onAsk, busy }: Props) {
  const [group, setGroup] = useState<{ code: string; share_url: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function setQty(dishId: string, quantity: number) {
    setError(null);
    try {
      onCart(await api<Cart>(`/api/cart/items/${dishId}`, { method: "PATCH", json: { quantity } }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function startGroup() {
    if (!cart?.restaurant) return;
    setError(null);
    try {
      const g = await api<{ code: string; share_url: string }>("/api/groups", { method: "POST", json: { restaurant_id: cart.restaurant.id } });
      // Link to wherever this app is being served from (dev server, LAN, or the deployment).
      const share_url = `${window.location.origin}/group/${g.code}`;
      setGroup({ code: g.code, share_url });
      await navigator.clipboard?.writeText(share_url).catch(() => undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function checkoutGroup() {
    if (!group) return;
    try {
      onCart(await api<Cart>(`/api/groups/${group.code}/checkout`, { method: "POST" }));
      setGroup(null);
      onAsk("I've pulled in the group order. Show me the summary.");
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const empty = !cart || cart.items.length === 0;
  return (
    <aside className="flex h-full flex-col">
      <div className="border-b border-stone-200 p-4">
        <h2 className="text-lg font-semibold">Your cart</h2>
        {cart?.restaurant && (
          <p className="text-sm text-stone-500">
            {cart.restaurant.name} · {cart.restaurant.cuisine}
            {!cart.restaurant.is_open && <span className="ml-1 font-semibold text-red-600">(closed)</span>}
          </p>
        )}
      </div>

      {constraints && (constraints.avoid.length > 0 || constraints.maxTotal || constraints.maxEta) && (
        <div className="flex flex-wrap gap-1.5 border-b border-stone-200 px-4 py-2 text-xs">
          <span className="text-stone-500">Genie is enforcing:</span>
          <span className="rounded-full bg-green-50 px-2 py-0.5 text-green-800">{constraints.diet}</span>
          {constraints.avoid.map((a) => (
            <span key={a} className="rounded-full bg-red-50 px-2 py-0.5 text-red-700">
              no {a.replace("_", " ")}
            </span>
          ))}
          {constraints.maxTotal && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-800">≤ ₹{constraints.maxTotal}</span>}
          {constraints.maxEta && <span className="rounded-full bg-sky-50 px-2 py-0.5 text-sky-800">≤ {constraints.maxEta} min</span>}
        </div>
      )}

      <div className="scroll-thin flex-1 overflow-y-auto p-4">
        {empty ? (
          <div className="mt-10 text-center text-sm text-stone-400">
            <div className="mb-2 text-4xl">🛒</div>
            Nothing here yet. Ask Genie for something tasty.
          </div>
        ) : (
          <ul className="space-y-3">
            {cart!.items.map((i) => (
              <li key={i.id} className="rounded-xl border border-stone-200 bg-white p-3">
                <div className="flex items-start gap-2">
                  <VegMark type={i.veg_type} />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium leading-tight">{i.name}</div>
                    <div className="mt-0.5 text-xs text-stone-500">
                      ₹{i.price} · {"🌶".repeat(Math.max(1, i.spice_level))} · ~{i.eta_minutes} min
                      {i.allergens.length > 0 && <> · contains {i.allergens.join(", ").replace(/_/g, " ")}</>}
                    </div>
                    {i.added_by && <div className="mt-0.5 text-xs text-violet-600">added by {i.added_by}</div>}
                  </div>
                  <div className="text-right font-semibold">₹{i.line_total}</div>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <button disabled={busy} onClick={() => setQty(i.id, i.quantity - 1)} className="h-7 w-7 rounded-full border border-stone-300 text-lg leading-none hover:bg-stone-100">
                    −
                  </button>
                  <span className="w-6 text-center text-sm font-medium">{i.quantity}</span>
                  <button disabled={busy} onClick={() => setQty(i.id, i.quantity + 1)} className="h-7 w-7 rounded-full border border-stone-300 text-lg leading-none hover:bg-stone-100">
                    +
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {cart?.warnings.map((w) => (
          <p key={w} className="mt-3 rounded-lg bg-amber-50 p-2 text-xs text-amber-800">
            {w.replace(/^[A-Z_]+: /, "")}
          </p>
        ))}
        {error && <p className="mt-3 rounded-lg bg-red-50 p-2 text-xs text-red-700">{error}</p>}
      </div>

      <div className="space-y-2 border-t border-stone-200 p-4">
        <div className="flex justify-between text-sm text-stone-500">
          <span>Delivery</span>
          <span>Free</span>
        </div>
        <div className="flex justify-between text-lg font-semibold">
          <span>Total</span>
          <span>₹{cart?.total ?? 0}</span>
        </div>
        {cart?.eta_minutes != null && <div className="text-right text-xs text-stone-500">Arrives in ~{cart.eta_minutes} min</div>}
        <button
          disabled={empty || busy}
          onClick={() => onAsk("Show me the order summary")}
          className="w-full rounded-lg bg-brand py-2.5 font-semibold text-white hover:bg-brand-dark disabled:opacity-40"
        >
          Review &amp; confirm with Genie
        </button>
        {!empty && !group && (
          <button onClick={startGroup} className="w-full rounded-lg border border-violet-300 py-2 text-sm font-medium text-violet-700 hover:bg-violet-50">
            👥 Start a group order here
          </button>
        )}
        {group && (
          <div className="space-y-2 rounded-lg bg-violet-50 p-2 text-xs text-violet-800">
            <div>Link copied. Friends can add dishes at:</div>
            <input readOnly value={group.share_url} className="w-full rounded border border-violet-200 bg-white px-2 py-1" onFocus={(e) => e.currentTarget.select()} />
            <button onClick={checkoutGroup} className="w-full rounded-md bg-violet-600 py-1.5 font-semibold text-white">
              Pull friends' items into my cart
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
