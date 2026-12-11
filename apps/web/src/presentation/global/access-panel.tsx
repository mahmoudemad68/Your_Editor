"use client";

import { useEffect, useRef, useState } from "react";
import { useMessages } from "../i18n";
import { Button } from "../ui/button";
import { globalCopy } from "./copy";
import type { Access } from "./workspace-access";

export function useRetryWait(deadline: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === null || deadline <= Date.now()) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= deadline) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);
  return deadline === null
    ? 0
    : Math.max(0, Math.ceil((deadline - Math.max(now, Date.now())) / 1000));
}

export function accessCopy(access: Exclude<Access, { kind: "ready" }>, copy: typeof globalCopy.en) {
  switch (access.kind) {
    case "maintenance":
      return [copy.maintenance, copy.maintenanceBody];
    case "limited":
      return [copy.limited, copy.limitedBody];
    case "unavailable":
      return [copy.unavailable, copy.unavailableBody];
    case "error":
      return [copy.error, copy.errorBody];
  }
}

export function AccessPanel({
  access,
  retry,
  home,
  close,
}: {
  access: Exclude<Access, { kind: "ready" }>;
  retry: () => void;
  home: string;
  close: () => void;
}) {
  const { language } = useMessages();
  const copy = globalCopy[language];
  const seconds = useRetryWait(access.kind === "limited" ? access.retryAt : null);
  const homeLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    homeLink.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="grid gap-ui-12">
      {seconds > 0 && (
        <p className="ui-body">{copy.wait(new Intl.NumberFormat(language).format(seconds))}</p>
      )}
      <div className="flex flex-wrap gap-ui-8">
        {access.kind !== "unavailable" && (
          <Button size="md" variant="primary" disabled={seconds > 0} onClick={retry}>
            {access.kind === "maintenance" ? copy.check : copy.retry}
          </Button>
        )}
        <Button asChild size="md">
          <a ref={homeLink} href={home} onClick={close}>
            {copy.projects}
          </a>
        </Button>
      </div>
    </div>
  );
}
