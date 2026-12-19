"use client";

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { sessionClient } from "./session-client";
import { safeReturnTo } from "./auth-validation";
import { Button } from "./ui/button";
import { useMessages } from "./i18n";

export function useSession() {
  return useSyncExternalStore(
    sessionClient.subscribe,
    sessionClient.getSnapshot,
    sessionClient.getServerSnapshot,
  );
}

export function ProtectedSession({ children }: { children: ReactNode }) {
  const session = useSession();
  const t = useMessages();
  useEffect(() => {
    void sessionClient.bootstrap();
  }, []);
  useEffect(() => {
    if (session.status === "unauthenticated") {
      const target = safeReturnTo(
        `${window.location.pathname}${window.location.search}${window.location.hash}`,
      );
      window.location.replace(`/sign-in?returnTo=${encodeURIComponent(target)}`);
    }
  }, [session.status]);
  if (session.status === "authenticated") return children;
  return (
    <main
      className="min-h-screen bg-ink p-8 text-paper"
      aria-live="polite"
      aria-busy={session.status === "checking"}
    >
      {session.status === "error" ? (
        <>
          <p
            role="alert"
            lang={
              session.message === "Your session could not be checked. Try again." ? undefined : "en"
            }
            dir="auto"
          >
            {session.message === "Your session could not be checked. Try again."
              ? t.shell.sessionCheckFailed
              : session.message}
          </p>
          <Button onClick={() => void sessionClient.bootstrap()}>{t.common.retry}</Button>
        </>
      ) : (
        <p role="status">{t.shell.checkingSession}</p>
      )}
    </main>
  );
}
