# Recipe Lab accounts

Recipe Lab uses one Supabase project dedicated to this application. The GitHub Pages build stays static. Account data is loaded before the planner opens. In an authenticated workspace, the planner uses an in-memory copy of the cloud records and sends changes to Supabase. Regular saves do not write household data to localStorage. Supabase Auth uses its own browser session storage so sign-in can survive a reload.

## Set up the hosted project

1. Create **Recipe Lab** in the intended Supabase organization. Keep Reel Seattle separate. Copy the new project’s URL and **publishable** key from **Connect** or **Settings → API Keys**.
2. Apply the tracked migration to that project. From this repository, run `supabase login`, `supabase link --project-ref <recipe-lab-project-ref>`, then `supabase db push --linked`. Verify the project reference before pushing. The Data API uses the default exposed `public` schema. Leave `recipe_lab_private` outside the exposed schemas.
3. In **Authentication → URL Configuration**, set the Site URL and add this exact allowed redirect URL: `https://mattheuscolyn.github.io/recipe-lab/`. Allow a localhost URL only if needed for development, including the app’s `/recipe-lab/` path and the actual port.
4. To enable Google, create a Google OAuth client of type **Web application** in Google Cloud. Add `https://mattheuscolyn.github.io` as an authorized JavaScript origin and the new project’s `https://<recipe-lab-project-ref>.supabase.co/auth/v1/callback` as an authorized redirect URI. Add the Google client ID and secret in the new Supabase project’s **Authentication → Sign In / Providers → Google** settings. They belong in Supabase’s provider settings. While Google’s consent screen is in Testing, add each household account as a test user.
5. Email sign-in links are also supported. Enable the Email provider and configure SMTP if you intend to use email links for people outside the Supabase organization or need reliable delivery.
6. In the GitHub repository, open **Settings → Secrets and variables → Actions → Variables**. Set `RECIPE_LAB_SUPABASE_URL` and `RECIPE_LAB_SUPABASE_PUBLISHABLE_KEY`. Run **Deploy GitHub Pages** from `main`. For local development, use the variable names in `.env.example` in an untracked `.env.local` file.
7. Sign in from the deployed site, import the old browser workspace if offered, then sign in with the same account on a second device. In **Account and sharing**, select the same kitchen if you use multiple kitchens. Open **Plan**, **Pantry**, and a recipe’s notes on both devices.

A build with neither setting continues as a clearly labeled browser workspace. A partially configured build shows a configuration error. The application accepts publishable keys beginning with `sb_publishable_`.

[Google Auth setup](https://supabase.com/docs/guides/auth/social-login/auth-google) · [Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls) · [API keys](https://supabase.com/docs/guides/api/api-keys)

## Sharing, migration, and recovery

Each account starts with its own kitchen. The owner can create a single-use invitation that expires after 24 hours. The recipient signs in and enters it under **Account and sharing**. Members share that kitchen’s recipe library, planning collection, pantry, grocery progress, prep reviews, settings, and cooking history. Notes from **My recipe notes and rating** and personal recipe feedback stay with the author. Planning facts and recipe-editor notes belong to the shared recipe revision. A member can explicitly share a numeric rating with the selected kitchen.

On sign-in, Recipe Lab offers to download and import existing browser data. Download the complete backup first. The server validates scope and checks that the destination is empty in the same transaction that writes the data and its import receipt. A successful import reloads the workspace from Supabase. The browser copy stays available for recovery and the account receipt prevents duplicate initialization. If a destination already has data, keep the cloud workspace and download the browser copy for manual recovery.

The database stores typed planner documents in separate RLS-scoped domain tables. Keeping the cooking journal and raw pantry balance together lets a purchase or confirmed cook remain one transaction. Recipe revision snapshots are inserted separately and compared for immutability. A save checks each expected prior document under a transaction lock. A stale write leaves the complete local change pending. Download that recovery copy before choosing the newer cloud version, then reapply the relevant changes. Open another device or choose **Refresh from Supabase** for the latest committed data.

## Curating recipes

**Library → My Recipes** is the personal collection. Existing enabled recipes stay available. Choose **Include in my active planning collection** when saving a recipe to make it eligible. Use the imported archive to revisit previously collected recipes. An archived record becomes an active choice only after you select and review it.

Paste a URL to reuse matching facts from the archive or attempt a browser fetch on the reviewed Canada.ca or English Wikibooks origins. A publisher can block browser access even when the page is public. Use permitted Recipe JSON-LD or enter the facts manually in that case. The parser reads factual fields and leaves uncertain quantities, yields, variants, and hands-on time for review. It discards publisher instructions and images. Confirm that nutrition is per serving before saving it as publisher-reported.

Open **My recipe notes and rating** from a curated recipe card or an archive recipe’s details. Ratings, “would make again,” recent cooking, and negative lunch or storage preferences inform generation. Positive office-lunch or leftover notes are preferences. The planner still requires a recipe-specific prep review before stored service is available.

## Verification

Run `npm run check` and `bash scripts/test-supabase-rls.sh`. The Postgres test uses isolated users and asserts membership boundaries, private notes, numeric-rating ownership, single-use invitations, import protection, and atomic conflict handling. It uses the same JWT subject and database roles as Supabase. Verify the live Google redirect separately after configuring the owner’s provider credentials.
