"use client";

import Link from "next/link";
import { useSyncExternalStore, type ComponentProps } from "react";
import { usePreferenceStore } from "./preferences-provider";

function serverNeedsDocumentNavigation() {
  return false;
}

type LocaleLinkProps = Omit<ComponentProps<typeof Link>, "href"> & { href: string };

export default function LocaleLink({ href, prefetch, onNavigate, ...props }: LocaleLinkProps) {
  const store = usePreferenceStore();
  const documentNavigation = useSyncExternalStore(
    store.subscribe,
    store.needsDocumentNavigation,
    serverNeedsDocumentNavigation,
  );
  return (
    <Link
      {...props}
      href={href}
      prefetch={documentNavigation ? false : prefetch}
      onNavigate={(event) => {
        if (store.needsDocumentNavigation()) {
          event.preventDefault();
          window.location.assign(href);
        } else {
          onNavigate?.(event);
        }
      }}
    />
  );
}
