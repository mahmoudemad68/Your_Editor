"use client";

import { Clock3 } from "lucide-react";
import { useMessages } from "../i18n";
import { AppShell } from "../shell";
import { Badge } from "../ui/badge";

export type PlannedSection = "assets" | "fonts" | "components" | "brandKits";

/**
 * Honest placeholder for a workspace area a later batch builds. It is protected exactly like the
 * dashboard (AppShell → ProtectedSession), carries the same "Coming later" label as the
 * navigation item, and shows no sample or invented data.
 */
export function PlannedRoute({
  currentPath,
  backHref,
  section,
}: {
  currentPath: string;
  backHref: string;
  section: PlannedSection;
}) {
  return (
    <AppShell currentPath={currentPath}>
      <PlannedContent backHref={backHref} section={section} />
    </AppShell>
  );
}

function PlannedContent({ backHref, section }: { backHref: string; section: PlannedSection }) {
  const t = useMessages();
  const heading = t.shell[section];
  const body = t.planned[section];
  return (
    <main className="min-w-0 px-ui-16 py-ui-24 md:px-ui-32">
      <h1 className="overflow-anywhere flex flex-wrap items-center gap-ui-8 text-latin-heading-1 font-bold tracking-tight">
        {heading}
        <Badge tone="neutral">{t.common.comingLater}</Badge>
      </h1>
      <p className="mt-ui-8 max-w-prose text-text-secondary">{body}</p>
      <p
        role="status"
        className="mt-ui-24 flex max-w-prose items-start gap-ui-8 rounded-8 border border-border-default bg-surface px-ui-16 py-ui-12 text-sm"
      >
        <Clock3 aria-hidden="true" size={18} strokeWidth={1.5} className="mt-0.5 shrink-0" />
        {t.planned.status}
      </p>
      <p className="mt-ui-24">
        <a href={backHref} className="font-medium text-text-primary underline underline-offset-4">
          {t.planned.back}
        </a>
      </p>
    </main>
  );
}
