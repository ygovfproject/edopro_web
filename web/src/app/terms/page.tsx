import Link from "next/link";
import { LegalPage } from "@/components/legal/LegalPage";
import { LEGAL } from "@/lib/legal";

export const metadata = { title: "Terms of service · EDOPro Web" };

/** /terms: for the sign-in providers' app settings. Not linked from the app. */
export default function Page() {
  return (
    <LegalPage title="Terms of service">
      <p>
        These terms apply to the hosted EDOPro Web site and its servers (the &quot;service&quot;), run by {LEGAL.operator} (&quot;we&quot;). By using the service you
        agree to them. Contact: {LEGAL.contact}.
      </p>

      <h2>1. What the service is</h2>
      <p>
        EDOPro Web is a free, non-commercial, fan-made client for playing EDOPro duels in the browser. Duels are run on third-party EDOPro servers, which have their own
        rules. EDOPro Web is not affiliated with, endorsed or sponsored by Konami, Project Ignis, Google or Discord. Yu-Gi-Oh! and its card names, artwork and other
        material belong to their respective owners.
      </p>

      <h2>2. Accounts</h2>
      <ul>
        <li>You can use the service as a guest, or sign in with Google or Discord to host and join duels and save decks. An account is for one person.</li>
        <li>
          You must be old enough to have a Google or Discord account where you live, and you are responsible for what is done with your account. Keep your Google or
          Discord account secure.
        </li>
        <li>
          Your duelist name is public to the players you meet. It must not be offensive, hateful, sexual, impersonate someone else, or infringe anyone&apos;s rights. We
          may change a name that breaks this rule.
        </li>
        <li>Accounts not used for 90 days are deleted automatically, with their decks. You can delete your account at any time in Settings.</li>
      </ul>

      <h2>3. Acceptable use</h2>
      <p>You agree not to:</p>
      <ul>
        <li>cheat, exploit bugs, or interfere with other players&apos; duels;</li>
        <li>harass, threaten or abuse other players, including in chat;</li>
        <li>flood, spam, scrape or overload the service or the duel servers, or access them with automated tools beyond normal play;</li>
        <li>attack, probe or try to break the security of the service, the duel servers, or other users&apos; accounts;</li>
        <li>use the service for anything illegal, or break the rules of the duel server you play on.</li>
      </ul>

      <h2>4. Availability and your data</h2>
      <p>
        The service is provided free of charge, &quot;as is&quot; and &quot;as available&quot;, without warranties of any kind. We may change, pause or shut it down at
        any time, with or without notice, and duels in progress can be lost when servers restart. Saved decks are kept with reasonable care but may be lost; keep your
        own copies (any deck can be downloaded as a .ydk file).
      </p>

      <h2>5. Liability</h2>
      <p>
        To the extent permitted by law, we are not liable for any indirect or consequential loss, or for loss of data, arising from the use of the service. Nothing in
        these terms limits liability that cannot be limited by law, or your rights as a consumer.
      </p>

      <h2>6. Ending use</h2>
      <p>
        You can stop using the service and delete your account at any time. We may suspend or delete accounts, or block access, that break these terms or put the
        service or other players at risk.
      </p>

      <h2>7. Privacy and source code</h2>
      <p>
        How we handle personal data is described in the <Link href="/privacy">privacy policy</Link>. The software is open source under the GNU Affero General Public
        License v3.0; these terms cover the hosted service, not your rights under that license.
      </p>

      <h2>8. Changes and governing law</h2>
      <p>
        We may update these terms; the new version is published on this page with a new date, and using the service after that means you accept it. These terms are
        governed by the laws of {LEGAL.country}, without depriving you of protections given by the mandatory laws of the country where you live.
      </p>
    </LegalPage>
  );
}
