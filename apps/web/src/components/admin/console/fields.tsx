"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { Search } from "lucide-react";
import { cn } from "cn";
import { Input } from "@/components/ui/input";
import { NATIVE_SELECT } from "@/lib/constants";

/** Typing waits this long before asking, so a word is one request (and one audit row) rather than one per letter. */
const SEARCH_DEBOUNCE_MS = 350;

/** A filter as a select, named for screen readers; its first option says what no filter shows. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
      className={cn(NATIVE_SELECT, "max-w-full min-w-0", className)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** A search box that asks once the typing pauses. */
export function SearchBox({
  label,
  placeholder,
  value,
  onSearch,
  maxLength,
  className,
}: {
  label: string;
  placeholder: string;
  value: string;
  onSearch: (text: string) => void;
  maxLength?: number;
  className?: string;
}) {
  const [text, setText] = useState(value);
  const [settled, setSettled] = useState(value);
  // The list was changed from elsewhere (Back, a cleared filter): the box follows it.
  if (settled !== value) {
    setSettled(value);
    setText(value);
  }
  const send = useEffectEvent(() => {
    if (text.trim() === value) return;
    setSettled(text.trim());
    onSearch(text.trim());
  });
  useEffect(() => {
    const timer = setTimeout(() => send(), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  return (
    <div className={cn("relative min-w-0 grow basis-48 sm:max-w-72", className)}>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={text}
        maxLength={maxLength}
        onChange={(e) => setText(e.target.value)}
        className="pl-9 sm:h-9"
      />
    </div>
  );
}
