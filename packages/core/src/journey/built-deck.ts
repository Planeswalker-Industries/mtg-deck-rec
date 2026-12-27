/*
 * The deck Build made, from the press of Build to its round, as one state. The deck tool shows it on a page of its own,
 * keeps it in the browser and gives it an address, so what is on screen also depends on the address: that part is
 * `builtDeckView`'s. `Request` is what the build was asked for, `Build` the deck that came of it.
 */

export type BuiltDeck<Request, Build extends { request: Request }> = {
  /** Counts the builds asked for, so the answer to one that was replaced is told from the newest's. */
  asked: number;
} &
  /** No build here. Its address, or a link that asks for one, may still bring one. */
  (
    | { status: 'none' }
    /** Left for the form. The address it was left at is about to change, and must not bring it straight back meanwhile. */
    | { status: 'left' }
    | { status: 'building'; request: Request }
    | { status: 'failed'; request: Request; message: string }
    | {
        status: 'ready';
        /** The same object while the deck and its answers are the same: a round taken from it is known by it. */
        build: Build;
        /** The player went on into its round: it is kept for Back, and shown only at its own address. */
        parked: boolean;
        /**
         * It has been on screen before (kept in the browser, or left for its round), so its popups are done with. Fix Now's
         * deck is a new one even on a parked page, so this and `parked` are two facts.
         */
        seen: boolean;
      }
  );

export type BuiltDeckAction<Request, Build extends { request: Request }> =
  | { type: 'asked'; request: Request }
  /** `asked`: the count the build started at. */
  | { type: 'built'; asked: number; build: Build }
  | { type: 'failed'; asked: number; message: string }
  /** The build this browser kept is back. */
  | { type: 'restored'; build: Build }
  /** The same cards, with an answer or a name the player gave. */
  | { type: 'answered'; build: Build }
  /** Fix Now put cards in. */
  | { type: 'improved'; build: Build }
  | { type: 'parked' }
  | { type: 'left' }
  /** The address stopped asking for a built deck, so one that asks again later is a new wish. */
  | { type: 'addressCleared' };

export const NO_BUILT_DECK: BuiltDeck<never, never> = { status: 'none', asked: 0 };

/** Whether the build started at `asked` is still the one waited for. */
export const awaitsBuild = <Request, Build extends { request: Request }>(state: BuiltDeck<Request, Build>, asked: number): boolean =>
  state.status === 'building' && state.asked === asked;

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

export function builtDeckReducer<Request, Build extends { request: Request }>(
  state: BuiltDeck<Request, Build>,
  action: BuiltDeckAction<Request, Build>,
): BuiltDeck<Request, Build> {
  const { asked } = state;
  switch (action.type) {
    case 'asked':
      return { status: 'building', request: action.request, asked: asked + 1 };
    case 'built':
      return awaitsBuild(state, action.asked) ? { status: 'ready', build: action.build, parked: false, seen: false, asked } : state;
    case 'failed':
      return state.status === 'building' && awaitsBuild(state, action.asked)
        ? { status: 'failed', request: state.request, message: action.message, asked }
        : state;
    case 'restored':
      return { status: 'ready', build: action.build, parked: false, seen: true, asked };
    case 'answered':
      return state.status === 'ready' ? { ...state, build: action.build } : state;
    case 'improved':
      return state.status === 'ready' ? { ...state, build: action.build, seen: false } : state;
    case 'parked':
      return state.status === 'ready' ? { ...state, parked: true, seen: true } : state;
    case 'left':
      return { status: 'left', asked };
    case 'addressCleared':
      return state.status === 'left' ? { status: 'none', asked } : state;
  }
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

/**
 * The built deck's round in the deck tool: whether the deck on hand was read into it. `Read` is the reading under way, which
 * a second taker waits for too.
 */
export type TakenBuild<Build, Read> =
  { status: 'untaken' } | { status: 'reading'; build: Build; read: Read } | { status: 'taken'; build: Build };

/**
 * How to take `build` into the tool: wait for the reading under way, go back to the round it has, or read it. `unchanged`:
 * the tool still holds the deck as it was built.
 */
export function howToTake<Build, Read>(taken: TakenBuild<Build, Read>, build: Build, unchanged: boolean): 'join' | 'keep' | 'read' {
  if (taken.status === 'untaken' || taken.build !== build) return 'read';
  if (taken.status === 'reading') return 'join';
  return unchanged ? 'keep' : 'read';
}

/** The reading of `build` is over. One that another build's has replaced changes nothing. */
export function takeSettled<Build, Read>(taken: TakenBuild<Build, Read>, build: Build, read: boolean): TakenBuild<Build, Read> {
  if (taken.status !== 'reading' || taken.build !== build) return taken;
  return read ? { status: 'taken', build } : { status: 'untaken' };
}
