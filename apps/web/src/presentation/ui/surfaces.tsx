import { contentLanguage } from "../text/content-language";
import { cva } from "class-variance-authority";
import { ChevronRight, CircleAlert, Film, FolderOpen, Search, UserRound } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { cn } from "../cn";
import { Tooltip } from "./tooltip";

export interface AvatarProps {
  name: string;
  initials?: string;
  size?: "sm" | "md" | "lg";
  kind?: "initials" | "fallback";
  className?: string;
}

const avatar = cva(
  "ui-label inline-grid shrink-0 place-items-center rounded-999 bg-status-info-surface text-status-info-text",
  { variants: { size: { sm: "size-ui-28", md: "size-ui-36", lg: "size-ui-44" } } },
);

export function Avatar({ name, initials, kind = "initials", size = "md", className }: AvatarProps) {
  const letters =
    initials ??
    name
      .trim()
      .split(/\s+/u)
      .slice(0, 2)
      .map((part) => Array.from(part)[0])
      .join("")
      .toLocaleUpperCase();
  return (
    <span role="img" aria-label={name} className={cn(avatar({ size }), className)}>
      {kind === "fallback" || !letters ? (
        <UserRound size={16} strokeWidth={1.5} aria-hidden="true" />
      ) : (
        <span aria-hidden="true">{letters}</span>
      )}
    </span>
  );
}

export function Kbd({ className, children, ...props }: ComponentPropsWithoutRef<"kbd">) {
  return (
    <kbd
      {...props}
      dir="ltr"
      className={cn(
        "timecode inline-flex min-h-ui-24 items-center rounded-4 border border-border-default bg-surface-sunken px-ui-4 text-text-secondary",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export interface BreadcrumbProps {
  label: string;
  items: readonly { label: ReactNode; href?: string; truncate?: boolean }[];
  className?: string;
  singleLine?: boolean;
}

export function Breadcrumb({ label, items, className, singleLine }: BreadcrumbProps) {
  return (
    <nav aria-label={label} className={className}>
      <ol
        className={cn(
          "ui-label flex items-center gap-ui-4 text-text-secondary",
          !singleLine && "flex-wrap",
        )}
      >
        {items.map((item, index) => (
          <li
            key={index}
            className={cn(
              "inline-flex min-w-0 items-center gap-ui-4",
              singleLine && !item.truncate && "shrink-0 whitespace-nowrap",
              item.truncate && "[&>span]:[min-inline-size:0]",
            )}
          >
            {index > 0 && (
              <ChevronRight
                size={14}
                strokeWidth={1.5}
                aria-hidden="true"
                className="ui-mirror-rtl shrink-0"
              />
            )}
            {index === items.length - 1 ? (
              <span aria-current="page" className="px-ui-4 text-text-primary wrap-anywhere">
                {item.label}
              </span>
            ) : item.href ? (
              <BreadcrumbLink href={item.href} label={item.label} truncate={item.truncate} />
            ) : (
              <span className="px-ui-4">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function BreadcrumbLink({
  href,
  label,
  truncate,
}: {
  href: string;
  label: ReactNode;
  truncate?: boolean;
}) {
  const link = (
    <a
      href={href}
      className="inline-flex min-h-ui-24 min-w-ui-24 items-center rounded-4 px-ui-4 underline underline-offset-2 hover:text-text-primary"
    >
      {truncate ? (
        <bdi
          dir="auto"
          lang={typeof label === "string" ? contentLanguage(label) : undefined}
          className="truncate"
        >
          {label}
        </bdi>
      ) : (
        label
      )}
    </a>
  );
  return truncate ? (
    <Tooltip
      placement="below"
      describesTrigger={false}
      content={
        <bdi
          dir="auto"
          lang={typeof label === "string" ? contentLanguage(label) : undefined}
          className="wrap-anywhere"
        >
          {label}
        </bdi>
      }
    >
      {link}
    </Tooltip>
  ) : (
    link
  );
}

export type CardProps = Omit<ComponentPropsWithoutRef<"article">, "title"> & {
  title?: ReactNode;
  href?: string;
  cover?: ReactNode;
  archivedLabel?: string;
};

export function Card({
  title,
  cover,
  href,
  archivedLabel,
  className,
  children,
  ...props
}: CardProps) {
  return (
    <article
      {...props}
      className={cn(
        "grid min-w-0 gap-ui-12 rounded-12 border border-border-default bg-surface p-ui-12 text-text-primary",
        href &&
          "hover:border-border-strong hover:bg-surface-raised focus-within:border-border-focus",
        className,
      )}
    >
      {cover && <div className="min-w-0 overflow-hidden rounded-8 bg-surface-sunken">{cover}</div>}
      {title && (
        <div className="flex flex-wrap items-center justify-between gap-ui-8">
          <p className="ui-label min-w-0 wrap-anywhere">
            {href ? (
              <a
                className="inline-flex min-h-ui-24 min-w-ui-24 items-center rounded-4 underline-offset-4 hover:underline"
                href={href}
              >
                {title}
              </a>
            ) : (
              title
            )}
          </p>
          {archivedLabel && (
            <span className="ui-caption rounded-999 bg-surface-sunken px-ui-8 py-ui-4 text-text-secondary">
              {archivedLabel}
            </span>
          )}
        </div>
      )}
      {children}
    </article>
  );
}

export interface PlaceholderStateProps {
  context: "projects" | "media" | "search";
  title: ReactNode;
  description: ReactNode;
  action?: ReactNode;
  className?: string;
}

const contextIcons = { projects: FolderOpen, media: Film, search: Search };

function PlaceholderState({
  context,
  title,
  description,
  action,
  className,
  error,
}: PlaceholderStateProps & { error?: boolean }) {
  const Icon = error ? CircleAlert : contextIcons[context];
  return (
    <div
      className={cn(
        "grid justify-items-center gap-ui-12 rounded-12 border border-border-default bg-surface p-ui-20 text-center",
        className,
      )}
    >
      <span
        className={cn(
          "grid size-ui-44 place-items-center rounded-12",
          error
            ? "bg-status-danger-surface text-status-danger-text"
            : "bg-surface-raised text-text-secondary",
        )}
      >
        <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
      </span>
      <p className="font-semibold">{title}</p>
      <p className="ui-label font-normal text-text-secondary">{description}</p>
      {action}
    </div>
  );
}

export function EmptyState(props: PlaceholderStateProps) {
  return <PlaceholderState {...props} />;
}

export function ErrorState(props: PlaceholderStateProps) {
  return <PlaceholderState {...props} error />;
}

export interface SkeletonProps {
  kind?: "card" | "list-row" | "text-block";
  className?: string;
}

export function Skeleton({ kind = "card", className }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "gap-ui-8 rounded-8 bg-surface p-ui-12",
        kind === "list-row" ? "flex items-center" : "grid",
        className,
      )}
    >
      {kind === "card" && <div className="h-ui-64 rounded-6 bg-surface-raised" />}
      {kind === "list-row" && <div className="size-ui-36 shrink-0 rounded-6 bg-surface-raised" />}
      <div className="grid flex-1 gap-ui-8">
        <div className="h-ui-12 w-3/4 rounded-4 bg-surface-raised" />
        <div className="h-ui-8 w-1/2 rounded-4 bg-surface-raised" />
      </div>
    </div>
  );
}
