/**
 * Distances and delivery ETA.
 *
 * ETA = prep_minutes + travel, where
 *   travel = PICKUP_MINUTES + distance_km * MINUTES_PER_KM
 * with distance the haversine distance between the restaurant and the user's
 * address, and riders averaging 30 km/h (2 min/km) in city traffic.
 */
export const PICKUP_MINUTES = 5;
export const MINUTES_PER_KM = 2;

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export type City = (typeof CITIES)[number];

/** Default delivery point per city (a central landmark) for users without coordinates. */
export const CITY_CENTERS: Record<City, { lat: number; lng: number; address: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, address: "MG Road, Bengaluru" },
  Mumbai: { lat: 19.076, lng: 72.8777, address: "Bandra Kurla Complex, Mumbai" },
  Delhi: { lat: 28.6139, lng: 77.209, address: "Connaught Place, New Delhi" },
  Hyderabad: { lat: 17.385, lng: 78.4867, address: "Abids, Hyderabad" },
  Chennai: { lat: 13.0827, lng: 80.2707, address: "Anna Salai, Chennai" },
  Pune: { lat: 18.5204, lng: 73.8567, address: "FC Road, Pune" },
};

const CITY_ALIASES: Record<string, City> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  blr: "Bengaluru",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  ncr: "Delhi",
  hyderabad: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  pune: "Pune",
  poona: "Pune",
};

export function normalizeCity(input: string | undefined | null): City | null {
  if (!input) return null;
  return CITY_ALIASES[input.trim().toLowerCase()] ?? null;
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function travelMinutes(distanceKm: number): number {
  return Math.round(PICKUP_MINUTES + distanceKm * MINUTES_PER_KM);
}

export function etaMinutes(prepMinutes: number, distanceKm: number): number {
  return prepMinutes + travelMinutes(distanceKm);
}

/** Is the restaurant inside its open_hours ("HH:MM-HH:MM", may wrap past midnight) at the given IST time? */
export function withinOpenHours(openHours: string, now = new Date()): boolean {
  const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(openHours.trim());
  if (!m) return true;
  const open = Number(m[1]) * 60 + Number(m[2]);
  const close = Number(m[3]) * 60 + Number(m[4]);
  const ist = new Date(now.getTime() + 330 * 60_000);
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return open <= close ? minutes >= open && minutes < close : minutes >= open || minutes < close;
}
