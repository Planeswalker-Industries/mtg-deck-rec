"use client";

import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { useDataProvider } from "react-admin";
import { CircleCheck, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import type { AdminDataProvider } from "./data-provider";

/** The longest path the form takes, as the server does: Next.js refuses longer. */
const MAX_PATH_CHARS = 1024;

function useRevalidate() {
  const dataProvider = useDataProvider<AdminDataProvider>();
  return useMutation({ mutationFn: (path: string) => dataProvider.revalidatePage(path) });
}

function Outcome({ revalidate }: { revalidate: ReturnType<typeof useRevalidate> }) {
  if (revalidate.isError) return <ErrorText>{revalidate.error.message}</ErrorText>;
  if (!revalidate.isSuccess) return null;
  return (
    <span role="status" className="flex items-center gap-1 text-sm font-semibold text-success">
      <CircleCheck aria-hidden className="size-4 shrink-0" />
      {`Refreshed: ${revalidate.data.path} renders afresh on its next visit`}
    </span>
  );
}

/** Marks one page's cached render stale, so its next visit renders it afresh: for a report about a page showing old data. */
export function RevalidateButton({ path }: { path: string }) {
  const revalidate = useRevalidate();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        className="h-11 gap-1.5 px-3 sm:h-9"
        disabled={revalidate.isPending}
        onClick={() => revalidate.mutate(path)}
      >
        <RefreshCw aria-hidden className="size-4" />
        Refresh this page&apos;s cache
      </Button>
      <Outcome revalidate={revalidate} />
    </div>
  );
}

/** The same for any path typed in. */
export function RevalidateForm() {
  const revalidate = useRevalidate();
  const [path, setPath] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    revalidate.mutate(path);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Page path"
          placeholder="/commanders/atraxa-praetors-voice"
          value={path}
          maxLength={MAX_PATH_CHARS}
          onChange={(e) => {
            revalidate.reset();
            setPath(e.target.value);
          }}
          className="h-11 max-w-md min-w-0 flex-1 bg-sleeve font-mono text-base sm:h-9 sm:text-sm"
        />
        <Button type="submit" variant="outline" className="h-11 gap-1.5 px-3 sm:h-9" disabled={revalidate.isPending || path.trim() === ""}>
          <RefreshCw aria-hidden className="size-4" />
          Refresh page
        </Button>
      </div>
      <Outcome revalidate={revalidate} />
    </form>
  );
}
