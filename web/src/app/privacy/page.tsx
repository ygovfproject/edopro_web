import { Ext, LegalPage } from "@/components/legal/LegalPage";
import { LEGAL } from "@/lib/legal";

export const metadata = { title: "Privacy policy · EDOPro Web" };

/** /privacy: for the sign-in providers' app settings. Not linked from the app. */
export default function Page() {
  return (
    <LegalPage title="Privacy policy">
      <p>
        EDOPro Web is a free, non-commercial website for playing EDOPro duels in the browser. It is run by {LEGAL.operator}, a private individual in {LEGAL.country}
        (the &quot;operator&quot;, &quot;we&quot;), who is responsible for the personal data described here. Contact: {LEGAL.contact}.
      </p>
      <p>We collect as little as we can: no e-mail addresses, no real names, no cookies, no analytics, no advertising and no tracking.</p>

      <h2>What we store when you sign in</h2>
      <p>Signing in is optional; guests can watch duels. If you sign in with Google or Discord, we store:</p>
      <ul>
        <li>
          <b>An account id from Google or Discord.</b> For Google we only ask for the <code>openid</code> scope and keep its account identifier (&quot;sub&quot;). For
          Discord we ask for the <code>identify</code> scope; Discord sends us your basic profile (such as your user name and avatar), and we keep only the numeric user
          id and discard the rest. We never receive your password, and we don&apos;t receive or store your e-mail address.
        </li>
        <li>
          <b>Your account:</b> your duelist name ("Player" until you pick one), when the account was created, when it was last used, and when the name was last
          changed. This is linked to the Google and/or Discord id above.
        </li>
        <li>
          <b>Your decks:</b> the name and card list of each deck you save (up to 10).
        </li>
        <li>
          <b>Sessions:</b> for each device you are signed in on, a one-way hash of the session token (not the token itself) and when it was created, last used and
          expires.
        </li>
      </ul>

      <h2>What passes through when you play</h2>
      <p>
        Duels are run by EDOPro duel servers that we don&apos;t operate (by default the Project Ignis servers). Our proxy connects your browser to the server you choose
        and passes the game through: your duelist name, the deck you play, your moves and any chat messages. The proxy does not record any of this. The duel server sees
        the proxy&apos;s address, not yours, and handles this data under its own rules.
      </p>

      <h2>Technical data</h2>
      <ul>
        <li>
          <b>IP addresses in server logs.</b> The proxy&apos;s log notes your IP address when a duel connection opens and closes. These logs are kept for at most 14 days
          and are used only to keep the service running and to deal with abuse.
        </li>
        <li>
          <b>Rate limiting.</b> To stop abuse, the servers count recent requests per IP address and per account. These counters are kept only in memory, for at most a
          few hours, and are gone when the service restarts.
        </li>
        <li>
          <b>In your browser.</b> The site keeps a few things in your browser&apos;s local storage: your session token (if signed in), your settings, your guest name,
          the server you last picked and your hosting options. A room password you enter is kept only until you close the tab. None of this is sent to us except the
          session token, which is how the site knows you are signed in. You can clear it all by clearing the site&apos;s data in your browser.
        </li>
      </ul>

      <h2>Why we use it</h2>
      <ul>
        <li>To provide what you ask for: your account, sign-in and saved decks (performance of a contract, GDPR Art. 6(1)(b)).</li>
        <li>To keep the service secure and working, and to prevent abuse: logs and rate limits (legitimate interests, GDPR Art. 6(1)(f)).</li>
      </ul>
      <p>We don&apos;t sell your data, share it with anyone for their own purposes, or use it for profiling or advertising.</p>

      <h2>Where it is kept, and who else is involved</h2>
      <ul>
        <li>The proxy and the account server run on Oracle Cloud Infrastructure in Frankfurt, Germany (EU). The account database stays on that server&apos;s disk.</li>
        <li>
          The website itself is hosted on GitHub Pages, which may log visitors&apos; IP addresses (see the{" "}
          <Ext href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement">GitHub privacy statement</Ext>).
        </li>
        <li>
          Signing in goes through Google or Discord, under their own policies (
          <Ext href="https://policies.google.com/privacy">Google</Ext>, <Ext href="https://discord.com/privacy">Discord</Ext>).
        </li>
        <li>
          Your browser loads card pictures from the Project Ignis image server and card data and banlists from GitHub. Like any website, these see your IP address when
          your browser fetches from them.
        </li>
      </ul>

      <h2>How long we keep it</h2>
      <ul>
        <li>
          <b>Accounts</b> are kept until you delete them. An account that isn&apos;t used for 90 days is deleted automatically, together with its sign-ins, decks and
          sessions.
        </li>
        <li>
          <b>Sessions</b> expire 30 days after they were last used, or when you sign out.
        </li>
        <li>
          <b>Backups:</b> the account database is backed up daily and each backup is kept for 7 days, so deleted data can remain in a backup for up to 7 more days.
        </li>
        <li>
          <b>Server logs</b> are kept for at most 14 days.
        </li>
      </ul>

      <h2>Your rights</h2>
      <p>Under the GDPR you can ask for access to your data, correction, deletion, a copy to take elsewhere, restriction, or object to its use. In the app you can:</p>
      <ul>
        <li>change your duelist name (once a day) in Settings;</li>
        <li>download any saved deck as a .ydk file;</li>
        <li>unlink Google or Discord (as long as one sign-in method remains);</li>
        <li>delete your account in Settings, which immediately removes it with its decks and sessions.</li>
      </ul>
      <p>
        You can also revoke this site&apos;s access in your Google or Discord account settings at any time. For anything else, contact {LEGAL.contact}. If you think we
        handle your data unlawfully, you can complain to a data protection authority; in {LEGAL.country} that is the{" "}
        <Ext href="https://tietosuoja.fi/en">Office of the Data Protection Ombudsman</Ext>.
      </p>

      <h2>Children</h2>
      <p>
        To sign in you must be old enough to have a Google or Discord account and to consent to this use of your data where you live (13 in {LEGAL.country}). The site is
        not directed at younger children.
      </p>

      <h2>Changes</h2>
      <p>If this policy changes, the new version is published on this page with a new date.</p>
    </LegalPage>
  );
}
