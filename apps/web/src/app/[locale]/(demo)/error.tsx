"use client";

import { RouteError } from "../../../presentation/global/route-error";

export default function ErrorBoundary({
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return <RouteError retry={retry} demo />;
}
