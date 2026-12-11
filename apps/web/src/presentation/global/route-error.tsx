"use client";

import { useEffect, useRef } from "react";
import { useMessages } from "../i18n";
import { Button } from "../ui/button";
import { globalCopy } from "./copy";
import { StateFrame, stateLink } from "./state-frame";

export function RouteError({ retry, demo = false }: { retry: () => void; demo?: boolean }) {
  const { language } = useMessages();
  const copy = globalCopy[language];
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
