"use client";

import { useEffect, useRef, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CircleCheck } from "lucide-react";
import { Toast, ToastRegion } from "@/components/ui/toast";
import { TEXT_LINK } from "@/lib/constants";

/** How long the toast stays: long enough to read one short line and reach its link. */
const BUILT_COPY_TOAST_MS = 4000;

/**
 * Says so once when Assemble's BUILT! has just made this deck (another player's, copied and marked built) and opened
 * it with `?built=copy`. The param goes at once, so a reload doesn't repeat it; the toast stays for its own time.
 */
export function BuiltCopyToast({ show, deckPath }: { show: boolean; deckPath: string }) {
  const router = useRouter();
  const [shown, setShown] = useState(show);
  // Drop the param once. Its own effect: the replace re-renders the page with `show` false, which mustn't end the timer.
  const cleared = useRef(false);
  useEffect(() => {
    if (!show || cleared.current) return;
    cleared.current = true;
    router.replace(deckPath as Route, { scroll: false });
  }, [show, deckPath, router]);

  useEffect(() => {
    if (!shown) return;
    const timer = window.setTimeout(() => setShown(false), BUILT_COPY_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  return (
    <ToastRegion>
      {shown && (
        <Toast icon={<CircleCheck aria-hidden className="size-4 shrink-0 text-success" />}>
          BUILT! This copy is in{" "}
          <Link href="/decks" className={TEXT_LINK}>
            My Decks
          </Link>
          .
        </Toast>
      )}
    </ToastRegion>
  );
}
