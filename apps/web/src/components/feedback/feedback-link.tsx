"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";
import { TEXT_LINK } from "@/lib/constants";
import { FEEDBACK_LINK_REL, feedbackHref } from "@/lib/feedback";

/**
 * "Send feedback" for the site footer, carrying the page it was pressed on. The path is request data on dynamic
 * routes, so until it resolves the link goes to the form without one.
 */
export function FeedbackLink() {
  return (
    <Suspense fallback={<Shown href="/feedback" />}>
      <AtPath />
    </Suspense>
  );
}

function AtPath() {
  const pathname = usePathname();
  // The form's own page has nothing to report about itself.
  return <Shown href={pathname === "/feedback" ? "/feedback" : feedbackHref(pathname)} />;
}

function Shown({ href }: { href: string }) {
  // No prefetch: the footer is on every page, and each would fetch the form at that page's own address.
  return (
    <Link href={href as `/feedback?from=${string}`} rel={FEEDBACK_LINK_REL} prefetch={false} className={TEXT_LINK}>
      Send feedback
    </Link>
  );
}
