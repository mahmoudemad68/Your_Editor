"use client";

import { useEffect, useRef } from "react";
import type { Language } from "../../contracts/locale";
import { usePreferences } from "../preferences-provider";
import { Button } from "../ui/button";
import { globalCopy } from "./copy";
import { StateFrame, stateLink } from "./state-frame";

export function RouteError({
  retry,
  demo = false,
  language,
}: {
  retry: () => void;
  demo?: boolean;
  language?: Language;
}) {
  const preferences = usePreferences();
  const copy = globalCopy[language ?? preferences.language];
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <StateFrame danger title={copy.error} message={copy.errorBody} headingRef={heading}>
      <Button size="lg" variant="primary" onClick={retry}>
        {copy.retry}
      </Button>
      <a className={stateLink} href={demo ? "/demo" : "/"}>
        {demo ? copy.scenarios : copy.projects}
      </a>
    </StateFrame>
  );
}
