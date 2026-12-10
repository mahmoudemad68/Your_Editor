import { DEMO_LABEL } from "../../contracts/workspace-mode";
import { Banner } from "../ui/banner";

/**
 * Persistent demo label for every demo route. It is the page's banner landmark (a top-level
 * <header>) and states the mode in text, so it never relies on colour alone.
 */
export function DemoBanner() {
  return (
    <Banner
      as="header"
      variant="demo"
      showIcon={false}
      className="sticky top-0 z-20 rounded-none border-0 border-b-2 border-border-focus bg-panel-raised px-4 py-2 text-paper"
      aria-label="Demo mode"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="rounded-sm border border-border-focus px-1.5 py-0.5 text-xs font-semibold tracking-wide text-border-focus uppercase">
            Demo
          </span>
          <strong className="font-semibold">{DEMO_LABEL}</strong>
          <span className="text-muted">
            Sample projects with simulated results. Nothing here uses your account or your media.
          </span>
        </p>
        <a href="/" className="text-sm font-medium text-paper underline underline-offset-4">
          Leave demo
        </a>
      </div>
    </Banner>
  );
}
