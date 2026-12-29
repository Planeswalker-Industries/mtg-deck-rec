/**
 * What a backup holds: the rows nothing else could bring back, and the ids they point at. Parents before children.
 * `docs/data/inventory.json` says of every table how it is rebuilt; the tables marked "backup only" there are these
 * (`jobs/backup.test.ts` holds the two together), apart from the logs, which are kept out on purpose.
 */
export interface BackupTable {
  name: string;
  /** Columns that come back empty: codes and tokens that would let their reader in as somebody else. */
  blank?: readonly string[];
}

export const BACKUP_TABLES: readonly BackupTable[] = [
  {
    name: 'auth.users',
    // Empty, not null: Supabase's sign-in fails on a null in any of these.
    blank: [
      'encrypted_password',
      'confirmation_token',
      'recovery_token',
      'email_change_token_new',
      'email_change_token_current',
      'phone_change_token',
      'reauthentication_token',
    ],
  },
  { name: 'auth.identities' },
  { name: 'public.account_deletions' },
  { name: 'public.app_config' },
  // A catalog built again gives cards and commanders new ids, and saved decks, collections and votes hold the old ones.
  // The syncs match a card by its Scryfall id and a commander by its cards, so rows that are there keep their ids.
  { name: 'public.cards' },
  { name: 'public.commander_keys' },
  // For the ones an admin switched off, which no sync knows.
  { name: 'public.tags' },
  { name: 'public.game_changer_categories' },
  { name: 'public.game_changer_cards' },
  { name: 'public.platform_admins' },
  { name: 'public.profiles' },
  { name: 'public.decks' },
  { name: 'public.deck_cards' },
  { name: 'public.deck_budgets' },
  { name: 'public.deck_builders' },
  { name: 'public.deck_snapshots' },
  { name: 'public.collection_imports' },
  { name: 'public.collection_items' },
  { name: 'public.collection_printing_choices' },
  { name: 'public.collection_settings' },
  { name: 'public.collection_shares' },
  { name: 'public.collection_tokens' },
  { name: 'public.swap_votes' },
  { name: 'public.rec_events' },
  { name: 'public.feedback_reports' },
  { name: 'public.feedback_report_replies' },
  { name: 'public.commander_requests' },
  { name: 'public.account_journey_starts' },
  { name: 'public.audit_log' },
  { name: 'public.error_mutes' },
  { name: 'public.share_import_sources' },
  { name: 'public.step_counts' },
  { name: 'public.buy_counts' },
  { name: 'public.journey_starts_hourly' },
];

/** "Backup only" in the inventory and still not backed up, with the reason. */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  'public.collection_import_rows': 'the lines of an import under way: the player starts it again',
  'public.sync_runs': 'when each job ran: the jobs start afresh',
  'public.admin_alerts_sent': 'which alerts went out: at worst one is sent twice',
  'public.error_events': 'errors: kept 90 days at most, and none is needed to run the site',
  'public.error_tickets': 'errors, as above',
  'public.rec_latency_hourly': 'response times of the last 35 days',
  'public.slug_redirects': 'empty, and read by nothing',
  'public.formats': 'seeded by its migration',
};
