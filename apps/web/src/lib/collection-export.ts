/** The file formats a collection downloads as, shared by the export route and the menu that links to it. */
export const COLLECTION_EXPORT_FORMATS = ["csv", "txt"] as const;

export type CollectionExportFormat = (typeof COLLECTION_EXPORT_FORMATS)[number];

export const isCollectionExportFormat = (value: string | null): value is CollectionExportFormat =>
  (COLLECTION_EXPORT_FORMATS as readonly string[]).includes(value ?? "");

/** The downloaded file's name, before its extension. */
export const COLLECTION_EXPORT_FILE = "spellchasm-collection";

/** Where an account collection's download lives: beside the collection page. */
export const collectionExportHref = (format: CollectionExportFormat): string => `/collection/export?format=${format}`;
