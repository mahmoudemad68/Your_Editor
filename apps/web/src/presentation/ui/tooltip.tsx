"use client";

import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

export interface TooltipProps {
  content: ReactNode;
  placement?: "above" | "below";
  /** Disable the description when the tooltip repeats the trigger's accessible name. */
  describesTrigger?: boolean;
  children: ReactElement<{ "aria-describedby"?: string }>;
}

export function Tooltip({
  content,
  placement = "above",
  describesTrigger = true,
  children,
}: TooltipProps) {
  const id = useId();
  const wrapper = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const visible = (hovered || focused) && !dismissed;

  useEffect(() => {
    if (!visible) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setDismissed(true);
      // With focus on the trigger the tooltip is the innermost layer and owns this Escape.
      // A tooltip shown only by hover hides too, but leaves the key to whatever has focus,
      // such as an open menu or dialog (WCAG 1.4.13 only needs the tooltip to be dismissible).
      const focusInside =
        event.target instanceof Node && wrapper.current?.contains(event.target) === true;
      if (focusInside) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [visible]);

  return (
    <span
      ref={wrapper}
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
      {describesTrigger
        ? cloneElement(children, {
            "aria-describedby": [children.props["aria-describedby"], id].filter(Boolean).join(" "),
          })
        : children}
      <span
        id={id}
        role="tooltip"
        aria-hidden={!describesTrigger || undefined}
        hidden={!visible}
        data-placement={placement}
        className="ui-tooltip ui-caption rounded-6 border border-border-strong bg-surface-raised px-ui-12 py-ui-8 text-center text-text-primary shadow-ui-sm"
      >
        {describesTrigger || visible ? content : null}
      </span>
    </span>
  );
}
