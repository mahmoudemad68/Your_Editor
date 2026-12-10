"use client";

import {
  forwardRef,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { cn } from "../cn";

export type SliderProps = Omit<
  ComponentPropsWithoutRef<"input">,
  "type" | "value" | "defaultValue" | "min" | "max"
> & {
  label: ReactNode;
  kind?: "range" | "scrub";
  min?: number;
  max?: number;
  value?: number;
  defaultValue?: number;
  formatValue?: (value: number) => string;
};

export const Slider = forwardRef<HTMLInputElement, SliderProps>(function Slider(
  {
    id,
    label,
    kind = "range",
    min = 0,
    max = 100,
    value,
    defaultValue,
    formatValue,
    onChange,
    className,
    style,
    ...props
  },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const control = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => control.current!, []);
  const [current, setCurrent] = useState(
    Math.max(min, Math.min(max, value ?? defaultValue ?? (min + max) / 2)),
  );

  useLayoutEffect(() => {
    const input = control.current;
    if (!input) return;
    const form = input.form;
    const sync = () => setCurrent(input.valueAsNumber);
    const onReset = () => queueMicrotask(sync);
    sync();
    form?.addEventListener("reset", onReset);
    return () => form?.removeEventListener("reset", onReset);
  }, [defaultValue, max, min, props.form, props.step, value]);
  const fill = max > min ? ((current - min) / (max - min)) * 100 : 0;
  const formatted = formatValue?.(current);
  return (
    <div className="grid min-w-0 gap-ui-4 rounded-8 bg-surface p-ui-12">
      <div className="flex flex-wrap items-baseline justify-between gap-ui-4">
        <label htmlFor={inputId} className="ui-label">
          {label}
        </label>
        <span aria-hidden="true" className="timecode text-text-secondary">
          {formatted ?? current}
        </span>
      </div>
      <input
        {...props}
        ref={control}
        id={inputId}
        type="range"
        dir={kind === "scrub" ? "ltr" : props.dir}
        min={min}
        max={max}
        value={value}
        defaultValue={value === undefined ? defaultValue : undefined}
        aria-valuetext={formatted ?? props["aria-valuetext"]}
        data-kind={kind}
        className={cn("ui-slider", className)}
        style={{ ...style, "--slider-fill": `${fill}%` } as CSSProperties}
        onChange={(event) => {
          if (value === undefined) setCurrent(event.currentTarget.valueAsNumber);
          onChange?.(event);
        }}
      />
    </div>
  );
});
