"use client";

import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { LoaderCircle } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cn } from "../cn";

const legacyButton = cva(
  "inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        primary: "bg-accent text-accent-ink hover:brightness-105",
        secondary: "border border-line bg-panel-raised text-paper hover:bg-panel",
        danger: "bg-danger text-white hover:brightness-105",
        ghost: "text-paper hover:bg-panel-raised",
      },
    },
    defaultVariants: { variant: "secondary" },
  },
);

const button = cva(
  "ui-label inline-flex shrink-0 items-center justify-center gap-ui-8 rounded-6 border border-transparent text-center [transition:color_var(--duration-ui-fast)_var(--ease-ui-standard),background-color_var(--duration-ui-fast)_var(--ease-ui-standard)] disabled:cursor-not-allowed aria-disabled:cursor-not-allowed data-loading:cursor-progress [&:is(:disabled,[aria-disabled=true]):not([data-loading])]:bg-action-disabled [&:is(:disabled,[aria-disabled=true]):not([data-loading])]:text-text-disabled",
  {
    variants: {
      variant: {
        primary:
          "border-border-focus bg-action-default text-text-on-accent enabled:hover:bg-action-hover enabled:active:bg-action-pressed [&:is(:disabled,[aria-disabled=true]):not([data-loading])]:border-transparent",
        secondary:
          "border-border-strong bg-surface-raised text-text-primary enabled:hover:bg-action-neutral-hover enabled:active:border-text-muted enabled:active:bg-action-neutral-pressed",
        danger:
          "bg-action-danger text-text-on-danger enabled:hover:bg-action-danger-hover enabled:active:bg-action-danger-pressed",
        ghost:
          "bg-action-transparent text-text-primary enabled:hover:bg-action-neutral-hover enabled:active:bg-action-neutral-pressed",
      },
      size: {
        sm: "min-h-ui-28 px-ui-8",
        md: "min-h-ui-36 px-ui-12",
        lg: "min-h-ui-44 px-ui-16",
      },
      iconOnly: { true: "px-0" },
    },
    // Figma's icon-only buttons keep the labelled button's inline padding around a 16 px glyph:
    // MD measures 40 × 36 px, so SM is 32 × 28 px and LG is 48 × 44 px.
    compoundVariants: [
      { iconOnly: true, size: "sm", className: "w-ui-32" },
      { iconOnly: true, size: "md", className: "w-ui-40" },
      { iconOnly: true, size: "lg", className: "w-ui-48" },
    ],
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

type ButtonOptions = VariantProps<typeof button>;
type NativeProps = ButtonHTMLAttributes<HTMLButtonElement> &
  ButtonOptions & {
    asChild?: false;
    loading?: boolean;
    /** While `loading`, ignore clicks but keep focus. A disabled button would lose it. */
    focusableWhenLoading?: boolean;
    icon?: ReactNode;
  };
type SlottedProps = ButtonHTMLAttributes<HTMLButtonElement> &
  Pick<ButtonOptions, "variant" | "size"> & {
    asChild: true;
    loading?: boolean;
    focusableWhenLoading?: never;
    icon?: never;
    iconOnly?: never;
  };
export type ButtonProps =
  | (NativeProps & {
      iconOnly?: false | null;
    })
  | (NativeProps & {
      iconOnly: true;
      icon: ReactNode;
      "aria-label": string;
    })
  | SlottedProps;

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    className,
    variant,
    size,
    iconOnly,
    asChild,
    disabled,
    loading,
    focusableWhenLoading,
    icon,
    children,
    type = "button",
    ...props
  },
  ref,
) {
  // Existing screens keep their original sizing and styling until they opt into the library.
  const designSystem = size != null || icon != null || iconOnly || loading != null;
  const classes = cn(
    designSystem ? button({ variant, size, iconOnly }) : legacyButton({ variant }),
    className,
  );
  const blocked = Boolean(disabled || loading);
  const focusable = Boolean(loading && focusableWhenLoading && !disabled);

  if (asChild) {
    return (
      <Slot
        {...props}
        ref={ref}
        className={classes}
        aria-busy={loading || props["aria-busy"]}
        aria-disabled={blocked || props["aria-disabled"]}
        data-loading={loading || undefined}
        tabIndex={blocked ? -1 : props.tabIndex}
        onClickCapture={
          blocked
            ? (event) => {
                event.preventDefault();
                event.stopPropagation();
              }
            : props.onClickCapture
        }
      >
        {children}
      </Slot>
    );
  }

  return (
    <button
      {...props}
      ref={ref}
      type={type}
      className={classes}
      disabled={blocked && !focusable}
      aria-disabled={focusable || props["aria-disabled"]}
      aria-busy={loading || props["aria-busy"]}
      onClick={focusable ? (event) => event.preventDefault() : props.onClick}
      data-loading={loading || undefined}
    >
      {loading ? (
        <LoaderCircle
          aria-hidden="true"
          size={16}
          strokeWidth={1.5}
          className="motion-safe:animate-spin"
        />
      ) : icon ? (
        <span aria-hidden="true" className="inline-flex shrink-0">
          {icon}
        </span>
      ) : null}
      {iconOnly ? null : children}
    </button>
  );
});

export type IconButtonProps = Omit<NativeProps, "icon" | "iconOnly" | "children"> & {
  "aria-label": string;
  icon: ReactNode;
  directional?: boolean;
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { variant = "ghost", size = "md", directional, icon, ...props },
  ref,
) {
  return (
    <Button
      {...props}
      ref={ref}
      variant={variant}
      size={size}
      iconOnly
      icon={directional ? <span className="ui-mirror-rtl inline-flex">{icon}</span> : icon}
    />
  );
});
