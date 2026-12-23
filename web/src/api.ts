/** Small typed client for the Twiggy REST API and SSE streams. */

export interface Profile {
  id: string;
  email: string | null;
  name: string;
  phone: string | null;
  address: { line: string; city: string; lat: number; lng: number };
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  budget: number;
}

export interface CartItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
  line_total: number;
  veg_type: string;
  spice_level: number;
  allergens: string[];
  eta_minutes: number;
  suitable_for_you: boolean;
  added_by?: string;
}

export interface Cart {
  restaurant: { id: string; name: string; is_open: boolean; cuisine: string } | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  total: number;
  eta_minutes: number | null;
  budget: number;
  warnings: string[];
  avoid_allergens: string[];
}

export interface Order {
  order_id: string;
  status: string;
  restaurant: { id: string; name: string };
  items: Array<{ dish_id: string; name: string; quantity: number; price: number; line_total: number }>;
  total: number;
  eta_minutes: number;
  placed_at: string;
  timeline: Array<{ status: string; at: string }>;
  can_cancel: boolean;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

const TOKEN_KEY = "twiggy.token";
export const auth = {
  get token() {
    return localStorage.getItem(TOKEN_KEY);
  },
  set(token: string | null) {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  },
};

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (auth.token) headers.set("Authorization", `Bearer ${auth.token}`);
  if (init.json !== undefined) headers.set("Content-Type", "application/json");
  const res = await fetch(path, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = body?.error ?? {};
    throw new ApiError(res.status, e.code ?? "ERROR", e.message ?? res.statusText, e.details);
  }
  return body as T;
}

/** Read an SSE response with fetch (keeps the bearer token in a header, unlike EventSource). */
export async function readSse(res: Response, onEvent: (event: string, data: any) => void, signal?: AbortSignal) {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  while (true) {
    if (signal?.aborted) break;
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = "message";
      let data = "";
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (!data) continue;
      try {
        onEvent(event, JSON.parse(data));
      } catch {
        /* ignore malformed */
      }
    }
  }
}

export async function streamPost(path: string, json: unknown, onEvent: (event: string, data: any) => void, signal?: AbortSignal) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth.token}` },
    body: JSON.stringify(json),
    signal,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body?.error?.code ?? "ERROR", body?.error?.message ?? res.statusText);
  }
  await readSse(res, onEvent, signal);
}

export const DIETS: Array<{ value: Profile["diet"]; label: string }> = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-vegetarian" },
];
export const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];
export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
export const STATUS_LABEL: Record<string, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted by restaurant",
  PREPARING: "Being prepared",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};
export const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
