/**
 * Suggestions from time of day (IST) and the current weather in the user's
 * city (Open-Meteo, no key needed). Weather is optional: if the lookup fails
 * or times out we fall back to time of day alone.
 */
import { CITY_CENTERS, type City } from "../domain/geo.js";
import { searchRestaurants } from "./catalog.js";
import type { User } from "./users.js";

export type Daypart = "breakfast" | "lunch" | "evening_snack" | "dinner" | "late_night";

export function daypart(now = new Date()): Daypart {
  const h = new Date(now.getTime() + 330 * 60_000).getUTCHours();
  if (h >= 6 && h < 11) return "breakfast";
  if (h >= 11 && h < 16) return "lunch";
  if (h >= 16 && h < 19) return "evening_snack";
  if (h >= 19 && h < 23) return "dinner";
  return "late_night";
}

interface Weather {
  temperature_c: number;
  raining: boolean;
  description: string;
}

const weatherCache = new Map<City, { at: number; value: Weather | null }>();

export async function currentWeather(city: City): Promise<Weather | null> {
  const hit = weatherCache.get(city);
  if (hit && Date.now() - hit.at < 15 * 60_000) return hit.value;
  const { lat, lng } = CITY_CENTERS[city];
  let value: Weather | null = null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation,weather_code`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (res.ok) {
      const j = (await res.json()) as { current?: { temperature_2m: number; precipitation: number; weather_code: number } };
      if (j.current) {
        const code = j.current.weather_code;
        const raining = j.current.precipitation > 0 || (code >= 51 && code <= 99);
        value = {
          temperature_c: Math.round(j.current.temperature_2m),
          raining,
          description: raining ? "rainy" : j.current.temperature_2m >= 32 ? "hot" : j.current.temperature_2m <= 18 ? "cool" : "pleasant",
        };
      }
    }
  } catch {
    value = null;
  }
  weatherCache.set(city, { at: Date.now(), value });
  return value;
}

const DAYPART_QUERIES: Record<Daypart, string[]> = {
  breakfast: ["idli", "dosa", "upma", "paratha", "medu vada"],
  lunch: ["thali", "biryani", "khichdi", "jeera rice", "bowl"],
  evening_snack: ["chaat", "pav", "puri", "roll", "manchurian"],
  dinner: ["biryani", "butter masala", "dal makhani", "curry", "noodles"],
  late_night: ["biryani", "roll", "fried rice", "brownie", "gulab jamun"],
};

function weatherQueries(w: Weather | null): { queries: string[]; reason: string } | null {
  if (!w) return null;
  if (w.raining) return { queries: ["vada", "pav bhaji", "masala dosa", "bhaji"], reason: "it's raining, so hot and crispy" };
  if (w.temperature_c >= 32) return { queries: ["custard", "salad", "rasmalai", "sprouts"], reason: `it's ${w.temperature_c}°C, so something light and cool` };
  if (w.temperature_c <= 18) return { queries: ["dal makhani", "rogan josh", "khichdi", "sambar"], reason: `it's a cool ${w.temperature_c}°C, so something warm` };
  return null;
}

export async function getSuggestions(user: User, now = new Date()) {
  const part = daypart(now);
  const weather = await currentWeather(user.city);
  const wq = weatherQueries(weather);
  const queries = [...(wq?.queries ?? []), ...DAYPART_QUERIES[part]];
  const seen = new Set<string>();
  const suggestions: Array<{ restaurant_id: string; restaurant_name: string; dish_id: string; dish_name: string; price: number; eta_minutes: number; spice_level: number }> = [];
  for (const q of queries) {
    if (suggestions.length >= 6) break;
    const res = await searchRestaurants(user, { query: q, sort: "relevance", limit: 3 });
    for (const r of res.restaurants) {
      const d = r.top_matches[0];
      if (!d || seen.has(d.name.replace(/ \(.*\)$/, ""))) continue;
      seen.add(d.name.replace(/ \(.*\)$/, ""));
      suggestions.push({
        restaurant_id: r.id,
        restaurant_name: r.name,
        dish_id: d.id,
        dish_name: d.name,
        price: d.price,
        eta_minutes: d.eta_minutes,
        spice_level: d.spice_level,
      });
      break;
    }
  }
  const label = { breakfast: "breakfast", lunch: "lunch", evening_snack: "an evening snack", dinner: "dinner", late_night: "a late-night bite" }[part];
  return {
    time_of_day: part,
    weather,
    reason: wq ? `It's ${label} time and ${wq.reason}.` : `It's ${label} time.`,
    suggestions,
  };
}
