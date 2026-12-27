import type { Metadata } from "next";
import Link from "@/features/IntentLink";
import Brand from "@/features/Brand";
import ThemeSwitch from "@/features/ThemeSwitch";
import account from "@/features/authPage.module.css";
import { origin } from "@/lib/site";
import s from "./privacy.module.css";

export const metadata: Metadata = {
  title: "Privacy policy | Coinframe",
  description: "How Coinframe handles Google sign-in, watchlists, simulated trades and account deletion.",
  alternates: { canonical: origin ? origin + "/privacy" : undefined },
};

export default function Privacy() {
  const supportEmail = process.env.COINFRAME_SUPPORT_EMAIL?.trim();
  return (
    <main className={s.page}>
      <header className={account.header}>
        <Brand />
        <Link href="/">Back to home</Link>
        <ThemeSwitch />
      </header>
      <div className={s.content}>
        <header>
          <h1>Privacy policy</h1>
          <time dateTime="2026-12-26">Updated 26 December 2026</time>
          <p>
            You can browse Coinframe’s public market pages without an account. Signing in lets you use
            personal tools such as paper trading and the strategy tester.
          </p>
        </header>
        <nav aria-label="Privacy policy sections">
          <strong>On this page</strong>
          <a href="#google">Google sign-in</a>
          <a href="#storage">Data and storage</a>
          <a href="#providers">Service providers</a>
          <a href="#deletion">Choices and deletion</a>
        </nav>
        <article>
          <h2 id="google" tabIndex={-1}>Google sign-in</h2>
          <p>
            When you choose Google, Google shares your account identifier, email address and basic profile
            information such as your name and profile picture with Coinframe through Supabase Auth. We use
            these details to identify your account, sign you in and connect you with your saved data.
            Coinframe does not receive your Google password or request access to your Gmail messages,
            contacts or Google Drive.
          </p>
          <h2 id="storage" tabIndex={-1}>Saved data and browser storage</h2>
          <p>
            Supabase stores account details, your acceptance of the risk disclosure, your watchlist,
            simulated trading activity and journal entries. Enabling push notifications also saves your
            alert rules, delivery records and the browser subscription needed to send notifications.
            Your browser’s push service delivers these alerts. Disconnecting it removes your background
            rules. In-app alerts stay in your browser.
          </p>
          <p>
            If you join the paper trading leaderboard, other signed-in users can see your chosen nickname,
            rank, number of eligible closed trades and net simulated profit or loss. While you participate,
            Coinframe saves your previous demo balance and keeps trade identifiers to avoid double counting.
            Leaving or confirming a funds change deletes your leaderboard entry, score and ranking trade
            identifiers. It also clears open positions and pending orders. Your previous demo balance
            returns, and your saved trade history and journal stay private.
          </p>
          <p>
            Your journal keeps the most recent 100 closed trades, including their notes and tags.
            Resetting your demo account clears that history. Files you export can include these notes
            and tags. Clearing site data leaves downloaded files on your device.
          </p>
          <p>
            This browser can store up to 300 market signal observations, including the coin, timeframe,
            direction and simulated result. These observations are shared across sessions on this browser.
            Clear site data to remove them. To avoid repeat news popups, this tab remembers up to 250 article links.
          </p>
          <p>
            Your browser stores session details to keep you signed in, along with preferences and local
            copies of activity. Named strategies and their settings are saved locally in this browser for
            your account. When you run a backtest, Coinframe’s server receives your strategy settings.
            Sign out on shared devices and clear site data to remove local copies. Clearing
            browser data can also remove unsynced changes.
          </p>
          <h2 id="providers" tabIndex={-1}>Service providers</h2>
          <p>
            Netlify hosts the site. Supabase provides authentication, storage and notification processing.
            Your browser also connects to market data providers, including Binance, Bybit and Gate, for live
            prices. These services can receive the requested markets, your IP address, browser type and
            request times. Coinframe does not sell Google account data or use it for advertising.
          </p>
          <h2 id="deletion" tabIndex={-1}>Your choices and deletion</h2>
          <p>
            Account data stays linked to your account until you request its removal or the account is
            closed. You can remove Coinframe’s access through your{" "}
            <a href="https://myaccount.google.com/connections">Google account connections</a>. Revoking
            Google access does not erase your Coinframe data.
          </p>
          <p>
            For access, correction or deletion,{" "}
            {supportEmail ? (
              <>
                email <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
              </>
            ) : (
              "contact the site operator"
            )}{" "}
            from the address connected to your account. Never send a password or a sign-in code. When the
            account is deleted, the linked watchlist, paper account, leaderboard data, alerts and
            agreement record are removed from our active database. Provider logs and backups may remain
            under each provider’s retention policies.
          </p>
        </article>
      </div>
    </main>
  );
}
