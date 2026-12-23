import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { db } from "../db/index.js";
import { AppError } from "../domain/errors.js";
import { CITY_CENTERS, normalizeCity, type City } from "../domain/geo.js";
import { normalizeAllergens, normalizeDiet, type Allergen, type Diet } from "../domain/diet.js";
import { config } from "../config.js";

export interface User {
  id: string;
  email: string | null;
  name: string;
  phone: string | null;
  address_line: string;
  city: City;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: Allergen[];
  budget: number;
  is_eval: boolean;
  created_at: Date;
}

export type TokenKind = "session" | "mcp" | "eval";

const USER_COLUMNS =
  "id, email, name, phone, address_line, city, lat, lng, diet, allergens, budget, is_eval, created_at";

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface ProfileInput {
  name?: string;
  phone?: string | null;
  address_line?: string;
  city?: string;
  lat?: number;
  lng?: number;
  diet?: string;
  allergens?: string[];
  budget?: number;
}

function resolveProfile(input: ProfileInput, base?: User) {
  const city = input.city !== undefined ? normalizeCity(input.city) : (base?.city ?? null);
  if (!city) throw new AppError("VALIDATION", `Unknown city "${input.city}". Twiggy delivers in ${Object.keys(CITY_CENTERS).join(", ")}.`);
  const diet = input.diet !== undefined ? normalizeDiet(input.diet) : (base?.diet ?? "veg");
  if (!diet) throw new AppError("VALIDATION", `Unknown diet "${input.diet}". Use veg, jain, eggetarian or nonveg.`);
  const cityChanged = base ? base.city !== city : true;
  const center = CITY_CENTERS[city];
  const lat = input.lat ?? (cityChanged ? center.lat : base!.lat);
  const lng = input.lng ?? (cityChanged ? center.lng : base!.lng);
  const address_line =
    input.address_line?.trim() || (cityChanged || !base?.address_line ? center.address : base.address_line);
  const budget = input.budget ?? base?.budget ?? 500;
  if (!Number.isInteger(budget) || budget <= 0 || budget > 100_000) {
    throw new AppError("VALIDATION", "Budget must be a whole number of rupees between 1 and 100000.");
  }
  return {
    name: (input.name ?? base?.name ?? "").trim().slice(0, 80),
    phone: input.phone !== undefined ? input.phone : (base?.phone ?? null),
    address_line: address_line.slice(0, 200),
    city,
    lat,
    lng,
    diet,
    allergens: input.allergens !== undefined ? normalizeAllergens(input.allergens) : (base?.allergens ?? []),
    budget,
  };
}

export async function createUser(
  input: ProfileInput & { email?: string | null; password?: string | null; is_eval?: boolean },
): Promise<User> {
  const p = resolveProfile(input);
  const email = input.email ? input.email.trim().toLowerCase() : null;
  const password_hash = input.password ? await bcrypt.hash(input.password, 10) : null;
  const id = randomUUID();
  try {
    const rows = await db().query<User>(
      `INSERT INTO users (id, email, password_hash, name, phone, address_line, city, lat, lng, diet, allergens, budget, is_eval)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text[],$12,$13)
       RETURNING ${USER_COLUMNS}`,
      [id, email, password_hash, p.name, p.phone, p.address_line, p.city, p.lat, p.lng, p.diet, p.allergens, p.budget, !!input.is_eval],
    );
    return rows[0];
  } catch (err) {
    if (String((err as Error).message).includes("users_email_key") || (err as { code?: string }).code === "23505") {
      throw new AppError("CONFLICT", "An account with this email already exists.");
    }
    throw err;
  }
}

export async function getUser(userId: string): Promise<User> {
  const rows = await db().query<User>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [userId]);
  if (!rows[0]) throw new AppError("NOT_FOUND", "User not found.");
  return rows[0];
}

