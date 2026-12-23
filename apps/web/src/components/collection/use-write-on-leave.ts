"use client";

import { useEffect, useRef } from "react";

/**
 * Leaving the page writes whatever was still waiting: on another route the editor unmounts; a reload or a closed tab
 * hides the page first, which is the last moment a write can still start. `unsaved` says whether anything is waiting or
 * still being written.
 */
export function useWriteOnLeave(flush: () => void, unsaved: () => boolean) {
  const latest = useRef({ flush, unsaved });
  useEffect(() => {
    latest.current = { flush, unsaved };
  });

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") latest.current.flush();
    };
    const onPageHide = () => latest.current.flush();
    // A write started this late can still be cut off as the page goes, so a change still waiting asks first.
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!latest.current.unsaved()) return;
      e.preventDefault();
      latest.current.flush();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      // The latest flush, not the one this effect started with.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      latest.current.flush();
    };
  }, []);
}
