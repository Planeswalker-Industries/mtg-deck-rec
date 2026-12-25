import { OG_IMAGE_SIZE, SITE_NAME } from "@/lib/constants";
import { tableCodes } from "@mtg/core/collection";
import { loadTable } from "@/lib/server/game-night";
import { DECK_PLATE_CACHE_CONTROL, PLATE_CONTENT_TYPE, tablePlateResponse } from "@/lib/server/share-plate";
import { createPublicClient } from "@/lib/server/supabase";

/** A table's share preview: every deck's lead commander in a gilded frame, over the wordmark. Read as a stranger. */

export const size = OG_IMAGE_SIZE;
export const contentType = PLATE_CONTENT_TYPE;
export const alt = `The commanders at the table, each in a gilded frame, with the ${SITE_NAME} wordmark`;

export default async function Image({ params }: { params: Promise<{ codes: string }> }) {
  const codes = tableCodes((await params).codes);
  const table = codes && (await loadTable(createPublicClient(), codes, null));
  if (!table) return new Response(null, { status: 404 });
  const arts = table.seats.flatMap(({ commanders: [lead], artists }) => {
    const url = lead?.images?.front.artCrop;
    return lead && url ? [{ url, artist: artists[lead.id] ?? null }] : [];
  });
  return tablePlateResponse(arts, DECK_PLATE_CACHE_CONTROL);
}
