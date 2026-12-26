import { OG_IMAGE_SIZE, SITE_NAME } from "@/lib/constants";
import { formatUsd } from "@/lib/format";
import { getCollectionPreview } from "@/lib/server/recs-cache";
import { COLLECTION_PLATE_CACHE_CONTROL, collectionPlateResponse, PLATE_CONTENT_TYPE } from "@/lib/server/share-plate";

/**
 * A shared collection's preview: its four most valuable cards in gilded frames over "My Collection" and what it is worth.
 * A collection with no card to show shares the hero instead (page.tsx), and 404s here, as one that isn't shared does.
 */

export const size = OG_IMAGE_SIZE;
export const contentType = PLATE_CONTENT_TYPE;
export const alt = `The collection's most valuable cards in gilded frames, with its value and the ${SITE_NAME} wordmark`;

export default async function Image({ params }: { params: Promise<{ code: string }> }) {
  const preview = await getCollectionPreview((await params).code);
  if (!preview || preview.arts.length === 0) return new Response(null, { status: 404 });
  return collectionPlateResponse(preview.arts, preview.valueUsd > 0 ? formatUsd(preview.valueUsd) : null, COLLECTION_PLATE_CACHE_CONTROL);
}
