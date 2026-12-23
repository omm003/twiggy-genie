import { useEffect, useRef, useState } from "react";
import { LIFECYCLE, STATUS_LABEL } from "../api";
import { listen, speak, speechSupported } from "../voice";

export interface ToolStep {
  id: string;
  name: string;
  args: Record<string, unknown>;
  ok?: boolean;
  summary?: string;
  code?: string;
}

/** Codes that mean a safety rule stopped something: shown as "blocked by guardrails". */
const GUARD_CODES = new Set([
  "DIET_VIOLATION",
  "ALLERGEN_VIOLATION",
  "RESTAURANT_CLOSED",
  "BUDGET_LIMIT",
  "GENIE_CONSTRAINT",
  "GENIE_BLOCKED",
  "HIGH_VALUE_CONFIRMATION_REQUIRED",
]);
/** Codes that are ordinary answers ("no orders yet", "cart empty"), not errors. */
const INFO_CODES = new Set(["NOT_FOUND", "CART_EMPTY", "CANCEL_NOT_ALLOWED", "SEARCH_LIMIT"]);

export interface DishOption {
  dish_id: string;
  name: string;
  price: number;
  eta_minutes: number;
  spice_level: number;
  veg_type: string;
  rating: number;
  restaurant_id: string;
  restaurant_name: string;
}

export type ChatItem =
  | { kind: "user"; text: string }
  | {
      kind: "assistant";
      text: string;
      tools: ToolStep[];
      guards: string[];
      preview?: any;
      order?: any;
      options?: DishOption[];
      streaming: boolean;
      meta?: { latency_ms: number; tool_calls: number; model: string };
      error?: string;
    }
  | { kind: "status"; order_id: string; status: string; at: string };

