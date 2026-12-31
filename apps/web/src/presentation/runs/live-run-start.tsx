"use client";

import { Sparkles } from "lucide-react";
import { useId } from "react";
import { useMessages } from "../i18n";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/surfaces";
import { TargetFields, useTargetFields } from "./target-fields";
import { openPath, useStartRun } from "./use-start-run";

/** Starts the first short-form run of the timeline that is open in the editor, on its current saved
 * state, and opens the run. */
export function LiveRunStart({
  projectId,
  timelineId,
  loading,
  blocked,
  navigate = openPath,
}: {
  projectId: string;
  /** The saved timeline on screen, or undefined while there is none. */
  timelineId: string | undefined;
  loading: boolean;
  /** Why no run can start now, in the language of the page. */
  blocked: string | null;
  navigate?: (path: string) => void;
}) {
  const { liveRuns: copy } = useMessages();
  const fields = useTargetFields(undefined, { always: true, library: true });
  const { start, starting, error } = useStartRun(projectId, navigate);
  const blockedId = useId();
  if (!timelineId)
    return loading ? (
      <div role="status">
        <span className="sr-only">{copy.assistant.loading}</span>
        <Skeleton kind="text-block" />
      </div>
    ) : (
      <p className="ui-body text-text-secondary">{copy.assistant.noTimeline}</p>
    );
  return (
    <form
      noValidate
      aria-label={copy.assistant.title}
      className="grid gap-ui-12"
      onSubmit={(event) => {
        event.preventDefault();
        // Enter in a field submits too, also while the button cannot be pressed.
        if (blocked || starting) return;
        const read = fields.read();
        if (read) void start(timelineId, read.target);
      }}
    >
      <TargetFields state={fields} />
      {error && (
        <Banner role="alert" variant="error" title={copy.startFailed} description={error} />
      )}
      {blocked && (
        <p id={blockedId} className="ui-caption text-status-warning-text">
          {blocked}
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        size="md"
        className="justify-self-start"
        icon={<Sparkles size={16} />}
        loading={starting}
        focusableWhenLoading
        disabled={Boolean(blocked)}
        aria-describedby={blocked ? blockedId : undefined}
      >
        {starting ? copy.starting : copy.start}
      </Button>
    </form>
  );
}
