"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { CircleAlert, CircleCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Toast, ToastRegion } from "@/components/ui/toast";

/** Long enough to read a line and press Undo; an error stays until it is dismissed. */
const NOTICE_MS = 6000;

interface Notice {
  id: number;
  text: string;
  error?: boolean;
  undo?: () => void;
}

const NoticeContext = createContext<(notice: Omit<Notice, "id">) => void>(() => {});

/** Says what an action did, from wherever it was taken, with Undo where it can be taken back. */
export const useNotice = () => useContext(NoticeContext);

export function Notices({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const say = useCallback((next: Omit<Notice, "id">) => setNotice((was) => ({ ...next, id: (was?.id ?? 0) + 1 })), []);
  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  const Icon = notice?.error ? CircleAlert : CircleCheck;

  return (
    <NoticeContext value={useMemo(() => say, [say])}>
      {children}
      <ToastRegion className="max-lg:bottom-20">
        {notice && (
          <Toast
            key={notice.id}
            error={notice.error ?? false}
            icon={<Icon aria-hidden className={notice.error ? "size-4 text-destructive" : "size-4 text-success"} />}
            action={
              notice.undo ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="lg"
                  onClick={() => {
                    notice.undo?.();
                    setNotice(null);
                  }}
                >
                  Undo
                </Button>
              ) : notice.error ? (
                <Button type="button" variant="ghost" size="lg" onClick={() => setNotice(null)}>
                  Dismiss
                </Button>
              ) : undefined
            }
          >
            {notice.text}
          </Toast>
        )}
      </ToastRegion>
    </NoticeContext>
  );
}
