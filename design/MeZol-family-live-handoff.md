# MeZol family mobile handoff

[Open the editable sibling](MeZol-family-live.svg) · [Approved family board](MeZol-family-mobile.svg)

All measurements are in logical pixels relative to the top-left of a 390 × 844 screen. The ten named screen layers retain their original positions on the 2210 × 2040 board. Within the SVG, each screen has a named bottom-navigation layer. Home also has a basket-mode layer containing both editable amount states.

## Visual tokens

| Role | Source value | Use |
|---|---|---|
| Pine | `#183f34` | Headings, CTA, price panels, selected tab and selected basket mode |
| Paper / light text | `#fffaf0` / `#fffdf6` | Screen and footer background / text on pine |
| Secondary ink / divider | `#53665a` / `#ced1c0` | Helper text and inactive tabs / 1 px rules |
| Sage | `#e6ecdf` | Mode switch track |
| Tangerine | `#ed8c4a` | CTA arrow disc and original produce artwork |
| Unresolved request | `#fae9d5` / `#aa4f29` | Callout surface / heading and 3 px accent |
| Family title | New Peninim MT, David, Times New Roman, serif | 39 px, weight 700, RTL |
| Wordmark | Georgia, Times New Roman, serif | 29 px, bold italic, −1.8 px tracking |
| Hebrew UI | Arial Hebrew, Arial, sans-serif | Home department name 17/650, detail 13.5/400, CTA 19/700 |
| Amounts | Arial, sans-serif | LTR, tabular numerals. Home 22/650, Compare and Route headline figures 41/650 |

## Compact Home

- Keep the header divider at y=95 and the family-title baseline at y=161. Anchor the original tangerines at (23, 122), uniformly scaled to 82%. Keep the source-line and classification counts together above the switch.
- Align the switch to the 24 px right gutter. Its visible track is 148 × 34 at (218, 226), with a 9 px radius. Each segment has a 74 × 46 hit area. **נוחות** is on the right and **פיצול** on the left. Use pine fill and heavier type for the selection.
- Left-align the amount at x=24, baseline y=243. Put its coverage directly below at y=264. Switch amount and coverage together. **פיצול** opens with both branch allocations covering 54 of 54 products. **נוחות** shows the single-branch subtotal with **סכום חלקי · 48 מתוך 54**. The 76 source lines describe list intake. The priced-product count belongs to the displayed amount.
- Keep both unresolved requests in the original 342 × 65 orange callout at (24, 277). Start the department ledger at y=379. Four 56 px rows end at y=603. The manual paste action has a 342 × 48 hit area starting at y=630.

## Permanent footer

| Component | Geometry | Implementation |
|---|---|---|
| Footer | y=701–844 | Reserve this space in layout. The body scrolls independently on shorter devices or with larger text. |
| Pine CTA | (20, 709), 350 × 58, radius 14 | Center the existing label. Retain the 28 px tangerine arrow disc. Leave 8 px below the button. |
| Navigation | (0, 775), 390 × 52 | Four equal 97.5 × 52 targets. RTL order is **הרשימה**, **השוואה**, **המזווה**, **היסטוריה**. |
| Selected tab | 20 × 3 pine line at y=776 | Center an 18 px icon below the line and a 13 px label at baseline y=819. Selected weight is 700, inactive weight is 500. Expose the current destination to assistive technology. |
| Gesture area | y=827–844 | Center the 96 × 4 indicator at y=833. In the app, use the device bottom inset below the 52 px navigation row. |

## Destination and comparison rules

| Source screen IDs | Selected tab |
|---|---|
| `family`, `import`, `units`, `search` | הרשימה |
| `branches`, `compare`, `drivers`, `route` | השוואה |
| `shelf` | בקנייה, in the comparison slot with a cart icon |
| `finish` | היסטוריה |

The list tab links to Home, comparison to Compare, the active-trip tab to Shelf, and history to the existing post-trip summary. **המזווה** is visible throughout. Its standalone destination is outside the ten-screen board. The Home switch supports click, Enter, and Space in standalone SVG viewers that allow scripts. Static previews show the split selection.

Compare retains the 342 × 139 pine gap panel at (24, 221), three complete single-branch rows, and the stop-cost note. Route retains its 342 × 109 pine total at (24, 222) and both branch allocations. Keep coverage next to each total. Display a savings claim only for identical products and quantities. For partial coverage, show the subtotal and missing count.
