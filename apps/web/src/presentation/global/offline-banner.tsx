"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useMessages } from "../i18n";
import { Banner } from "../ui/banner";
import { globalCopy } from "./copy";

function subscribe(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

export function OfflineBanner() {
  const { language } = useMessages();
  const copy = globalCopy[language];
  const online = useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
  const [wasOffline, setWasOffline] = useState(false);
  useEffect(() => {
    if (!online) setWasOffline(true);
  }, [online]);

  return (
    <>
      <p role="status" className="sr-only">
        {!online ? copy.offline : wasOffline ? copy.connected : ""}
      </p>
      {!online && (
        <Banner
          className="m-ui-16"
          role="region"
          aria-label={copy.offline}
          variant="warning"
          title={copy.offline}
          description={copy.offlineBody}
        />
      )}
    </>
  );
}
