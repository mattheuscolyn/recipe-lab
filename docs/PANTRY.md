# Pantry MVP

Pantry inventory is personal browser-local data. It starts empty and is included in the existing JSON backup and recovery flow.

## Safe matching decisions

- A pantry lot offsets a grocery requirement only when its canonical ingredient and variant IDs both match.
- Its unit must convert to the ingredient's canonical base unit through the existing conversion rules. Count yields, density assumptions, and variant substitutions are never invented.
- Multiple matching lots are summed once each, but applied coverage is capped at the week's known demand.
- Unquantified requirements remain unresolved. Incompatible lots are shown as **Needs review** rather than subtracted.
- Package and consumption estimates are recalculated from the remaining quantity to buy. Missing or unsafe pricing remains unknown, never `$0`.

## Planning semantics

Pantry coverage is an estimate for the currently viewed week. Scheduling meals, marking recipes cooked, checking groceries, and moving between weeks never deduct or reserve pantry quantities. Best-by dates are optional planning cues: past dates and dates within seven days are surfaced without making safety or disposal claims.

## Review demo

1. Open **Pantry**, add a Garlic / Fresh clove lot with quantity `4`, and optionally add a best-by date and note.
2. In **Plan**, schedule meals that total seven garlic cloves for the viewed week.
3. Open **Grocery** and verify Garlic displays `7 clove` required, `4 clove` in pantry, and `3 clove` to buy with a one-package estimate.
4. Check the Garlic grocery item or change weeks, then return to Pantry and verify the recorded quantity is still `4`.
5. Add another lot with a different date, edit it, and delete it explicitly.

Later work may add purchase records, explicit consumption, multiweek allocation, external spreadsheet synchronization, or notifications. None are part of this MVP.

## Scanning in the signed-in app

Open **Pantry → Scan barcode**. Allow camera access or type the printed EAN/UPC. Review the product name, choose its pantry ingredient and variant, and enter the remaining quantity in a compatible unit. Best-by stays optional. Choose **Scan another after saving** to start a fresh lot after each confirmation. Each save receives its own lot ID. A repeated scan reuses the product mapping even after all its lots have been consumed.

The signed-in app loads the account owner's personal kitchen. Its weekly operations record contains pantry, purchases and cooking history. The shared recipe library has separate authorization. Product mappings use the current pantry's scope. Cross-account pantry sharing requires a separately reviewed ownership and membership design.

ZXing reads the camera locally. On a catalog miss the app sends the barcode to Open Food Facts and requests the product name. Provider failures and misses allow manual naming. Product names sourced from Open Food Facts use the Database Contents License, and the source database uses ODbL. Confirm the provider usage form and terms before release. The per-tab limit is 15 reads per minute. The provider applies its own per-IP limit across clients. [Open Food Facts API guide](https://openfoodfacts.github.io/openfoodfacts-server/api/)

Before release, after approval, apply the additive pantry product metadata migration before merging the app to main (which deploys Pages). Export the kitchen backup using a scanner-aware client. Run the quality and RLS suites and check an HTTPS iPhone scan of two differently dated packages, sync, reload and rescan. For rollback, revert the app through review and retain the additive partition and permissions. Older clients can continue editing stock. Their exports omit scanner metadata. See [the shared pantry proposal](SHARED_PANTRY_PROPOSAL.md) for the separate decision on cross-account stock.

### External lookup review

In a browser the adapter supplies a fixed app/version and public project contact URL in the `User-Agent` query parameter. The provider documents a browser parameter fallback and requests a contact email in its current onboarding guide. Before production, the owner should confirm that the project URL is an acceptable contact for product reads or supply an approved public contact. The provider asks for its usage form. No submission or vendor enrollment has been made. The staging CORS check used WebKit from a different HTTPS origin, the provider's documented public test barcode and its published staging authentication. It returned HTTP 200 and a readable product name. Production behavior and provider-side attribution of individual requests have not been tested.

Provider-sourced names keep their source marker and the UI links to the original product. Review ODbL attribution and share-alike obligations before distributing an export or publishing a combined database. Individual contents use the Database Contents License. Camera imagery, product images, pantry dates, names entered manually, quantities and account identity are excluded from external lookup. [API and usage requirements](https://openfoodfacts.github.io/openfoodfacts-server/api/) · [Browser identification fallback](https://openfoodfacts.github.io/documentation/docs/Product-Opener/v2/products/post-cgi-product_jqm2.pl/) · [Provider licensing guidance](https://openfoodfacts.github.io/openfoodfacts-server/api/tutorials/license-be-on-the-legal-side/)
