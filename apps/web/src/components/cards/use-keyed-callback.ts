"use client";

import { useLayoutEffect, useRef, useState } from "react";

/**
 * One stable callback per key that always calls the latest `fn(key)`: for a long list of memoised plates (`CardPlate`),
 * whose `onSelect` or `printings` would otherwise be a new closure on every render and re-render every plate.
 */
export function useKeyedCallback<K, R>(fn: (key: K) => R): (key: K) => () => R {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  const [forKey] = useState(() => {
    // An object key (a collection item, replaced on every edit) is held weakly, so the old one and its callback can go.
    const byObject = new WeakMap<object, () => R>();
    const byValue = new Map<K, () => R>();
    return (key: K) => {
      const isObject = typeof key === "object" && key !== null;
      let callback = isObject ? byObject.get(key) : byValue.get(key);
      if (!callback) {
        callback = () => latest.current(key);
        if (isObject) byObject.set(key, callback);
        else byValue.set(key, callback);
      }
      return callback;
    };
  });
  return forKey;
}
