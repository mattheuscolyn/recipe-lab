# Private Recipe Lab accounts

[Recipe Lab](https://mattheuscolyn.github.io/recipe-lab/) uses its dedicated Supabase project `mbxlqusmsysieabqmzye`. The deployed application starts at sign-in. The browser requests an authorization check before reading or opening a kitchen. Auth stores its session in the browser. Recipes, notes, pantry, saved weeks and photo metadata are kept in Supabase. An empty account opens My Recipes with Add recipe.

## Provision approved accounts

Reserve approved email addresses in the dedicated project's SQL Editor. Keep actual addresses in Supabase, not in this public repository. Multiple addresses can be pending simultaneously. Each recipient must individually verify their email; approval is then bound to that verified Supabase Auth user UUID. For example:

```sql
insert into recipe_lab_private.owner_enrollment (email)
values (lower(btrim('FIRST_APPROVED_EMAIL'))),
       (lower(btrim('SECOND_APPROVED_EMAIL')))
on conflict (email) do nothing;
```

From the [deployed site](https://mattheuscolyn.github.io/recipe-lab/), each person requests a sign-in link and opens it to verify. The confirmation trigger consumes only that person's reservation and adds their UUID to `approved_accounts`. The signup trigger rejects unreserved addresses and anonymous signups, even after other members are approved.

Keep **Email** enabled in Supabase Authentication. If the default email service cannot deliver links, configure custom SMTP. Keep the Site URL and allowed redirect set to `https://mattheuscolyn.github.io/recipe-lab/`.

After each verification, check status in the Supabase SQL Editor:

```sql
select count(*) as approved_count from recipe_lab_private.approved_accounts;
select email as awaiting_verification from recipe_lab_private.owner_enrollment order by email;
```

Each newly approved account starts with a separate personal kitchen. Household invitations and sharing are disabled for now, so two approved accounts do **not** automatically share a pantry or plan. An administrator can reserve additional addresses using the same SQL, or approve an already verified existing Auth user by their confirmed UUID.

## Recipes and photos

Add Recipe accepts a source URL and an owned or permitted JPEG, PNG or WebP photo up to 5 MB. The recipe editor starts with empty ingredient and measurement choices. Supported authorized origins can be read from the browser when they allow access. Paste permitted Recipe JSON-LD or enter the facts manually when needed. The publisher link stays attached for instructions. The parser omits photos and method prose.

Photos live in the private `recipe-photos` bucket with per-kitchen paths and allowlist-aware storage policies. The browser requests image bytes with the active authenticated session. Replacement uploads get new object names, and older uploads remain private. Optional photo credit travels with its metadata. Account JSON backups contain photo references and credit. The image files themselves stay in Storage.

## Schema, deployment and recovery

The local migration filenames match the versions recorded on the dedicated remote project. The accounts baseline and public RLS helper restriction precede the private library migration. The reset did not reapply either earlier migration. The new migration adds the allowlist and bucket while preserving existing cloud data, and blocks the retired import and invitation operations.

Pages reads the dedicated project's URL and public publishable key from `public/account-config.json`. Local development can point at a test Supabase instance with the two settings in `.env.example`. Auth provider credentials and private keys belong in the Supabase dashboard. A configuration failure leaves the app closed.

The production build excludes the pilot, bulk and synthetic recipe fixtures. Ingredient definitions, pantry units, package conversions, pricing and planning remain available. Use Account → Refresh from Supabase to load another device's committed changes. If a save conflicts, the app offers a recovery JSON before loading the current cloud version. Recipe Lab ignores old browser data.

Run `npm run check` and `bash scripts/test-supabase-rls.sh`. The database checks cover public signup rejection, verified enrollment, unauthorized RPC and table access, and private photo visibility.

[Supabase Storage access control](https://supabase.com/docs/guides/storage/security/access-control) · [Passwordless email sign-in](https://supabase.com/docs/guides/auth/auth-email-passwordless)
