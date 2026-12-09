# Planning and shopping reference inventory

| Original export directory (all `code.html`) | Screen group / v0.7 design spec | Existing tasks | Interactions and required additional states | Shared patterns |
| --- | --- | --- | --- | --- |
| `mezol_2.0_13` | UX-BASKET / 10 | MZ-03-01, MZ-03-03, MZ-03-04, MZ-03-06, MZ-03-12 | One store or split, store choice, expand assignments, incomplete coverage, release changed, unavailable | Brand header, segment, editorial price, expandable store row |
| `mezol_2.0_4` | UX-PLAN and UX-STORES / 09–11 | MZ-03-03, MZ-03-05, MZ-03-06, MZ-03-08, MZ-03-09, MZ-03-12 | Stop count, inconvenience, transfers and locks, exclusions, infeasible constraints, undo | Task header, allocation group, store picker, sticky action |
| `mezol_2.0_7` | UX-REVIEW / 12 | MZ-01-10, MZ-03-04, MZ-03-11, MZ-04-01 | Branch order, partial coverage acknowledgment, approve now/later, changed release and retries | Price card, sequence cards, sticky actions, expandable basis |
| `shopping_mode_mezol_2.0` | SH-01, SH-02 / 13 | MZ-04-01, MZ-04-02, MZ-04-03, MZ-04-04, MZ-04-06, MZ-04-12, MZ-04-14 | Collect, filter, quantity, undo, barcode, missing, unpriced and offline | Store-scoped progress, grouped items, cart controls, footer |
| `mezol_2.0_9` | EX-01, EX-02 / 14 | MZ-03-02, MZ-03-09, MZ-04-05, MZ-04-06, MZ-04-08 | Explicit replacement or transfer, unresolved/locked, no eligible option, remainder | Item identity, choices, explanation and confirmation |
| `mezol_2.0_25` | EX-03, EX-04 / 14 | MZ-03-07, MZ-04-07, MZ-04-08, MZ-07-02, MZ-07-03 | Observe or remove shelf price, validity/eligibility changed, failed write | Private observation, amount input, price-basis rows, warning |
| `mezol_2.0_18` | EX-05 / 14 | MZ-04-08, MZ-04-09, MZ-04-10 | Open next stop, replan balance, finish early, no remaining store | Read-only receipt, remaining quote, next allocation |
| `mezol_2.0_24` | CO-01 / 15 | MZ-04-03, MZ-04-05, MZ-04-10 | Review picked and outstanding, edit/return, incomplete price | Cart estimate, editorial rows, sticky confirmation |
| `mezol_2.0_8` | CO-02 / 15 | MZ-01-10, MZ-04-10, MZ-04-12 | Optional reported payment, explicit zero, payment scope, duplicate/version rejection | Distinct estimate tiles, input, picked list, sticky actions |
| `mezol_2.0_22` | CO-03, CO-04 / 15 | MZ-03-12, MZ-04-10, MZ-04-11 | Partial payment, disposition per open allocation, immutable receipt, carry to next trip | Editorial totals, receipt rows, choice chips |
| `mezol_2.0_15` | CO-05 / 15 | MZ-04-11, MZ-07-05 | History list and read-only detail, repeat, no reported amount, restore basis, pagination | Receipt list, date, history restore CTA |
| `offline_mezol_2.0` | UX-BASKET retained data, SH-01 and HH-05 / 10, 13, 18 | MZ-01-10, MZ-03-04, MZ-04-12, MZ-05-03, MZ-06-09 | Honest unavailable/retained state, pending operation and retry, shopping without current price | Warning, dated estimate, retry and local action |
