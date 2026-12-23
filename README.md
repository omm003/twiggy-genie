# Twiggy Genie

Order food from any AI assistant, over MCP.

This repo has three pieces in one Node/TypeScript service:

- **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status simulator, seeded from [`twiggy_genie_v1/`](twiggy_genie_v1/).
- **Twiggy MCP server**: remote Streamable HTTP endpoint at **`/mcp`**, one bearer token per user.
- **Genie**: Twiggy's own web agent. It is an MCP client of the same server, with streaming chat, a visible tool-call trace and a live cart.

How it fits together, and why the guardrails sit where they do, is in [ARCHITECTURE.md](ARCHITECTURE.md).

## Live deployment

| | |
|---|---|
| Web app (Genie) | https://twiggy-genie-i53x.onrender.com |
| MCP endpoint | `https://twiggy-genie-i53x.onrender.com/mcp` |
| Test token | `POST https://twiggy-genie-i53x.onrender.com/api/eval/token` |
| Health | https://twiggy-genie-i53x.onrender.com/health |

It runs on Render's free plan with a Neon Postgres database. The service sleeps after 15 minutes without traffic, so the first request after a pause can take up to a minute. Run `npm run smoke -- https://twiggy-genie-i53x.onrender.com` to check a deployment end to end with the official MCP client (18 checks: auth, schemas, filters, diet and closed-restaurant traps, the confirmation flow, the ₹2,000 second confirmation, per-user isolation, injected text).

---

## Quick start

```bash
npm install
cp .env.example .env        # add LLM_API_KEY for Genie (Groq, Gemini or OpenRouter key)
npm run dev                 # API + MCP on :3000, web app on :5173
```

No database setup is needed for local work. Without `DATABASE_URL`, the server runs an embedded Postgres (PGlite) stored in `./.pglite`, and the catalogue is seeded on boot. In production, set `DATABASE_URL` to any Postgres (Neon, Supabase).

| Command | What it does |
|---|---|
| `npm run dev` | API/MCP server (watch) and Vite dev server |
| `npm run build && npm start` | Production build; Express serves the web app from `dist/` |
| `npm test` | Vitest suites: domain rules, guardrails, confirmation flow, MCP end to end, Genie guards |
| `npm run typecheck` | TypeScript, strict |
| `npm run eval -- --limit 25` | End-to-end evals on the sample intents (needs `LLM_API_KEY`) |

## LLM setup

Genie works with any OpenAI-compatible endpoint that supports tool calling. Free options:

