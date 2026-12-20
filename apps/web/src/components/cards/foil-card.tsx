"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { Finish } from "@mtg/core/contract";
import styles from "./foil-card.module.css";

export function FoilCard({
  finish,
  interactive = false,
  children,
}: {
  finish: Finish | undefined;
  interactive?: boolean;
  children: ReactNode;
}) {
  if (!finish || finish === "nonfoil") return children;
  if (interactive) return <TiltingCard finish={finish}>{children}</TiltingCard>;
  return (
    <div className={styles.surface} data-finish={finish}>
      {children}
    </div>
  );
}

/** Only a preview listens to the window. A collection can have thousands of pockets. */
function TiltingCard({ finish, children }: { finish: Finish; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const card = ref.current!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    function reset() {
      cancelAnimationFrame(frame);
      card.style.removeProperty("--foil-x");
      card.style.removeProperty("--foil-y");
    }
    function move(e: PointerEvent) {
      if (!e.isPrimary || reduce.matches || (e.pointerType !== "mouse" && !e.buttons)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // Viewport coordinates keep the reflection steady as the card's bounds change.
        card.style.setProperty("--foil-x", String((2 * e.clientX) / window.innerWidth - 1));
        card.style.setProperty("--foil-y", String((2 * e.clientY) / window.innerHeight - 1));
      });
    }
    function release(e: PointerEvent) {
      if (e.isPrimary && e.pointerType !== "mouse") reset();
    }
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", reset, true);
    window.addEventListener("blur", reset);
    reduce.addEventListener("change", reset);
    return () => {
      reset();
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", reset, true);
      window.removeEventListener("blur", reset);
      reduce.removeEventListener("change", reset);
    };
  }, []);
  return (
    <div ref={ref} data-finish={finish} className={styles.surface + " " + styles.tilt}>
      {children}
    </div>
  );
}
