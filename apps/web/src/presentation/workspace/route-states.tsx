"use client";

import { useEffect, useRef } from "react";
import { Button } from "../ui/button";

/**
 * Shared route boundary content. These never render error messages, digests or stack traces:
 * the server keeps those in its logs; the page only explains what the user can do next.
 */

export function RouteError({
  retry,
  homeHref = "/",
  homeLabel = "Go to projects",
}: {
  retry: () => void;
  homeHref?: string;
  homeLabel?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <main className="min-w-0 px-4 py-10 text-paper md:px-8">
      <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold">
        This page could not be shown
      </h1>
      <p className="mt-2 max-w-prose text-muted">
        Something went wrong while loading it. Try again, or go back and continue from there.
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Button onClick={() => retry()}>Try again</Button>
        <Button asChild variant="secondary">
          <a href={homeHref}>{homeLabel}</a>
        </Button>
      </div>
    </main>
  );
}

export function RouteNotFound({
  homeHref = "/",
  homeLabel = "Go to projects",
}: {
  homeHref?: string;
  homeLabel?: string;
}) {
  return (
    <main className="min-w-0 px-4 py-10 text-paper md:px-8">
      <h1 className="text-xl font-semibold">Page not found</h1>
      <p className="mt-2 max-w-prose text-muted">
        This page does not exist, or you do not have access to it.
      </p>
      <p className="mt-6">
        <a href={homeHref} className="font-medium text-paper underline underline-offset-4">
          {homeLabel}
        </a>
      </p>
    </main>
  );
}

export function RouteLoading({ label = "Loading page" }: { label?: string }) {
  return (
    <main className="min-w-0 px-4 py-10 text-paper md:px-8">
      <progress aria-label={label} className="h-1 w-48 accent-accent" />
      <p className="mt-3 text-sm text-muted">Loading…</p>
    </main>
  );
}
