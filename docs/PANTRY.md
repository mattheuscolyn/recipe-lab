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

The two enrolled accounts open the same household pantry, product catalog, meal plan and grocery checklist automatically. Other approved accounts retain their own kitchens. Use Account → Refresh account data or reload to see changes from another device.

ZXing reads frames on the device. Household catalog hits and manual entry work with the external provider off. An enabled browser sends the barcode to the authenticated household-barcode Edge Function only on a catalog miss. The function sends the normalized digits and a fixed product-name field selector to Open Food Facts. Saved provider names retain their attribution and product link.

### Proposed provider activation

The usage form has been submitted. The product GET specification accepts a URL or contact information in the identification header. The general guide requests a contact email. Use an owner-approved server-side contact and resolve that difference before activation. Keep the provider below its published 15 reads per minute per IP. The database reserves at most one upstream attempt every seven seconds across the household. The provider may impose additional limits on shared infrastructure. [Product GET reference](https://openfoodfacts.github.io/documentation/docs/Product-Opener/v3/products/get-api-v3-product-code/) · [API guide](https://openfoodfacts.github.io/openfoodfacts-server/api/) · [License guidance](https://openfoodfacts.github.io/openfoodfacts-server/api/tutorials/license-be-on-the-legal-side/)

After separate release approval, confirm available Free invocation and egress quotas, project JWT gateway compatibility and managed log retention. Apply the budget migration after the shared workspace migration, resolving existing migration versions by name. Deploy the function with the server flag off, and verify signed-out, outsider, revoked and valid member requests on the actual gateway. Configure OFF_APP_CONTACT on the server only. Enable OFF_LOOKUP_ENABLED and the separate VITE_OPEN_FOOD_FACTS_LOOKUP build switch only for an authorized device test. The endpoint uses the caller token and public project key for the reservation RPC, never a service-role key. Application code logs no requests and stores only the next available time. The host can retain invocation metadata.

Rollback by setting OFF_LOOKUP_ENABLED=false and returning the Pages build switch to its default off. Preserve the budget table, existing mappings and stock. Revert the function or remove its route if needed. A 429, missing product, invalid response or timeout leaves manual entry available.
