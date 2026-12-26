"use client";

import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { CircleCheck, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorText } from "@/components/ui/error-text";
import { Input } from "@/components/ui/input";
import { adminApi } from "./api";

/** The longest path the form takes, as the server does: Next.js refuses longer. */
const MAX_PATH_CHARS = 1024;

function useRevalidate() {
  return useMutation({ mutationFn: (path: string) => adminApi.revalidatePage(path) });
}

function Outcome({ revalidate }: { revalidate: ReturnType<typeof useRevalidate> }) {
  if (revalidate.isError) return <ErrorText>{revalidate.error.message}</ErrorText>;
  if (!revalidate.isSuccess) return null;
  return (
    <span role="status" className="flex items-center gap-1 text-sm font-semibold text-success">
      <CircleCheck aria-hidden className="size-4 shrink-0" />
      {`${revalidate.data.path} renders afresh on its next visit`}
    </span>
  );
}

/** Marks one page's cached render stale, so its next visit renders it afresh: for a report about a page showing old data. */
export function RevalidateButton({ path }: { path: string }) {
  const revalidate = useRevalidate();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="lg" disabled={revalidate.isPending} onClick={() => revalidate.mutate(path)}>
        <RefreshCw aria-hidden className="size-4" />
        Refresh its page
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
          placeholder="/commander/atraxa-praetors-voice"
          value={path}
          maxLength={MAX_PATH_CHARS}
          onChange={(e) => {
            revalidate.reset();
            setPath(e.target.value);
          }}
          className="max-w-md min-w-0 flex-1 font-mono sm:h-9"
        />
        <Button type="submit" variant="outline" size="lg" disabled={revalidate.isPending || path.trim() === ""}>
          <RefreshCw aria-hidden className="size-4" />
          Refresh page
        </Button>
      </div>
      <Outcome revalidate={revalidate} />
    </form>
  );
}
