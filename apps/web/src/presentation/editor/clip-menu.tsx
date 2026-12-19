"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { MenuItem } from "../ui/menu";

export interface ClipMenuAction {
  label: string;
  shortcut?: string;
  tone?: "normal" | "destructive";
  /** Why the action cannot run here. A disabled item stays focusable and states the reason. */
  unavailable?: string | null;
  onSelect: () => void;
}

export interface ClipMenuOpening {
  /** Viewport point for a right click; otherwise the menu opens below `anchor`. */
  point?: { x: number; y: number };
  anchor: HTMLElement;
}

/**
 * Context menu for one timeline clip. It opens at the pointer for a right click, or below the
 * clip's visible actions button for the keyboard (Shift+F10, the Menu key) and touch. Up/Down,
 * Home/End and first-letter search move between items; Escape and Tab close it and focus
 * returns to the element that opened it.
 */
export function ClipMenu({
  label,
  heading,
  opening,
  actions,
  onClose,
  footer,
}: {
  label: string;
  heading: string;
  opening: ClipMenuOpening | null;
  actions: readonly ClipMenuAction[];
  onClose: () => void;
  footer?: ReactNode;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const popup = panel.current;
    if (!opening || !popup) return;
    const view = popup.ownerDocument.defaultView;
    if (typeof popup.showPopover === "function") {
      popup.setAttribute("popover", "manual");
      popup.showPopover();
    }
    const position = () => {
      if (!view) return;
      const gap = 4;
      const rect = opening.anchor.getBoundingClientRect();
      const menu = popup.getBoundingClientRect();
      const rtl = view.getComputedStyle(opening.anchor).direction === "rtl";
      const x = opening.point?.x ?? (rtl ? rect.right - menu.width : rect.left);
      const y = opening.point?.y ?? rect.bottom + gap;
      const top = y + menu.height <= view.innerHeight - gap ? y : y - menu.height - gap;
      popup.style.left = `${Math.max(gap, Math.min(x, view.innerWidth - menu.width - gap))}px`;
      popup.style.top = `${Math.max(gap, Math.min(top, view.innerHeight - menu.height - gap))}px`;
    };
    position();
    popup.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    view?.addEventListener("resize", position);
    return () => {
      view?.removeEventListener("resize", position);
      if (typeof popup.hidePopover === "function" && popup.hasAttribute("popover")) {
        try {
          popup.hidePopover();
        } catch {
          // Already hidden.
        }
        popup.removeAttribute("popover");
      }
    };
  }, [opening]);

  useEffect(() => {
    if (!opening) return;
    const document = opening.anchor.ownerDocument;
    const outside = (event: Event) => {
      const path = event.composedPath();
      if (panel.current && !path.includes(panel.current)) onClose();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [opening, onClose]);

  function close() {
    opening?.anchor.focus({ preventScroll: true });
    onClose();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    );
    const index = items.findIndex((item) => item === event.target);
    switch (event.key) {
      case "Escape":
      case "Tab":
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      case "ArrowDown":
        event.preventDefault();
        items[(index + 1) % items.length]?.focus();
        return;
      case "ArrowUp":
        event.preventDefault();
        items[(Math.max(index, 0) + items.length - 1) % items.length]?.focus();
        return;
      case "Home":
      case "End":
        event.preventDefault();
        (event.key === "Home" ? items[0] : items.at(-1))?.focus();
        return;
      default: {
        if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
        event.stopPropagation();
        const key = event.key.toLocaleLowerCase();
        const rotated = [...items.slice(index + 1), ...items.slice(0, index + 1)];
        rotated
          .find((item) => item.dataset.menuLabel?.toLocaleLowerCase().startsWith(key))
          ?.focus();
      }
    }
  }

  return (
    <div
      ref={panel}
      id={id}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      hidden={!opening}
      onKeyDown={onKeyDown}
      className="fixed z-50 m-0 w-64 rounded-8 border border-border-default bg-surface-raised p-ui-8 text-text-primary shadow-ui-md"
    >
      <div className="ui-caption mb-ui-4 truncate text-text-secondary" aria-hidden="true">
        {heading}
      </div>
      <div role="none" className="grid gap-ui-4">
        {actions.map((action) => (
          <div key={action.label} role="none" className="grid">
            <MenuItem
              shortcut={action.shortcut}
              tone={action.tone}
              disabled={Boolean(action.unavailable)}
              aria-description={action.unavailable ?? undefined}
              onSelect={() => {
                close();
                action.onSelect();
              }}
            >
              {action.label}
            </MenuItem>
            {/* The visible reason; assistive technology reads it as the item's description. */}
            {action.unavailable ? (
              <span
                aria-hidden="true"
                className="ui-caption px-ui-8 pb-ui-4 text-text-secondary"
                data-unavailable-reason
              >
                {action.unavailable}
              </span>
            ) : null}
          </div>
        ))}
      </div>
      {footer ? (
        <div className="ui-caption mt-ui-8 border-t border-border-default pt-ui-8 text-text-secondary">
          {footer}
        </div>
      ) : null}
    </div>
  );
}