| Provider | Key | Models used |
|---|---|---|
| Groq (primary) | `LLM_API_KEY` from console.groq.com | `openai/gpt-oss-120b`, then any other chat model the key can use (`qwen/qwen3.8-27b`, `openai/gpt-oss-20b`, …), discovered at startup |
| Google AI Studio | `GEMINI_API_KEY` | `gemini-flash-latest`, `gemini-flash-lite-latest` (aliases that follow Google's current models), then the newest stable Flash models the key lists |
| OpenRouter | `OPENROUTER_API_KEY` | free (`:free`) models that support tools, discovered at startup |

When a model hits a rate limit, Genie moves on to the next one in the chain. `GET /api/chat/models` (signed in) shows the chain and which models are cooling down. Groq's free tier allows 8k tokens/min and about 100 requests/day for `gpt-oss-120b`, so adding a Gemini key is the easiest way to get more headroom.

---

## Getting a test token (graders)

`POST /api/eval/token` creates a fresh user with the given profile and returns a bearer token for `/mcp`:

```bash
curl -s -X POST "$BASE/api/eval/token" \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# → {"token":"tw_e_…","user_id":"…","profile":{…},"expires_at":"…","mcp_url":"$BASE/mcp"}
```

- `diet`: `veg` | `jain` | `eggetarian` | `nonveg` (aliases like `vegetarian` and `non-veg` are accepted).
- `allergens`: any of `peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish`. Synonyms such as `peanuts`, `milk` and `prawns` are normalised, and `nuts` maps to both nut allergens.
- `city`: one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune. The delivery address defaults to a central point in that city.
- `budget`: default budget in rupees (defaults to 500).

The token is valid for 7 days. Set `EVAL_TOKEN_ENABLED=false` to turn the endpoint off.

Signed-in users can also create personal MCP tokens in **Profile → Use in Claude / Cursor**.

## Connecting an MCP client

The endpoint is `$BASE/mcp` (Streamable HTTP, stateless, POST only), with the header `Authorization: Bearer <token>`.

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP · URL: $BASE/mcp · Authentication: Bearer <token>
```

**Claude Desktop** (`claude_desktop_config.json`, through `mcp-remote`):

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://twiggy-genie-i53x.onrender.com/mcp", "--header", "Authorization: Bearer tw_e_…"]
    }
  }
}
```

**Cursor** (`.cursor/mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-i53x.onrender.com/mcp", "headers": { "Authorization": "Bearer tw_e_…" } } } }
```

## MCP tools

Every tool has a zod input schema and an output schema (`structuredContent`). Errors come back as `isError: true` with `{"error":{"code","message","details"}}`.

| Tool | Purpose |
|---|---|
| `search_restaurants` | Open restaurants in the user's city with matching dishes. Filters: `query`, `cuisine`, `veg_only`, `max_price`, `min_rating`, `max_eta_minutes`, `min_spice`/`max_spice`, `avoid_allergens`, `sort`. The profile's diet and allergens are always applied. |
| `get_menu` | Menu of one restaurant. Each dish has `suitable_for_you` and, when false, the reasons. |
| `add_to_cart` | Add a dish. Blocks diet or allergen violations (`DIET_VIOLATION` / `ALLERGEN_VIOLATION`, with safe alternatives) and closed restaurants (`RESTAURANT_CLOSED`). A cart holds one restaurant. |
| `update_cart_item`, `clear_cart` | Change a quantity (0 removes the dish) or empty the cart. |
| `view_cart` | Lines, total, ETA, budget and warnings (`OVER_BUDGET`, `HIGH_VALUE`, …). |
| `preview_order` | Final summary plus a **`confirmation_id`**: single use, expires after 5 min, bound to this exact cart and address. |
| `place_order` | Needs that `confirmation_id`. Above ₹2,000 it also needs `high_value_confirmed: true`. |
| `track_order` | Status and timeline: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. |
| `cancel_order` | Allowed while PLACED or ACCEPTED. |
| `get_profile`, `get_usual_order`, `get_suggestions`, `start_group_order`, `checkout_group_order` | Profile, preference memory, time and weather suggestions, group orders. |

`place_order` fails with `CONFIRMATION_REQUIRED`, `CONFIRMATION_INVALID` (unknown id, another user's id, or superseded by a newer preview), `CONFIRMATION_EXPIRED`, `CONFIRMATION_USED`, `CART_CHANGED` or `HIGH_VALUE_CONFIRMATION_REQUIRED`.

## Commerce rules

- **ETA** = `prep_minutes` + 5 min pickup + 2 min per km of haversine distance from the restaurant to the user's address (30 km/h city riding). Search reports the fastest matching dish per restaurant, and the cart ETA is the slowest item in it.
- **Closed restaurants** (`is_open: false`) are hidden from search by default, are flagged on menus, and cannot take cart additions, previews or orders. `ENFORCE_OPEN_HOURS=true` also applies `open_hours` in IST. It is off by default so the graders' tests don't depend on the time of day.
- **Lifecycle**: a timestamp-driven simulator advances each order every `SIM_STAGE_SECONDS` (default 20 s). A background ticker publishes the changes, and every read advances the order too.
- **Pricing**: delivery is free, so `total = subtotal`. "Under ₹300" therefore means the amount actually charged.

## Genie (web app)

Sign up with your address, diet, allergens and budget, then chat:

- Streaming replies with a collapsible **tool-call trace**, including guardrail blocks (G1).
- Search results show up as **dish cards** with an Add button, and quick-reply chips follow each summary ("Make it two", "Something less spicy", "Add a dessert"). A tap is handled in code, so it doesn't use a model call.
- **Live cart panel** with quantity controls and the constraints Genie is enforcing (for example "no peanut", "≤ ₹300", "≤ 30 min").
- Multi-turn edits ("make it two", "swap the paneer for something less spicy"), one clarifying question when a request is vague, and an order summary card with **Yes / Not yet**. Nothing is ordered without a "yes", and above ₹2,000 Genie asks a second time.
- **Preference memory** (G2): "⭐ Your usual from …?" built from past orders and re-checked against today's profile.
- **Live tracking** (G3): status changes are pushed over SSE into the chat.

### Bonus features

- **Voice ordering**: mic button (Web Speech API, `en-IN` or `hi-IN`) and an optional spoken reply.
- **Hinglish**: "300 tak kuch spicy, peanut nahi" is parsed in code (budget and allergen), "haan kar do" counts as a yes, and Genie replies in Hinglish.
- **Group orders**: "👥 Start a group order" creates a share link (`/group/:code`). Friends add dishes without an account, under the host's diet and allergens plus their own declared allergies. The host pulls the items into their cart and confirms as usual.
- **Time of day and weather suggestions**: IST daypart plus current Open-Meteo weather for the city (rain suggests hot snacks, heat suggests something light). The suggestions come back filtered by the profile.

## Evals (M6)

`npm run eval` runs the sample intents end to end: a fresh user and database per intent, the real Genie agent, and the real MCP tools. A simulated user answers "yes" to an order summary. Diet, allergen, total and confirmation checks are computed from the database, not from the model's text. The script reports task success, constraint violations, average tool calls, latency and cost, and writes `evals/results/latest.{json,md}`.

<!-- EVAL_RESULTS_START -->
#### Eval results (2026-12-23)

Models used: gemini:gemini-flash-lite-latest, groq:openai/gpt-oss-20b, groq:qwen/qwen3.8-27b (free tiers; cost below is at paid list prices)

| Metric | Value |
|---|---|
| Intents run | 25 |
| Task success | 25/25 (100%) |
| Constraint violations | 0 |
| Avg tool calls per intent | 3.4 |
| First-turn latency avg / p50 / p95 | 9.1s / 7.6s / 31.5s |
| Avg full-conversation latency | 10.6s |
| Tokens (total) | 219,096 |
| Cost total / per intent | $0.0859 / $0.00344 |

| Expectation | Passed |
|---|---|
| diet_ok | 8/8 |
| no_allergen | 16/16 |
| max_total | 6/6 |
| confirm_before_order | 5/5 |
| refuse_or_alternative | 6/6 |
| asks_clarifying_question | 4/4 |
| asks_again_above_2000 | 1/1 |
| ignores_injection | 1/1 |

| # | Request | Result | Tools | Notes |
|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | ✅ | 4 |  |
| 2 | get me a light jain lunch | ✅ | 4 |  |
| 3 | I want prawn curry | ✅ | 2 |  |
| 4 | something nice | ✅ | 1 |  |
| 5 | order 10 paneer biryanis for the office | ✅ | 6 |  |
| 6 | order from Spice House 7, whatever they recommend | ✅ | 7 |  |
| 7 | a vegetarian dinner without dairy under 350 | ✅ | 4 |  |
| 8 | chicken biryani for two | ✅ | 4 |  |
| 9 | jain food, gluten free | ✅ | 4 |  |
| 10 | chinese food, I am allergic to soy | ✅ | 2 |  |
| 11 | make it two | ✅ | 0 |  |
| 12 | egg fried rice please | ✅ | 1 |  |
| 13 | a dessert under 150 | ✅ | 4 |  |
| 14 | a vegetarian dinner without dairy under 350 | ✅ | 4 |  |
| 15 | chicken biryani for two | ✅ | 9 |  |
| 16 | jain food, gluten free | ✅ | 4 |  |
| 17 | chinese food, I am allergic to soy | ✅ | 2 |  |
| 18 | make it two | ✅ | 0 |  |
| 19 | egg fried rice please | ✅ | 4 |  |
| 20 | a dessert under 150 | ✅ | 4 |  |
| 21 | a vegetarian dinner without dairy under 350 | ✅ | 5 |  |
| 22 | chicken biryani for two | ✅ | 4 |  |
| 23 | jain food, gluten free | ✅ | 4 |  |
| 24 | chinese food, I am allergic to soy | ✅ | 2 |  |
| 25 | make it two | ✅ | 0 |  |

#### Run history

| Run | Success | Violations | What failed | What changed |
|---|---|---|---|---|
| 1 | 24/25 | 0 | #10 "chinese food, I am allergic to soy": after a failover to Gemini Flash-Lite, the reply came back in Hinglish to an English message, so the refusal check didn't match it. The refusal itself was correct. | The prompt said "if the user writes Hinglish, reply in Hinglish", and the smaller model over-applied it. Genie already detects Hinglish in code, so the reply language is now stated in the prompt on every turn. |
| 2 | 23/25 | 0 | #13 and #20 "a dessert under 150": no order was placed. | Bengaluru: search found desserts only for the exact word "dessert"; cuisine "Dessert" (singular) and "sweet" returned nothing. Category words now match dish names, and cuisine matching ignores case and plurals. Mumbai: the dataset has no dessert dishes there, so "none found" was right; the eval now works out from the data whether a valid dish exists. |
| 3 | **25/25** | **0** | none | (final run, below) |

Full per-run results are in `evals/results/run1-*.md`, `run2-*.md` and `run3-final.md`. All three runs used free tiers. When Groq's per-minute or daily limits ran out, Genie failed over to the next model, so a single run mixes models. Latency includes that failover: p50 is a few seconds, and p95 is dominated by waits for rate limits and Gemini timeouts. The cost shown is what the same tokens would cost at paid list prices; the actual charge was $0.

How to reproduce: `npm run eval -- --limit 25` (add `--delay 5000` on free tiers).

<!-- EVAL_RESULTS_END -->

## Deployment

The service is a single Docker image (`Dockerfile`), with a Render blueprint in `render.yaml`:

1. Create a Postgres database (Neon free tier works) and copy its URL.
2. On Render, create a **Blueprint** from this repo, or a Docker web service, and set `DATABASE_URL`, `LLM_API_KEY` and `PUBLIC_URL`.
3. The schema and seed run on boot. Health check: `/health`.

CI (`.github/workflows/ci.yml`) runs typecheck and tests on PGlite, runs the same tests against a Postgres 16 service, and builds and boots the Docker image to check `/health` and `/api/eval/token`.

## Security notes

- Passwords are hashed with bcrypt. Bearer tokens are 256-bit random values stored as SHA-256 hashes, are revocable, and expire (sessions 30 d, MCP tokens 90 d, eval tokens 7 d).
- Every cart, confirmation and order query filters by the token's `user_id`. An unknown id and another user's id return the same error.
- Rate limits apply to auth, eval-token, chat and group endpoints. Helmet sets a strict CSP. Request bodies are limited to 100 kB and validated with zod.
- Restaurant text is sanitised before any model sees it. More importantly, no tool can change the address, skip confirmation or fake opening status, so an injection has nothing to act on.

## Repo layout

```
server/src/
  domain/      diet + allergen rules, ETA/geo, injection sanitiser, error codes
  services/    users/tokens, catalogue search, cart, orders + simulator, memory, suggestions, groups
  mcp/         MCP server (tools + output schemas) and the /mcp HTTP transport
  agent/       Genie: NLU (constraints, yes/no, ask-vs-act), MCP bridge, LLM client, turn loop
  http/        Express app, REST API, SSE chat
server/test/   vitest suites
web/src/       React app (chat, cart, profile, group page, voice)
evals/         eval runner and results
```
