import type { RunRefusal } from "../../contracts/agent-port";
import type { CapabilityOutcome } from "../../contracts/capability-outcome";
import { platformName } from "../../contracts/platform-presets";
import { messagesFor } from "../i18n";
import type { Language } from "../preferences";
import { localizeProxyError, proxyErrorCopy } from "../proxy-error-copy";
import type { RunStep } from "./run-steps";

type LiveRunCopy = ReturnType<typeof messagesFor>["liveRuns"];
export type ResultView = keyof LiveRunCopy["views"];

/** Readable reason for a failed run request. Never shows an upstream message. */
export function runRequestError(outcome: CapabilityOutcome<unknown>, language: Language): string {
  const copy = messagesFor(language).liveRuns;
  if (outcome.kind === "unauthenticated") return copy.signIn;
  if (outcome.kind === "not-found") return copy.notFound;
  return (
    ("message" in outcome ? localizeProxyError(outcome.message, language) : undefined) ??
    proxyErrorCopy.AGENT_RUN_REQUEST_FAILED[language === "ar" ? 1 : 0]
  );
}

/** The read proves that the user may not see this run now: signed out, no access, or not found. */
export const isAccessDenied = (outcome: CapabilityOutcome<unknown> | undefined): boolean =>
  outcome?.kind === "unauthenticated" ||
  outcome?.kind === "forbidden" ||
  outcome?.kind === "not-found";

/** Title and reason for a run that cannot be shown. A refused read is not a role problem. */
export function runReadError(outcome: CapabilityOutcome<unknown>, language: Language) {
  const { liveRuns: copy, project } = messagesFor(language);
  if (outcome.kind === "unauthenticated")
    return { title: project.unauthorizedTitle, description: copy.signIn };
  if (isAccessDenied(outcome)) return { title: copy.noAccess, description: copy.notFound };
  return { title: copy.loadOneFailed, description: runRequestError(outcome, language) };
}

/** Copy for a stop code. Codes that need the same user action share one sentence. */
export function stopReasonText(reason: string, copy: LiveRunCopy): string {
  const key = Object.hasOwn(copy.reasons, reason)
    ? reason
    : reason.startsWith("PROVIDER_")
      ? "PROVIDER"
      : reason.endsWith("_BUDGET")
        ? "BUDGET"
        : reason.startsWith("RENDER_") || reason === "OUTPUT_INVALID"
          ? "RENDER"
          : reason;
  return Object.hasOwn(copy.reasons, key)
    ? copy.reasons[key as keyof LiveRunCopy["reasons"]]
    : copy.reasons.INTERNAL;
}

/** Why a run stopped. A refused request names the platform and its cap. */
export function runReasonText(
  run: { readonly stopReason?: string | null; readonly refusal?: RunRefusal },
  language: Language,
): string | undefined {
  const copy = messagesFor(language).liveRuns,
    { refusal } = run;
  if (refusal?.code === "platform_unsupported") return copy.platformUnsupported;
  if (refusal?.code === "target_required") return copy.targetRequired;
  if (refusal?.platform && refusal.requestedDurationUs && refusal.maximumDurationUs)
    return copy.durationAboveCap(
      platformName(refusal.platform, language),
      Number(refusal.requestedDurationUs) / 1_000_000,
      Number(refusal.maximumDurationUs) / 1_000_000,
    );
  return run.stopReason ? stopReasonText(run.stopReason, copy) : undefined;
}

export function stepLabel(step: RunStep, copy: LiveRunCopy): string {
  if (step.kind === "stage") return step.stage ? copy.stages[step.stage] : copy.run;
  return copy.stepKinds[step.kind];
}

export function runDate(createdAt: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    Number(createdAt),
  );
}

/** Length of a finished run in words, such as "5 minutes, 27 seconds". */
export function runDuration(durationMs: number, locale: string): string {
  const unit = (value: number, name: "hour" | "minute" | "second", digits = 0) =>
    new Intl.NumberFormat(locale, {
      style: "unit",
      unit: name,
      unitDisplay: "long",
      maximumFractionDigits: digits,
    }).format(value);
  // Most short runs end within a second, so they keep one decimal and never read as zero.
  if (durationMs < 9_950) return unit(Math.max(durationMs, 100) / 1000, "second", 1);
  const seconds = Math.round(durationMs / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const parts = [
    hours > 0 && unit(hours, "hour"),
    minutes > 0 && unit(minutes, "minute"),
    hours === 0 && seconds % 60 > 0 && unit(seconds % 60, "second"),
  ].filter((part) => part !== false);
  return new Intl.ListFormat(locale, { type: "unit", style: "long" }).format(parts);
}
