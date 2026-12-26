import { useEffect, useState } from "react";

/** True once `waiting` has lasted `ms`: a placeholder held for an answer that never comes is given up then. */
export function useGaveUp(waiting: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setLate(true), ms);
    return () => window.clearTimeout(timer);
  }, [waiting, ms]);
  return waiting && late;
}
