import { isDeckLinkSource, SHARE_SITE_NAMES, shareLink, type ShareLink, type ShareSite } from "@mtg/core/parse";
import { UPGRADE_DECK_HREF } from "@/lib/constants";

/** The box a list goes into. */
export type ImportKind = "deck" | "collection";

/** A site the "Where is it from?" list names, or anything else that exports a file. */
export type ImportSource = ShareSite | "other";

interface ImportGuide {
  /** What to do there, then here. Three at most, in words that hold on a phone too. */
  steps: readonly [string] | readonly [string, string] | readonly [string, string, string];
  /** The other way in, for a list the steps don't cover. */
  note?: string;
}

/** Files the import boxes take, as a file picker's `accept` names them. `.dek` is Magic Online's. */
export const IMPORT_FILE_TYPES = [".csv", ".tsv", ".txt", ".dek"] as const;

const nameSites = (sites: readonly ShareSite[]) => sites.map((site) => SHARE_SITE_NAMES[site]).join(", ");

/** The sites a sentence has room for. The "Where is it from?" list names every one. */
export const EXPORT_SITES_TEXT = `${nameSites(["moxfield", "archidekt", "manabox"])} and more`;
/** The same for sites whose deck links are imported. */
export const LINK_SITES_TEXT = `${nameSites(["archidekt", "deckbox", "scryfall"])} and more`;
/** The line under a file picker. */
export const IMPORT_FILE_NOTE = `${IMPORT_FILE_TYPES.slice(0, -1).join(", ")} or ${IMPORT_FILE_TYPES.at(-1)} from ${EXPORT_SITES_TEXT}.`;

const PASTE_LIST = "Paste the list here.";
const UPLOAD_FILE = "Upload the file here.";
const DECK_LINK: ImportGuide = { steps: ["Copy the link to the deck's page.", "Paste it here."] };

/**
 * How to bring a list over from each site, in the order the list shows them. The words in the steps are the sites' own
 * labels, checked on their pages on 2026-12-23 except where a comment says otherwise.
 */
export const IMPORT_GUIDES: Readonly<Record<ImportKind, Readonly<Partial<Record<ImportSource, ImportGuide>>>>> = {
  deck: {
    moxfield: { steps: ["On the deck's page, open More, then Download / Export.", "Choose Copy for Moxfield.", PASTE_LIST] },
    archidekt: {
      steps: ["Copy the link to the deck's page.", "Paste it here."],
      note: "Private deck? Open More, choose Export deck, then Copy, and paste the list here.",
    },
    // From the owner's app, which offers a CSV and nothing else; ManaBox's own guide calls the file text.
    manabox: { steps: ["Open the deck, then the three-dot menu at the top right.", "Choose Export and save the CSV file.", UPLOAD_FILE] },
    // The Arena list, because it names the commander.
    mtggoldfish: { steps: ["On the deck's page, choose Export to Arena.", "Copy the whole list.", PASTE_LIST] },
    tappedout: {
      steps: ["On the deck's page, choose Download / Export / Embed Code.", "Under MTG Arena, choose Copy to clipboard.", PASTE_LIST],
    },
    // Unconfirmed on a single deck's page, which robots.txt keeps us off: the labels are the average deck page's.
    edhrec: {
      steps: ["On the deck's page, open Export and choose Plain Text.", PASTE_LIST],
      note: "An average deck needs no export: paste its link here.",
    },
    tcgplayer: { steps: ["On the deck's page, open Export.", "Choose Copy Deck for MTG Arena.", PASTE_LIST] },
    // Unconfirmed: its page draws the menus in the browser, and it blocks our requests, so no labels are named.
    deckstats: { steps: ["Export the deck there as text.", PASTE_LIST] },
    aetherhub: { steps: ["On the deck's page, open the Export tab and choose Text List.", "Choose Copy to Clipboard.", PASTE_LIST] },
    deckbox: DECK_LINK,
    mtgtop8: DECK_LINK,
    scryfall: DECK_LINK,
    other: { steps: ["Export the deck as text or CSV.", "Paste the list here, or upload the file."] },
  },
  collection: {
    moxfield: { steps: ["On your Collection page, open More.", "Choose Export CSV.", UPLOAD_FILE] },
    archidekt: {
      steps: ["Copy the link to your collection's page.", "Paste it here."],
      note: "Private collection? Choose Export on that page and upload the CSV here.",
    },
    // From ManaBox's own guide.
    manabox: { steps: ["On the Collection tab, open the menu at the top right.", "Export a CSV.", UPLOAD_FILE] },
    // Unconfirmed: these show a collection only to its signed-in owner, so no labels are named.
    mtggoldfish: { steps: ["Export your collection there as a CSV.", UPLOAD_FILE] },
    tappedout: { steps: ["Export your inventory there as a CSV.", UPLOAD_FILE] },
    deckstats: { steps: ["Export your collection there as a CSV.", UPLOAD_FILE] },
    // From TCGplayer's help pages for its app; the website has no collection.
    tcgplayer: {
      steps: [
        "In the app, open Account, then Settings, and set the share format to CSV.",
        "On the Collection tab, open a list, then its three-dot menu, and choose Share.",
        UPLOAD_FILE,
      ],
    },
    // From Deckbox's help page.
    deckbox: { steps: ["Open your Inventory, then its Tools menu.", "Choose Export.", UPLOAD_FILE] },
    other: {
      steps: ["Export your collection as a CSV. Dragon Shield, Delver Lens and EchoMTG files work too.", UPLOAD_FILE],
    },
  },
};

