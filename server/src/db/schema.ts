/**
 * Idempotent schema. Every user-owned row (cart, confirmation, order, token)
 * carries user_id, and every query in the services layer filters by it.
 */
export const SCHEMA_SQL = /* sql */ `
CREATE TABLE IF NOT EXISTS users (
  id              TEXT PRIMARY KEY,
  email           TEXT UNIQUE,
  password_hash   TEXT,
  name            TEXT NOT NULL DEFAULT '',
  phone           TEXT,
  address_line    TEXT NOT NULL DEFAULT '',
  city            TEXT NOT NULL,
  lat             DOUBLE PRECISION NOT NULL,
  lng             DOUBLE PRECISION NOT NULL,
  diet            TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens       TEXT[] NOT NULL DEFAULT '{}',
  budget          INTEGER NOT NULL DEFAULT 500 CHECK (budget > 0),
  is_eval         BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_tokens (
  token_hash      TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('session','mcp','eval')),
  label           TEXT NOT NULL DEFAULT '',
  token_prefix    TEXT NOT NULL,
  expires_at      TIMESTAMPTZ,
  revoked_at      TIMESTAMPTZ,
  last_used_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_tokens_user_idx ON api_tokens(user_id);

CREATE TABLE IF NOT EXISTS restaurants (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  city            TEXT NOT NULL,
  cuisine         TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  lat             DOUBLE PRECISION NOT NULL,
  lng             DOUBLE PRECISION NOT NULL,
  rating          DOUBLE PRECISION NOT NULL,
  open_hours      TEXT NOT NULL,
  is_open         BOOLEAN NOT NULL,
  price_band      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city_idx ON restaurants(city);

CREATE TABLE IF NOT EXISTS dishes (
  id              TEXT PRIMARY KEY,
  restaurant_id   TEXT NOT NULL REFERENCES restaurants(id),
  name            TEXT NOT NULL,
  veg_type        TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly   BOOLEAN NOT NULL,
  spice_level     INTEGER NOT NULL,
  allergens       TEXT[] NOT NULL DEFAULT '{}',
  price           INTEGER NOT NULL CHECK (price > 0),
  prep_minutes    INTEGER NOT NULL,
  rating          DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant_idx ON dishes(restaurant_id);

CREATE TABLE IF NOT EXISTS carts (
  user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   TEXT REFERENCES restaurants(id),
  avoid_allergens TEXT[] NOT NULL DEFAULT '{}',
  version         INTEGER NOT NULL DEFAULT 0,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id         TEXT NOT NULL REFERENCES dishes(id),
  quantity        INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 50),
  added_by        TEXT,
  added_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE IF NOT EXISTS confirmations (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   TEXT NOT NULL REFERENCES restaurants(id),
  cart_hash       TEXT NOT NULL,
  snapshot        JSONB NOT NULL,
  total           INTEGER NOT NULL,
  high_value      BOOLEAN NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  used_at         TIMESTAMPTZ,
  invalidated_at  TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS confirmations_user_idx ON confirmations(user_id);

CREATE TABLE IF NOT EXISTS orders (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id     TEXT NOT NULL REFERENCES restaurants(id),
  confirmation_id   TEXT NOT NULL UNIQUE REFERENCES confirmations(id),
  items             JSONB NOT NULL,
  subtotal          INTEGER NOT NULL,
  delivery_fee      INTEGER NOT NULL DEFAULT 0,
  total             INTEGER NOT NULL,
  delivery_address  JSONB NOT NULL,
  eta_minutes       INTEGER NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED')),
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  placed_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancel_reason     TEXT
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id, placed_at DESC);
CREATE INDEX IF NOT EXISTS orders_active_idx ON orders(status) WHERE status NOT IN ('DELIVERED','CANCELLED');

CREATE TABLE IF NOT EXISTS order_events (
  id              SERIAL PRIMARY KEY,
  order_id        TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status          TEXT NOT NULL,
  at              TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_events_order_idx ON order_events(order_id);

CREATE TABLE IF NOT EXISTS group_carts (
  code            TEXT PRIMARY KEY,
  host_user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   TEXT NOT NULL REFERENCES restaurants(id),
  status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','LOCKED')),
  expires_at      TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS group_cart_items (
  id              SERIAL PRIMARY KEY,
  code            TEXT NOT NULL REFERENCES group_carts(code) ON DELETE CASCADE,
  guest_name      TEXT NOT NULL,
  dish_id         TEXT NOT NULL REFERENCES dishes(id),
  quantity        INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 10),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;
