import type { EditorTimeline } from "../../editor-contract";
import type { DemoFixture } from "./fixtures";
import { copy } from "./outcomes";

/**
 * Timeline state of the demo workspace. It only ever holds the fixture's known snapshots:
 * the original timeline and, when authored, one prepared after-state. It never computes edits.
 */
export class DemoTimelineState {
  private snapshot: EditorTimeline;

  constructor(private readonly fixture: DemoFixture) {
    this.snapshot = copy(fixture.timeline);
  }

  current(timelineId: string): EditorTimeline | null {
    return this.snapshot.timeline.id === timelineId ? copy(this.snapshot) : null;
  }

  /** Moves to the prepared after-state. False when there is none or it is already applied. */
  applyPrepared(): boolean {
    const prepared = this.fixture.editedTimeline;
    if (!prepared || this.snapshot.stateSha256 === prepared.stateSha256) return false;
    this.snapshot = copy(prepared);
    return true;
  }

  /** Moves back from the prepared after-state to the original. False when nothing to revert. */
  revertPrepared(): boolean {
    const prepared = this.fixture.editedTimeline;
    if (!prepared || this.snapshot.stateSha256 !== prepared.stateSha256) return false;
    this.snapshot = copy(this.fixture.timeline);
    return true;
  }

  reset(): void {
    this.snapshot = copy(this.fixture.timeline);
  }
}