/** The sources to choose from, in the table's order. */
export const importSources = (kind: ImportKind): ImportSource[] => Object.keys(IMPORT_GUIDES[kind]) as ImportSource[];

export const importSourceName = (source: ImportSource) => (source === "other" ? "Another site or app" : SHARE_SITE_NAMES[source]);

const guideFor = (kind: ImportKind, source: ImportSource): ImportGuide =>
  IMPORT_GUIDES[kind][source] ?? IMPORT_GUIDES[kind].other ?? { steps: [UPLOAD_FILE] };

/** What to do about a link, or how to export from a site. */
export interface ImportAdvice extends ImportGuide {
  title: string;
  /** Where the link belongs instead; `comesBack` when that page can send the player back to this one afterwards. */
  goTo?: { href: string; label: string; comesBack?: true };
}

export const guideAdvice = (kind: ImportKind, source: ImportSource): ImportAdvice => ({
  title: `From ${source === "other" ? "another site or app" : importSourceName(source)}`,
  ...guideFor(kind, source),
});

/** A link pasted into the wrong box, by what it holds. */
const WRONG_BOX: Readonly<Record<ImportKind, ImportAdvice>> = {
  collection: {
    title: "That's a link to a collection",
    steps: ["Import it on the Collection page, or paste a deck's link here."],
    goTo: { href: "/collection/import", label: "Import a collection", comesBack: true },
  },
  deck: {
    title: "That's a link to a deck",
    steps: ["Upgrade it in the deck tool, or bring your collection here."],
    goTo: { href: UPGRADE_DECK_HREF, label: "Upgrade a deck" },
  },
};

/** What to do instead with a link this box can't import, or null for one it can. */
export function adviceFor(link: ShareLink, kind: ImportKind): (ImportAdvice & { site: ShareSite }) | null {
  if (link.kind === kind) return null;
  const { site } = link;
  const name = SHARE_SITE_NAMES[site];
  const cantImport = { site, title: `${name} ${kind} links can't be imported`, ...guideFor(kind, site) };
  // Deckbox gives an inventory the same kind of address as a deck.
  if (kind === "collection" && site === "deckbox") return cantImport;
  const holds = link.kind === "export" ? link.what : link.kind === "other" ? null : link.kind;
  if (holds !== null && holds !== kind) return { site, ...WRONG_BOX[holds] };
  if (link.kind === "export") return cantImport;
  const title = `That ${name} link isn't a ${kind}`;
  if (kind === "deck") {
    return {
      site,
      title,
      steps: [
        site === "edhrec"
          ? "Open the commander's Average Deck page and paste its link here."
          : "Open the deck's own page and paste its link here.",
      ],
    };
  }
  return { site, title, ...guideFor(kind, site) };
}

/** `adviceFor` for whatever a box holds: null too for text that isn't one link to a site we know. */
export function linkAdvice(text: string, kind: ImportKind): (ImportAdvice & { site: ShareSite }) | null {
  const link = shareLink(text);
  return link && adviceFor(link, kind);
}

/** The same advice as one message, for a link that reached the server anyway. */
export const adviceMessage = ({ title, steps }: ImportAdvice) => `${title}. ${steps.join(" ")}`;

/** Every site whose deck links are imported, for the message about a link from anywhere else. */
export const LINK_SITE_NAMES: readonly string[] = importSources("deck")
  .filter(isDeckLinkSource)
  .map((site) => SHARE_SITE_NAMES[site]);
