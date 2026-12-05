# Household workspace activation and iPhone acceptance

The enabled pair opens one empty household meal plan, grocery list and pantry. The scanner catalog starts empty. The existing recipe and ingredient catalogs, revision and photo access, personal settings and separately attributed recipe feedback follow their established routes. No operation copies or deletes legacy stock, plans, grocery checks or history. Other approved accounts continue using their personal kitchens.

The private roster names two distinct, immutable, verified Auth UUIDs. Both must already be approved participants in the existing shared recipe catalog. A signed-in user's role and effective access are rechecked on each read and commit. The shared records carry new household stock, plan and execution progress; meal opinions use a separate actor-scoped record. Historical personal receipts and cooking records stay in the originals. The workspace read removes legacy plan and inventory fallbacks. The current client loads data on open and on Account → Refresh account data. A write includes its loaded workspace identity and revision. A competing stock, plan or checklist write causes a conflict. An identical immediate retry returns its prior revision. Reload and review pending changes before retrying a conflict.

## Staged release, only after deployment authorization

1. Verify required PR CI, including `npm ci && npm run check` and `bash scripts/test-supabase-rls.sh`. Keep external lookup off for the device test. Require separate provider contact, usage and licensing review before enabling it. Confirm the two Auth UUIDs privately against independently verified, approved accounts and the two existing catalog roles.
2. Capture private pre-release baselines for both accounts: catalog payload checksums, recipe/revision counts and IDs, photos and their accessibility, ingredient/variant IDs, recipe-to-ingredient references and each actor's feedback. Capture legacy operational document checksums. Retain baselines with restricted access. Never attach private snapshots or account identifiers to a PR.
3. Apply the two additive migrations in timestamp order, first `20261204184959_pantry_product_metadata.sql`, then `20261204185933_shared_household_workspace.sql`. Keep the roster empty. Verify the original client works and repeat baseline checks. The new client requires both workspace RPCs.
4. After separate release approval, merge the reviewed commit to main to run Pages deployment. Test sign-in with the roster still empty. Configure the verified pair using the database operator role, binding parameters privately:

   ```sql
   insert into recipe_lab_private.operational_workspace(first_member, second_member)
   values ($1::uuid, $2::uuid) returning id;
   ```

   Check the returned workspace ID and verify both bindings. Enable the reviewed row with `update recipe_lab_private.operational_workspace set enabled=true where id=$1::uuid;`. The roster insert defaults to disabled. Never provision a second personal kitchen membership. Close old editing tabs; an old client attempting an operational save receives a conflict.
5. Open both accounts. Check that the three surfaces start empty and the catalog baselines match. Open an existing recipe, its photo under the original permissions, its version history, and a custom ingredient with its existing variant. Confirm actor-specific feedback. Repeat the checks after the device test and confirm the legacy record checksums still match.

## iPhone test

1. Open the authorized HTTPS URL directly in Safari. Sign into the first enrolled account. Open Pantry → Scan barcode and allow camera access. If permission is denied, use the printed digits; access can be enabled in Safari's website settings.
2. Scan a packaged food UPC/EAN. Review the name, choose its pantry ingredient and variant, and enter the remaining quantity, unit and best-by date. Choose **Scan another after saving**, then **Add to pantry**.
3. Scan the same product with another date. The saved product mapping should return immediately, with a fresh quantity field. Save the second lot. Try a valid unknown code and enter its name manually. Wait for **Synced** and reload. Confirm all three quantities and dates, and verify the camera stops when the editor closes.
4. Generate and save a week using an existing recipe that requires the stocked ingredient and variant. Check its remaining grocery demand and tick one line. Sign into the second enrolled account on another device or isolated Safari session. Reload and verify the same stock, saved week and checked line. Confirm the original recipes and ingredients remain available.
5. If testing contention, leave both devices on the same snapshot and save a change from each. Expect the later stale save to show a conflict. Download pending changes if needed, refresh, and reapply deliberately.

## Rollback

Pause editing and export the latest household data with the current client. Record the workspace revision and outstanding conflict/recovery notices. Disable the exact roster row with `update recipe_lab_private.operational_workspace set enabled=false where id=$1::uuid;`. Reload both clients and verify that original personal documents and catalog checksums still match. Retain the household records, roster and migrations for recovery. An app revert can then go through the normal release workflow. Re-enabling the same workspace restores its saved state. No reverse data migration or destructive SQL is needed.
