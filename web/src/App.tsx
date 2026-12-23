import { useCallback, useEffect, useRef, useState } from "react";
import { api, auth, readSse, streamPost, type Cart, type Profile } from "./api";
import { AuthScreen } from "./components/Auth";
import { CartPanel } from "./components/CartPanel";
import { Chat, type ChatItem } from "./components/Chat";
import { GroupPage } from "./components/GroupPage";
import { ProfilePanel } from "./components/Profile";

function newConversationId() {
  return `c_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

interface Usual {
  has_history: boolean;
  usual: { restaurant_name: string; is_open: boolean; dishes: Array<{ name: string; still_suitable: boolean; usual_quantity: number }> } | null;
}
interface Suggestions {
  reason: string;
  weather: { temperature_c: number; description: string } | null;
  suggestions: Array<{ dish_name: string; restaurant_name: string; price: number }>;
}

function Main({ profile, setProfile, onLogout }: { profile: Profile; setProfile: (p: Profile) => void; onLogout: () => void }) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [busy, setBusy] = useState(false);
  const [constraints, setConstraints] = useState<{ avoid: string[]; diet: string; maxTotal?: number; maxEta?: number } | null>(null);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [showProfile, setShowProfile] = useState(false);
  const [usual, setUsual] = useState<Usual | null>(null);
  const [sugs, setSugs] = useState<Suggestions | null>(null);
  const [showCart, setShowCart] = useState(false);
  const convRef = useRef<string>(sessionStorage.getItem("twiggy.conv") ?? newConversationId());

  useEffect(() => {
    sessionStorage.setItem("twiggy.conv", convRef.current);
    api<Cart>("/api/cart").then(setCart).catch(() => undefined);
    api<Usual>("/api/usual").then(setUsual).catch(() => undefined);
    api<Suggestions>("/api/suggestions").then(setSugs).catch(() => undefined);
  }, []);

  // G3: live order status pushed over SSE, shown in the chat.
  useEffect(() => {
    const ctrl = new AbortController();
    let stopped = false;
    async function connect() {
      while (!stopped) {
        try {
          const res = await fetch("/api/orders/events", { headers: { Authorization: `Bearer ${auth.token}` }, signal: ctrl.signal });
          await readSse(
            res,
            (event, data) => {
              if (event !== "status") return;
              setStatuses((s) => ({ ...s, [data.order_id]: data.status }));
              if (data.status !== "PLACED") setItems((it) => [...it, { kind: "status", order_id: data.order_id, status: data.status, at: data.at }]);
            },
            ctrl.signal,
          );
        } catch {
          /* reconnect below */
        }
        if (!stopped) await new Promise((r) => setTimeout(r, 3000));
      }
    }
    connect();
    return () => {
      stopped = true;
      ctrl.abort();
    };
  }, []);

  const send = useCallback(async (text: string) => {
    setBusy(true);
    setItems((it) => [...it, { kind: "user", text }, { kind: "assistant", text: "", tools: [], guards: [], streaming: true }]);
    const patch = (fn: (a: Extract<ChatItem, { kind: "assistant" }>) => Extract<ChatItem, { kind: "assistant" }>) =>
      setItems((it) => {
        const copy = [...it];
        for (let i = copy.length - 1; i >= 0; i--) {
          const c = copy[i];
          if (c.kind === "assistant") {
            copy[i] = fn(c);
            break;
          }
        }
        return copy;
      });
    try {
      await streamPost("/api/chat", { conversation_id: convRef.current, message: text }, (event, d) => {
        switch (event) {
          case "text":
            patch((a) => ({ ...a, text: a.text + d.delta }));
            break;
          case "tool_call":
            patch((a) => ({ ...a, tools: [...a.tools, { id: d.id, name: d.name, args: d.args }] }));
            break;
          case "tool_result":
            patch((a) => ({ ...a, tools: a.tools.map((t) => (t.id === d.id ? { ...t, ok: d.ok, summary: d.summary, code: d.error?.code } : t)) }));
            break;
          case "guard":
            patch((a) => ({ ...a, guards: [...a.guards, d.message] }));
            break;
          case "cart":
            setCart(d.cart);
            break;
          case "options":
            patch((a) => ({ ...a, options: d.options }));
            break;
          case "preview":
            patch((a) => ({ ...a, preview: d.preview }));
            break;
          case "order":
            setStatuses((s) => ({ ...s, [d.order.order_id]: d.order.status }));
            patch((a) => ({ ...a, order: d.order }));
            break;
          case "constraints":
            setConstraints(d.constraints);
            break;
          case "done":
            patch((a) => ({ ...a, streaming: false, text: a.text.trim() ? a.text : d.reply, meta: { latency_ms: d.latency_ms, tool_calls: d.tool_calls, model: d.model } }));
            break;
          case "error":
            patch((a) => ({ ...a, streaming: false, error: d.message }));
            break;
        }
      });
    } catch (e) {
      patch((a) => ({ ...a, streaming: false, error: (e as Error).message }));
    } finally {
      patch((a) => ({ ...a, streaming: false }));
      setBusy(false);
    }
  }, []);

  async function newChat() {
    await api("/api/chat/reset", { method: "POST", json: { conversation_id: convRef.current } }).catch(() => undefined);
    convRef.current = newConversationId();
    sessionStorage.setItem("twiggy.conv", convRef.current);
    setItems([]);
    setConstraints(null);
  }

  const first = profile.name ? profile.name.split(" ")[0] : "there";
  const usualDishes = usual?.usual?.dishes.filter((d) => d.still_suitable) ?? [];
  const intro = (
    <div className="mx-auto max-w-xl space-y-4 pt-6 text-center">
      <div className="text-5xl">🧞</div>
      <h2 className="text-xl font-semibold">Hi {first}, what are you craving?</h2>
      <p className="text-sm text-stone-500">
        Delivering to {profile.address.line}, {profile.address.city}. I'll stick to your {profile.diet} diet
        {profile.allergens.length > 0 && <> and avoid {profile.allergens.join(", ").replace(/_/g, " ")}</>}.
      </p>
      {usual?.usual && usual.usual.is_open && usualDishes.length > 0 && (
        <button
          onClick={() => send(`Order my usual from ${usual.usual!.restaurant_name}`)}
          className="mx-auto block rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-left text-sm hover:bg-amber-100"
        >
          ⭐ <strong>Your usual from {usual.usual.restaurant_name}?</strong>
          <div className="text-xs text-stone-600">{usualDishes.map((d) => `${d.usual_quantity}× ${d.name}`).join(", ")}</div>
        </button>
      )}
      {sugs && sugs.suggestions.length > 0 && (
        <div>
          <div className="mb-2 text-xs text-stone-500">
            💡 {sugs.reason}
            {sugs.weather && ` (${sugs.weather.temperature_c}°C, ${sugs.weather.description})`}
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {sugs.suggestions.slice(0, 4).map((s) => (
              <button
                key={s.dish_name + s.restaurant_name}
                onClick={() => send(`${s.dish_name} from ${s.restaurant_name}`)}
                className="rounded-full border border-stone-300 bg-white px-3 py-1 text-sm hover:border-brand"
              >
                {s.dish_name} · ₹{s.price}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap justify-center gap-2 pt-2 text-sm">
        {["Something spicy under ₹300 in 30 min", "Kuch halka sa lunch, 250 tak", "Track my order"].map((t) => (
          <button key={t} onClick={() => send(t)} className="rounded-full bg-stone-100 px-3 py-1 hover:bg-stone-200">
            {t}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center gap-3 border-b border-stone-200 bg-white px-4 py-2">
        <span className="text-2xl">🧞</span>
        <div className="flex-1">
          <div className="font-bold leading-tight">Twiggy Genie</div>
          <div className="text-xs text-stone-500">
            {profile.address.city} · {profile.diet} · budget ₹{profile.budget}
          </div>
        </div>
        <button onClick={newChat} className="rounded-lg px-3 py-1.5 text-sm hover:bg-stone-100">
          New chat
        </button>
        <button onClick={() => setShowCart((s) => !s)} className="rounded-lg px-3 py-1.5 text-sm hover:bg-stone-100 lg:hidden">
          🛒 {cart?.item_count ?? 0}
        </button>
        <button onClick={() => setShowProfile(true)} className="rounded-lg px-3 py-1.5 text-sm hover:bg-stone-100">
          Profile
        </button>
        <button onClick={onLogout} className="rounded-lg px-3 py-1.5 text-sm text-stone-500 hover:bg-stone-100">
          Log out
        </button>
      </header>
      <div className="flex min-h-0 flex-1">
        <main className="min-w-0 flex-1">
          <Chat items={items} busy={busy} onSend={send} statuses={statuses} intro={intro} />
        </main>
        <div className={`${showCart ? "fixed inset-y-0 right-0 z-10 w-80 shadow-xl" : "hidden"} border-l border-stone-200 bg-stone-50 lg:static lg:block lg:w-96`}>
          <CartPanel cart={cart} constraints={constraints} onCart={setCart} onAsk={send} busy={busy} />
        </div>
      </div>
      {showProfile && <ProfilePanel profile={profile} onSaved={setProfile} onClose={() => setShowProfile(false)} />}
    </div>
  );
}

export function App() {
  const groupMatch = /^\/group\/([\w-]+)$/.exec(window.location.pathname);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (groupMatch || !auth.token) return setChecked(true);
    api<{ user: Profile }>("/api/me")
      .then((r) => setProfile(r.user))
      .catch(() => auth.set(null))
      .finally(() => setChecked(true));
  }, []);

  if (groupMatch) return <GroupPage code={groupMatch[1]} />;
  if (!checked) return null;
  if (!profile) return <AuthScreen onAuthed={setProfile} />;
  return (
    <Main
      profile={profile}
      setProfile={setProfile}
      onLogout={async () => {
        await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
        auth.set(null);
        sessionStorage.removeItem("twiggy.conv");
        setProfile(null);
      }}
    />
  );
}
