"use client";

import { RouteError } from "../../presentation/global/route-error";

export default function LocaleError({ retry }: { retry: () => void }) {
  return <RouteError retry={retry} />;
}
