import { useEditorCopy } from "../copy";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Badge } from "../../ui/badge";

export const panelCard =
  "grid min-w-0 gap-ui-8 rounded-8 border border-border-default bg-surface-raised p-ui-12";
export const panelNote = "ui-caption text-text-secondary";
export const panelField =
  "block w-full min-w-0 min-h-ui-36 rounded-6 border border-border-strong bg-surface-sunken px-ui-8 py-ui-4 text-sm text-text-primary disabled:text-text-disabled";

export function PanelNotice({ children }: { children: ReactNode }) {
  return (
    <p className="ui-caption rounded-6 bg-status-info-surface p-ui-8 text-status-info-text">
      <bdi dir="auto">{children}</bdi>
    </p>
  );
}

export function DemoBadge() {
  const copyText = useEditorCopy();
  return <Badge tone="info">{copyText("Demo · simulated")}</Badge>;
}

export function LiveToolUnavailable({ tool, children }: { tool: string; children: ReactNode }) {
  const copyText = useEditorCopy();
  return (
    <div className={panelCard}>
      <span className="justify-self-start">
        <Badge tone="neutral">{copyText("Coming later")}</Badge>
      </span>
      <h3 className="ui-label">
        {copyText(tool)}
        {" " + copyText("unavailable in Live")}
      </h3>
      <p className={panelNote} dir="auto">
        {children}
        {" " + copyText("Explore this workflow in the separate demo workspace.") + " "}
      </p>
    </div>
  );
}

/** Keep React's portal container stable while its position in the workspace changes. */
export function PanelPortal({
  target,
  children,
}: {
  target: HTMLElement | null;
  children: ReactNode;
}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const element = document.createElement("div");
    element.dataset.panelPortal = "";
    setHost(element);
    return () => element.remove();
  }, []);
  useLayoutEffect(() => {
    if (!host || !target || host.parentElement === target) return;
    const focused = document.activeElement;
    if (typeof target.moveBefore === "function" && host.isConnected && target.isConnected) {
      target.moveBefore(host, null);
    } else {
      target.appendChild(host);
      if (focused instanceof HTMLElement && host.contains(focused)) focused.focus();
    }
  }, [host, target]);
  return host ? createPortal(children, host) : null;
}

/** Wide editors reserve a column for tool properties; compact layouts keep them inline. */
export function PanelInspector({
  target,
  children,
}: {
  target: HTMLElement | null;
  children: ReactNode;
}) {
  const [inline, setInline] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <div ref={setInline} className="empty:hidden" />
      <PanelPortal target={target ?? inline}>
        <div className="grid min-w-0 content-start gap-ui-12">{children}</div>
      </PanelPortal>
    </>
  );
}
