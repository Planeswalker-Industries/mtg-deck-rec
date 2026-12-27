"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * The left page's own window (owner, 2026-12-27): it stays put while the right page is read, and one taller than the
 * window scrolls by itself, stopping at its ends. Its height leaves out what stands over the book, so its last line is on
 * screen before the page has scrolled at all.
 */
export function BookLeft({ children }: { children: ReactNode }) {
  const page = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = page.current;
    const inner = content.current;
    const column = el?.parentElement;
    if (!el || !inner || !column) return;
    const measure = () => {
      el.style.setProperty("--book-top", `${Math.round(column.getBoundingClientRect().top + window.scrollY)}px`);
      // Only a page that scrolls keeps the wheel to itself: over one that fits, the window scrolls as anywhere else.
      el.toggleAttribute("data-scrolls", el.scrollHeight > el.clientHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    // The body for what comes and goes over the book (the news line).
    for (const target of [el, inner, document.body]) observer.observe(target);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={page}
      className="lg:sticky lg:top-0 lg:max-h-[calc(100dvh-var(--book-top,6rem))] lg:overflow-x-hidden lg:overflow-y-auto lg:[scrollbar-color:var(--brass-deep)_transparent] lg:[scrollbar-width:thin] lg:data-scrolls:overscroll-contain"
    >
      <div ref={content} className="flex flex-col gap-6 lg:gap-0">
        {children}
      </div>
    </div>
  );
}
