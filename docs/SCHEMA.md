# Recipe schema v2

> **Active runtime contract:** this document describes the live v2 application schema. The v3 foundation is implemented but not used by the application; see the [implemented contract](./V3_IMPLEMENTATION.md), [migration results](./V3_MIGRATION_RESULTS.md), [approved architecture](./V3_ARCHITECTURE.md), [25-recipe readiness audit](./V3_RECIPE_AUDIT.md), [G2A real-recipe review overlay](./G2A_REAL_RECIPE_REVIEW.md), and [acceptance scenarios](./V3_ACCEPTANCE_SCENARIOS.md).

Schema v2 separates facts that schema v1 conflated:

- `CanonicalIngredient`: stable identity, aliases, variants/forms, and a grocery base unit.
- `RecipeRequirement`: shared source-line identity, verbatim factual source line, parsed quantity or explicit non-quantified state, canonical and variant IDs, preparation, optionality, confidence, and reviewer note.
- `RecipeV2`: attribution, checked date, explicit unknown ratings, independently written method summary, and distinct `source-reviewed`/`kitchen-tested` status.
- `RecipeV2.yield.source`: the publisher output as a quantity or range and its semantic kind (`meal-servings` or `countable-output`).
- `RecipeV2.yield.planningServings`: the user-adjustable people default and its documented assumption; it never rewrites the source output.
- `RecipeRequirement`: selected planning quantity, preserved incompatible source measure, source range, structured alternatives, optional state, and source package/net/usable facts when applicable. Multiple requirements may share a source-line identity when one source line names multiple grocery ingredients.
- `PackageOffer`: variant-specific package quantity, optional ingredient-specific usable yield, documented cross-dimension conversion, explicitly hypothetical dated price, retailer/source, and currency.

The v1 schema and four synthetic fixtures remain in `src/domain/recipe.ts` and `src/data/recipes.ts`. They are excluded from the real pilot rather than silently reinterpreted. Their completeness defects are recorded in `src/data/legacyQuality.ts`.

## Unit policy

Mass normalizes to grams, volume to milliliters, and count-like units only convert when identical. Legal built-in conversions are mass↔mass and volume↔volume. Fluid ounces (`fl_oz`) are volume; ounces by weight (`oz_mass`) are mass. Cross-dimensional conversion is rejected unless a future ingredient-specific density model explicitly supplies it.

Count semantics are named (`clove`, `head`, `can`, `item`). A garlic head does not become cloves through the unit registry. The package fixture instead supplies an approximate usable yield of ten cloves per head. Fresh/dried herb and salt-type variants never merge automatically.

Package validation rejects an offer whose package quantity has the wrong dimension unless a compatible usable yield is present. If package and usable dimensions differ, `conversionNote` is mandatory. For canned chickpeas, the requirement independently stores two 410g net cans and an explicitly hypothetical 240g drained yield per can.

## Validation

`validateCatalog` validates each contract and then checks cross-record references, duplicate IDs/slugs, variant ownership, and dimensional compatibility. Unknown canonical IDs and invalid units fail application import through `assertCatalog`.

Breaking evolution requires `schemaVersion: 3`, migration fixtures, rollback documentation, and retention of original source facts.

## Private ingredients and package prices

The signed-in app stores ingredient definitions and kitchen-only overrides in `customIngredients` on `recipe-lab.personal-recipes.v1`. An override uses the shared ingredient ID and retains any referenced variant IDs. Renames preserve identity. The editor checks saved recipes and their revisions, pantry records, plans, and prices before removing ingredients or variants. A compatible base-unit change preserves existing quantities in their original units.

The workspace record `recipe-lab.local-prices.v1` stays an array. Its original price rows still load. Edited and new rows can hold a stable option ID, an ingredient and variant, a purchased package quantity and price in USD, retailer, observed date, product URL, optional promotion terms, and a preferred flag. A package can supply a separate usable quantity with a measured, label-reported, or estimated basis and an explanation. A package with missing or incompatible yield stays visible for review and has no usable planning price. Promotion terms are descriptive and do not affect the checkout calculation.

Unknown fields and imported reference observations survive edits and backups. Observations without an active ingredient/variant price mapping remain in the reference list. Existing imported quantities used as recipe equivalents are kept alongside purchased sizes when the supplied product name gives an explicit size and the original conversion note documents the equivalence. Checkout rounds up to whole packages, while proportional cost uses the quantity needed after pantry deductions.

Both records use the existing account-scoped compare-before-write RPC. No database migration or new storage key is required.

### Normalized forms and historical definitions

Ingredients can be retired from new edits and browsing while their IDs remain available to saved recipe and plan snapshots. A variant can supply a recipe unit when that form uses a different measurement basis. For example, fresh garlic measured in teaspoons and fresh garlic measured in cloves share a canonical ingredient but retain separate totals until a conversion is supported. Quantity, preparation, publisher wording, and package evidence remain recipe or price facts. Normalization applies explicit ID mappings in new recipe revisions and leaves old revisions intact.

A reviewed v3 planning yield can select a specific value within a publisher's
serving range. The original range remains intact. Batch generation requires
evidence for the exact planning value and sizes each batch against its allocations.
Dedicated prep windows must fit the scaled elapsed time and use a conservative
storage start, including any passive time. Unallocated source servings are shown
separately from meals on the calendar.

New household drafts can accept a dated prep window in the planner's time zone.
This is a draft input, so it needs no migration of saved weeks or household
settings. Breakfast windows are created for requested breakfasts. Lunch prep
uses the options available ahead of service. Variety, repeated cooking and
unallocated output affect ranking while full meal coverage remains first.

Reviewed yolks and explicitly beaten eggs can be measured for fractional batches
when other whole-item requirements still fit. Cooking keeps the scaled amount.
Grocery demand rounds the eggs to crack per batch before package pricing.
Checkout subtotals preserve observed, sample and other recorded price amounts.

## Household nutrition basis and planning portions

Personal recipe revisions may include an optional `inferredBatchBasis` with the publisher yield bounds, inferred nutrition serving count, confidence, portion role, and optional original-batch volume in cups. The publisher per-serving metrics and the household planning yield remain separate. Existing revisions without this optional field retain their previous behavior and schema version.

New revisions with this basis use planning portions as their batch output and leave original ingredient quantities unchanged. Multiplying the publisher values by the inferred count gives original-batch nutrition. The cooking multiplier applies to both ingredients and nutrition. Divide scaled nutrition by the planning portions produced. Grocery purchases round to whole packages after calculating ingredient demand.

### Barcode inventory

The current kitchen stores product names, sources and ingredient/variant mappings under `recipe-lab.pantry-products.v1`, alongside a dictionary from stable lot IDs to barcode strings. UPC-A and the equivalent zero-prefixed EAN-13 share a key. Weekly operations v1 keeps its existing stock representation. Both record changes use the same atomic account commit. Legacy stock needs no conversion. Older clients can edit quantities or consume lots without rewriting the product dictionary. New clients ignore links to absent lots and prune them on the next stock write. A catalog entry survives consumption of its last lot. Account backups produced by a scanner-aware client include both records.

### Shared household operations

A private singleton roster identifies a new workspace. The private operational records use the workspace, record key and audience as their primary key. Shared inventory, plan envelopes, pantry product metadata and grocery checks use the workspace as audience. Active meal feedback uses the acting user as audience. The new workspace RPC overlays only its explicit operational keys on the caller's authorized personal view. Product/lot edits use the same transaction as stock. The shared revision also protects operations with dependencies across documents, including planning and cooking. Existing personal documents and catalog partitions require no backfill.
