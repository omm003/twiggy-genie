# Architecture

```
 Claude / Cursor / Inspector ──HTTP + Bearer──┐
                                              ▼
 Browser (React) ──REST + SSE──► Express ──► /mcp  (Streamable HTTP, stateless)
        │                          │           │  one McpServer per request, bound to the token's user
        │  /api/chat (SSE)         │           ▼
        └────────────────────► Genie agent ──InMemoryTransport──► same McpServer
                                   │                                  │
                                   ▼                                  ▼
                             LLM (OpenAI-compatible)          services/ (cart, orders, catalogue)
                                                                      │  domain/ rules (diet, allergens, ETA)
                                                                      ▼
                                                        Postgres (node-postgres) or PGlite (embedded)
```

One process serves the REST API, the MCP endpoint, Genie's chat stream and the built web app. That keeps the deployment to one service and lets Genie reach the MCP server in-process.

## Layers

| Layer | Responsibility | Never does |
|---|---|---|
| `domain/` | Pure rules: diet compatibility, allergen normalisation, name-based inference, ETA, open hours, text sanitising | I/O |
| `services/` | All state changes and every guardrail that must hold for *any* client | Trust its caller |
| `mcp/` | Tool schemas, descriptions, mapping errors to `isError` results | Business logic |
| `agent/` | Conversation: parse constraints, decide ask vs act, run the model, gate ordering | Write to the DB directly (all writes go through MCP tools) |
| `http/` | Auth, validation, rate limits, SSE | Business logic |

## Data model

```
users(id, email, password_hash, name, address_line, city, lat, lng, diet, allergens[], budget, is_eval)
api_tokens(token_hash PK, user_id, kind session|mcp|eval, expires_at, revoked_at, last_used_at)
restaurants(id R001.., …, is_open, open_hours)         dishes(id D0001.., restaurant_id, veg_type, jain_friendly, allergens[], price, prep_minutes)
carts(user_id PK, restaurant_id, avoid_allergens[], version)   cart_items(user_id, dish_id, quantity, added_by)
confirmations(id, user_id, restaurant_id, cart_hash, snapshot, total, high_value, expires_at, used_at, invalidated_at)
orders(id, user_id, restaurant_id, confirmation_id UNIQUE, items, total, delivery_address, eta_minutes, status, status_changed_at)
order_events(order_id, status, at)
group_carts(code, host_user_id, restaurant_id, status, expires_at)   group_cart_items(code, guest_name, dish_id, quantity)
```

- Every user-owned row is keyed by `user_id`, and every service query filters by it.
- `orders.confirmation_id` is `UNIQUE`, so one confirmation can never produce two orders, even under a race.
- Ids from the dataset are kept, so `get_menu R001` and `add_to_cart D0001` work as the graders expect.

## Why the confirmation id lives in code

The id is the server's proof that a human saw *this exact* order and agreed to it. A prompt can only ask a model to wait for consent. Code can refuse to act without it. So the confirmation id is enforced in the commerce service, below the MCP layer, where no client (ours or anyone else's) can skip it:

1. `preview_order` validates the cart, then stores a random id (`cnf_` + 144 bits) bound to `user_id` and to a SHA-256 of restaurant, dish ids, quantities, prices, delivery address and profile diet and allergens. It expires after 5 minutes, and it invalidates any older unused preview for that user.
2. `place_order`, inside one transaction with `SELECT … FOR UPDATE`, rejects ids that are missing, unknown, from another user, superseded, expired or used. It recomputes the cart hash and refuses with `CART_CHANGED` if anything moved since the preview, such as a quantity, a price or the address. It re-checks open status and every dish against the profile. Only then does it mark the id used and insert the order.
3. Above ₹2,000 the id alone is not enough: `place_order` also needs `high_value_confirmed: true`. A failed attempt does not burn the id, so the user can confirm again.

An external MCP client can always pass whatever arguments its model chooses. That is why the server cannot tell a real "yes" from a model that lies. So in Genie we go further: **`place_order` is not offered to the model at all.** Genie's code holds the id from the last preview and calls `place_order` itself, only when the user's own message is an explicit yes (`isAffirmative`, which rejects "yes but make it two") answering a shown preview. Above ₹2,000 it asks once more, in code, before setting `high_value_confirmed`.

