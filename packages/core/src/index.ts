export type * from './contract';

/**
 * Sent on every outbound request by the web app, the worker and the scripts: identifies the app honestly so a site's
 * maintainers can reach the owner; never rotated or spoofed. The Go crawl's copy
 * (`services/search-api/internal/crawl/fetcher.go`) is held to it by the `user-agent` mirror in `scripts/check-rules.mjs`.
 */
export const USER_AGENT =
  'SpellChasm/0.1 (+https://spellchasm.com; https://github.com/Planeswalker-Industries/mtg-deck-rec; contact@spellchasm.com)';
