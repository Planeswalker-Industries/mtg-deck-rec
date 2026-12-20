"use client";

import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { notePlateRender, plateMotionBusy, settlePlateMotion, subscribePlateMotion } from "./plate-motion";

/**
 * A list of card plates that filters or sorts in place. Inside one, a plate the filter hides is erased where it stood
 * (its painting run backwards), and the plates that stay slide to their new places (`plate-motion`). Outside one, plates
 * simply come and go.
 */
export class PlateScopeState {
  private state: "active" | "inactive" | "gone" = "active";

  constructor(private readonly parent: PlateScopeState | null) {}

  set(state: "active" | "inactive" | "gone") {
    this.state = state;
  }

  /**
   * Whether a plate that left this scope may be erased: yes while it is active; no while it is switched off (a closed
   * group, the image view); and when the scope itself went with the plate (a group a filter emptied), its parent's say.
   */
  allowsExit(): boolean {
    if (this.state === "inactive") return false;
    if (this.state === "gone") return this.parent?.allowsExit() ?? false;
    return this.parent?.isOn() ?? true;
  }

  /** Not switched off here or above (an open group in a list shown as images is still off). */
  private isOn(): boolean {
    return this.state !== "inactive" && (this.parent?.isOn() ?? true);
  }
}

export const PlateScopeContext = createContext<PlateScopeState | null>(null);

/**
 * Marks a filtered or sorted list of plates. `active` false switches the motion off without unmounting (the list shows
 * as images, or its group is closed), so plates leaving then aren't erased over whatever replaces them.
 */
export function PlateScope({ active = true, children }: { active?: boolean; children: ReactNode }) {
  const parent = useContext(PlateScopeContext);
  const [scope] = useState(() => new PlateScopeState(parent));
  // The list is about to change: note where every plate stands before React touches the page.
  if (active) notePlateRender();

  useLayoutEffect(() => {
    scope.set(active ? "active" : "inactive");
    return () => scope.set("gone");
  }, [scope, active]);
  // Every commit of the list: ease whatever changed shape in it.
  useLayoutEffect(() => {
    settlePlateMotion();
  });

  return <PlateScopeContext value={scope}>{children}</PlateScopeContext>;
}

/**
 * True while plates are erasing or a list is easing into its new shape (about a second after a filter change). A
 * control that changes a list's shape (a group's heading, Expand all) waits it out rather than move the list under
 * the brush.
 */
export function usePlateMotionBusy(): boolean {
  return useSyncExternalStore(subscribePlateMotion, plateMotionBusy, () => false);
}
