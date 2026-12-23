"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  guideAdvice,
  importSourceName,
  importSources,
  linkAdvice,
  type ImportAdvice,
  type ImportKind,
  type ImportSource,
} from "@/lib/import-guides";

const WHERE_FROM = "Where is it from?";

/**
 * A deck or collection box (`children`) with its label, a "Where is it from?" list beside the label, and under the box
 * how to export from the site picked there or from the one a pasted link names. Everything is answered in the browser.
 *
 * The caller keeps the text: `linkAdvice(text, kind)` tells it that the box holds a link it can't submit.
 */
export function ImportGuide({
  kind,
  label,
  htmlFor,
  text,
  disabled = false,
  children,
}: {
  kind: ImportKind;
  label: string;
  /** The field the label names, while it is on screen. */
  htmlFor?: string | undefined;
  /** What the box holds. */
  text: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  /** The site picked, and the text it was picked over: once the box changes, the steps have done their job. */
  const [picked, setPicked] = useState<{ source: ImportSource; text: string } | null>(null);
  const source = picked?.text === text ? picked.source : null;
  const refused = linkAdvice(text, kind);
  const advice = source ? guideAdvice(kind, source) : refused;
  const sources = importSources(kind);
  const shown = source ?? refused?.site;

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={htmlFor} className="font-semibold">
          {label}
        </Label>
        <Select
          value={shown && sources.includes(shown) ? shown : ""}
          onValueChange={(value) => setPicked({ source: value as ImportSource, text })}
          disabled={disabled}
        >
          <SelectTrigger aria-label={WHERE_FROM} size="sm">
            <SelectValue placeholder={WHERE_FROM} />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            {sources.map((option) => (
              <SelectItem key={option} value={option} className="max-sm:min-h-11">
                {importSourceName(option)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {children}
      {advice && <Advice advice={advice} />}
    </>
  );
}

function Advice({ advice: { title, steps, note, goTo } }: { advice: ImportAdvice }) {
  const pathname = usePathname();
  return (
    <Alert>
      <AlertTitle className="font-semibold">{title}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        {steps.length === 1 ? (
          <span>{steps[0]}</span>
        ) : (
          <ol className="flex list-decimal flex-col gap-1 pl-5">
            {steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        )}
        {note && <span>{note}</span>}
        {goTo && (
          <Link
            href={(goTo.comesBack ? `${goTo.href}?next=${encodeURIComponent(pathname)}` : goTo.href) as Route}
            className={buttonVariants({ size: "sm", variant: "outline", className: "no-underline!" })}
          >
            {goTo.label}
          </Link>
        )}
      </AlertDescription>
    </Alert>
  );
}
