"use client";

import { cva } from "class-variance-authority";
import {
  createContext,
  forwardRef,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { cn } from "../cn";
import { Button } from "./button";
import { Kbd } from "./surfaces";

const menuItem = cva(
  "ui-label flex min-h-ui-36 w-full items-center gap-ui-8 rounded-6 bg-surface px-ui-8 py-ui-4 text-start outline-offset-[-2px] hover:bg-action-neutral-hover focus-visible:bg-action-neutral-hover aria-disabled:cursor-not-allowed aria-disabled:text-text-disabled",
  {
    variants: { tone: { normal: "text-text-primary", destructive: "text-status-danger-text" } },
    defaultVariants: { tone: "normal" },
  },
);

const CloseMenu = createContext<(() => void) | null>(null);

export type MenuItemProps = Omit<ComponentPropsWithoutRef<"button">, "children" | "onSelect"> & {
  children: string;
  onSelect?: () => void;
  tone?: "normal" | "destructive";
  icon?: ReactNode;
  shortcut?: string;
};

export const MenuItem = forwardRef<HTMLButtonElement, MenuItemProps>(function MenuItem(
  { children, onSelect, tone, icon, shortcut, className, disabled, onClick, ...props },
  ref,
) {
  const close = useContext(CloseMenu);
  return (
    <button
      {...props}
      ref={ref}
      type="button"
      role="menuitem"
      tabIndex={-1}
      aria-disabled={disabled || undefined}
      data-menu-label={children}
      className={cn(menuItem({ tone }), className)}
      onClick={(event) => {
        if (disabled) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
        if (!event.defaultPrevented) {
          close?.();
          onSelect?.();
        }
      }}
    >
      {icon && (
        <span aria-hidden="true" className="inline-flex shrink-0">
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1 wrap-anywhere">{children}</span>
      {shortcut && <Kbd aria-hidden="true">{shortcut}</Kbd>}
    </button>
  );
});

interface Point {
  x: number;
  y: number;
}
interface MenuOpening {
  edge: "first" | "last";
  point?: Point;
}

export interface MenuProps {
  label: string;
  children: ReactNode;
  heading?: string;
  icon?: ReactNode;
  className?: string;
  compactOnMobile?: boolean;
}

function MenuPopup({
  label,
  children,
  heading,
  icon,
  className,
  compactOnMobile = false,
  context = false,
}: MenuProps & { context?: boolean }) {
  const id = useId();
  const anchorName = `--menu-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [opening, setOpening] = useState<MenuOpening | null>(null);

  function close(restoreFocus: boolean) {
    if (restoreFocus) trigger.current?.focus();
    setOpening(null);
  }

  useLayoutEffect(() => {
    const popup = panel.current;
    const button = trigger.current;
    if (!opening || !popup || !button) return;
    const document = popup.ownerDocument;
    const viewport = document.defaultView;
    if (!viewport) return;

    const popover = typeof popup.showPopover === "function";
    const anchored = popover && viewport.CSS?.supports("position-area: block-end span-inline-end");
    if (popover) {
      popup.setAttribute("popover", "manual");
      popup.showPopover();
    }
    popup.toggleAttribute("data-anchored", Boolean(anchored));

    function position() {
      if (!viewport || !popup || !button || anchored) return;
      const edgeGap = 4;
      const rect = button.getBoundingClientRect();
      const menu = popup.getBoundingClientRect();
      const rtl = viewport.getComputedStyle(button).direction === "rtl";
      const point = opening?.point;
      const inline = point?.x ?? (rtl ? rect.right : rect.left);
      const block = point?.y ?? rect.bottom + edgeGap;
      const above = (point?.y ?? rect.top - edgeGap) - menu.height;
      const preferredTop = block + menu.height <= viewport.innerHeight - edgeGap ? block : above;
      popup.style.left = `${Math.max(edgeGap, Math.min(inline - (rtl ? menu.width : 0), viewport.innerWidth - menu.width - edgeGap))}px`;
      popup.style.top = `${Math.max(edgeGap, Math.min(preferredTop, viewport.innerHeight - menu.height - edgeGap))}px`;
    }

    function dismissOutside(event: Event) {
      const path = event.composedPath();
      if (!path.includes(popup as Node) && !path.includes(button as Node)) setOpening(null);
    }

    position();
    const items = popup.querySelectorAll<HTMLElement>('[role="menuitem"]');
    const initial = opening.edge === "last" ? items[items.length - 1] : items[0];
    (initial ?? popup).focus({ preventScroll: true });

    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    viewport.addEventListener("resize", position);
    viewport.addEventListener("scroll", position, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
      viewport.removeEventListener("resize", position);
      viewport.removeEventListener("scroll", position, true);
      if (popover) {
        popup.hidePopover();
        popup.removeAttribute("popover");
      }
      popup.removeAttribute("data-anchored");
      popup.style.removeProperty("left");
      popup.style.removeProperty("top");
    };
  }, [opening]);

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    );
    const index = items.findIndex((item) => item === event.target);
    switch (event.key) {
      case "Escape":
        event.stopPropagation();
        event.preventDefault();
        close(true);
        return;
      case "Tab":
        close(true);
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
        if (
          event.key.length !== 1 ||
          event.key === " " ||
          event.ctrlKey ||
          event.altKey ||
          event.metaKey
        )
          return;
        const key = event.key.toLocaleLowerCase();
        const afterCurrent = [...items.slice(index + 1), ...items.slice(0, index + 1)];
        afterCurrent
          .find((item) => item.dataset.menuLabel?.toLocaleLowerCase().startsWith(key))
          ?.focus();
      }
    }
  }

  const anchorStyle = { anchorName } as CSSProperties;
  return (
    <div className={cn("inline-block max-w-full", className)}>
      <Button
        ref={trigger}
        id={`${id}-trigger`}
        size="md"
        icon={icon}
        aria-label={compactOnMobile ? label : undefined}
        aria-haspopup="menu"
        aria-expanded={Boolean(opening)}
        aria-controls={id}
        style={opening?.point ? undefined : anchorStyle}
        className={cn(
          "aria-expanded:bg-action-neutral-pressed",
          compactOnMobile && "max-sm:px-ui-8",
        )}
        onClick={() => (opening ? close(true) : setOpening({ edge: "first" }))}
        onContextMenu={
          context
            ? (event) => {
                event.preventDefault();
                setOpening({ edge: "first", point: { x: event.clientX, y: event.clientY } });
              }
            : undefined
        }
        onKeyDown={(event) => {
          const contextKey =
            context && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"));
          if (contextKey || event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpening({ edge: event.key === "ArrowUp" ? "last" : "first" });
          }
        }}
      >
        {compactOnMobile ? <span className="max-sm:hidden">{label}</span> : label}
      </Button>
      {opening?.point && (
        <span
          aria-hidden="true"
          className="pointer-events-none fixed size-0"
          style={{
            ...anchorStyle,
            left: opening.point.x,
            top: opening.point.y,
          }}
        />
      )}
      <div
        id={id}
        ref={panel}
        role="menu"
        tabIndex={-1}
        aria-labelledby={`${id}-trigger`}
        hidden={!opening}
        className="ui-menu rounded-8 border border-border-default bg-surface-raised p-ui-8 shadow-ui-md"
        style={{ positionAnchor: anchorName } as CSSProperties}
        onKeyDown={onMenuKeyDown}
      >
        {heading && (
          <div className="ui-caption mb-ui-4 text-text-secondary" aria-hidden="true">
            {heading}
          </div>
        )}
        <div role="none" className="grid gap-ui-4">
          <CloseMenu.Provider value={() => close(true)}>{children}</CloseMenu.Provider>
        </div>
      </div>
    </div>
  );
}

export function Menu(props: MenuProps) {
  return <MenuPopup {...props} />;
}

export function ContextMenu(props: MenuProps) {
  return <MenuPopup {...props} context />;
}
