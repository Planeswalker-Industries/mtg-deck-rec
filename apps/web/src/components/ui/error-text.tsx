import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { cn } from "cn";

/**
 * A one-line error under a control: red, with an icon, so it never relies on colour alone. Errors that need a heading
 * use `Alert variant="destructive"` instead. Lists of deck issues use it for the issues that are errors (a companion's).
 */
export function ErrorText({
  children,
  as: Tag = "p",
  alert = true,
  className,
  id,
}: {
  children: ReactNode;
  /** `li` in a list of issues. */
  as?: "p" | "li";
  /** Announced when it appears. Off in a list of standing issues, which would otherwise all be read out at once. */
  alert?: boolean;
  className?: string;
  /** For the control it explains to point at (`aria-describedby`). */
  id?: string;
}) {
  return (
    <Tag id={id} role={alert ? "alert" : undefined} className={cn("flex items-start gap-1.5 text-sm text-destructive", className)}>
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{children}</span>
    </Tag>
  );
}
