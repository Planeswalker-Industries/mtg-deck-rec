import { KARSTEN_ARTICLE_URL } from "@mtg/core/journey";
import { CircleHelp } from "lucide-react";
import { cn } from "cn";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { PHONE_HIT_AREA, TEXT_LINK } from "@/lib/constants";

/** What the colour estimate and the casting chances rest on, behind a (?): Review's and Deck stats'. */
export function ColoursHelp({ size = "icon-lg", className }: Pick<ComponentProps<typeof Button>, "size" | "className">) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size={size} className={className} aria-label="About the colour estimate">
          <CircleHelp aria-hidden />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Colour estimate</DialogTitle>
          <DialogDescription>
            Sources needed come from Frank Karsten&apos;s 2022 tables for 99-card decks. Odds assume you keep a 7-card hand with 2 to 5
            lands and draw on turn one. Mana rocks, dorks and ramp count partly, as he counts them.
          </DialogDescription>
        </DialogHeader>
        <a href={KARSTEN_ARTICLE_URL} target="_blank" rel="noreferrer" className={cn(TEXT_LINK, PHONE_HIT_AREA, "self-start text-sm")}>
          Karsten&apos;s article
        </a>
      </DialogContent>
    </Dialog>
  );
}
