"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useRef, type RefObject, type ReactElement, type ReactNode } from "react";
import { cn } from "../cn";
import { Button, IconButton } from "./button";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  restoreFocus?: () => void;
  initialFocus?: RefObject<HTMLElement | null>;
  trigger?: ReactElement;
  variant?: "default" | "destructive";
  cancelLabel?: string;
  closeLabel?: string;
  confirm?: { label: string; onConfirm: () => void; disabled?: boolean };
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  restoreFocus,
  initialFocus,
  trigger,
  variant,
  cancelLabel = "Cancel",
  closeLabel = "Close",
  confirm,
}: DialogProps) {
  const scope = useRef<HTMLSpanElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const styled = variant != null || confirm != null;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <span hidden ref={scope} />
      {trigger && <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn("fixed inset-0", styled ? "z-50 bg-surface-overlay" : "bg-black/60")}
        />
        <DialogPrimitive.Content
          ref={content}
          {...(description ? {} : { "aria-describedby": undefined })}
          className={cn(
            "ui-dialog overflow-anywhere min-w-0 overflow-x-clip border border-line p-ui-20 text-text-primary",
            styled
              ? "z-50 w-[min(372px,calc(100%-2rem))] rounded-12 bg-surface-raised shadow-ui-overlay"
              : "w-[min(28rem,calc(100%-2rem))] rounded-lg bg-panel shadow-xl",
          )}
          onOpenAutoFocus={(event) => {
            const focused = content.current?.ownerDocument.activeElement;
            origin.current = focused instanceof HTMLElement ? focused : null;
            const source = scope.current?.parentElement;
            if (source && content.current) {
              content.current.dir =
                getComputedStyle(source).direction ||
                (source.closest("[dir]")?.getAttribute("dir") ?? "ltr");
              content.current.lang = source.closest("[lang]")?.getAttribute("lang") ?? "";
            }
            const target =
              variant === "destructive" ? (cancel.current ?? close.current) : initialFocus?.current;
            if (target && content.current?.contains(target)) {
              event.preventDefault();
              target.focus();
            }
          }}
          onEscapeKeyDown={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest('[role="menu"], [data-ui-tooltip-open]')
            ) {
              event.preventDefault();
            }
          }}
          onCloseAutoFocus={(event) => {
            if (restoreFocus) {
              event.preventDefault();
              restoreFocus();
            } else if (!trigger && origin.current?.isConnected) {
              event.preventDefault();
              origin.current.focus();
            }
          }}
        >
          <div className={styled ? "flex items-start justify-between gap-ui-8" : undefined}>
            <DialogPrimitive.Title
              className={cn(
                "overflow-anywhere min-w-0 font-semibold",
                styled ? "text-xl" : "text-lg",
              )}
            >
              {title}
            </DialogPrimitive.Title>
            {styled && (
              <DialogPrimitive.Close asChild>
                <IconButton
                  ref={close}
                  size="sm"
                  aria-label={closeLabel}
                  icon={<X size={16} strokeWidth={1.5} />}
                />
              </DialogPrimitive.Close>
            )}
          </div>
          {description && (
            <DialogPrimitive.Description
              className={cn(
                "overflow-anywhere min-w-0 text-sm text-text-secondary",
                styled ? "ui-body mt-ui-16" : "mt-2",
              )}
            >
              {description}
            </DialogPrimitive.Description>
          )}
          {children && <div className="mt-ui-16 min-w-0">{children}</div>}
          {confirm && (
            <div className="mt-ui-16 flex flex-wrap gap-ui-8">
              <DialogPrimitive.Close asChild>
                <Button ref={cancel} size="md">
                  {cancelLabel}
                </Button>
              </DialogPrimitive.Close>
              <Button
                size="md"
                variant={variant === "destructive" ? "danger" : "primary"}
                disabled={confirm.disabled}
                onClick={() => {
                  confirm.onConfirm();
                  onOpenChange(false);
                }}
              >
                {confirm.label}
              </Button>
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
