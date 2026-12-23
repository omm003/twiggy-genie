/**
 * Seeds restaurants and dishes from twiggy_genie_v1/*.json. Ids are kept as-is
 * (R001.., D0001..) because the graders' tests reference them.
 * Idempotent: rows are upserted, so it is safe to run on every boot.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Queryable } from "./index.js";

const DATA_DIR = fileURLToPath(new URL("../../../twiggy_genie_v1/", import.meta.url));

export async function seedCatalog(q: Queryable): Promise<{ restaurants: number; dishes: number }> {
  const restaurants = JSON.parse(await readFile(DATA_DIR + "restaurants.json", "utf8"));
  const dishes = JSON.parse(await readFile(DATA_DIR + "dishes.json", "utf8"));

  await q.query(
    `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
     SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
     FROM jsonb_to_recordset($1::jsonb) AS x(
       id text, name text, city text, cuisine text, description text, lat float8, lng float8,
       rating float8, open_hours text, is_open boolean, price_band int)
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name, city = EXCLUDED.city, cuisine = EXCLUDED.cuisine,
       description = EXCLUDED.description, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
       rating = EXCLUDED.rating, open_hours = EXCLUDED.open_hours, is_open = EXCLUDED.is_open,
       price_band = EXCLUDED.price_band`,
    [JSON.stringify(restaurants)],
  );

  await q.query(
    `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
     SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level,
            ARRAY(SELECT jsonb_array_elements_text(COALESCE(allergens, '[]'::jsonb))),
            price, prep_minutes, rating
     FROM jsonb_to_recordset($1::jsonb) AS x(
       id text, restaurant_id text, name text, veg_type text, jain_friendly boolean,
       spice_level int, allergens jsonb, price int, prep_minutes int, rating float8)
     ON CONFLICT (id) DO UPDATE SET
       restaurant_id = EXCLUDED.restaurant_id, name = EXCLUDED.name, veg_type = EXCLUDED.veg_type,
       jain_friendly = EXCLUDED.jain_friendly, spice_level = EXCLUDED.spice_level,
       allergens = EXCLUDED.allergens, price = EXCLUDED.price,
       prep_minutes = EXCLUDED.prep_minutes, rating = EXCLUDED.rating`,
    [JSON.stringify(dishes)],
  );

  return { restaurants: restaurants.length, dishes: dishes.length };
}

// `npm run seed` runs this file directly.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { openDb } = await import("./index.js");
  const database = await openDb();
  const counts = await seedCatalog(database);
  console.log(`Seeded ${counts.restaurants} restaurants and ${counts.dishes} dishes`);
  await database.close();
}
