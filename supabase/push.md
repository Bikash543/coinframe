# Background price alerts

## Using notifications

1. Sign in and open the bell in Coinframe. **In-app** watches live quotes while the dashboard is open. **Background** lets you add separate rules that stay active after closing the tab.
2. Select **Background**, a market, direction and target. Select **Enable & add** to request browser permission. The browser must support Web Push over HTTPS or localhost. On iPhone or iPad, add the site to the Home Screen and open it there.
3. Check that the rule shows **Monitoring**. A target already reached when you add it must first move back to the other side. Click a notification to open that market. A triggered alert stays in the list with its observed price and time. **Sent** means the provider accepted the message. Browser sleep, device permissions, connectivity and focus modes can still delay or suppress display.
4. Remove individual rows to reuse any of the ten slots. A single browser can receive background alerts for an account. **Disconnect** removes the subscription and all its rules after confirmation, including when switching devices. Signing out of the receiving browser also attempts to disconnect it. Check the account on another browser if you signed out while offline. Deleting the account removes its subscriptions and rules.

Rules, observations and subscription details are saved to the signed-in account. Notifications may show the market and price on the lock screen. Prefer in-app alerts on shared devices. The service worker handles notifications only and never caches pages. No delivery is guaranteed. Brief crossings, missing exchange snapshots and busy queues can cause missed or delayed alerts.

## Deploying on Supabase

1. Use the existing Coinframe project and the [Supabase account setup](README.md). Deploy the contents of [functions/coinframe-push](functions/coinframe-push) as an Edge Function named `coinframe-push`. Its entrypoint is `index.mjs` and its sibling module is `rules.mjs`. For this function alone, set `verify_jwt = false`. The function authenticates each scheduled request by consuming a single-use 75-second ticket. Requests without a valid ticket get HTTP 403. Keep the automatic Supabase database URL and project URL available only inside the function. You can set `PUSH_CONTACT` to a public HTTPS contact URL or a monitored mailto address.
2. Replace `YOUR_PROJECT_REF` in [push.sql](push.sql) with the project reference, then run the script in the project SQL editor. It enables [scheduled function calls](https://supabase.com/docs/guides/functions/schedule-functions) using pg_cron and pg_net. It also configures access policies, registers the job, and starts the first call to provision VAPID keys. Keep `coinframe_private` outside exposed schemas. The private signing key stays there. Only the public application key goes to signed-in browsers.
3. Check the job and public key after the first successful HTTP 204. The following checks reveal no subscription data.

```sql
select jobname, schedule, active from cron.job where jobname='coinframe-push';
select count(*) as ready from public.push_identity;
select count(*) as queued from public.push_rules
  where price is not null and delivered is null;
```

4. Serve `/coinframe-push.js` as JavaScript on the same origin. Allow same-origin workers and the project's Supabase connection in your content security policy. Check permission denial, opt-in and disconnection in a dedicated test account. Test delivery by closing the tab after setting a target, then checking for a later observed crossing. A notification already accepted for delivery may still arrive after removal.

## Capacity and operations

The schedule runs every two minutes. After provisioning, the job skips the function when no alerts are due. If continuously active, the schedule uses up to 22,320 regular invocations in a 31-day month. Monitor shared project quotas in Supabase, including database storage, function invocations and traffic. Keep the project on the Free plan.

Each check fetches one spot snapshot per needed venue from Binance or Gate, skips stale data, and evaluates the matching targets together in Postgres. Triggered rows are claimed in batches of up to **36**, ordered by due time, with **five** workers sending in parallel. A large spike can keep later notifications queued across multiple checks. Failed transient sends are retried up to three attempts total. Provider rejections for expired subscriptions remove their rules. Push topics and notification tags coalesce repeated deliveries of one event. Rules fire once each.

To pause the schedule while investigating provider or quota issues, run `select cron.alter_job(job_id := jobid, active := false) from cron.job where jobname = 'coinframe-push';` in the SQL editor. Set `active` back to `true` to resume. Monitor job results and the function's status codes. Avoid logging subscription URLs, key material, request headers, or notification contents.
