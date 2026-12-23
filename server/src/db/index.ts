/**
 * Thin database adapter. Production uses node-postgres against any Postgres
 * (Neon, Supabase, docker). Local dev and tests use PGlite, a real Postgres
 * compiled to WASM, so the same SQL runs everywhere with zero setup.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { config } from "../config.js";
import { SCHEMA_SQL } from "./schema.js";

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
  kind: "pg" | "pglite";
}

async function createPgliteDb(dir: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = dir === "memory" ? new PGlite() : new PGlite(dir);
  await pg.waitReady;
  return {
    kind: "pglite",
    async query<T>(sql: string, params: unknown[] = []) {
      const res = await pg.query<T>(sql, params);
      return res.rows;
    },
    async tx<T>(fn: (q: Queryable) => Promise<T>) {
      return pg.transaction(async (t) =>
        fn({
          async query<R>(sql: string, params: unknown[] = []) {
            const res = await t.query<R>(sql, params);
            return res.rows;
          },
        }),
      );
    },
    async exec(sql: string) {
      await pg.exec(sql);
    },
    async close() {
      await pg.close();
    },
  };
}

async function createPgDb(url: string): Promise<Db> {
  const pgMod = await import("pg");
  const pgLib = (pgMod as unknown as { default?: typeof pgMod }).default ?? pgMod;
  // Return COUNT(*) etc. (int8) as numbers; our counts are small.
  pgLib.types.setTypeParser(20, (v: string) => Number(v));
  const needsSsl = !/localhost|127\.0\.0\.1/.test(url) && !/sslmode=disable/.test(url);
  // TLS with certificate verification (Neon and Supabase have valid certs). sslmode in the
  // URL is dropped so pg doesn't override this; PG_SSL_NO_VERIFY=true opts out for self-signed setups.
  const connectionString = url.replace(/([?&])sslmode=[^&]*&?/, "$1").replace(/[?&]$/, "");
  const pool = new pgLib.Pool({
    connectionString,
    max: 10,
    ssl: needsSsl ? { rejectUnauthorized: process.env.PG_SSL_NO_VERIFY !== "true" } : undefined,
  });
  return {
    kind: "pg",
    async query<T>(sql: string, params: unknown[] = []) {
      const res = await pool.query(sql, params);
      return res.rows as T[];
    },
    async tx<T>(fn: (q: Queryable) => Promise<T>) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn({
          async query<R>(sql: string, params: unknown[] = []) {
            const res = await client.query(sql, params);
            return res.rows as R[];
          },
        });
        await client.query("COMMIT");
        return out;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    async exec(sql: string) {
      await pool.query(sql);
    },
    async close() {
      await pool.end();
    },
  };
}

let current: Db | null = null;

/**
 * Queries issued anywhere inside db().tx(...) are routed to that transaction
 * via AsyncLocalStorage. This keeps services simple (they always call db())
 * and avoids deadlocks on PGlite, which has a single connection.
 */
const txStore = new AsyncLocalStorage<Queryable>();

function withAmbientTx(inner: Db): Db {
  return {
    kind: inner.kind,
    query(sql, params) {
      const t = txStore.getStore();
      return t ? t.query(sql, params) : inner.query(sql, params);
    },
    tx(fn) {
      const t = txStore.getStore();
      if (t) return fn(t); // already inside a transaction: join it
      return inner.tx((q) => txStore.run(q, () => fn(q)));
    },
    exec: (sql) => inner.exec(sql),
    close: () => inner.close(),
  };
}

export async function openDb(opts: { url?: string; pgliteDir?: string } = {}): Promise<Db> {
  const url = opts.url ?? config.databaseUrl;
  const raw = url ? await createPgDb(url) : await createPgliteDb(opts.pgliteDir ?? config.pgliteDir);
  await raw.exec(SCHEMA_SQL);
  return withAmbientTx(raw);
}

export function setDb(db: Db) {
  current = db;
}

export function db(): Db {
  if (!current) throw new Error("Database not initialised. Call openDb() and setDb() first.");
  return current;
}