export async function updateProfile(userId: string, input: ProfileInput): Promise<User> {
  const base = await getUser(userId);
  const p = resolveProfile(input, base);
  const rows = await db().query<User>(
    `UPDATE users SET name=$2, phone=$3, address_line=$4, city=$5, lat=$6, lng=$7, diet=$8, allergens=$9::text[], budget=$10
     WHERE id=$1 RETURNING ${USER_COLUMNS}`,
    [userId, p.name, p.phone, p.address_line, p.city, p.lat, p.lng, p.diet, p.allergens, p.budget],
  );
  return rows[0];
}

export async function verifyPassword(email: string, password: string): Promise<User> {
  const rows = await db().query<{ id: string; password_hash: string | null }>(
    "SELECT id, password_hash FROM users WHERE email = $1",
    [email.trim().toLowerCase()],
  );
  const row = rows[0];
  // Compare against a dummy hash when the user does not exist to keep timing uniform.
  const hash = row?.password_hash ?? "$2b$10$CwTycUXWue0Thq9StjUM0uJ8.9i7pZ3sLhZ5Zx6cQ8Qe7o0bq3x1K";
  const ok = await bcrypt.compare(password, hash);
  if (!row || !ok) throw new AppError("UNAUTHORIZED", "Wrong email or password.");
  return getUser(row.id);
}

export async function issueToken(
  userId: string,
  kind: TokenKind,
  label = "",
  ttlDays: number | null = config.sessionTtlDays,
): Promise<{ token: string; expires_at: Date | null }> {
  const token = `tw_${kind[0]}_${randomBytes(32).toString("base64url")}`;
  const expires_at = ttlDays ? new Date(Date.now() + ttlDays * 86_400_000) : null;
  await db().query(
    `INSERT INTO api_tokens (token_hash, user_id, kind, label, token_prefix, expires_at) VALUES ($1,$2,$3,$4,$5,$6)`,
    [hashToken(token), userId, kind, label.slice(0, 60), token.slice(0, 14), expires_at],
  );
  return { token, expires_at };
}

export interface TokenInfo {
  user: User;
  kind: TokenKind;
  expires_at: Date | null;
}

export async function verifyToken(token: string | undefined | null): Promise<TokenInfo | null> {
  if (!token || !token.startsWith("tw_") || token.length > 200) return null;
  const rows = await db().query<{ user_id: string; kind: TokenKind; expires_at: Date | null }>(
    `UPDATE api_tokens SET last_used_at = now()
     WHERE token_hash = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
     RETURNING user_id, kind, expires_at`,
    [hashToken(token)],
  );
  if (!rows[0]) return null;
  return { user: await getUser(rows[0].user_id), kind: rows[0].kind, expires_at: rows[0].expires_at };
}

export async function revokeToken(token: string): Promise<void> {
  await db().query("UPDATE api_tokens SET revoked_at = now() WHERE token_hash = $1", [hashToken(token)]);
}

export async function listTokens(userId: string) {
  return db().query<{ token_prefix: string; kind: TokenKind; label: string; created_at: Date; last_used_at: Date | null; expires_at: Date | null }>(
    `SELECT token_prefix, kind, label, created_at, last_used_at, expires_at FROM api_tokens
     WHERE user_id = $1 AND revoked_at IS NULL AND kind = 'mcp' ORDER BY created_at DESC`,
    [userId],
  );
}

export async function revokeTokenByPrefix(userId: string, prefix: string): Promise<number> {
  const rows = await db().query(
    "UPDATE api_tokens SET revoked_at = now() WHERE user_id = $1 AND token_prefix = $2 AND kind = 'mcp' AND revoked_at IS NULL RETURNING token_prefix",
    [userId, prefix],
  );
  return rows.length;
}

export function publicProfile(u: User) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    phone: u.phone,
    address: { line: u.address_line, city: u.city, lat: u.lat, lng: u.lng },
    diet: u.diet,
    allergens: u.allergens,
    budget: u.budget,
  };
}
