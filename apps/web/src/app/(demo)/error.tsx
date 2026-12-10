"use client";

import { RouteError } from "../../presentation/workspace/route-states";

/** Safe error boundary: no message, digest or stack trace is shown. */
export default function DemoError({
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <div className="min-h-screen bg-ink text-paper">
      <RouteError retry={retry} homeHref="/demo" homeLabel="All demo scenarios" />
    </div>
  );
}
