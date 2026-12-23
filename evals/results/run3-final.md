### Eval results (2026-12-23)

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