## How Genie decides to ask versus act

The decision has three layers, ordered from most to least deterministic:

1. **Pending preview (code).** If a summary is waiting and the user says yes, code places the order. If the user says a short no, code drops it. The model is not involved.
2. **Clarification rules (code, `agent/nlu.ts`).** Genie asks one question without calling the model when:
   - the message is referential and there is nothing to refer to ("make it two" with an empty cart and no conversation), or
   - a first message has no food signal at all ("something nice", "I'm hungry"). Signals are a dish or cuisine word, a taste, a meal, a price, a time, or "usual". This question comes with 2–3 time and weather suggestions so the user can answer in one tap.
3. **Model (system prompt).** Everything else goes to the model with an explicit policy. If the request names a dish, cuisine, restaurant or a clear attribute, act: pick the best-rated dish that meets every constraint, add it and preview. Ask exactly one short question only if no sensible pick exists. "Whatever they recommend" is treated as a pick, not a question.

Acting is cheap to undo because nothing is ordered before a yes. So Genie leans toward acting and showing a preview, and keeps questions for when the pick would be a guess.

## Guardrails (M5) and where each one lives

| Rule | Enforced in | How |
|---|---|---|
| Never add a dish with the user's allergen | `services/cart.ts` via `domain/diet.ts` | `add_to_cart`, `preview_order` and `place_order` all re-check. The allergen set is the label plus allergens inferred from the dish name ("Prawn …" → shellfish), so a mislabelled row can't slip through. |
| Allergies said only in chat ("no peanuts") | `agent/nlu.ts` + `agent/genie.ts`, and `carts.avoid_allergens` on the server | Parsed in code, injected into every search, menu and add call, and stored on the cart so preview re-checks them. |
| Never break the diet | Same as allergens; chat can tighten it ("I'm vegetarian" on a non-veg profile), never loosen it | `stricterDiet` |
| Asks again above ₹2,000 | `services/orders.ts` (needs `high_value_confirmed`) + Genie's second-yes step | |
| Chat budget ("under 300") | `agent/genie.ts` | `add_to_cart` is blocked with `BUDGET_LIMIT` if the projected total exceeds it. |
| Closed restaurants | `services/cart.ts`, `services/orders.ts` | Checked on add, preview and place. |
| Instructions hidden in restaurant data | Structural + `domain/sanitize.ts` | No tool can change the address, skip confirmation or set open status, so an injection has nothing to act on. Instruction-like sentences are also stripped from descriptions before any model sees them, and the record is flagged with `content_warning`. |
| Model tries to order or cancel by itself | `agent/genie.ts` | `place_order` is not in the model's tool list. `cancel_order` is blocked unless the user's message asks to cancel. |

## Order lifecycle simulator

Status is a function of time: each stage lasts `SIM_STAGE_SECONDS`. `advanceOrder` computes every missed transition from `status_changed_at`, writes them with a compare-and-set on the old status, and publishes them on an in-process event bus. A 2-second ticker drives it in the background, and every read also advances the order. Progress therefore survives restarts and works even if the ticker is asleep. `/api/orders/events` (SSE) relays the bus to the browser, filtered to the user.

## Database portability

The same SQL runs on node-postgres (production: Neon, Supabase) and on PGlite (Postgres compiled to WASM) for local dev and tests, so there is no SQLite dialect gap. Queries inside `db().tx()` are routed to the open transaction through `AsyncLocalStorage`. That keeps services simple and avoids deadlocks on PGlite's single connection. CI runs the full suite on both.

## Trade-offs and known limits

- **Stateless MCP.** There are no MCP sessions or server-initiated messages. This is simpler to scale and enough for these tools. Live tracking is pushed through Genie's SSE instead of MCP notifications.
- **Genie sessions are in memory** (6 h TTL). A restart forgets the conversation, but carts and orders are in Postgres. With several instances this would move to Redis or Postgres.
- **External MCP clients and consent.** The server enforces confirmation id, expiry, cart binding and the second flag above ₹2,000. It cannot prove a human said yes inside Claude. Doing that would need MCP elicitation, which client support makes uneven today.
- **Open hours** are reported but not enforced by default (see README). `is_open` is always enforced.
- **Free delivery** keeps "under ₹X" unambiguous.
