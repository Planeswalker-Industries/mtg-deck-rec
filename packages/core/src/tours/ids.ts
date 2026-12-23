/** A tour's id as the account keeps it (`add_my_tours_seen` checks the same): lower case, digits and dashes, 40 at most. */
export const TOUR_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

/** The most tours an account's seen list holds, and one request may add (`profiles_tours_seen_check`): several times what the app has. */
export const MAX_TOURS_SEEN = 64;
