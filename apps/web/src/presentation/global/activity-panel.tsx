"use client";

import Link from "../locale-link";
import { useMessages } from "../i18n";
import { StatusBadge } from "../ui/badge";
import { globalCopy } from "./copy";
import { isActive, type ActivityItem } from "./activity";
import type { ProjectScope } from "./workspace-access";

export function ActivityPanel({
  items,
  scope,
  notifications,
  onNavigate,
}: {
  items: readonly ActivityItem[];
  scope: ProjectScope | null;
  notifications: boolean;
  onNavigate: () => void;
}) {
  const { language } = useMessages();
  const copy = globalCopy[language];
  const rows = items.filter((item) => notifications !== isActive(item));
  const time = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="grid gap-ui-16">
      {!scope || rows.length === 0 ? (
        <p className="ui-body text-text-secondary">
          {scope ? (notifications ? copy.noNotifications : copy.noJobs) : copy.selectProject}
        </p>
      ) : (
        <ul className="grid max-h-[min(46dvh,26rem)] gap-ui-8 overflow-y-auto p-0.5">
          {rows.map(({ event, job, status, progress }) => {
            const render = job === "render";
            const title = copy.jobs[job];
            return (
              <li
                key={event.jobId}
                className="grid gap-ui-8 rounded-8 border border-border-default bg-surface p-ui-8"
              >
                <div className="flex flex-wrap items-center justify-between gap-ui-4">
                  <Link
                    href={render ? scope.renders : scope.media}
                    prefetch={false}
                    onNavigate={onNavigate}
                    className="ui-label inline-flex min-h-ui-36 items-center rounded-4 underline underline-offset-4"
                  >
                    {title}
                  </Link>
                  <StatusBadge status={status} label={copy.status[status]} />
                </div>
                {status === "processing" && progress !== undefined && (
                  <progress aria-label={title} max={100} value={progress} className="ui-progress" />
                )}
                {notifications && Number.isFinite(Date.parse(event.occurredAt)) && (
                  <time dateTime={event.occurredAt} className="ui-caption text-text-secondary">
                    {time.format(new Date(event.occurredAt))}
                  </time>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {notifications && (
        <p className="ui-label rounded-8 bg-surface-sunken p-ui-12 text-text-secondary">
          {copy.inbox}
        </p>
      )}
    </div>
  );
}
