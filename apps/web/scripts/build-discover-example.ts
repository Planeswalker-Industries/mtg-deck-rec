/**
 * Writes src/lib/server/discover-example.json: what /discover/example shows. The real ranking and the real build
 * (`loadDiscoverExample`) over the example's fixed collection, kept in the repo so that the page asks the database for
 * nothing. The prices of the cards outside the example are the day's, with their dates.
 *
 * Usage: yarn workspace @mtg/web tsx --env-file=.env.local scripts/build-discover-example.ts
 *
 * Run by hand when the ranking, the build or the contract changes what the page should say; look at the page, then
 * commit the file. Never runs in CI or at build time.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { loadDiscoverExample } from "../src/lib/server/discover-example";
import { createPublicClient } from "../src/lib/server/supabase";

const OUT = path.join(__dirname, "../src/lib/server/discover-example.json");

async function main() {
  const example = await loadDiscoverExample(createPublicClient());
  writeFileSync(OUT, `${JSON.stringify(example)}\n`);
  console.log(
    `${example.commanders.map((c) => c.name).join(" and ")} (${example.deckCount} decks): ${example.build.filled} of ${example.build.slots}, ` +
      `bracket ${example.build.estimatedBracket}\nthen ${example.others.map((m) => m.slug).join(", ")}`,
  );
}

void main();
