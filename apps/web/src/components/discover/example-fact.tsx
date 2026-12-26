import type { ReactNode } from "react";

/** One of the example's facts, what a collection got for nothing: the number at the page's largest, what it counts under it. */
export function ExampleFact({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="flex flex-col-reverse justify-end gap-1">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="font-mono text-2xl leading-tight whitespace-nowrap sm:text-3xl">{value}</dd>
    </div>
  );
}

/** "99 of 99": the word and its spaces in the body face, since mono spaces would crowd the next fact on a phone. */
export function FilledValue({ filled, slots }: { filled: number; slots: number }) {
  return (
    <>
      {filled}
      <span className="mx-1 font-sans text-base"> of </span>
      {slots}
    </>
  );
}
