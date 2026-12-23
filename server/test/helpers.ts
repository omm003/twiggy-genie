import { openDb, setDb, type Db } from "../src/db/index.js";
import { seedCatalog } from "../src/db/seed.js";
import { createUser, type ProfileInput } from "../src/services/users.js";

export async function setupTestDb(): Promise<Db> {
  const database = await openDb({ url: process.env.TEST_DATABASE_URL ?? "", pgliteDir: "memory" });
  await seedCatalog(database);
  setDb(database);
  return database;
}

export function makeUser(p: ProfileInput = {}) {
  return createUser({ city: "Bengaluru", diet: "nonveg", allergens: [], budget: 500, ...p, is_eval: true });
}
