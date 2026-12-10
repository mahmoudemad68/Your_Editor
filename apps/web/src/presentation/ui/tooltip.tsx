"use client";

import { cloneElement, useEffect, useId, useState, type ReactElement, type ReactNode } from "react";

export interface TooltipProps {
  content: ReactNode;
  placement?: "above" | "below";
  children: ReactElement<{ "aria-describedby"?: string }>;
}

export function Tooltip({ content, placement = "above", children }: TooltipProps) {
  const id = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const visible = (hovered || focused) && !dismissed;

  useEffect(() => {
    if (!visible) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setDismissed(true);
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [visible]);

  return (
    <span
      className="relative inline-flex"
      data-ui-tooltip-open={visible || undefined}
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") {
          setHovered(true);
          setDismissed(false);
        }
      }}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => {
        setFocused(true);
        setDismissed(false);
      }}
      onBlur={() => setFocused(false)}
    >
      {cloneElement(children, {
        "aria-describedby": [children.props["aria-describedby"], id].filter(Boolean).join(" "),
      })}
      <span
        id={id}
        role="tooltip"
        hidden={!visible}
        data-placement={placement}
        className="ui-tooltip ui-caption rounded-6 border border-border-strong bg-surface-raised px-ui-12 py-ui-8 text-center text-text-primary shadow-ui-sm"
      >
        {content}
      </span>
    </span>
  );
}
