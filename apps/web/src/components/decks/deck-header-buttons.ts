import { cn } from "cn";
import { buttonVariants } from "@/components/ui/button";

/**
 * Edit and Upgrade in the saved deck header: always the quiet espresso outline (owner, 2026-12-03). One seal per state,
 * and every state has its lead elsewhere: Assemble, the header's seal when every card is owned, or Build/Buy in the
 * shopping list below.
 */
export const HEADER_SECONDARY = cn(buttonVariants({ size: "sm", variant: "outline" }), "bg-background/70");
