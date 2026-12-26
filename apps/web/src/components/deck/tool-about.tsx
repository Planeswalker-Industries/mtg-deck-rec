import { ChevronDown } from "lucide-react";
import { Sheet } from "@/components/ui/sheet";
import { FOCUS_RING, SECTION_TITLE } from "@/lib/constants";

/**
 * What a deck tool page (Build, Upgrade) does, in a few short lines on a one-row sheet under its start screen, closed
 * until opened. Server rendered, so search engines read the lines with the page even while closed (T154). `DeckTool`
 * takes it off once there is a deck: under a round it reads as a second docked bar (owner, 2026-12-26).
 */
export function ToolAbout({ id, title, lines }: { id: string; title: string; lines: readonly string[] }) {
  return (
    <Sheet padding="bar" aria-labelledby={id}>
      <details className="group">
        <summary
          className={`${FOCUS_RING} flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-lg text-primary [&::-webkit-details-marker]:hidden`}
        >
          <h2 id={id} className={`${SECTION_TITLE} text-foreground`}>
            {title}
          </h2>
          <ChevronDown aria-hidden className="size-5 shrink-0 transition-transform group-open:rotate-180" />
        </summary>
        <ul className="max-w-prose list-disc space-y-1 pt-1 pb-2 pl-5 text-base text-muted-foreground">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </details>
    </Sheet>
  );
}
