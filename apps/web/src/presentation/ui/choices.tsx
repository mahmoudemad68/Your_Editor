"use client";

import { cva } from "class-variance-authority";
import { Check, Minus } from "lucide-react";
import {
  createContext,
  forwardRef,
  useContext,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import { cn } from "../cn";

const indicator = cva(
  "ui-choice-indicator grid h-5 w-5 shrink-0 place-items-center border border-border-strong bg-surface-sunken text-text-on-accent peer-checked:border-border-focus peer-checked:bg-action-default peer-indeterminate:border-border-focus peer-indeterminate:bg-action-default peer-disabled:border-border-strong peer-disabled:bg-action-disabled peer-disabled:text-text-disabled",
  {
    variants: {
      kind: {
        checkbox: "rounded-4",
        radio: "rounded-999",
        switch: "relative w-ui-36 rounded-999",
      },
    },
  },
);

// `relative` keeps the hidden input inside its label. Without it the input stays behind when a panel
// scrolls, and the browser cannot scroll a focused choice into view.
const choiceLabel =
  "relative ui-body ui-choice inline-flex min-h-ui-28 w-fit cursor-pointer items-center gap-ui-8 rounded-6 px-ui-8 py-ui-4 has-disabled:cursor-not-allowed has-disabled:text-text-disabled";
const indicatorDot = "size-2 rounded-999 bg-current";

type ChoiceProps = Omit<ComponentPropsWithoutRef<"input">, "children" | "type"> & {
  label: ReactNode;
};

export type CheckboxProps = ChoiceProps & { mixed?: boolean };

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, mixed = false, className, onChange, ...props },
  ref,
) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!, []);
  useLayoutEffect(() => {
    if (input.current) input.current.indeterminate = mixed;
  }, [mixed]);
  return (
    <label className={cn(choiceLabel, className)}>
      <input
        {...props}
        ref={input}
        type="checkbox"
        aria-checked={mixed ? "mixed" : undefined}
        className="peer sr-only"
        onChange={(event) => {
          onChange?.(event);
          // Restore the controlled mixed state until the parent supplies a new value.
          event.currentTarget.indeterminate = mixed;
        }}
      />
      <span aria-hidden="true" className={indicator({ kind: "checkbox" })}>
        {mixed ? (
          <Minus size={14} strokeWidth={2} />
        ) : (
          <Check size={14} strokeWidth={2} className="ui-choice-mark" />
        )}
      </span>
      <span>{label}</span>
    </label>
  );
});

const RadioName = createContext<string | undefined>(undefined);

export type RadioGroupProps = Omit<ComponentPropsWithoutRef<"fieldset">, "name"> & {
  label: ReactNode;
  name?: string;
};

export function RadioGroup({ label, name, className, children, ...props }: RadioGroupProps) {
  const id = useId();
  return (
    <fieldset {...props} className={cn("grid min-w-0 gap-ui-4", className)}>
      <legend className="ui-label">{label}</legend>
      <RadioName.Provider value={name ?? id}>{children}</RadioName.Provider>
    </fieldset>
  );
}

export type RadioProps = ChoiceProps;

export const Radio = forwardRef<HTMLInputElement, RadioProps>(function Radio(
  { label, name, className, ...props },
  ref,
) {
  const groupName = useContext(RadioName);
  return (
    <label className={cn(choiceLabel, className)}>
      <input {...props} ref={ref} name={groupName ?? name} type="radio" className="peer sr-only" />
      <span aria-hidden="true" className={indicator({ kind: "radio" })}>
        <span className={cn(indicatorDot, "ui-choice-mark")} />
      </span>
      <span>{label}</span>
    </label>
  );
});

export type SwitchProps = ChoiceProps;

export const Switch = forwardRef<HTMLInputElement, SwitchProps>(function Switch(
  { label, className, ...props },
  ref,
) {
  return (
    <label className={cn(choiceLabel, className)}>
      <input {...props} ref={ref} type="checkbox" role="switch" className="peer sr-only" />
      <span aria-hidden="true" className={cn(indicator({ kind: "switch" }), "ui-switch-track")}>
        <span className="ui-switch-thumb" />
      </span>
      <span>{label}</span>
    </label>
  );
});
