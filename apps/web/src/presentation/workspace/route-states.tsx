"use client";

import { useEffect, useRef } from "react";
import { useMessages } from "../i18n";
import { Button } from "../ui/button";

/**
 * Shared route boundary content. These never render error messages, digests or stack traces:
 * the server keeps those in its logs; the page only explains what the user can do next.
 */

export function RouteError({
  retry,
  homeHref = "/",
  homeLabel,
}: {
  retry: () => void;
  homeHref?: string;
  homeLabel?: string;
}) {
  const t = useMessages();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <main className="min-w-0 px-4 py-10 text-paper md:px-8">
      <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold">
        {t.boundary.loadTitle}
      </h1>
      <p className="mt-2 max-w-prose text-muted">{t.boundary.loadBody}</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Button onClick={() => retry()}>{t.common.tryAgain}</Button>
        <Button asChild variant="secondary">
          <a href={homeHref}>{homeLabel ?? t.onboarding.openProjects}</a>
        </Button>
      </div>
    </main>
  );
}

export function RouteNotFound({
  homeHref = "/",
  homeLabel,
}: {
  homeHref?: string;
  homeLabel?: string;
}) {
  const t = useMessages();
  return (
    <main className="min-w-0 px-4 py-10 text-paper md:px-8">
      <h1 className="text-xl font-semibold">{t.boundary.notFoundTitle}</h1>
      <p className="mt-2 max-w-prose text-muted">{t.boundary.notFoundBody}</p>
      <p className="mt-6">
        <a href={homeHref} className="font-medium text-paper underline underline-offset-4">
          {homeLabel ?? t.onboarding.openProjects}
        </a>
      </p>
    </main>
  );
}

export function RouteLoading({ label }: { label?: string }) {
  const t = useMessages();
  return (
    <main className="min-w-0 px-4 py-10 text-paper md:px-8">
      <progress aria-label={label ?? t.boundary.loadingLabel} className="h-1 w-48 accent-accent" />
      <p className="mt-3 text-sm text-muted">{t.common.loading}</p>
    </main>
  );
}
