# Coinframe production guide

## Opt-in paper leaderboard

Coinframe uses the shared Supabase leaderboard in production. For a new database, apply `supabase/trading-sync.sql`, then `supabase/signup-agreement.sql` and `supabase/leaderboard.sql`. See the [Supabase guide](supabase/README.md#paper-trading-leaderboard). Set `NEXT_PUBLIC_PAPER_LEADERBOARD=1` at build time after the database checks pass. With it unset, the dashboard hides the link and the landing page shows a preview with sample names.

- Run `node --test supabase/check-leaderboard.mjs` for the isolated database tests. Use two disposable test identities for database integration checks. Verify consent, nickname conflicts, the 500 USDT starting balance, net P&L, tied ranks and private journal history. Roll back the test data.
- Check the signed-out gate at `/leaderboard` in a draft. When testing the funds warning, check both cancellation and confirmation. Leaving clears the rank and open orders, restores the regular balance and keeps journal notes. Rejoining starts at 500 with zero P&L.
- Scores come from a client-side simulator. Use them for practice only.

## Netlify production

The public site is [Coinframe](https://coinframe.netlify.app/). The [Netlify project](https://app.netlify.com/projects/coinframe) uses manual deployments. Local edits do not publish automatically.

- Use Node.js 24 and the Netlify CLI with this project's `netlify.toml`. Keep the production `SITE_URL` set to `https://coinframe.netlify.app` and supply the two public Supabase client variables described in `.env.example`. Set `COINFRAME_SUPPORT_EMAIL` to the public contact address for privacy requests before building. Exclude local env files. The Next.js adapter packages the server routes and the history archives.
- Run the tests and lint first. Build in a clean copy with `npm ci` if a Windows dev server has locked `.next`. Include all sources, the release check, the 21 market archives, the 98 Scalp Radar archives, and the public Google verification file. Do not upload a bare build directory.
- With the CLI signed in to the project team, run `netlify deploy --site coinframe --context production` for a draft. Check that `/api/markets?kind=tickers` and `/api/markets?kind=candles&symbol=BTC&interval=60&limit=4` give different response shapes. The API must keep its `Netlify-Vary: query` header to isolate cache entries.
- Publish an approved build with `netlify deploy --prod --site coinframe --context production`. Check the URLs below and the [usage dashboard](https://app.netlify.com/). Each production release uses plan credits. Keep the Google verification file in place between releases.
- Use the exact production root with a trailing slash in Supabase Auth and keep the local address for development. Add the exact `/login` redirect for each app origin. See the account steps below. Submit [the sitemap](https://coinframe.netlify.app/sitemap.xml) through [Google Search Console](https://search.google.com/search-console).

## Optional self-hosting

Use one Linux host running Docker Compose, with the existing Supabase Free project for authentication, account sync and opt-in notifications. The web server runs as a non-root Node process behind Caddy. Binance and Gate streams connect directly from the browser. Confirm that your hosting location supports the public exchanges before release.

[Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) lists an Ampere A1 allowance equivalent to two OCPUs, 12 GB RAM and 10 TB monthly outbound transfer. Select only Always Free resources in the home region. Capacity is not guaranteed and Oracle can reclaim idle VMs. [Oracle account verification](https://www.oracle.com/cloud/free/faq/) can involve a card and a temporary hold. Avoid paid upgrades, trial-only resources and paid networking add-ons. A single VM has no failover.

The target is up to 10,000 monthly active users. This is a planning assumption. Peak demand, regional latency, sessions per visitor, use of backtesting and exchange availability matter. One 10-minute visit per 10,000 people means about 2.3 simultaneous visitors on average over a 30-day month. A 10× peak means about 23 simultaneous visitors. Four such visits per person could mean a peak closer to 93. Measure the real traffic before opening to a wider audience.

## Before public signup

1. Choose a hostname you control. A free [DuckDNS subdomain](https://www.duckdns.org/) is an option if you have no domain. Point its DNS record at the public host. Update the record if the IP changes. Open TCP 80 and 443 for [Caddy HTTPS](https://caddyserver.com/docs/automatic-https). UDP 443 is optional for HTTP/3. Restrict SSH access. Keep the app port 3000 private.
2. Follow [account setup](supabase/README.md) and [push setup](supabase/push.md) if configuring another project. The existing Coinframe project already has watchlists, the signup agreement, trading sync and the push job. Keep the private and net schemas out of the Data API. Never copy service role keys, database passwords or browser push secrets to the web app.
3. Configure Supabase Auth using [Google login and callbacks](supabase/README.md). The production Site URL is `https://coinframe.netlify.app/`. The callback to the app is `https://coinframe.netlify.app/login`.
4. Check the [privacy page](https://coinframe.netlify.app/privacy), audience, contact details and OAuth domains in Google Auth Platform. Ensure the app can start a Google login with a PKCE challenge. The new account flow sends no email.
5. Verify notification opt-in, a real notification after closing the tab, and disconnect on a browser that supports Web Push. Do not grant permission on users’ behalf. Check that reconnecting after offline edits does not replace a newer account snapshot without confirmation.
6. Check data retention and user support processes for your launch audience. Premium is coming soon. No payments or real trades are processed.

## Build and run

Use a server with [Docker Engine and Compose](https://docs.docker.com/engine/install/ubuntu/). Extract the release to a fresh folder. Copy the environment example to `.env.production.local` and set the hostname and public Supabase values on the host. Use plain assignments. Compose supplies SITE_URL from COINFRAME_HOST at build and runtime.

```sh
cp .env.example .env.production.local
chmod 600 .env.production.local
```

```dotenv
COINFRAME_HOST=your-hostname.example
NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_replace_me
```

Replace the example values first. Run in the project folder.

```sh
docker compose --env-file .env.production.local config --quiet
docker compose --env-file .env.production.local build --pull
docker compose --env-file .env.production.local up -d --wait
docker compose --env-file .env.production.local ps
```

Verify the public homepage, `/api/health`, `/robots.txt` and `/sitemap.xml` in a browser. Check the final hostname in the search metadata. The health route tests the Node server. It cannot establish provider freshness or database health. Rebuild when changing the hostname or public Supabase configuration. The Docker build context excludes environment files. Only the two public Supabase values and the public site URL are passed in.

## Repeatable release checks

Use Node.js 24 locally with the existing .env.local public configuration. Set SITE_URL to your HTTPS origin in the build environment. Use a reserved test hostname for isolated tests. Never publish a build made with a test hostname.

```sh
npm ci
npm audit --audit-level=high
npm test
npm run lint
npm run release:check
npm run build
npm start -- --hostname 127.0.0.1 --port 3218
```

In a second terminal on the same machine run the following. Set CHECK_ORIGIN in PowerShell using `$env:CHECK_ORIGIN='http://127.0.0.1:3218'` instead of the shell prefix.

```sh
CHECK_ORIGIN=http://127.0.0.1:3218 npm run release:smoke -- --bench
```

The smoke test checks the public routes, personal page indexing, security headers, sitemap, invalid market queries and push worker. The optional local benchmark uses 20 simultaneous clients and 400 read-only requests after warming the sample routes. It requires live public market sources. It excludes real account writes, push delivery, browser sockets and intensive backtests. It is not a monthly capacity test.

## Operating within the free tiers

- [Supabase Free](https://supabase.com/pricing) lists 50,000 monthly active users, 500 MB database storage and 5 GB uncached transfer. At 10,000 accounts, a simple average of 50 KB of database space per account would consume the full database allowance before indexes and project overhead. A busy paper account can exceed that average. Watch storage, egress, CPU and email volume weekly. Use 70% as an early review point. Stagger onboarding before reaching limits.
- Backtests allow one active run per user and ten starts per minute, up to six simultaneous runs per Node process. These limits reset on restart. The free tier allows up to three calendar months per test. Background notifications are sampled, with up to 36 sends per two-minute check. Brief price moves can be missed. Monitor the [scheduler](supabase/push.md) for delays.
- Keep the bundled, verified files under history and refresh the archive list periodically using [the history instructions](README.md#maintaining-local-history). Check provider coverage and failed downloads after each update. Never substitute invented candles.
- Keep a protected database backup and test restoration before updates. Preserve the previous release folder and known working image. For rollback, run the previous release's Compose build and up commands with the same environment and project name. Preserve TLS volumes and the Supabase project. Rolling back application code does not undo database changes.
- Recheck [Supabase advisors](https://supabase.com/docs/guides/database/database-advisors). The private agreement and scheduler tables intentionally have no client access policies. Keep RLS and the private schema restrictions in place. [Supabase leaked password checks](https://supabase.com/docs/guides/auth/password-security) require a higher plan and are off on Free.
