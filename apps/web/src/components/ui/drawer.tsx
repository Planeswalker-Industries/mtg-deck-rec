"use client";

import * as React from "react";
import { cn } from "cn";
import { Dialog as DrawerPrimitive } from "radix-ui";

import { Button } from "@/components/ui/button";
import { useCloseOnBack } from "@/lib/close-on-back";
import { SECTION_TITLE } from "@/lib/constants";
import { XIcon } from "lucide-react";

/**
 * A drawer: a panel of raised paper that slides in over the page (Radix Dialog). `side="bottom"` is the phone tray, a
 * centred column at most `max-w-xl` wide; callers add their padding and height cap only.
 *
 * `closeOnBack`: the browser's Back button closes the drawer instead of leaving the page. For card previews and panels
 * like Deck stats, and a sheet that goes on to another page by `leaveSheet`; not for drawers that hold links (see
 * `useCloseOnBack`).
 */
function Drawer({
  closeOnBack = false,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Root> & { closeOnBack?: boolean }) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const open = openProp ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  useCloseOnBack(closeOnBack && open, () => setOpen(false));
  return <DrawerPrimitive.Root data-slot="drawer" open={open} onOpenChange={setOpen} {...props} />;
}

function DrawerTrigger({ ...props }: React.ComponentProps<typeof DrawerPrimitive.Trigger>) {
  return <DrawerPrimitive.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerClose({ ...props }: React.ComponentProps<typeof DrawerPrimitive.Close>) {
  return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />;
}

function DrawerPortal({ ...props }: React.ComponentProps<typeof DrawerPrimitive.Portal>) {
  return <DrawerPrimitive.Portal data-slot="drawer-portal" {...props} />;
}

function DrawerOverlay({ className, ...props }: React.ComponentProps<typeof DrawerPrimitive.Overlay>) {
  return (
    <DrawerPrimitive.Overlay
      data-slot="drawer-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-(--scrim) duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className,
      )}
      {...props}
    />
  );
}

/** The phone tray's shape, as plain classes so a caller's own height cap, overflow or gap replaces them. */
const BOTTOM_TRAY = "mx-auto max-h-[92dvh] w-full max-w-xl gap-0 overflow-y-auto";
/** Raised paper's look: the popover fill. */
const RAISED = "bg-sleeve";
/**
 * A sheet's look: the sheet's own paper (`paper-ground`, a background that scrolls with the content,
 * not the `sheet` utility's layer, which a scrolling drawer would leave behind), framed in 2px of brass like an
 * `ArtPlate` on every edge that faces the page (a phone tray's sides meet the screen's edge, so they stay bare).
 */
const PAPER =
  "paper-ground border-brass data-[side=bottom]:border-t-2 data-[side=bottom]:sm:border-x-2 data-[side=left]:border-r-2 data-[side=right]:border-l-2 data-[side=top]:border-b-2";

/**
 * `paper`: the drawer reads as a sheet of the page (the sheet's paper, a brass frame) rather than raised paper, for a
 * drawer that carries a page's own step, as the deck lookup's.
 *
 * `below`: a top drawer that hangs from this many px down the window instead of its top edge, so it slides out from
 * beneath the site header rather than over it. The scrim starts there too, and the drawer is clipped at that line.
 */
function DrawerContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  paper = false,
  below,
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Content> & {
  side?: "top" | "right" | "bottom" | "left";
  showCloseButton?: boolean;
  paper?: boolean;
  below?: number | undefined;
}) {
  const hung = side === "top" && below !== undefined;
  const content = (
    <DrawerPrimitive.Content
      data-slot="drawer-content"
      data-side={side}
      className={cn(
        "fixed z-50 flex flex-col gap-4 border-seam bg-clip-padding text-sm text-popover-foreground shadow-lift transition duration-200 ease-in-out data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-[side=bottom]:data-open:slide-in-from-bottom-10 data-[side=left]:data-open:slide-in-from-left-10 data-[side=right]:data-open:slide-in-from-right-10 data-[side=top]:data-open:slide-in-from-top-10 data-closed:animate-out data-closed:fade-out-0 data-[side=bottom]:data-closed:slide-out-to-bottom-10 data-[side=left]:data-closed:slide-out-to-left-10 data-[side=right]:data-closed:slide-out-to-right-10 data-[side=top]:data-closed:slide-out-to-top-10",
        side === "bottom" && BOTTOM_TRAY,
        paper ? PAPER : RAISED,
        // Inside the clip box below, which is fixed itself: a fixed drawer would escape its clipping.
        hung && "pointer-events-auto absolute",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DrawerPrimitive.Close data-slot="drawer-close" asChild>
          {/* 44 px on phones, about the same centre as the small one from sm. */}
          <Button variant="ghost" className="absolute top-3 right-3 max-sm:top-1 max-sm:right-1 max-sm:size-11" size="icon-sm">
            <XIcon />
            <span className="sr-only">Close</span>
          </Button>
        </DrawerPrimitive.Close>
      )}
    </DrawerPrimitive.Content>
  );
  return (
    <DrawerPortal>
      <DrawerOverlay style={hung ? { top: below } : undefined} />
      {hung ? (
        // The line the drawer hangs from: it slides in from above it, unseen until it passes under it. Clicks between
        // the drawer and the box's edges fall through to the scrim, which closes it.
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-50 overflow-hidden" style={{ top: below }}>
          {content}
        </div>
      ) : (
        content
      )}
    </DrawerPortal>
  );
}

function DrawerHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="drawer-header" className={cn("flex flex-col gap-0.5 p-4", className)} {...props} />;
}

function DrawerFooter({ className, ...props }: React.ComponentProps<"div">) {
  // Every answer is a 44 px target on phones, whatever size its button asked for.
  return (
    <div
      data-slot="drawer-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4 max-sm:[&>a]:min-h-11 max-sm:[&>button]:min-h-11", className)}
      {...props}
    />
  );
}

function DrawerTitle({ className, ...props }: React.ComponentProps<typeof DrawerPrimitive.Title>) {
  return <DrawerPrimitive.Title data-slot="drawer-title" className={cn(SECTION_TITLE, "text-foreground", className)} {...props} />;
}

function DrawerDescription({ className, ...props }: React.ComponentProps<typeof DrawerPrimitive.Description>) {
  return (
    <DrawerPrimitive.Description data-slot="drawer-description" className={cn("text-sm text-muted-foreground", className)} {...props} />
  );
}

export { Drawer, DrawerTrigger, DrawerClose, DrawerContent, DrawerHeader, DrawerFooter, DrawerTitle, DrawerDescription };
