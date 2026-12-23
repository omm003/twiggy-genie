import { useEffect, useState } from "react";
import { api } from "../api";
import { AllergenPicker, inputCls } from "./Auth";
import { VegMark } from "./CartPanel";

interface GroupView {
  code: string;
  status: "OPEN" | "LOCKED";
  host: { first_name: string; diet: string; avoid_allergens: string[] };
  restaurant: { name: string; cuisine: string; rating: number };
  menu: Array<{ id: string; name: string; price: number; veg_type: string; spice_level: number; allergens: string[] }>;
  items: Array<{ id: number; guest_name: string; name: string; quantity: number; price: number }>;
  total: number;
}

/** Public page for friends joining a group order from a shared link. */
export function GroupPage({ code }: { code: string }) {
  const [g, setG] = useState<GroupView | null>(null);
  const [name, setName] = useState(() => localStorage.getItem("twiggy.guest") ?? "");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api<GroupView>(`/api/groups/${code}`)
      .then(setG)
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [code]);

  async function add(dish_id: string) {
    setError(null);
    if (!name.trim()) return setError("Enter your name first.");
    localStorage.setItem("twiggy.guest", name.trim());
    try {
      setG(await api<GroupView>(`/api/groups/${code}/items`, { method: "POST", json: { guest_name: name.trim(), dish_id, guest_allergens: allergens } }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function remove(id: number) {
    try {
      setG(await api<GroupView>(`/api/groups/${code}/items/${id}?guest_name=${encodeURIComponent(name.trim())}`, { method: "DELETE" }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!g) return <div className="p-8 text-center text-stone-500">{error ?? "Loading group order…"}</div>;
  const visibleMenu = g.menu.filter((d) => !d.allergens.some((a) => allergens.includes(a)));
  return (
    <div className="mx-auto max-w-3xl p-4">
      <header className="mb-4 rounded-2xl bg-gradient-to-r from-violet-600 to-orange-500 p-5 text-white">
        <div className="text-sm opacity-90">👥 {g.host.first_name}'s group order</div>
        <h1 className="text-2xl font-bold">{g.restaurant.name}</h1>
        <div className="text-sm opacity-90">
          {g.restaurant.cuisine} · ★ {g.restaurant.rating} · This order follows {g.host.first_name}'s diet ({g.host.diet})
          {g.host.avoid_allergens.length > 0 && ` and avoids ${g.host.avoid_allergens.join(", ")}`}
        </div>
      </header>
      {g.status === "LOCKED" ? (
        <p className="rounded-lg bg-stone-100 p-4 text-center">The host has closed this group order. 🍽</p>
      ) : (
        <div className="mb-4 space-y-2 rounded-xl border border-stone-200 bg-white p-4">
          <input className={inputCls} placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
          <div className="text-xs text-stone-500">Your allergies (we'll hide dishes with these):</div>
          <AllergenPicker value={allergens} onChange={setAllergens} />
        </div>
      )}
      {error && <p className="mb-3 rounded-lg bg-red-50 p-2 text-sm text-red-700">{error}</p>}
      <div className="grid gap-4 md:grid-cols-[1fr_260px]">
        <ul className="space-y-2">
          {visibleMenu.map((d) => (
            <li key={d.id} className="flex items-center gap-3 rounded-lg border border-stone-200 bg-white p-3">
              <VegMark type={d.veg_type} />
              <div className="flex-1">
                <div className="font-medium">{d.name}</div>
                <div className="text-xs text-stone-500">
                  ₹{d.price} · {"🌶".repeat(d.spice_level)} {d.allergens.length > 0 && `· ${d.allergens.join(", ")}`}
                </div>
              </div>
              {g.status === "OPEN" && (
                <button onClick={() => add(d.id)} className="rounded-lg border border-brand px-3 py-1 text-sm font-semibold text-brand hover:bg-orange-50">
                  Add
                </button>
              )}
            </li>
          ))}
        </ul>
        <aside className="h-fit rounded-xl border border-stone-200 bg-white p-4">
          <h2 className="mb-2 font-semibold">In the group cart</h2>
          {g.items.length === 0 && <p className="text-sm text-stone-400">Nothing yet.</p>}
          <ul className="space-y-1 text-sm">
            {g.items.map((i) => (
              <li key={i.id} className="flex justify-between gap-2">
                <span>
                  {i.quantity}× {i.name} <span className="text-xs text-violet-600">({i.guest_name})</span>
                </span>
                {g.status === "OPEN" && i.guest_name === name.trim() && (
                  <button onClick={() => remove(i.id)} className="text-xs text-red-600">
                    remove
                  </button>
                )}
              </li>
            ))}
          </ul>
          <div className="mt-3 flex justify-between border-t pt-2 font-semibold">
            <span>Total</span>
            <span>₹{g.total}</span>
          </div>
          <p className="mt-2 text-xs text-stone-500">{g.host.first_name} reviews and confirms before anything is ordered.</p>
        </aside>
      </div>
    </div>
  );
}
