"use client";

import { HintLabel } from "@/components/ui/hint-label";
import { Switch } from "@/components/ui/switch";
import { setCardAnimationsEnabled, useCardAnimations } from "@/lib/card-animations";

const HELP =
  "Cards turn over as they load, and list cards are drawn in with a brush and erased when filtered out. Turn it off to show and hide them at once, on this device.";

/**
 * The account page's one switch for card animations on this device: a dealt card turning over and a card plate painting
 * in or erasing. Nothing else that moves is affected. The label opens what it does; only the switch flips it.
 */
export function CardAnimationsToggle() {
  const on = useCardAnimations();
  return (
    <div className="flex min-h-11 items-center gap-3">
      <HintLabel title="Card animations" explanation={HELP}>
        Card animations
        <span className="sr-only">: What this does</span>
      </HintLabel>
      <Switch
        id="card-animations"
        aria-label="Card animations"
        // The switch's own hit area, 44 px tall; the gap keeps it clear of the label's.
        className="after:-inset-y-3.5"
        checked={on}
        onCheckedChange={setCardAnimationsEnabled}
      />
    </div>
  );
}
