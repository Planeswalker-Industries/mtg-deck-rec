"use client";

import { useCallback, useRef, useState } from "react";

/**
 * A reducer whose state a handler can read back at once: what it has just sent, or what changed while it waited for a
 * request. `useReducer` shows a handler only the state of the render it was made in. `now` is for handlers and effects;
 * what is drawn reads `state`.
 */
export function useLiveReducer<State, Action>(reducer: (state: State, action: Action) => State, initial: State) {
  const [state, setState] = useState(initial);
  const latest = useRef(initial);

  function send(action: Action): State {
    latest.current = reducer(latest.current, action);
    setState(latest.current);
    return latest.current;
  }

  const now = useCallback(() => latest.current, []);

  return { state, now, send };
}
