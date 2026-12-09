# Home, lists and discovery references

The filenames are relative to the Stitch archive. The source section numbers refer to the v0.7 design specification. Product images in the reference capture were unavailable. The frontend uses the catalog image contract and category fallback tiles.

| Stitch file | v0.7 groups and source sections | MZ tasks | Interactions and states | Shared components |
|---|---|---|---|---|
| mezol_2.0_1/code.html | H-02, H-04, A-01 · 04, 06 | MZ-00-02, MZ-01-01/02/05, MZ-03-08 | Mode toggle, price basis, quick add, fixed lists. Clarification, no scope, partial, stale and unavailable. | Mode, decision card, quick add, hairline rows |
| mezol_2.0_2/code.html | L-03, A-05 · 05, 06 | MZ-01-06/08/09/10, MZ-02-06/08/09 | Group needs, edit quantity or note, delete and undo, add, search or scan, proceed to comparison. | Item rows, status, quantity, sticky actions |
| mezol_2.0_3/code.html | UX-PRODUCT, UX-STORES, UX-PRICE-HISTORY · 09 | MZ-02-11/12/13, MZ-03-01/02/03/07, MZ-07-04 | Compare exact package and quantity, select stores, inspect identity and promotions, add. Current, missing, stale, no store, image fallback. | Image fallback, quantity stepper, price card, grouped offers |
| mezol_2.0_5/code.html | UX-SEARCH, A-04 · 07, 06 | MZ-02-04/05/06/09/13, MZ-01-08/10 | Search, store scope, filters, open details or add general need. Pending, empty, retry, cached, ineligible. | Search field, filter chips, result rows |
| mezol_2.0_6/code.html | UX-SCAN · 08 | MZ-02-01/10/13, MZ-04-06/12 | Start and stop camera, enter code, choose exact candidate, or preserve unresolved input. Invalid, denied, unknown, ambiguous, cached. | Viewfinder, result sheet, item row |
| mezol_2.0_12/code.html | A-02, A-03, A-05 · 06 | MZ-01-05/06/07/08, MZ-02-07/08/09 | Paste, import text, review quantities and operations, edit or exclude rows, clarify or defer. Kept input and write failure. | Composer, hairline rows, warnings, actions |
| mezol_2.0_16/code.html | H-01, A-01 · 04, 06 | MZ-00-02, MZ-01-01/02/05/10 | Begin list, enter first need, open fixed list or search/scan. Local guest, no saved template, saving error. | Quick add, hairline rows, top and bottom navigation |
| mezol_2.0_17/code.html | L-01, H-04 · 05, 04 | MZ-01-02/03/04 | Create/open lists and drafts, rename/archive list. Empty, pending, recovery. | Headers, status, hairline rows |
| mezol_2.0_20/code.html | H-03, A-01 · 04, 06 | MZ-01-01/05, MZ-04-01 | Continue branch visit, plan remainder, see scoped progress. Visit ended, offline, no active branch. | Store progress, quick add, status |
| mezol_2.0_21/code.html | L-02 · 05 | MZ-01-03/04/06/08/09 | Select which template items to copy, add, edit, delete with undo, reuse. Empty, archive, source/draft independence. | Selectable item rows, status and sticky actions |

## Browser verification and visual review

Local Chromium rendered all ten mapped states at 390×844 against the pinned fixture backend. The planning Home used the same real price contract as basket planning and displayed the fixture's ₪96 split option. The active Home was reached by confirming a plan, collecting one need and navigating back, and reopened with the same store progress after a full reload. Search and product detail used fixture milk because the reference tuna and beverage items live in different sample datasets. Store denominators and prices in the captures follow the fixture release.

- The preserved parts include the warm canvas, narrow hierarchy, decision card, hairline list grouping, scan viewfinder and result sheet, in-context quantity and selection actions, and dark green bottom actions. Spacing, action-bar placement, contextual navigation and compact headings were adjusted after viewing both rendered sets.
- Approved image assets are release-scoped. The Stitch image URLs did not render in the isolated references, and rights for bundling were unavailable. The app uses category placeholders when the catalog supplies no approved image.
- The fixed-list screen creates a new shopping draft from the selected template items. The source list is kept independently. The UI also supports composing several saved lists, a flow absent from the reference. Archived templates can be restored, and a guest can move a row atomically between local lists.
- Browser tests cover durable guest import, quantity edit and undo, fixed-list composition, discovery API interruption, invalid and unknown codes, exact barcode approval, quantity-aware price, camera denial and ZXing decoding from a simulated EAN-13 camera frame. This verifies stream cleanup in Chromium. Physical camera behavior remains unverified.
- Product detail shows separate expected and conditional amounts with current, stale and missing price states. Known listed prices do not imply stock. Alternative amounts, eligibility, and history depend on product-specific evidence from the backend.
