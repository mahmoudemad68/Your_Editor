import { Circle, CircleCheck, LoaderCircle } from "lucide-react";
import { cn } from "../cn";

interface ProgressBase {
  label: string;
  state?: "active" | "complete" | "indeterminate";
  className?: string;
}

export type ProgressProps = ProgressBase &
  (
    | {
        kind?: "linear" | "circular";
        value?: number;
        workingLabel?: string;
        formatValue?: (value: number) => string;
      }
    | {
        kind: "stepper";
        stages: readonly string[];
        currentStage: number;
        statusLabels?: { complete: string; pending: string; current: string };
      }
  );

const defaults = { complete: "Complete", pending: "Pending", current: "In progress" };

export function Progress(props: ProgressProps) {
  const { label, state, className } = props;
  const frame = "ui-label min-w-0 rounded-8 bg-surface p-ui-12";

  if (props.kind === "stepper") {
    const labels = props.statusLabels ?? defaults;
    return (
      <ol aria-label={label} className={cn(frame, "grid gap-ui-4", className)}>
        {props.stages.map((stage, index) => {
          const complete = state === "complete" || index < props.currentStage;
          const active = !complete && index === props.currentStage;
          const Icon = complete ? CircleCheck : active ? LoaderCircle : Circle;
          const tone = complete
            ? "text-status-success-text"
            : active
              ? "text-status-info-text"
              : "text-text-muted";
          return (
            <li
              key={index}
              aria-current={active ? "step" : undefined}
              className="flex items-center gap-ui-8"
            >
              <Icon
                size={20}
                strokeWidth={1.5}
                aria-hidden="true"
                className={cn(
                  "shrink-0",
                  tone,
                  active && state === "indeterminate" && "motion-safe:animate-spin",
                )}
              />
              <span className={active ? "text-text-primary" : "font-normal text-text-secondary"}>
                {stage}
              </span>
              <span className="sr-only">
                {complete ? labels.complete : active ? labels.current : labels.pending}
              </span>
            </li>
          );
        })}
      </ol>
    );
  }

  const amount =
    state === "complete"
      ? 100
      : state === "indeterminate" || props.value == null
        ? undefined
        : Math.min(100, Math.max(0, props.value));
  const text =
    amount === undefined
      ? (props.workingLabel ?? "Working…")
      : (props.formatValue?.(amount) ?? `${amount}%`);
  const finished = amount === 100;

  if (props.kind === "circular") {
    return (
      <div
        role="progressbar"
        aria-label={label}
        aria-valuenow={amount}
        aria-valuetext={amount === undefined || props.formatValue ? text : undefined}
        className={cn(frame, "flex items-center justify-center gap-ui-8", className)}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 32 32"
          className={cn(
            "size-ui-32 shrink-0 -rotate-90 fill-none",
            finished ? "text-status-success-text" : "text-status-info-text",
            amount === undefined && "motion-safe:animate-spin",
          )}
        >
          <circle cx="16" cy="16" r="14" stroke="var(--color-border-strong)" strokeWidth="1" />
          <circle
            cx="16"
            cy="16"
            r="14"
            pathLength="100"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray={`${amount === 100 ? 100 : (amount ?? 24)} 100`}
          />
        </svg>
        <span>{text}</span>
      </div>
    );
  }

  return (
    <div className={cn(frame, "grid gap-ui-8", className)}>
      <div aria-hidden="true" className="flex flex-wrap justify-between gap-ui-4">
        <span>{label}</span>
        <span className="ui-caption text-text-secondary">{text}</span>
      </div>
      <progress
        aria-label={label}
        aria-valuetext={amount === undefined || props.formatValue ? text : undefined}
        max={100}
        value={amount}
        data-complete={finished || undefined}
        className="ui-progress"
      />
    </div>
  );
}
