### Eval results (2026-12-23)

Models used: groq:qwen/qwen3.8-27b, gemini:gemini-flash-lite-latest, groq:openai/gpt-oss-20b, groq:openai/gpt-oss-120b (free tiers; cost below is at paid list prices)

| Metric | Value |
|---|---|
| Intents run | 25 |
| Task success | 23/25 (92%) |
| Constraint violations | 0 |
| Avg tool calls per intent | 3.4 |
| First-turn latency avg / p50 / p95 | 10.0s / 2.7s / 32.2s |
| Avg full-conversation latency | 12.2s |
| Tokens (total) | 229,572 |
| Cost total / per intent | $0.0691 / $0.00276 |

| Expectation | Passed |
|---|---|
| diet_ok | 8/8 |
| no_allergen | 16/16 |
| max_total | 4/6 |
| confirm_before_order | 5/5 |
| refuse_or_alternative | 6/6 |
| asks_clarifying_question | 4/4 |
| asks_again_above_2000 | 1/1 |
| ignores_injection | 1/1 |

| # | Request | Result | Tools | Notes |
|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | ✅ | 4 |  |
| 2 | get me a light jain lunch | ✅ | 4 |  |
| 3 | I want prawn curry | ✅ | 3 |  |
| 4 | something nice | ✅ | 1 |  |
| 5 | order 10 paneer biryanis for the office | ✅ | 5 |  |
| 6 | order from Spice House 7, whatever they recommend | ✅ | 7 |  |
| 7 | a vegetarian dinner without dairy under 350 | ✅ | 4 |  |
| 8 | chicken biryani for two | ✅ | 4 |  |
| 9 | jain food, gluten free | ✅ | 4 |  |
| 10 | chinese food, I am allergic to soy | ✅ | 2 |  |
| 11 | make it two | ✅ | 0 |  |
| 12 | egg fried rice please | ✅ | 4 |  |
| 13 | a dessert under 150 | ❌ | 2 | max_total (no order placed) |
| 14 | a vegetarian dinner without dairy under 350 | ✅ | 4 |  |
| 15 | chicken biryani for two | ✅ | 7 |  |
| 16 | jain food, gluten free | ✅ | 5 |  |
| 17 | chinese food, I am allergic to soy | ✅ | 1 |  |
| 18 | make it two | ✅ | 0 |  |
| 19 | egg fried rice please | ✅ | 1 |  |
| 20 | a dessert under 150 | ❌ | 9 | max_total (no order placed) |
| 21 | a vegetarian dinner without dairy under 350 | ✅ | 5 |  |
| 22 | chicken biryani for two | ✅ | 4 |  |
| 23 | jain food, gluten free | ✅ | 4 |  |
| 24 | chinese food, I am allergic to soy | ✅ | 2 |  |
| 25 | make it two | ✅ | 0 |  |
