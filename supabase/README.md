# Supabase accounts, watchlists and paper trading

Guests can explore markets and star coins in this browser. Paper Trading, Strategy Tester and Trade Journal require login. The login and signup forms show a setup message until the public project settings are available.

## Connect a project

1. Run [watchlist.sql](./watchlist.sql) and [trading-sync.sql](./trading-sync.sql) first. If using [push notifications](./push.md), install them before running [signup-agreement.sql](./signup-agreement.sql). Apply the agreement script last, including after adding push later.
2. Keep the private schemas `coinframe_private` and `coinframe_consent` out of the Data API. Keep account creation enabled in Auth, with [Google](https://supabase.com/docs/guides/auth/social-login/auth-google) enabled. Password login remains available to accounts that already have passwords. New non-Google registrations are rejected by the database.
3. In Google Cloud, use a Web application client and the exact Supabase callback `https://<project-ref>.supabase.co/auth/v1/callback`. Configure the client ID and secret in Supabase Auth only. Request basic profile and email. Set the audience to external and check the production publishing status.
4. In Supabase Auth, set the Site URL to `https://coinframe.netlify.app/`. Include `https://coinframe.netlify.app/login` and `http://localhost:3000/login` in the [allowed redirects](https://supabase.com/docs/guides/auth/redirect-urls). Add the exact new URLs if changing hosts. Avoid wildcard redirects.
5. Copy [the environment template](../.env.example) to `.env.local` beside `package.json`. Use the public Supabase project URL and publishable key. Never add a Google client secret or service key to the browser. Restart development or rebuild production.

## Signup and sessions

After Google verifies the account, Coinframe checks the server receipt for the [risk disclosure](../src/lib/riskAgreement.ts). First-time users must explicitly accept it. Restrictive policies protect watchlists, paper accounts and notifications. The backtest server action also checks the receipt. Sign out to decline. Signing out leaves the login identity in Auth, so the next visit will ask again. Account deletion cascades to the receipt.

Keep the disclosure wording and version in sync with the SQL. A future change of disclosure version needs an explicit receipt migration. Existing acceptance records are immutable. The sign-in flow uses PKCE and the Supabase browser client handles the callback. Do not exchange the code twice.

## Test the flow

- Open signup and check that Google is the only registration method. No subscription to email sending is required. A new user should see the unchecked agreement before any account features become available.
- Return to login and confirm a password option is available for accounts with passwords. Google sign-in uses the same account on subsequent visits.
- Leave the browser signed in, reopen it and confirm the cloud account returns. Supabase stores and refreshes the session with no app-defined day limit. Keep access tokens short-lived. Signing out, revoking access, deleting the account or losing browser storage can end a session.
- Confirm guests cannot access paper trading, the journal or strategy tester.

## What syncs

Only the authenticated user ID and watchlist symbols go to the watchlist table. While signed in, the browser keeps pending watchlist edits under the account ID and retries on reconnect, window focus or **Retry**. Independent edits merge on the server. For edits to the same symbol, the latest request to reach the database takes effect.

A signed-in user's simulated balance, pending orders, open positions, last 100 closed trades and their journal notes and tags share one row in `public.paper_accounts`. The browser keeps a copy under the account ID and uploads changes through `sync_paper_account`. The table has row-level security and a 1 MiB snapshot limit. Simulated account data is user-editable and should never determine subscription eligibility or real payouts.

- The first sync imports an existing local account into an empty cloud slot. An empty browser picks up the saved cloud account. A version check prevents older devices from replacing newer data automatically.
- While signed in, the dashboard retries interrupted saves when online. Returning to the tab or clicking **Retry** also checks for changes. With a trading page visible or orders open, it checks about once a minute while the tab is visible. After signing out or closing the app, order simulation stops on that device.
- If two devices edited different copies, the simulator pauses on the conflicting device. Download both copies as JSON to keep a record, then select which to keep. Keeping a copy replaces the other after confirmation. A synced **Reset account** applies to all devices.
- Test in two browser profiles using a test account. Save a trade note in the first, then load the journal in the second. Take the second tab offline, edit the note on both devices and reconnect. Check for the conflict notice and confirm a choice before continuing.

Signing out ends the session on this device. On shared devices, clear site data after signing out to remove cached lists and local demo activity. This also discards unsynced changes.

## Paper trading leaderboard

Run [leaderboard.sql](./leaderboard.sql) after [trading-sync.sql](./trading-sync.sql) and [signup-agreement.sql](./signup-agreement.sql). It can be rerun without clearing results. Keep `coinframe_board`, `coinframe_private` and `coinframe_consent` out of the exposed API schemas. The three public RPCs are `paper_leaderboard()`, `join_paper_leaderboard(p_nickname, p_base)` and `leave_paper_leaderboard(p_base)`. They require a permanent signed-in account and an accepted disclosure.

Joining is optional. Other signed-in members see a nickname, rank, net USDT result and number of scored trades. Names are case-insensitively unique and accept 3–20 ASCII letters, numbers or underscores. The first 50 entries include new participants at zero. Totals rounded to cents determine shared ranks. The caller also gets their own entry outside the top 50.

- Apply the updated trading sync function first. Joining and leaving require the latest synced wallet revision as `p_base` (null only for a new account). Both return the new revision and account. Resolve conflicts using the cloud wallet when a ranked account is involved.
- Close regular positions and cancel resting orders before joining. The database saves the regular balance, starts a new run at 500 virtual USDT with zero net P&L, and retains the same journal. Each eligible synced close counts once after fees and recorded funding.
- While ranked, account reset and starting balance edits are locked. If you confirm leaving to edit funds, the database removes your entry, rank, score and scored trade IDs, clears open positions and pending orders, and restores the previous practice funds. The latest 100 saved closes and their journal notes remain. Rejoining always starts fresh.
- A direct reset, changed starting balance, or settled balance inconsistent with validated closes also ends the run. A corrected save includes the restored account. Keep the device clock accurate and sync regularly. A long offline session that loses unsynced closes from the 100-trade window can produce an unverifiable balance.
- Prices and trade times come from the simulator. The database checks arithmetic and rejects inconsistent data, but users can edit snapshots. Use this for practice only. Never base prizes, access or payments on these scores.

Run the integration test from the project root with an isolated in-memory PostgreSQL instance and simulated Auth. It needs no project credentials.

```sh
npm install --prefix .qa/leaderboard-tools --no-save --ignore-scripts @electric-sql/pglite@0.3.14
node --test supabase/check-leaderboard.mjs
```
