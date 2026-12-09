# Screen implementation matrix

The source file is `code.html` in each Stitch directory. The detailed workstream inventories supply each original filename, v0.7 group and chapter, MZ IDs, actions, states and shared components.

- [Home, lists, input and catalog](../../frontend/src/lists/mapping.md)
- [Basket, checkout, history and offline](../../frontend/src/shopping/mapping.md)
- [Accounts, personalization and household](../../frontend/src/account/SCREEN_MAP.md)

| Workstream | Routes | Spec groups with separate routes, overlays or conditional states |
|---|---|---|
| Home and lists | `/`, `/lists`, `/lists/:id`, `/list`, `/add`, `/clarify` | H-01–04, L-01–03, A-01–03, A-05 |
| Catalog | `/search`, `/scan`, `/product/:id` | A-04, UX-SEARCH, UX-SCAN, UX-PRODUCT, UX-STORES, UX-PRICE-HISTORY |
| Planning | `/compare`, `/plan`, `/review` | UX-STORES, UX-BASKET, UX-PLAN, UX-REVIEW |
| In-store | `/shop`, `/shop/add`, `/shop/verify`, `/shop/missing`, `/shop/shelf`, `/transition`, `/offline` | SH-01–02, EX-01–05 |
| Checkout | `/checkout/review`, `/checkout/close`, `/summary`, `/history`, `/history/:id` | CO-01–05, PE-08 |
| Account | `/welcome`, `/account`, `/account/sign-in`, `/account/migrate`, `/account/privacy` | AC-01–06 |
| Personalization | `/account/products`, `/account/stores`, `/account/suggestions`, `/account/notifications` | PE-01–07 |
| Household | `/account/household` | HH-01–06 |

Read alongside the [requirement coverage](FRONTEND_REQUIREMENT_COVERAGE.md). A route covers the named surface and does not by itself verify all documented acceptance states.
