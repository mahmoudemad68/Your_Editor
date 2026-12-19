"use client";

import { cva } from "class-variance-authority";
import { ChevronDown, CircleAlert, Search } from "lucide-react";
import { forwardRef, useId, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { cn } from "../cn";

interface FieldCopy {
  label: ReactNode;
  helper?: ReactNode;
  error?: ReactNode;
}

const control = cva(
  "ui-body block min-h-ui-36 w-full min-w-0 rounded-6 border border-border-strong bg-surface-sunken px-ui-12 text-start text-text-primary placeholder:text-text-muted aria-invalid:border-status-danger-text disabled:bg-action-disabled disabled:text-text-disabled disabled:placeholder:text-text-disabled",
  {
    variants: {
      kind: {
        text: "",
        area: "min-h-[88px] resize-y py-ui-8",
        select: "appearance-none pe-ui-36",
        search: "ps-ui-36",
      },
    },
  },
);

function Field({
  label,
  helper,
  error,
  id,
  disabled,
  children,
}: FieldCopy & { id: string; disabled?: boolean; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-ui-4">
      <label htmlFor={id} className={cn("ui-label", disabled && "text-text-disabled")}>
        {label}
      </label>
      {children}
      {helper != null && (
        <p id={`${id}-helper`} className="ui-caption text-text-secondary">
          {helper}
        </p>
      )}
      {error != null && (
        <p
          id={`${id}-error`}
          className="ui-caption flex items-center gap-ui-4 text-status-danger-text"
        >
          <CircleAlert size={14} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
          {error}
        </p>
      )}
    </div>
  );
}

function useField(
  id: string | undefined,
  describedBy: string | undefined,
  helper: ReactNode,
  error: ReactNode,
) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  return {
    id: inputId,
    "aria-describedby":
      [describedBy, helper != null && `${inputId}-helper`, error != null && `${inputId}-error`]
        .filter(Boolean)
        .join(" ") || undefined,
  };
}

export type TextFieldProps = FieldCopy & Omit<ComponentPropsWithoutRef<"input">, "children">;

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { id, label, helper, error, className, disabled, ...props },
  ref,
) {
  const field = useField(id, props["aria-describedby"], helper, error);
  return (
    <Field {...{ label, helper, error, disabled }} id={field.id}>
      <input
        {...props}
        {...field}
        ref={ref}
        disabled={disabled}
        aria-invalid={error != null || props["aria-invalid"]}
        className={cn(control({ kind: "text" }), className)}
      />
    </Field>
  );
});

export type TextareaProps = FieldCopy & ComponentPropsWithoutRef<"textarea">;

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { id, label, helper, error, className, disabled, ...props },
  ref,
) {
  const field = useField(id, props["aria-describedby"], helper, error);
  return (
    <Field {...{ label, helper, error, disabled }} id={field.id}>
      <textarea
        {...props}
        {...field}
        ref={ref}
        disabled={disabled}
        aria-invalid={error != null || props["aria-invalid"]}
        className={cn(control({ kind: "area" }), className)}
      />
    </Field>
  );
});

export type SelectProps = FieldCopy & Omit<ComponentPropsWithoutRef<"select">, "multiple" | "size">;

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { id, label, helper, error, className, disabled, children, ...props },
  ref,
) {
  const field = useField(id, props["aria-describedby"], helper, error);
  return (
    <Field {...{ label, helper, error, disabled }} id={field.id}>
      <div className="relative">
        <select
          {...props}
          {...field}
          ref={ref}
          disabled={disabled}
          aria-invalid={error != null || props["aria-invalid"]}
          className={cn(control({ kind: "select" }), className)}
        >
          {children}
        </select>
        <ChevronDown
          aria-hidden="true"
          size={16}
          strokeWidth={1.5}
          className="pointer-events-none absolute end-ui-12 top-1/2 -translate-y-1/2 text-text-muted"
        />
      </div>
    </Field>
  );
});

export type SearchFieldProps = Omit<TextFieldProps, "type">;

export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField(
  { id, label, helper, error, className, disabled, ...props },
  ref,
) {
  const field = useField(id, props["aria-describedby"], helper, error);
  return (
    <Field {...{ label, helper, error, disabled }} id={field.id}>
      <div className="relative">
        <input
          {...props}
          {...field}
          ref={ref}
          type="search"
          disabled={disabled}
          aria-invalid={error != null || props["aria-invalid"]}
          className={cn(control({ kind: "search" }), className)}
        />
        <Search
          aria-hidden="true"
          size={16}
          strokeWidth={1.5}
          className="pointer-events-none absolute start-ui-12 top-1/2 -translate-y-1/2 text-text-muted"
        />
      </div>
    </Field>
  );
});
