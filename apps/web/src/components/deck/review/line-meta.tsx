import Image from "next/image";
import { COVERAGE, type StatLine } from "@mtg/core/journey";
import {
  Cog,
  Crosshair,
  Crown,
  Layers,
  Mountain,
  PawPrint,
  Shapes,
  Shield,
  Sparkles,
  Sprout,
  Sun,
  Trees,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { COLOR_NAMES, MANA_SYMBOL_URL } from "@/components/deck/color-identity";

/** The role rows' ids are Tagger tag UUIDs, as `app_config.deck_role_targets` seeds them. */
const RAMP_ROLE_ID = "2f3e4ad7-5e60-41b4-bdbc-653f16869cf6";
const CARD_ADVANTAGE_ROLE_ID = "a9b682a7-47ed-4d0d-8a2f-30e9d075525f";
const PROTECTION_ROLE_ID = "6e2cdc7c-b02c-4b59-a171-f93723721b79";
/** Removal is the role both coverage kinds sit inside. */
export const REMOVAL_ROLE_ID = COVERAGE[0]!.roleId;
/** The Lands line's key: its detail carries the odds of hitting land drops. */
export const LANDS_LINE = "lands";
/** A colour row's key is this and the colour's letter. */
const SOURCES_PREFIX = "sources:";
/** Rendered size of a mana symbol beside a line, in px (size-5). */
const SYMBOL_PX = 20;

interface LineMeta {
  icon: LucideIcon;
  definition: string;
}

const LINE_META: Readonly<Record<string, LineMeta>> = {
  [LANDS_LINE]: { icon: Mountain, definition: "Cards you play, one a turn, to pay for your spells." },
  basicLands: { icon: Trees, definition: "Plains, Islands and the other basic lands. A deck can run any number of each." },
  [RAMP_ROLE_ID]: { icon: Sprout, definition: "Cards that get you more mana, sooner." },
  [CARD_ADVANTAGE_ROLE_ID]: { icon: Layers, definition: "Cards that get you more cards, by drawing extra ones or getting them back." },
  [REMOVAL_ROLE_ID]: { icon: Crosshair, definition: "Cards that get rid of other players' threats, one at a time or all at once." },
  [PROTECTION_ROLE_ID]: { icon: Shield, definition: "Cards that keep your commander and your key pieces safe." },
  creature: { icon: PawPrint, definition: "Cards that attack and block. An artifact creature counts here." },
  instant: { icon: Zap, definition: "Spells you can cast at almost any time, used once." },
  sorcery: { icon: Sparkles, definition: "Spells you cast on your own turn, used once." },
  artifact: { icon: Cog, definition: "Objects that stay in play. Artifact creatures count as creatures." },
  enchantment: {
    icon: Sun,
    definition: "Lasting effects that stay in play. Creatures and artifacts that are also enchantments count as those.",
  },
  planeswalker: { icon: Crown, definition: "Allies with loyalty abilities you use once a turn." },
};

/** A role the config adds later has no words of its own. */
const UNKNOWN_LINE: LineMeta = { icon: Shapes, definition: "Cards that do this job in your deck." };

const colourOf = (line: StatLine) => line.key.slice(SOURCES_PREFIX.length);

/** A row's name: a colour row drops "sources", which its section's heading says. */
export const lineName = (line: StatLine): string => (line.group === "colours" ? (COLOR_NAMES[colourOf(line)] ?? line.label) : line.label);

export const lineDefinition = (line: StatLine): string =>
  line.group === "colours"
    ? `Cards that can give you ${(COLOR_NAMES[colourOf(line)] ?? "this").toLowerCase()} mana. Rocks, creatures and ramp count partly, so this is an estimate.`
    : (LINE_META[line.key] ?? UNKNOWN_LINE).definition;

export function LineIcon({ line }: { line: StatLine }) {
  if (line.group === "colours") {
    return (
      <Image src={MANA_SYMBOL_URL(colourOf(line))} alt="" width={SYMBOL_PX} height={SYMBOL_PX} unoptimized className="size-5 shrink-0" />
    );
  }
  const Icon = (LINE_META[line.key] ?? UNKNOWN_LINE).icon;
  return <Icon aria-hidden className="size-5 shrink-0 text-muted-foreground" />;
}

/** "Find removal", "Find blue sources". A line above its range asks for a trade: more of it is what it doesn't need. */
export const findLabel = (label: string, above: boolean): string => (above ? "Find a trade" : `Find ${label.toLowerCase()}`);
