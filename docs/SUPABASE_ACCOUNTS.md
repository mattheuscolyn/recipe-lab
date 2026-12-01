# Private Recipe Lab accounts

[Recipe Lab](https://mattheuscolyn.github.io/recipe-lab/) uses its dedicated Supabase project `mbxlqusmsysieabqmzye`. The deployed application starts at sign-in. The browser requests an authorization check before reading or opening a kitchen. Auth stores its session in the browser. Recipes, notes, pantry, saved weeks and photo metadata are kept in Supabase. An empty account opens My Recipes with Add recipe.

## Provision the first owner

Reserve the owner's chosen email in the dedicated project's SQL Editor. Substitute the email there rather than committing it to the repository.

```sql
insert into recipe_lab_private.owner_enrollment (email)
select lower(btrim('OWNER_EMAIL'))
where not exists (select 1 from recipe_lab_private.approved_accounts)
on conflict (singleton) do update set email = excluded.email;
```

Open the deployed site on the device that will open the email, request a sign-in link and follow it. Supabase's confirmation binds the one-time reservation to the verified Auth user UUID and consumes the reservation. The signup trigger rejects other addresses and anonymous signups. Keep Email enabled. Use custom SMTP if Supabase's built-in email delivery cannot reach the reserved account. Keep the production Site URL and allowed redirect set to `https://mattheuscolyn.github.io/recipe-lab/`.

Check provisioning in SQL Editor with `select count(*) from recipe_lab_private.approved_accounts;`. The expected result is one. For future additions, a project administrator can reserve an address temporarily, let the person verify it, then add that confirmed user's UUID to `recipe_lab_private.approved_accounts` and clear the reservation. Existing confirmed accounts can be approved by inserting their verified UUID directly. Invitations are disabled.

## Recipes and photos

Add Recipe accepts a source URL and an owned or permitted JPEG, PNG or WebP photo up to 5 MB. The recipe editor starts with empty ingredient and measurement choices. Supported authorized origins can be read from the browser when they allow access. Paste permitted Recipe JSON-LD or enter the facts manually when needed. The publisher link stays attached for instructions. The parser omits photos and method prose.

Photos live in the private `recipe-photos` bucket with per-kitchen paths and allowlist-aware storage policies. The browser requests image bytes with the active authenticated session. Replacement uploads get new object names, and older uploads remain private. Optional photo credit travels with its metadata. Account JSON backups contain photo references and credit. The image files themselves stay in Storage.

## Schema, deployment and recovery

The local migration filenames match the versions recorded on the dedicated remote project. The accounts baseline and public RLS helper restriction precede the private library migration. The reset did not reapply either earlier migration. The new migration adds the allowlist and bucket while preserving existing cloud data, and blocks the retired import and invitation operations.

Pages reads the dedicated project's URL and public publishable key from `public/account-config.json`. Local development can point at a test Supabase instance with the two settings in `.env.example`. Auth provider credentials and private keys belong in the Supabase dashboard. A configuration failure leaves the app closed.

The production build excludes the pilot, bulk and synthetic recipe fixtures. Ingredient definitions, pantry units, package conversions, pricing and planning remain available. Use Account → Refresh from Supabase to load another device's committed changes. If a save conflicts, the app offers a recovery JSON before loading the current cloud version. Recipe Lab ignores old browser data.

Run `npm run check` and `bash scripts/test-supabase-rls.sh`. The database checks cover public signup rejection, verified enrollment, unauthorized RPC and table access, and private photo visibility.

[Supabase Storage access control](https://supabase.com/docs/guides/storage/security/access-control) · [Passwordless email sign-in](https://supabase.com/docs/guides/auth/auth-email-passwordless)
