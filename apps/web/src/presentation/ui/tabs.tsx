"use client";

import { cva } from "class-variance-authority";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../cn";

export interface SelectionOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
}

interface SelectionProps {
  label: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  className?: string;
}

const choiceStyle = cva(
  "ui-label min-h-ui-36 min-w-ui-24 rounded-6 border border-transparent px-ui-12 py-ui-8 text-center text-text-secondary enabled:hover:bg-action-neutral-hover disabled:text-text-disabled",
  {
    variants: {
      kind: {
        tabs: "aria-selected:bg-surface-raised aria-selected:text-text-primary",
        segmented:
          "aria-checked:border-border-strong aria-checked:bg-surface-raised aria-checked:text-text-primary",
      },
    },
  },
);

function useSelection(
  options: readonly SelectionOption[],
  { value, defaultValue, onValueChange }: SelectionProps,
) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const enabled = options.filter((item) => !item.disabled);
  const requested = value ?? uncontrolled;
  const selected = enabled.find((item) => item.value === requested)?.value ?? enabled[0]?.value;

  function select(next: string) {
    if (next === selected) return;
    if (value === undefined) setUncontrolled(next);
    onValueChange?.(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const current = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-value]");
    if (
      !current ||
      !event.currentTarget.contains(current) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    const index = enabled.findIndex((item) => item.value === current.dataset.value);
    if (index < 0) return;

    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    let nextIndex: number;
    switch (event.key) {
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = enabled.length - 1;
        break;
      case "ArrowRight":
        nextIndex = index + (rtl ? -1 : 1);
        break;
      case "ArrowLeft":
        nextIndex = index + (rtl ? 1 : -1);
        break;
      case "ArrowDown":
      case "ArrowUp":
        if (event.currentTarget.getAttribute("role") !== "radiogroup") return;
        nextIndex = index + (event.key === "ArrowDown" ? 1 : -1);
        break;
      default:
        return;
    }
    event.preventDefault();
    const next = enabled[(nextIndex + enabled.length) % enabled.length];
    if (!next) return;
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-value]");
    Array.from(buttons)
      .find((button) => button.dataset.value === next.value)
      ?.focus();
    select(next.value);
  }

  return { selected, select, onKeyDown };
}

const groupStyle =
  "inline-flex max-w-full flex-wrap gap-ui-4 rounded-8 border border-border-default bg-surface-sunken p-ui-4";

export type TabsProps = SelectionProps & {
  options: readonly (SelectionOption & { panel: ReactNode })[];
};

export function Tabs({ options, ...props }: TabsProps) {
  const id = useId();
  const { selected, select, onKeyDown } = useSelection(options, props);
  return (
    <div className={cn("grid gap-ui-8", props.className)}>
      <div
        role="tablist"
        aria-label={props.label}
        className={cn(groupStyle, "w-fit bg-surface")}
        onKeyDown={onKeyDown}
      >
        {options.map(({ value, label, disabled }, index) => (
          <button
            key={value}
            id={`${id}-tab-${index}`}
            type="button"
            role="tab"
            data-value={value}
            aria-selected={value === selected}
            aria-controls={`${id}-panel-${index}`}
            tabIndex={value === selected ? 0 : -1}
            disabled={disabled}
            onClick={() => select(value)}
            className={choiceStyle({ kind: "tabs" })}
          >
            <span
              className={cn(
                "border-b-2 border-transparent pb-0.5",
                value === selected && "border-status-info-text",
              )}
            >
              {label}
            </span>
          </button>
        ))}
      </div>
      {options.map(({ value, panel }, index) => (
        <div
          key={value}
          id={`${id}-panel-${index}`}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${index}`}
          tabIndex={0}
          hidden={value !== selected}
        >
          {panel}
        </div>
      ))}
    </div>
  );
}

export type SegmentedControlProps = SelectionProps & { options: readonly SelectionOption[] };

export function SegmentedControl({ options, ...props }: SegmentedControlProps) {
  const { selected, select, onKeyDown } = useSelection(options, props);
  return (
    <div
      role="radiogroup"
      aria-label={props.label}
      className={cn(groupStyle, props.className)}
      onKeyDown={onKeyDown}
    >
      {options.map(({ value, label, disabled }) => (
        <button
          key={value}
          type="button"
          role="radio"
          data-value={value}
          aria-checked={value === selected}
          tabIndex={value === selected ? 0 : -1}
          disabled={disabled}
          onClick={() => select(value)}
          className={choiceStyle({ kind: "segmented" })}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
