"use client";

import { AppShell } from "../shell";

/**
 * Honest placeholder for a workspace route a later batch builds. It is protected exactly like
 * the dashboard (AppShell → ProtectedSession) and shows no sample or invented data.
 */
export function PlannedRoute({
  title,
  description,
  currentPath,
  backHref,
  backLabel,
}: {
  title: string;
  description: string;
  currentPath: string;
  backHref: string;
  backLabel: string;
}) {
  return (
    <AppShell currentPath={currentPath}>
      <main className="min-w-0 px-4 py-6 md:px-8">
        <h1 className="overflow-anywhere text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-2 max-w-prose text-muted">{description}</p>
        <p
          role="status"
          className="mt-6 max-w-prose rounded-md border border-line bg-panel px-4 py-3 text-sm"
        >
          This page is being built. It does not show any data yet.
        </p>
        <p className="mt-6">
          <a href={backHref} className="font-medium text-paper underline underline-offset-4">
            {backLabel}
          </a>
        </p>
      </main>
    </AppShell>
  );
}
