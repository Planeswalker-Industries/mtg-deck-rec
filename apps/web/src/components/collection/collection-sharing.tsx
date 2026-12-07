"use client";

import { useEffect, useState } from "react";
import type { CollectionSharing } from "@mtg/core/contract";
import { getApis } from "@/lib/api/client";

const shareUrl = (code: string) => `${window.location.origin}/collection/${code}`;

/**
 * The owner's sharing state for their collection: whether its link works, turning it on or off, and copying it. The
 * settings menu shows it. A collection kept in this browser has no copy on the server to share (`available` false).
 * Turning it on or off moves at once and goes back if saving fails.
 */
export function useCollectionSharing(where: "browser" | "account") {
  const [sharing, setSharing] = useState<CollectionSharing | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (where !== "account") return;
    let active = true;
    void getApis()
      .actions.getMyCollectionSharing()
      .then((result) => {
        if (!active) return;
        // Unreadable, the switch stays off and disabled: nothing claims the collection is shared when it may not be.
        if (result.ok) setSharing(result.data);
        setLoaded(result.ok);
      });
    return () => {
      active = false;
    };
  }, [where]);

  /** Turns the link on or off; returns an error message, or null. */
  async function setShared(next: boolean): Promise<string | null> {
    const before = sharing;
    setSharing({ code: sharing?.code ?? "", shared: next });
    setSaving(true);
    const result = await getApis().actions.setCollectionSharing({ shared: next });
    setSaving(false);
    if (result.ok) {
      setSharing(result.data);
      return null;
    }
    setSharing(before);
    return result.error.message;
  }

  /** Copies the link; false when the clipboard refused it (an insecure origin, a denied permission). */
  async function copyLink(): Promise<boolean> {
    if (!sharing?.code) return false;
    try {
      await navigator.clipboard.writeText(shareUrl(sharing.code));
      return true;
    } catch {
      return false;
    }
  }

  return { available: where === "account", loaded, saving, shared: sharing?.shared === true, setShared, copyLink };
}

export type CollectionSharingState = ReturnType<typeof useCollectionSharing>;
