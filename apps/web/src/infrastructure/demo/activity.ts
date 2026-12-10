import type { RenderHistoryEntry, RunHistoryEntry } from "../../contracts/history-port";

/** In-memory record of simulated runs and renders in one demo workspace. */
export class DemoActivity {
  private readonly runEntries: RunHistoryEntry[] = [];
  private readonly renderEntries: RenderHistoryEntry[] = [];

  recordRun(entry: RunHistoryEntry): void {
    const index = this.runEntries.findIndex((item) => item.runId === entry.runId);
    if (index >= 0) this.runEntries[index] = entry;
    else this.runEntries.unshift(entry);
  }

  recordRender(entry: RenderHistoryEntry): void {
    const index = this.renderEntries.findIndex((item) => item.jobId === entry.jobId);
    if (index >= 0) this.renderEntries[index] = entry;
    else this.renderEntries.unshift(entry);
  }

  runs(): readonly RunHistoryEntry[] {
    return this.runEntries.map((entry) => ({ ...entry }));
  }

  renders(): readonly RenderHistoryEntry[] {
    return this.renderEntries.map((entry) => ({ ...entry }));
  }
}
