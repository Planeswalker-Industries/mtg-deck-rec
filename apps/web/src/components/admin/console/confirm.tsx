"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorText } from "@/components/ui/error-text";

/** Asks before something that others will feel: what it is, what it does, and the one button that does it. */
export function Confirm({
  open,
  onClose,
  title,
  description,
  action,
  onConfirm,
  pending = false,
  error,
  destructive = false,
  cancel = "Cancel",
  disabled = false,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: ReactNode;
  action: string;
  onConfirm: () => void;
  pending?: boolean;
  error?: string | null | undefined;
  destructive?: boolean;
  cancel?: string;
  disabled?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent {...(className ? { className } : {})}>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!disabled && !pending) onConfirm();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {children}
          {error && <ErrorText>{error}</ErrorText>}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" size="lg">
                {cancel}
              </Button>
            </DialogClose>
            <Button type="submit" size="lg" variant={destructive ? "destructive" : "default"} disabled={disabled || pending}>
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
