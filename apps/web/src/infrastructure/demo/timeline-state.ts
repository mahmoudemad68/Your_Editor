import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import type {
  DemoPanelEdit,
  DemoPanelState,
  DemoPanelTimeline,
} from "../../contracts/demo-panels-port";
import type { EditorTimeline } from "../../editor-contract";
import type { DemoFixture } from "./fixtures";
import { copy } from "./outcomes";
import { updateDemoPanels } from "./panel-edits";

/** Fixture timeline with one reversible change, matching the editor's demo history controls. */
export class DemoTimelineState {
  private currentState: { base: EditorTimeline; snapshot: DemoPanelTimeline };
  private previous: typeof this.currentState | null = null;
  private undone: typeof this.currentState | null = null;

  constructor(private readonly fixture: DemoFixture) {
    this.currentState = { base: fixture.timeline, snapshot: copy(fixture.timeline) };
  }

  current(timelineId: string): DemoPanelTimeline | null {
    const { snapshot } = this.currentState;
    return snapshot.timeline.id === timelineId ? copy(snapshot) : null;
  }

  private commit(base: EditorTimeline, demoPanels?: DemoPanelState) {
    const snapshot = copy(base) as DemoPanelTimeline;
    if (demoPanels) {
      snapshot.demoPanels = copy(demoPanels);
      snapshot.stateSha256 = bytesToHex(
        sha256(new TextEncoder().encode(JSON.stringify([base.stateSha256, demoPanels]))),
      );
    }
    if (snapshot.stateSha256 === this.currentState.snapshot.stateSha256) return false;
    this.previous = this.currentState;
    this.undone = null;
    this.currentState = { base, snapshot };
    return true;
  }

  applyPrepared(): boolean {
    const prepared = this.fixture.editedTimeline;
    return Boolean(prepared && this.commit(prepared, this.currentState.snapshot.demoPanels));
  }

  applyPanelEdit(edit: DemoPanelEdit): boolean {
    const panels = updateDemoPanels(this.currentState.snapshot, edit);
    if (!panels) return false;
    this.commit(this.currentState.base, panels);
    return true;
  }

  undo(): boolean {
    if (!this.previous) return false;
    this.undone = this.currentState;
    this.currentState = this.previous;
    this.previous = null;
    return true;
  }

  redo(): boolean {
    if (!this.undone) {
      // The original demo adapter exposes its prepared after-state from the untouched fixture.
      return !this.previous && !this.currentState.snapshot.demoPanels && this.applyPrepared();
    }
    this.previous = this.currentState;
    this.currentState = this.undone;
    this.undone = null;
    return true;
  }

  reset(): void {
    this.currentState = { base: this.fixture.timeline, snapshot: copy(this.fixture.timeline) };
    this.previous = null;
    this.undone = null;
  }
}
