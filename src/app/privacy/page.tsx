import type { Metadata } from "next";
import Link from "next/link";
import Brand from "@/features/Brand";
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
      <div className={s.content}>
        <header><Brand /><Link href="/">Back to home</Link></header>
        <h1>Privacy policy</h1>
        <p>Updated 19 December 2026</p>
        <p>
          You can browse Coinframe’s public market pages without an account. Signing in lets you
          use personal tools such as paper trading and the strategy tester.
        </p>
        <h2>Google sign-in</h2>
        <p>
          When you choose Google, Google shares your account identifier, email address and basic
          profile information such as your name and profile picture with Coinframe through Supabase
          Auth. We use these details to identify your account, sign you in and connect you with
          your saved data. Coinframe does not receive your Google password or request access to your
          Gmail messages, contacts or Google Drive.
        </p>
        <h2>Saved data and browser storage</h2>
        <p>
          Supabase stores account details, your acceptance of the risk disclosure, your watchlist,
          simulated trading activity and journal entries. Enabling push notifications also saves your
          alert rules and the browser subscription needed to deliver them.
        </p>
        <p>
          Your browser stores session details to keep you signed in, along with preferences and
          local copies of activity. Sign out on shared devices and clear site data to remove local
          copies. Clearing browser data can also remove unsynced changes.
        </p>
        <h2>Service providers</h2>
        <p>
          Netlify hosts the site. Supabase provides authentication, storage and notification
          processing. Your browser also connects to market data providers, including Binance and
          Gate, for live prices. These services can receive technical data such as your IP address,
          browser type and request times. Coinframe does not sell Google account data or use it for
          advertising.
        </p>
        <h2>Your choices and deletion</h2>
        <p>
          Account data stays linked to your account until you request its removal or the account is closed.
          You can remove Coinframe’s access through your{" "}
          <a href="https://myaccount.google.com/connections">Google account connections</a>.
          Revoking Google access does not erase your Coinframe data.
        </p>
        <p>
          For access, correction or deletion,{" "}
          {supportEmail ? (
            <>email <a href={`mailto:${supportEmail}`}>{supportEmail}</a></>
          ) : (
            "contact the site operator"
          )}{" "}
          from the address connected to your account. Never send a password or a sign-in code. When the account
          is deleted, the linked watchlist, paper account, alerts and agreement record are removed
          from our active database. Provider logs and backups may remain under each provider’s
          retention policies.
        </p>
      </div>
    </main>
  );
}
