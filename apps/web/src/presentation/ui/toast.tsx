"use client";

import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { Banner, type NoticeTone } from "./banner";

export interface ToastProps {
  title: string;
  description?: string;
  tone?: NoticeTone;
  onDismiss?: () => void;
  dismissLabel?: string;
}

export function Toast({ tone, ...props }: ToastProps) {
  return <Banner {...props} variant={tone} />;
}

type ToastMessage = Omit<ToastProps, "onDismiss">;
interface ToastEntry extends ToastMessage {
  id: number;
  origin: HTMLElement | null;
}
interface ToastActions {
  notify: (notice: ToastMessage) => number;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastActions | null>(null);

export function ToastProvider({
  children,
  label = "Notifications",
}: {
  children: ReactNode;
  label?: string;
}) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const sequence = useRef(0);
  function notify(notice: ToastMessage) {
    const id = ++sequence.current;
    const origin = document.activeElement;
    setToasts((previous) => [
      ...previous,
      { ...notice, id, origin: origin instanceof HTMLElement ? origin : null },
    ]);
    return id;
  }
  function dismiss(id: number) {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }

  return (
    <ToastContext.Provider value={{ notify, dismiss }}>
      {children}
      <div className="sr-only" role="status" aria-atomic="false" aria-relevant="additions">
        {toasts
          .filter(({ tone }) => tone !== "error")
          .map(({ id, title, description }) => (
            <p key={id}>
              {title}
              {description && ` — ${description}`}
            </p>
          ))}
      </div>
      <div className="sr-only" role="alert" aria-atomic="false" aria-relevant="additions">
        {toasts
          .filter(({ tone }) => tone === "error")
          .map(({ id, title, description }) => (
            <p key={id}>
              {title}
              {description && ` — ${description}`}
            </p>
          ))}
      </div>
      {toasts.length > 0 && (
        <div
          role="region"
          aria-label={label}
          className="fixed end-ui-12 bottom-ui-12 z-40 grid max-h-[50dvb] w-[min(338px,calc(100%-1.5rem))] gap-ui-8 overflow-y-auto p-0.5"
        >
          {toasts.map(({ id, origin, ...toast }) => (
            <Toast
              key={id}
              {...toast}
              onDismiss={() => {
                if (origin?.isConnected) origin.focus({ preventScroll: true });
                dismiss(id);
              }}
            />
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastActions {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast requires a ToastProvider");
  return context;
}
