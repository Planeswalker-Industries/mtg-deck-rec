import type { ExportTarget } from "@mtg/core/parse";

/** The type an exported file is sent or saved with, by its extension. */
export const EXPORT_CONTENT_TYPE: Record<ExportTarget<string, never>["extension"], string> = {
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};
