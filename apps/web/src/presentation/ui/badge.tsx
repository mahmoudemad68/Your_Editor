"use client";

import { cva } from "class-variance-authority";
import { CircleAlert, CircleCheck, Clock, Info, LoaderCircle, X } from "lucide-react";
import type { ComponentPropsWithoutRef } from "react";
import { useMessages } from "../i18n";
import { cn } from "../cn";

export type BadgeTone = "neutral" | "plain" | "info" | "success" | "error" | "warning";

const badge = cva(
  "ui-label inline-flex min-h-ui-24 w-fit items-center gap-ui-4 rounded-999 px-ui-8 py-0.5",
  {
    variants: {
      tone: {
        neutral: "bg-surface-sunken text-text-secondary",
        // Figma draws Queued and Cancelled as an icon and label without a fill.
        plain: "text-text-secondary",
        info: "bg-status-info-surface text-status-info-text",
        success: "bg-status-success-surface text-status-success-text",
        error: "bg-status-danger-surface text-status-danger-text",
        warning: "bg-status-warning-surface text-status-warning-text",
      },
    },
  },
);

export type BadgeProps = ComponentPropsWithoutRef<"span"> & { tone?: BadgeTone };

export function Badge({ tone = "neutral", className, ...props }: BadgeProps) {
  return <span {...props} className={cn(badge({ tone }), className)} />;
}

const statuses = {
  queued: { tone: "plain", Icon: Clock },
  processing: { tone: "info", Icon: LoaderCircle },
  ready: { tone: "success", Icon: CircleCheck },
  failed: { tone: "error", Icon: CircleAlert },
  cancelled: { tone: "plain", Icon: X },
  demo: { tone: "warning", Icon: Info },
} satisfies Record<string, { tone: BadgeTone; Icon: typeof Info }>;

export type Status = keyof typeof statuses;

export type StatusBadgeProps = Omit<BadgeProps, "tone" | "children"> & {
  status: Status;
  label?: string;
};

export function StatusBadge({ status, label, ...props }: StatusBadgeProps) {
  const { Icon, tone } = statuses[status];
  const defaultLabel = useMessages().ui[status];
  return (
    <Badge {...props} tone={tone}>
      <Icon size={20} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
      {label?.trim() || defaultLabel}
    </Badge>
  );
}
