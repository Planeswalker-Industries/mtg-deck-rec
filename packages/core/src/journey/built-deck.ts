/*
 * The built deck's page (/build/deck), from the press of Build on, as one state. The deck itself is the built draft
 * (`draft.ts`), which also says whether a build's answer is still wanted; this is what the draft doesn't hold. `Request` is
 * what the build was asked for, `Build` the deck that came of it.
 */

export type BuiltPage<Request> =
  /** No build made or brought back yet. The page looks for one in the browser. */
  | { status: 'none' }
  | { status: 'building'; request: Request }
  | { status: 'failed'; request: Request; message: string }
  /** `seen`: it has been on screen before (kept in the browser, or left for its round), so its popups are done with. */
  | { status: 'ready'; seen: boolean };

export type BuiltPageAction<Request> =
  | { type: 'asked'; request: Request }
  /** The answer to the build last asked for: an older one's is not sent here. */
  | { type: 'built' }
  | { type: 'failed'; message: string }
  /** The build this browser kept is back. */
  | { type: 'restored' }
  /** Fix Now put cards in. */
  | { type: 'improved' }
  /** The player went on into its round. */
  | { type: 'wentOn' };

export const NO_BUILT_PAGE = { status: 'none' } as const satisfies BuiltPage<never>;

export function builtPageReducer<Request>(state: BuiltPage<Request>, action: BuiltPageAction<Request>): BuiltPage<Request> {
  switch (action.type) {
    case 'asked':
      return { status: 'building', request: action.request };
    case 'built':
      return state.status === 'building' ? { status: 'ready', seen: false } : state;
    case 'failed':
      return state.status === 'building' ? { status: 'failed', request: state.request, message: action.message } : state;
    case 'restored':
      return { status: 'ready', seen: true };
    case 'improved':
      return state.status === 'ready' ? { status: 'ready', seen: false } : state;
    case 'wentOn':
      return state.status === 'ready' ? { status: 'ready', seen: true } : state;
  }
}

/** The page with the deck it shows, as everything outside reads it. */
export type BuiltDeck<Request, Build extends { request: Request }> =
  | Exclude<BuiltPage<Request>, { status: 'ready' }>
  | {
      status: 'ready';
      seen: boolean;
      /** The same object while the deck and its answers are the same. */
      build: Build;
    };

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
  state: Exclude<BuiltDeck<Request, Build>, { status: 'none' }>,
): Request;
export function builtRequest<Request, Build extends { request: Request }>(state: BuiltDeck<Request, Build>): Request | null;
export function builtRequest<Request, Build extends { request: Request }>(state: BuiltDeck<Request, Build>): Request | null {
  if (state.status === 'none') return null;
  return state.status === 'ready' ? state.build.request : state.request;
}