function OptionCards({ options, onPick, active }: { options: DishOption[]; onPick: (t: string) => void; active: boolean }) {
  return (
    <div className="mt-2 grid gap-2 sm:grid-cols-2">
      {options.map((o) => (
        <div key={o.dish_id} className="flex items-center gap-2 rounded-xl border border-stone-200 bg-white p-2.5 text-sm shadow-sm">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${o.veg_type === "veg" ? "bg-green-600" : o.veg_type === "egg" ? "bg-amber-500" : "bg-red-600"}`} />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{o.name}</div>
            <div className="truncate text-xs text-stone-500">
              {o.restaurant_name} · ₹{o.price} · ~{o.eta_minutes} min · ★{o.rating}
            </div>
          </div>
          <button
            disabled={!active}
            onClick={() => onPick(`Add 1 × ${o.name} (${o.dish_id}) from ${o.restaurant_name}`)}
            className="shrink-0 rounded-lg border border-brand px-2.5 py-1 text-xs font-semibold text-brand hover:bg-orange-50 disabled:opacity-40"
          >
            Add
          </button>
        </div>
      ))}
    </div>
  );
}

function QuickReplies({ item, onSend }: { item: Extract<ChatItem, { kind: "assistant" }>; onSend: (t: string) => void }) {
  let chips: string[] = [];
  if (item.order && item.order.status !== "CANCELLED") chips = ["Track my order", "Order something else"];
  else if (item.preview) chips = ["Make it two", "Something less spicy", "Add a dessert", "Cheaper option"];
  else if (item.options?.length) chips = ["Cheaper ones", "Faster delivery", "Something else"];
  if (!chips.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {chips.map((c) => (
        <button key={c} onClick={() => onSend(c)} className="rounded-full border border-stone-300 bg-white px-3 py-1 text-xs hover:border-brand hover:text-brand">
          {c}
        </button>
      ))}
    </div>
  );
}

function RichText({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, i) => (
        <p key={i} className={line.trim() ? "" : "h-2"}>
          {line.split(/(\*\*[^*]+\*\*)/g).map((part, j) =>
            part.startsWith("**") && part.endsWith("**") ? <strong key={j}>{part.slice(2, -2)}</strong> : <span key={j}>{part}</span>,
          )}
        </p>
      ))}
    </>
  );
}

const TOOL_ICON: Record<string, string> = {
  search_restaurants: "🔎",
  get_menu: "📋",
  add_to_cart: "➕",
  update_cart_item: "✏️",
  clear_cart: "🧹",
  view_cart: "🛒",
  preview_order: "🧾",
  place_order: "✅",
  track_order: "🛵",
  cancel_order: "✖️",
  get_usual_order: "⭐",
  get_suggestions: "💡",
  start_group_order: "👥",
  checkout_group_order: "👥",
};

function ToolTrace({ tools, guards }: { tools: ToolStep[]; guards: string[] }) {
  const [open, setOpen] = useState(false);
  if (!tools.length) return null;
  const blocked = tools.filter((t) => t.ok === false && t.code && GUARD_CODES.has(t.code)).length;
  return (
    <div className="mb-2 rounded-lg border border-stone-200 bg-stone-50 text-xs">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-stone-600">
        <span>{open ? "▾" : "▸"}</span>
        <span className="font-medium">
          {tools.length} tool call{tools.length > 1 ? "s" : ""}
        </span>
        <span className="truncate text-stone-400">{tools.map((t) => t.name).join(" → ")}</span>
        {blocked > 0 && <span className="ml-auto rounded bg-amber-100 px-1.5 text-amber-800">🛡 {blocked} blocked by guardrails</span>}
      </button>
      {open && (
        <ol className="space-y-1.5 border-t border-stone-200 px-3 py-2">
          {tools.map((t) => (
            <li key={t.id} className="font-mono">
              <div className="flex gap-1.5">
                <span>{TOOL_ICON[t.name] ?? "🔧"}</span>
                <span className="font-semibold">{t.name}</span>
                <span className="truncate text-stone-500">{JSON.stringify(t.args)}</span>
              </div>
              <div
                className={`pl-6 ${
                  t.ok === undefined
                    ? "text-stone-400"
                    : t.ok
                      ? "text-green-700"
                      : t.code && GUARD_CODES.has(t.code)
                        ? "text-amber-700"
                        : t.code && INFO_CODES.has(t.code)
                          ? "text-stone-500"
                          : "text-red-600"
                }`}
              >
                {t.ok === undefined ? "running…" : t.summary}
              </div>
            </li>
          ))}
          {guards.map((g, i) => (
            <li key={i} className="rounded bg-amber-50 px-2 py-1 text-amber-800">
              🛡 {g}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function PreviewCard({ p, onAnswer, active }: { p: any; onAnswer: (t: string) => void; active: boolean }) {
  return (
    <div className="mt-2 rounded-xl border-2 border-orange-200 bg-orange-50/50 p-3 text-sm">
      <div className="mb-1 font-semibold">🧾 Order summary · {p.restaurant.name}</div>
      <ul className="mb-2 space-y-0.5">
        {p.items.map((i: any) => (
          <li key={i.dish_id} className="flex justify-between">
            <span>
              {i.quantity} × {i.name}
            </span>
            <span>₹{i.line_total}</span>
          </li>
        ))}
      </ul>
      <div className="flex justify-between border-t border-orange-200 pt-1 font-semibold">
        <span>Total</span>
        <span>₹{p.total}</span>
      </div>
      <div className="mt-1 text-xs text-stone-600">
        Delivering to {p.delivery_address.line}, {p.delivery_address.city} · ~{p.eta_minutes} min
      </div>
      {p.over_budget && <div className="mt-1 text-xs text-amber-700">Above your default budget of ₹{p.budget}.</div>}
      {p.requires_high_value_confirmation && <div className="mt-1 text-xs font-medium text-red-700">Over ₹2,000: Genie will ask you to confirm twice.</div>}
      {active && (
        <div className="mt-3 flex gap-2">
          <button onClick={() => onAnswer("yes")} className="flex-1 rounded-lg bg-green-600 py-2 font-semibold text-white hover:bg-green-700">
            Yes, place it
          </button>
          <button onClick={() => onAnswer("no")} className="flex-1 rounded-lg border border-stone-300 bg-white py-2 font-medium hover:bg-stone-50">
            Not yet
          </button>
        </div>
      )}
    </div>
  );
}

export function OrderCard({ order, status, onAsk }: { order: any; status: string; onAsk: (t: string) => void }) {
  const idx = LIFECYCLE.indexOf(status);
  const cancelled = status === "CANCELLED";
  return (
    <div className="mt-2 rounded-xl border border-green-200 bg-green-50/60 p-3 text-sm">
      <div className="flex justify-between font-semibold">
        <span>
          {order.order_id} · {order.restaurant.name}
        </span>
        <span>₹{order.total}</span>
      </div>
      <div className={`mt-1 font-medium ${cancelled ? "text-red-700" : "text-green-800"}`}>{STATUS_LABEL[status] ?? status}</div>
      {!cancelled && (
        <div className="mt-2 flex gap-1">
          {LIFECYCLE.map((s, i) => (
            <div key={s} className={`h-1.5 flex-1 rounded-full ${i <= idx ? "bg-green-500" : "bg-stone-200"}`} title={STATUS_LABEL[s]} />
          ))}
        </div>
      )}
      {(status === "PLACED" || status === "ACCEPTED") && (
        <button onClick={() => onAsk(`Cancel order ${order.order_id}`)} className="mt-2 text-xs text-red-700 underline">
          Cancel this order
        </button>
      )}
    </div>
  );
}

interface ChatProps {
  items: ChatItem[];
  busy: boolean;
  onSend: (text: string) => void;
  statuses: Record<string, string>;
  intro: React.ReactNode;
}

export function Chat({ items, busy, onSend, statuses, intro }: ChatProps) {
  const [text, setText] = useState("");
  const [listening, setListening] = useState(false);
  const [voiceLang, setVoiceLang] = useState("en-IN");
  const [speakReplies, setSpeakReplies] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const stopRef = useRef<() => void>(() => undefined);
  const endRef = useRef<HTMLDivElement>(null);
  const spokenRef = useRef(0);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [items]);

  // Speak each finished Genie reply once, when voice replies are on.
  useEffect(() => {
    if (!speakReplies) return;
    const last = items[items.length - 1];
    if (last?.kind === "assistant" && !last.streaming && last.text && spokenRef.current !== items.length) {
      spokenRef.current = items.length;
      speak(last.text, voiceLang);
    }
  }, [items, speakReplies, voiceLang]);

  const lastPreviewIdx = (() => {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === "assistant" && it.preview) return i;
      if (it.kind === "user" && i < items.length - 1) break;
    }
    return -1;
  })();

  function send(t: string) {
    const v = t.trim();
    if (!v || busy) return;
    onSend(v);
    setText("");
  }

  function toggleMic() {
    setVoiceError(null);
    if (listening) {
      stopRef.current();
      setListening(false);
      return;
    }
    setListening(true);
    stopRef.current = listen(voiceLang, {
      onInterim: (t) => setText(t),
      onFinal: (t) => {
        setText(t);
        setListening(false);
        send(t);
      },
      onEnd: () => setListening(false),
      onError: (m) => {
        setVoiceError(m);
        setListening(false);
      },
    });
  }

  return (
    <div className="flex h-full flex-col">
      <div className="scroll-thin flex-1 space-y-4 overflow-y-auto p-4">
        {items.length === 0 && intro}
        {items.map((it, i) => {
          if (it.kind === "user")
            return (
              <div key={i} className="flex justify-end">
                <div className="max-w-[80%] rounded-2xl rounded-br-sm bg-brand px-4 py-2 text-white">{it.text}</div>
              </div>
            );
          if (it.kind === "status")
            return (
              <div key={i} className="text-center text-xs text-stone-500">
                🛵 {it.order_id}: <span className="font-medium text-stone-700">{STATUS_LABEL[it.status] ?? it.status}</span> · {new Date(it.at).toLocaleTimeString()}
              </div>
            );
          return (
            <div key={i} className="flex gap-2">
              <div className="mt-1 text-2xl">🧞</div>
              <div className="max-w-[85%] flex-1">
                <ToolTrace tools={it.tools} guards={it.guards} />
                {(it.text || it.streaming) && (
                  <div className="rounded-2xl rounded-tl-sm bg-white px-4 py-2 shadow-sm ring-1 ring-stone-200">
                    {it.text ? <RichText text={it.text} /> : <span className="typing text-stone-400"><span>●</span><span>●</span><span>●</span></span>}
                  </div>
                )}
                {it.error && <div className="mt-1 rounded-lg bg-red-50 p-2 text-sm text-red-700">{it.error}</div>}
                {it.options && !it.preview && <OptionCards options={it.options} onPick={send} active={!busy && i === items.length - 1} />}
                {it.preview && <PreviewCard p={it.preview} onAnswer={send} active={i === lastPreviewIdx && !busy} />}
                {it.order && <OrderCard order={it.order} status={statuses[it.order.order_id] ?? it.order.status} onAsk={send} />}
                {!it.streaming && !busy && i === items.length - 1 && <QuickReplies item={it} onSend={send} />}
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>

      <div className="border-t border-stone-200 bg-white p-3">
        {voiceError && <div className="mb-2 text-xs text-red-600">{voiceError}</div>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
          className="flex items-center gap-2"
        >
          {speechSupported() && (
            <button
              type="button"
              onClick={toggleMic}
              title="Speak your order"
              className={`h-10 w-10 shrink-0 rounded-full text-lg ${listening ? "animate-pulse bg-red-500 text-white" : "bg-stone-100 hover:bg-stone-200"}`}
            >
              🎙
            </button>
          )}
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={listening ? "Listening…" : 'Try "something spicy under ₹300 in 30 min, no peanuts"'}
            className="h-10 flex-1 rounded-full border border-stone-300 px-4 outline-none focus:border-brand"
            maxLength={2000}
          />
          <button disabled={busy || !text.trim()} className="h-10 rounded-full bg-brand px-5 font-semibold text-white disabled:opacity-40">
            Send
          </button>
        </form>
        <div className="mt-2 flex items-center gap-3 text-xs text-stone-500">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={speakReplies} onChange={(e) => setSpeakReplies(e.target.checked)} /> 🔊 Speak replies
          </label>
          <select value={voiceLang} onChange={(e) => setVoiceLang(e.target.value)} className="rounded border border-stone-200 bg-white px-1">
            <option value="en-IN">English (India)</option>
            <option value="hi-IN">Hindi / Hinglish</option>
          </select>
        </div>
      </div>
    </div>
  );
}
