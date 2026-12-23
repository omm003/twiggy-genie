import { useState } from "react";
import { ALLERGENS, CITIES, DIETS, api, auth, type Profile } from "../api";

export function AllergenPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {ALLERGENS.map((a) => {
        const on = value.includes(a);
        return (
          <button
            type="button"
            key={a}
            onClick={() => onChange(on ? value.filter((x) => x !== a) : [...value, a])}
            className={`rounded-full border px-3 py-1 text-sm ${on ? "border-red-500 bg-red-50 text-red-700" : "border-stone-300 bg-white text-stone-600"}`}
          >
            {on ? "✕ " : ""}
            {a.replace("_", " ")}
          </button>
        );
      })}
    </div>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-stone-700">{label}</span>
      {children}
    </label>
  );
}

export const inputCls = "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 outline-none focus:border-brand focus:ring-2 focus:ring-orange-100";

/** Digits only, no leading zeros. Kept as a string while typing so clearing the field doesn't leave a 0 behind. */
export function cleanBudget(raw: string): string {
  return raw.replace(/\D/g, "").replace(/^0+/, "").slice(0, 6);
}

/** Returns an error message, or null if the budget is usable. */
export function budgetError(budget: string): string | null {
  const n = Number(budget);
  if (!budget) return "Enter a default budget.";
  if (n < 50) return "Budget must be at least ₹50.";
  if (n > 100000) return "Budget can be at most ₹1,00,000.";
  return null;
}

export function BudgetInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      className={inputCls}
      type="text"
      inputMode="numeric"
      placeholder="500"
      value={value}
      onChange={(e) => onChange(cleanBudget(e.target.value))}
    />
  );
}

export function AuthScreen({ onAuthed }: { onAuthed: (p: Profile) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [form, setForm] = useState({
    email: "",
    password: "",
    name: "",
    city: "Bengaluru",
    address_line: "",
    diet: "veg" as Profile["diet"],
    allergens: [] as string[],
    budget: "500",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "signup") {
        const bad = budgetError(form.budget);
        if (bad) throw new Error(bad);
      }
      const body = mode === "login" ? { email: form.email, password: form.password } : { ...form, budget: Number(form.budget) };
      const res = await api<{ token: string; user: Profile }>(`/api/auth/${mode}`, { method: "POST", json: body });
      auth.set(res.token);
      onAuthed(res.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-orange-50 to-amber-100 p-4">
      <form onSubmit={submit} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl">
        <div className="text-center">
          <div className="text-4xl">🧞</div>
          <h1 className="text-2xl font-bold">Twiggy Genie</h1>
          <p className="text-sm text-stone-500">Order food by just asking.</p>
        </div>
        <div className="grid grid-cols-2 rounded-lg bg-stone-100 p-1 text-sm font-medium">
          {(["signup", "login"] as const).map((m) => (
            <button type="button" key={m} onClick={() => setMode(m)} className={`rounded-md py-1.5 ${mode === m ? "bg-white shadow" : "text-stone-500"}`}>
              {m === "signup" ? "Sign up" : "Log in"}
            </button>
          ))}
        </div>
        <Field label="Email">
          <input className={inputCls} type="email" required value={form.email} onChange={(e) => set("email", e.target.value)} autoComplete="email" />
        </Field>
        <Field label="Password">
          <input
            className={inputCls}
            type="password"
            required
            minLength={mode === "signup" ? 8 : 1}
            value={form.password}
            onChange={(e) => set("password", e.target.value)}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
          />
        </Field>
        {mode === "signup" && (
          <>
            <Field label="Name">
              <input className={inputCls} value={form.name} onChange={(e) => set("name", e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="City">
                <select className={inputCls} value={form.city} onChange={(e) => set("city", e.target.value)}>
                  {CITIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field label="Default budget (₹)">
                <BudgetInput value={form.budget} onChange={(v) => set("budget", v)} />
              </Field>
            </div>
            <Field label="Delivery address">
              <input className={inputCls} placeholder="Flat, street, area" value={form.address_line} onChange={(e) => set("address_line", e.target.value)} />
            </Field>
            <Field label="Diet">
              <select className={inputCls} value={form.diet} onChange={(e) => set("diet", e.target.value as Profile["diet"])}>
                {DIETS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Allergies (tap to mark)">
              <AllergenPicker value={form.allergens} onChange={(v) => set("allergens", v)} />
            </Field>
          </>
        )}
        {error && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{error}</p>}
        <button disabled={busy} className="w-full rounded-lg bg-brand py-2.5 font-semibold text-white hover:bg-brand-dark disabled:opacity-60">
          {busy ? "…" : mode === "signup" ? "Create account" : "Log in"}
        </button>
      </form>
    </div>
  );
}
