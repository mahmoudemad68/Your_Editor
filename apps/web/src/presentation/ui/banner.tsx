import { cva } from "class-variance-authority";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { cn } from "../cn";
import { IconButton } from "./button";

export type NoticeTone = "info" | "success" | "warning" | "error";

const notice = cva("flex min-w-0 items-center gap-ui-8 rounded-8 border border-current p-ui-12", {
  variants: {
    variant: {
      info: "bg-status-info-surface text-status-info-text",
      success: "bg-status-success-surface text-status-success-text",
      warning: "bg-status-warning-surface text-status-warning-text",
      error: "bg-status-danger-surface text-status-danger-text",
      demo: "bg-status-warning-surface text-status-warning-text",
    },
  },
});

const iconByTone = {
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  error: CircleAlert,
  demo: Info,
};

export type BannerProps = Omit<ComponentPropsWithoutRef<"div">, "title"> & {
  as?: "div" | "header";
  variant?: NoticeTone | "demo";
  title?: ReactNode;
  description?: ReactNode;
  showIcon?: boolean;
  onDismiss?: () => void;
  dismissLabel?: string;
};

export function Banner({
  as: Element = "div",
  variant = "info",
  title,
  description,
  showIcon = true,
  onDismiss,
  dismissLabel = "Dismiss notification",
  children,
  className,
  ...props
}: BannerProps) {
  const Icon = iconByTone[variant];
  return (
    <Element {...props} className={cn(notice({ variant }), className)}>
      {showIcon && <Icon aria-hidden="true" size={20} strokeWidth={1.5} className="shrink-0" />}
      <div className="min-w-0 flex-1 wrap-anywhere">
        {title != null && <p className="ui-label">{title}</p>}
        {description != null && <p className="ui-label font-normal">{description}</p>}
        {children}
      </div>
      {onDismiss && variant !== "demo" && (
        <IconButton
          size="sm"
          aria-label={dismissLabel}
          icon={<X size={16} strokeWidth={1.5} />}
          onClick={onDismiss}
          className="text-current"
        />
      )}
    </Element>
  );
}
