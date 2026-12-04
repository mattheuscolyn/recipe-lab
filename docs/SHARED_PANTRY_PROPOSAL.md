# Shared pantry decision

**Proposed for owner approval. PR #59 implements scanning in a personal kitchen.** The intended participants are Mattheus and Shelley. The repository establishes how two verified user IDs can share recipes. It contains no binding of those names to production IDs that would establish their pantry consent.

## Current boundaries

The signed-in entry point selects the actor's own personal household in `src/cloud/AccountApp.tsx:77`. The personal-library migration revokes general invitation, join and member-removal entry points at `supabase/migrations/20261201033430_private_recipe_library.sql:108`. Feedback has two private, verified identity slots in `20261203065517_shared_recipe_feedback.sql:2`. The shared catalog migration grants read access to the recipe document and revisions at `20261203071656_shared_recipe_catalog.sql:32`. Other documents resolve to the signed-in kitchen. The weekly document groups stock, purchase receipts, cooking and consumption in `src/domain/weeklyOperations.ts:43`. A shopping confirmation changes receipt and stock together. Confirming batch preparation can change stock and private cooking history together.

## Options

1. **Recommended:** Create a pantry-specific scope with two explicitly enrolled, approved user IDs. Enrollment must be independent of recipe feedback membership. Resolve candidates using the approved identity pattern and bind by immutable Auth UUID after verification. Require acceptance per participant before exposing the pantry. Give each shared stock lot a stable ID and version, and each product a unique barcode within the pantry. Save the catalog mapping and the lot in one transaction with a client-generated operation ID. Recheck membership and approval server-side at each read/write. Use a private membership table, tightly scoped RLS/RPCs, and disallow client changes to the membership roster.
2. A separate, versioned shared pantry document can reuse the repository's whole-document compare-and-swap mechanism behind the same pantry-only authorization. This requires fewer tables but makes simultaneous edits to different lots conflict. It still needs cross-scope transactions for cooking, independent enrollment and a separate backup policy.
3. Reusing the shared recipe binding would grant stock access when recipe sharing changes. Adding participants to an existing personal household could expose other records through existing membership policies. Neither option meets independent pantry consent and isolation.

| Actor | Shared pantry after opt-in | Personal kitchen |
| --- | --- | --- |
| Mattheus | Read and manage shared lots and products after enrollment and acceptance | Own current access |
| Shelley | Same permissions after independent enrollment and acceptance | Own current access |
| Other approved account, or either participant before accepting | No shared reads or writes | Own current access |
| Signed out | No shared reads or writes | Sign-in required |
| Pantry membership revoked | Subsequent reads, writes and pending retries denied, including with a previously issued session | Own kitchen if account approval remains |
| Account approval withdrawn | All shared operations denied even if a pantry roster entry remains | Existing account controls |

## Planning, concurrency and recovery

Show an explicit Personal / Shared destination before recording stock. Historical personal lots remain private. For the initial version, offer the planner a single pantry scope per run, defaulting to Personal. Do not silently combine quantities across scopes. A shared run uses only active shared lots, the existing canonical ingredient and variant match, compatible units and existing best-by rules. Only expose ingredient mappings both participants can resolve; an unmapped/private-only ingredient must be reviewed before it offsets demand. Saved plans retain their chosen scope. Recheck current stock before a confirmed purchase or cooking action. Use one database transaction to commit the shared quantity/version change and the actor's private receipt or cooking record, including on retry. The other participant can see the resulting stock, without receiving private plan, meal or receipt details. Include scope in operation IDs and reject stale versions for review. On revocation, clear the client view and cancel sync after an access rejection; previously downloaded data cannot be recalled.

This changes authorization, stock ownership and the transaction boundary for existing planner actions. Adding a table alone cannot deliver it. Approval is needed before implementation. An explicit transfer of a historical personal lot could be designed separately, with its own confirmation and transaction.

## Proposed rollout and rollback

1. Approve the ownership and planner choices. Develop additive schema/RLS/RPCs with an empty pantry and an empty roster. Provide independent shared-stock export and recovery. Do not backfill or copy personal lots.
2. In an isolated environment verify both intended actors, a third approved actor, anonymous and revoked access, guessed IDs, stale concurrent edits, idempotent retry, authorization loss during save, old clients and backup/restore. Test that personal receipts/history never appear in shared reads. Run physical iPhone HTTPS checks and independent provider review.
3. After separate deployment authorization, apply migrations with access disabled, deploy the opt-in UI, verify the two accounts and enable only the intended pantry. Each person accepts before access. Existing clients continue operating on private stock.
4. To roll back, disable shared writes and entry points, preserve a restricted shared export and all rows, revert the client and revoke the new shared RPC grants as needed. Keep personal kitchens and the additive private barcode metadata intact. Reconcile pending operations before any re-enable.
