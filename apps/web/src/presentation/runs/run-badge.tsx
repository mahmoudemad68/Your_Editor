import type { AgentRunStatus } from "../../contracts/agent-port";
import { StatusBadge } from "../ui/badge";

export function RunBadge({ status, label }: { status: AgentRunStatus; label: string }) {
  return (
    <StatusBadge
      status={
        status === "completed"
          ? "ready"
          : status === "cancelled" || status === "failed" || status === "queued"
            ? status
            : "processing"
      }
      label={label}
    />
  );
}
