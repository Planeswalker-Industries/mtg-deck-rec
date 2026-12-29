import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { BROWSER_COLLECTION_DAYS, TEXT_LINK, PAGE_TITLE, SECTION_TITLE, SUPPORT_URL } from "@/lib/constants";
import { FEEDBACK_LINK_REL } from "@/lib/feedback";
import { SAVED_DECK_DAYS } from "@/lib/deck-storage-keys";
import { Sheet } from "@/components/ui/sheet";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "What SpellChasm collects, why, who else handles it, and how to delete your account.",
  alternates: { canonical: "/privacy" },
};

const UPDATED = "29 December 2026";

// Boilerplate drafted 2026-09-21 from how the app actually stores data; the owner's decisions are the retention of a
// deleted account's email (abuse prevention) and the use of submitted data (recommendations only, never sold). The
// TCGplayer (2026-11-14), Mana Pool and Card Kingdom (2026-12-20) affiliate links fund the servers only and never steer
// suggestions. The price sentence is the owner's, word for word (2026-12-19), for Build's card grade, which reads the
// lowest price as a sign of strength (T131). Keep it in step with the
// code: a new table holding personal data, a new processor, a new cookie or a new tracking script means an edit here.
export default function PrivacyPage() {
  return (
    <Sheet as="article" className="flex flex-col max-w-prose gap-6">
      <header className="flex flex-col gap-2">
        <h1 className={PAGE_TITLE}>Privacy policy</h1>
        <p className="text-sm text-muted-foreground">Last updated {UPDATED}</p>
      </header>

      <p>
        SpellChasm is a hobby project that suggests cards for Commander decks. This page explains what we collect when you use it, what we
        do with it, how the site pays for itself, and what you can do about it.
      </p>

      <Section title="The short version">
        <ul className="list-disc space-y-1 pl-5">
          <li>You can use the deck tool without an account. Nothing you paste is stored on our servers unless you save it.</li>
          <li>What you submit — decks, collections, votes — is used to run the site and improve its recommendations.</li>
          <li>
            We never sell your data, and never use it for anything else. No ads. The only analytics are cookieless page-view counts, which
            are there so I (Steve, who built this) can watch people use it and get excited, and our own counts of how the deck tool and the
            store links are used.
          </li>
          <li>
            Links to TCGplayer, Mana Pool and Card Kingdom are affiliate links. They help pay for the servers and never change which cards
            we suggest.
          </li>
          <li>You can delete your account at any time from your account page.</li>
        </ul>
      </Section>

      <Section title="What we collect">
        <dl className="flex flex-col gap-3">
          <Item term="Your account">
            Your email address. If you sign in with Google, Google also shares your name and profile picture address, which our sign-in
            provider stores with the account. We also keep the display name you choose, and when you signed up and last signed in.
          </Item>
          <Item term="The store you buy from">
            When you pick a store in a Buy button&apos;s list, we remember it so Buy opens on it next time and every price and budget comes
            from it: with your account if you are signed in, otherwise in your browser. Until you pick one, every price, budget and Buy is
            TCGplayer&apos;s. Stores have different prices, so the store you pick can change what your budget builds. If two stores give you
            different decks, it&apos;s because we&apos;re getting you the most for your money at each one. Our goal is ALWAYS to build you
            the best deck possible, and what we earn NEVER has a say.
          </Item>
          <Item term="Tutorials you have seen">
            Which tutorials you finished or skipped, and whether you turned them off, so they don&apos;t come back: with your account if you
            are signed in, otherwise in your browser.
          </Item>
          <Item term="Decks you save">
            The deck&apos;s name and its cards. The text you pasted is not kept. New decks are public, so anyone with the link can see them;
            you can make a deck private from its page. Decklists are stored, deleted, and/or used as necessary for statistics, sharing,
            and/or other purposes directly tied to the improvement of the platform. When other players copy your deck, it stays public while
            their copy exists.
          </Item>
          <Item term="Your collection">
            If you import a collection while signed in: each card and token, and the printing, finish, condition and language when your file
            includes them. A collection is private until you turn on its share link; then anyone with the link can see its cards and tokens,
            how many copies you have and what they are worth. A chat or site you post the link in shows a preview with its value and your
            four most valuable cards, and may keep that preview after you turn the link off. Turning the link off stops it working.
          </Item>
          <Item term="Votes">
            When you rate a suggested replacement, we keep the vote along with what was on screen at the time (the other suggestions shown
            and their order), so we can tell which suggestions work.
          </Item>
          <Item term="Suggestions you see">
            When the deck tool shows you cards to add, cut or swap, we record which cards it showed and in what order, and which ones you
            took or passed on, with the deck&apos;s commander and bracket. For a deck it builds, we record only the cards it showed. It
            tells us how good our suggestions are. It is kept like votes: with your account if you are signed in, otherwise with the salted
            hash below, and there is no setting to turn it off. If you are signed in, your account also keeps a count of the cards you took
            or passed on, which the site&apos;s admins see. The homepage shows how many visitors built or tuned a deck with each popular
            commander, as a count only.
          </Item>
          <Item term="How often you use the deck tool">
            Each time you start a round from a pasted deck or a commander&apos;s build, we add one to a count: a site-wide count per hour,
            and, if you are signed in, a running count on your account. Nothing about the deck goes with it. We also count how far visits
            get from a collection to a saved deck: opening Discover Decks, starting a collection import, finishing one, seeing commander
            matches, picking a commander, finishing a build, saving a deck, and coming back on a later day (UTC, at least 12 hours on) to a
            collection kept in your browser. All each count holds is the day, the step, whether the visitor was signed in, whether it began
            from Discover Decks, and how many visits: no account, no IP address or hash of one, no commander and no cards. A step counts
            once in a browser tab, or twice if you do it both from Discover Decks and on your own, unless your browser blocks storage. For
            accounts, we also work out from dates we already keep how many came back a week or a month after their first collection import
            or saved deck, as numbers without names. The site&apos;s admins see these counts.
          </Item>
          <Item term="Store links you follow">
            When you follow a link to TCGplayer, Mana Pool or Card Kingdom, from a Buy button or a card&apos;s price, we add one to a daily
            count. All the count holds is the day (UTC), the part of the site the link was on, such as a card page, which store it goes to,
            whether you were signed in, and how many visits: no account, no IP address or hash of one, no deck, no commander and no cards.
            The same store from the same part of the site counts once in a browser tab, unless your browser blocks storage. It doesn&apos;t
            tell us whether you bought anything. The site&apos;s admins see these counts.
          </Item>
          <Item term="A salted hash of your IP address">
            To stop abuse we count requests per visitor. We never store your IP address itself, only a one-way hash of it mixed with a
            secret value. People sharing one network share one hash.
          </Item>
          <Item term="Feedback you send">
            When you send feedback or report a deck, we keep your message, the page you sent it from, your account and the time. Only the
            site&apos;s admins read it, to fix what it&apos;s about, and they don&apos;t see your email address with it. An admin may
            answer: the site emails the reply to the address on your account, with your message quoted, and keeps a copy of the reply. The
            admin writing it still doesn&apos;t see your address.
          </Item>
          <Item term="When an admin looks at your account">
            To fix a problem or answer a report, the site&apos;s admins can open your account&apos;s saved decks and collection, private
            ones included. Each look is recorded: which admin, which account and when. An admin can also rename a public deck or make it
            private when its name or contents shouldn&apos;t be on the site; that is recorded the same way, with the old name. A deck made
            private still counts toward play rates, like any private deck, and you can make it public again.
          </Item>
          <Item term="Errors the site runs into">
            When something fails, on our servers or in your browser, we keep a record so we can fix it: what went wrong, the page it
            happened on (without anything after a ? in the address), the time, your browser&apos;s name and version, and your account id if
            you were signed in. Email addresses are taken out of it. We don&apos;t record what you typed or pasted, only facts like how many
            cards an import had, though an error&apos;s own message can quote a piece of it. Only the site&apos;s admins read it, by account
            id, to look at what failed for you.
          </Item>
          <Item term="Commander deck lookups">
            When you ask us to gather decks for a commander, we keep the request and that salted hash, to apply limits.
          </Item>
        </dl>
      </Section>

      <Section title="What stays in your browser">
        <p>
          Signed out, your last deck is kept in your browser for {SAVED_DECK_DAYS} days and an imported collection for{" "}
          {BROWSER_COLLECTION_DAYS} days, so you can pick up where you left off. A few settings (like &quot;only cards I own&quot;) are
          remembered the same way. None of it is sent to us until you use it. Clear it with your browser&apos;s site data settings, or the
          Clear button in the deck tool.
        </p>
        <p>
          So that the steps and store links above are counted once, your browser also notes, until you close the tab, which ones it has
          reported and which commander you picked from Discover Decks. A collection kept in your browser notes that your return to it has
          been counted, for as long as the collection is there. The notes themselves are not sent to us, only the counts.
        </p>
        <p>
          The only cookies we set keep you signed in. We use no advertising or analytics cookies, and apart from the analytics below no
          third-party script runs on our pages. Our TCGplayer links pass through the tracking link of Impact, the affiliate network
          TCGplayer uses, which credits the purchase to us. Our Mana Pool and Card Kingdom links go straight to those stores with our
          referral code in the link. Once you follow one, the store (and Impact, for TCGplayer) handles that visit under its own privacy
          policy. A Buy link carries the cards you chose to buy, so the store can fill its cart, and our referral details. A TCGplayer link
          also carries a fixed label for the part of the site it sits on, such as a card page, so we can see which pages lead to purchases.
          No link names your account, your visit, your collection or a saved deck.
        </p>
      </Section>

      <Section title="Analytics, and why">
        <p>
          We count page views with Vercel Web Analytics, served from our own domain and without cookies. It records the page, the referring
          site, your browser, operating system, device type and country, and tells visits apart by a hash of the request that resets every
          day, so it can&apos;t follow you across days or sites.
        </p>
        <p>
          Honestly, it&apos;s there for one reason. I&apos;m Steve, a software engineer who likes making stuff and things, and SpellChasm is
          one of those things. I like opening the dashboard and getting excited when I see people using it. The numbers don&apos;t feed
          recommendations, aren&apos;t shared with anyone and aren&apos;t used for anything else.
        </p>
        <p>
          The counts of how the deck tool and the store links are used, listed under What we collect, are our own. They show us where
          players stop between a collection and a saved deck, whether they come back, and which parts of the site lead them to a store, so
          we know what to fix.
        </p>
      </Section>

      <Section title="How the site pays for itself">
        <p>
          The site costs money to run: the database, the hosting and the server that gathers deck statistics. To cover those costs, links to
          TCGplayer, Mana Pool and Card Kingdom are affiliate links. If you follow one and buy cards, that store pays us a small commission.
          You pay the same price either way. The money goes to running the site.
        </p>
        <p>
          Affiliate links never decide which cards we suggest, how they rank or which ones show a price. Buying is always optional: you can
          copy your decklist and shop anywhere you like.
        </p>
        <p>
          Profits NEVER influence whether or not we show a card to users. The lowest cost pricing is accounted for to separate high power
          demand cards from their overpriced collector&apos;s counterparts. We use prices to influence deck power, NEVER profits.
        </p>
      </Section>

      <Section title="How we use it">
        <p>
          Anything you submit — decks, collections, votes and lookups — becomes part of how the site works and is used to improve its
          recommendations. For example, the cards you chose yourself in complete saved decks feed the play rates shown on card and commander
          pages (cards the site placed for you, such as a build&apos;s picks, don&apos;t count), and votes tell us which replacements are
          good ones. Private decks are hidden from other people but still count toward those statistics, which are totals with no names
          attached.
        </p>
        <p>
          That is the only thing we use it for. We do not sell your data, rent it, share it with advertisers, or use it for any other
          purpose — ever.
        </p>
      </Section>

      <Section title="Who else handles it">
        <p>We use a small number of services to run the site. Each only handles data as needed to provide its service:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>Supabase stores the database and handles sign-in.</li>
          <li>Vercel hosts the site, keeps short-lived request logs and counts page views (Vercel Web Analytics, no cookies).</li>
          <li>
            Backblaze stores encrypted backups of the database, in the United States. We encrypt each one before it leaves our server, with
            a key Backblaze never has, so they can&apos;t read it.
          </li>
          <li>Resend sends the site&apos;s own email, such as a reply to your feedback.</li>
          <li>Google, if you choose to sign in with it.</li>
          <li>An email provider, to send your sign-in codes.</li>
          <li>Card images load directly from Scryfall, so your browser contacts Scryfall&apos;s servers when showing them.</li>
          <li>When you import a deck or collection by pasting a link, our server fetches that link from the site it points to.</li>
          <li>
            Impact, TCGplayer&apos;s affiliate network, to credit purchases made through our TCGplayer links. When you follow one, TCGplayer
            and Impact handle that visit under their own privacy policies.
          </li>
          <li>
            Mana Pool and Card Kingdom, to credit purchases made through our links to them. When you follow one, that store handles the
            visit under its own privacy policy.
          </li>
          <li>
            <a href={SUPPORT_URL} target="_blank" rel="noreferrer" className={TEXT_LINK}>
              Ko-fi
            </a>
            , if you choose to support the site. You pay on their site, under their privacy policy, and they pass on what you give them,
            such as your name and message. Supporting is optional and changes nothing about what you can use or which cards we suggest.
          </li>
        </ul>
      </Section>

      <Section title="Deleting your account">
        <p>
          You can delete your account from your{" "}
          <Link href="/account" className={TEXT_LINK}>
            account page
          </Link>
          . That removes your profile, your saved decks (their links stop working), your collection and the feedback you sent. It can&apos;t
          be undone.
        </p>
        <p>Some things are kept after deletion:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            Your email address and account id, in our internal records. We keep these to prevent abuse, such as banned users signing up
            again or one person running many accounts. They are not used for anything else.
          </li>
          <li>Your votes and the suggestions you took or passed on, with nothing left that links them to you.</li>
          <li>Records of errors you ran into, with nothing left that links them to you.</li>
          <li>Statistics your decks contributed to, which never contained your name.</li>
          <li>
            Encrypted backups made before you deleted it, for up to 35 days. They are only for putting the site back after a disaster. If we
            ever have to, your account is deleted again as part of it: for that we also keep, for up to 40 days, the account&apos;s id and
            when it was deleted.
          </li>
          <li>Copies other players made of your decks. A copy is theirs, with its cards and name, and nothing that links it to you.</li>
        </ul>
      </Section>

      <Section title="Children">
        <p>The site is not directed at children under 13, and we do not knowingly collect their data.</p>
      </Section>

      <Section title="Changes and questions">
        <p>
          If this policy changes, the date at the top will change with it. Questions can go to us through{" "}
          <Link href="/feedback?from=/privacy" rel={FEEDBACK_LINK_REL} className={TEXT_LINK}>
            Send feedback
          </Link>{" "}
          when you are signed in, or to the project&apos;s{" "}
          <a href="https://github.com/Planeswalker-Industries/mtg-deck-rec/issues" className={TEXT_LINK}>
            issue tracker
          </a>
          .
        </p>
      </Section>

      {/* The site footer links straight here, so it can carry one line instead of these paragraphs. */}
      <Section title="Credits and legal" id="credits">
        <p>
          Card data and images come from{" "}
          <a href="https://scryfall.com" className={TEXT_LINK}>
            Scryfall
          </a>
          . Card roles come from the Scryfall Tagger project. TCGplayer prices are Scryfall&apos;s estimates for each card&apos;s
          lowest-priced printing. If you pick Mana Pool or Card Kingdom as your store, prices come from the price lists those stores
          publish, read every hour; a card your store doesn&apos;t list shows TCGplayer&apos;s estimate, or the other store&apos;s. A
          collection&apos;s value is the exception: it counts each printing at TCGplayer&apos;s estimate, whatever your store. Every price
          is as of the date shown with it and may be out of date. The store you buy from shows the final price.
        </p>
        <p>
          Deck statistics come from decks shared publicly on{" "}
          <a href="https://archidekt.com" className={TEXT_LINK}>
            Archidekt
          </a>
          . Tournament data provided by{" "}
          <a href="https://topdeck.gg" className={TEXT_LINK}>
            TopDeck.gg
          </a>{" "}
          is used for statistics only: no player names are kept, and no tournament list is shown.
        </p>
        <p>
          SpellChasm is unofficial Fan Content permitted under the{" "}
          <a href="https://company.wizards.com/en/legal/fancontentpolicy" className={TEXT_LINK}>
            Fan Content Policy
          </a>
          . Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast
          LLC.
        </p>
      </Section>
    </Sheet>
  );
}

function Section({ title, id, children }: { title: string; id?: string; children: ReactNode }) {
  return (
    <section id={id} className="flex flex-col gap-2 scroll-mt-20">
      <h2 className={SECTION_TITLE}>{title}</h2>
      {children}
    </section>
  );
}

function Item({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="font-semibold">{term}</dt>
      <dd className="text-muted-foreground">{children}</dd>
    </div>
  );
}
