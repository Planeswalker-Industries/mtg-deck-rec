"use client";

import { useEffect, useState } from "react";

/** Typing waits this long before it counts, so a word is one request rather than one per letter. */
const SETTLE_MS = 250;

/** A value once it has stopped changing. */
export function useSettled<T>(value: T): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}
