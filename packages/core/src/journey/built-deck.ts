/*
 * The built deck's page, from the press of Build on, as one state. The deck itself is the built draft (`draft.ts`), which
 * also says whether a build's answer is still wanted; this is what the draft doesn't hold. The page has an address of its
 * own, so what is on screen also depends on that: that part is `builtDeckView`'s. `Request` is what the build was asked for,
 * `Build` the deck that came of it.
 */

interface ReadyPage {
  /** The player went on into its round: it is kept for Back, and shown only at its own address. */
  parked: boolean;
  /**
   * It has been on screen before (kept in the browser, or left for its round), so its popups are done with. Fix Now's
   * deck is a new one even on a parked page, so this and `parked` are two facts.
   */
  seen: boolean;
}

export type BuiltPage<Request> =
  /** No build here. Its address, or a link that asks for one, may still bring one. */
  | { status: 'none' }
  /** Left for the form. The address it was left at is about to change, and must not bring it straight back meanwhile. */
  | { status: 'left' }
  | { status: 'building'; request: Request }
  | { status: 'failed'; request: Request; message: string }
  | ({ status: 'ready' } & ReadyPage);

export type BuiltPageAction<Request> =
  | { type: 'asked'; request: Request }
  /** The answer to the build last asked for: an older one's is not sent here. */
  | { type: 'built' }
  | { type: 'failed'; message: string }
  /** The build this browser kept is back. */
  | { type: 'restored' }
  /** Fix Now put cards in. */
  | { type: 'improved' }
  | { type: 'parked' }
  | { type: 'left' }
  /** The address stopped asking for a built deck, so one that asks again later is a new wish. */
  | { type: 'addressCleared' };

export const NO_BUILT_PAGE = { status: 'none' } as const satisfies BuiltPage<never>;

export function builtPageReducer<Request>(state: BuiltPage<Request>, action: BuiltPageAction<Request>): BuiltPage<Request> {
  switch (action.type) {
    case 'asked':
      return { status: 'building', request: action.request };
    case 'built':
      return state.status === 'building' ? { status: 'ready', parked: false, seen: false } : state;
    case 'failed':
      return state.status === 'building' ? { status: 'failed', request: state.request, message: action.message } : state;
    case 'restored':
      return { status: 'ready', parked: false, seen: true };
    case 'improved':
      return state.status === 'ready' ? { ...state, seen: false } : state;
    case 'parked':
      return state.status === 'ready' ? { ...state, parked: true, seen: true } : state;
    case 'left':
      return { status: 'left' };
    case 'addressCleared':
      return state.status === 'left' ? NO_BUILT_PAGE : state;
  }
}

/** The page with the deck it shows, as everything outside reads it. */
export type BuiltDeck<Request, Build extends { request: Request }> =
  | Exclude<BuiltPage<Request>, { status: 'ready' }>
  | ({
      status: 'ready';
      /** The same object while the deck and its answers are the same. */
      build: Build;
    } & ReadyPage);

/** `build`: the built draft's. A page whose draft is gone (cleared from its round) has nothing to show. */
export function builtDeckOn<Request, Build extends { request: Request }>(
  page: BuiltPage<Request>,
  build: Build | null,
): BuiltDeck<Request, Build> {
  if (page.status !== 'ready') return page;
  return build ? { ...page, build } : NO_BUILT_PAGE;
}

export const readyBuild = <Request, Build extends { request: Request }>(state: BuiltDeck<Request, Build>): Build | null =>
  state.status === 'ready' ? state.build : null;

/** What the build on hand was asked for, however it went; null without one. */
export function builtRequest<Request, Build extends { request: Request }>(
  state: Exclude<BuiltDeck<Request, Build>, { status: 'none' | 'left' }>,
): Request;
export function builtRequest<Request, Build extends { request: Request }>(state: BuiltDeck<Request, Build>): Request | null;
export function builtRequest<Request, Build extends { request: Request }>(state: BuiltDeck<Request, Build>): Request | null {
  if (state.status === 'none' || state.status === 'left') return null;
  return state.status === 'ready' ? state.build.request : state.request;
}

/** What the address asks for: the built deck, a build made at once, or neither. */
export type BuiltDeckAsk = 'kept' | 'new' | null;

/**
 * Where the built deck is for the player: on screen (being built, ready or failed), on its way there (from this browser, or
 * from a link that asks for a build), or away.
 */
export type BuiltDeckView = 'shown' | 'restoring' | 'starting' | 'away';

export function builtDeckView(state: BuiltDeck<unknown, { request: unknown }>, asks: BuiltDeckAsk): BuiltDeckView {
  switch (state.status) {
    case 'none':
      return asks === 'kept' ? 'restoring' : asks === 'new' ? 'starting' : 'away';
    case 'left':
      return 'away';
    case 'building':
    case 'failed':
      return 'shown';
    case 'ready':
      return state.parked && asks !== 'kept' ? 'away' : 'shown';
  }
}

/** Whether the built deck on screen has yet to take its own address, which a reload and Back find it by. */
export const wantsBuiltAddress = (state: BuiltDeck<unknown, { request: unknown }>, asks: BuiltDeckAsk): boolean =>
  state.status === 'ready' && !state.parked && asks !== 'kept';
