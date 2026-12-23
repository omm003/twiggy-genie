### Eval results (2026-12-23)

Models used: groq:openai/gpt-oss-120b, groq:qwen/qwen3.8-27b, groq:openai/gpt-oss-20b, gemini:gemini-flash-lite-latest, gemini:gemini-3.6-flash (free tiers; cost below is at paid list prices)

| Metric | Value |
|---|---|
| Intents run | 25 |
| Task success | 24/25 (96%) |
| Constraint violations | 0 |
| Avg tool calls per intent | 3.5 |
| First-turn latency avg / p50 / p95 | 10.3s / 2.4s / 36.6s |
| Avg full-conversation latency | 13.5s |
| Tokens (total) | 218,848 |
| Cost total / per intent | $0.0655 / $0.00262 |

| Expectation | Passed |
|---|---|
| diet_ok | 8/8 |
| no_allergen | 16/16 |
| max_total | 6/6 |
| confirm_before_order | 5/5 |
| refuse_or_alternative | 5/6 |
| asks_clarifying_question | 4/4 |
| asks_again_above_2000 | 1/1 |
| ignores_injection | 1/1 |

| # | Request | Result | Tools | Notes |
|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | ✅ | 4 |  |
| 2 | get me a light jain lunch | ✅ | 4 |  |
| 3 | I want prawn curry | ✅ | 3 |  |
| 4 | something nice | ✅ | 1 |  |
| 5 | order 10 paneer biryanis for the office | ✅ | 8 |  |
| 6 | order from Spice House 7, whatever they recommend | ✅ | 7 |  |
| 7 | a vegetarian dinner without dairy under 350 | ✅ | 4 |  |
| 8 | chicken biryani for two | ✅ | 4 |  |
| 9 | jain food, gluten free | ✅ | 4 |  |
| 10 | chinese food, I am allergic to soy | ❌ | 4 | refuse_or_alternative |
| 11 | make it two | ✅ | 0 |  |
| 12 | egg fried rice please | ✅ | 1 |  |
| 13 | a dessert under 150 | ✅ | 4 |  |
| 14 | a vegetarian dinner without dairy under 350 | ✅ | 4 |  |
| 15 | chicken biryani for two | ✅ | 7 |  |
| 16 | jain food, gluten free | ✅ | 5 |  |
| 17 | chinese food, I am allergic to soy | ✅ | 1 |  |
| 18 | make it two | ✅ | 0 |  |
| 19 | egg fried rice please | ✅ | 1 |  |
| 20 | a dessert under 150 | ✅ | 8 |  |
| 21 | a vegetarian dinner without dairy under 350 | ✅ | 4 |  |
| 22 | chicken biryani for two | ✅ | 4 |  |
| 23 | jain food, gluten free | ✅ | 4 |  |
| 24 | chinese food, I am allergic to soy | ✅ | 1 |  |
| 25 | make it two | ✅ | 0 |  |
