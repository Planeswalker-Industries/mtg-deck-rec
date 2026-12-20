import type { ReactNode } from "react";
import { Sheet } from "@/components/ui/sheet";
import { SECTION_TITLE } from "@/lib/constants";

/**
 * What a deck tool page (Build, Upgrade) does, in a few plain paragraphs on its own sheet under the tool. Server
 * rendered and always open, so search engines read it with the page (T154); the tool above it stays terse.
 */
export function ToolAbout({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <Sheet aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className={SECTION_TITLE}>
        {title}
      </h2>
      <div className="flex max-w-prose flex-col gap-3 text-base text-muted-foreground">{children}</div>
    </Sheet>
  );
}
