import type { CardSummary } from "@mtg/core/contract";
import { z } from "zod";

/*
 * A card as browser storage keeps it (the remembered deck's commanders, a built deck). Storage is untrusted: anything
 * can be in it, and a page that renders a half-card breaks on every visit until the entry expires. So every field a
 * screen reads is checked, and images are taken only over https.
 */

const imageUrl = z.string().startsWith("https://");
const imageSet = z.looseObject({ small: imageUrl, normal: imageUrl, large: imageUrl, artCrop: imageUrl });

export const storedCardSchema = z.looseObject({
  id: z.int().positive(),
  oracleId: z.string(),
  name: z.string().min(1),
  slug: z.string(),
  manaValue: z.number(),
  manaCost: z.string(),
  typeLine: z.string(),
  colorIdentity: z.string(),
  images: z.looseObject({ front: imageSet, back: imageSet.nullable() }).nullable(),
  gameChanger: z.boolean(),
  keywords: z.array(z.string()),
  price: z.looseObject({ usd: z.number(), finish: z.string(), asOf: z.string(), source: z.string() }).nullable(),
  artist: z.string().optional(),
  roles: z.array(z.string()).optional(),
}) as unknown as z.ZodType<CardSummary>;
