import { COLLECTION_EXPORT_TARGETS, type CollectionExportRow, type CollectionExportTargetId, type ExportTarget } from "@mtg/core/parse";

export type CollectionExportTarget = ExportTarget<CollectionExportTargetId, CollectionExportRow>;

/** The destination a collection's `?format=` names, or undefined for one we don't write. */
export const collectionExportTarget = (format: string | null): CollectionExportTarget | undefined =>
  COLLECTION_EXPORT_TARGETS.find((target) => target.id === format);

const FILE_NAME = "spellchasm-collection";

/** The downloaded file's name. A site's file carries the site, so two of them can't be mixed up in a downloads folder. */
export const collectionExportFileName = ({ id, extension, importUrl }: CollectionExportTarget): string =>
  `${FILE_NAME}${importUrl ? `-${id}` : ""}.${extension}`;

/** Where an account collection's download lives: beside the collection page. */
export const collectionExportHref = (format: CollectionExportTargetId): string => `/collection/export?format=${format}`;
