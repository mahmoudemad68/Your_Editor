import type { DemoScenarioSummary } from "../../contracts/workspace-mode";
import { ScenarioTitle } from "./scenario-title";

const LANGUAGE_NAMES: Record<string, string> = { en: "English", ar: "Arabic" };

/** Demo entry page: explains the demo and lets the visitor choose a sample scenario. */
export function DemoEntry({ scenarios }: { scenarios: readonly DemoScenarioSummary[] }) {
  return (
    <main className="mx-auto w-full max-w-5xl min-w-0 px-4 py-8 md:px-8">
      <h1 className="text-2xl font-semibold tracking-tight">Explore the EditAgent demo</h1>
      <p className="mt-2 max-w-prose text-muted">
        Choose a sample scenario. Each one opens a workspace filled with authored sample data.
        Operations are simulated: no media is uploaded, nothing is sent to an AI model and no video
        is rendered.
      </p>
      <h2 className="mt-8 text-lg font-semibold">Sample scenarios</h2>
      <ul className="mt-4 grid gap-4 md:grid-cols-2">
        {scenarios.map((scenario) => (
          <li
            key={scenario.scenarioId}
            className="flex min-w-0 flex-col rounded-lg border border-line bg-panel p-4"
          >
            <h3 className="overflow-anywhere font-semibold">
              <ScenarioTitle scenario={scenario} />
            </h3>
            <p className="mt-1 text-sm text-muted">{scenario.description}</p>
            <p className="mt-2 text-xs text-muted">
              Spoken language:{" "}
              {scenario.languages.map((tag) => LANGUAGE_NAMES[tag] ?? tag).join(" and ")}
            </p>
            <p className="mt-1 text-xs text-muted">{scenario.provenance.note}</p>
            <p className="mt-ui-16 flex flex-wrap items-center gap-ui-12">
              <a
                href={`/demo/projects/${encodeURIComponent(scenario.projectId)}/editor`}
                className="inline-flex min-h-ui-44 items-center rounded-6 bg-accent px-ui-16 font-medium text-accent-ink"
              >
                Open demo
                <span className="sr-only">
                  : <ScenarioTitle scenario={scenario} />
                </span>
              </a>
              <a
                href={`/demo/workspaces/${encodeURIComponent(scenario.scenarioId)}`}
                className="inline-flex min-h-ui-44 items-center rounded-6 border border-line px-ui-16 font-medium"
              >
                Open demo workspace
                <span className="sr-only">
                  : <ScenarioTitle scenario={scenario} />
                </span>
              </a>
              <a
                className="inline-flex min-h-ui-36 items-center underline underline-offset-4"
                href={`/demo/projects/${encodeURIComponent(scenario.projectId)}/media`}
              >
                Media library
                <span className="sr-only">
                  {" "}
                  for <ScenarioTitle scenario={scenario} />
                </span>
              </a>
              <a
                className="inline-flex min-h-ui-36 items-center underline underline-offset-4"
                href={`/demo/projects/${encodeURIComponent(scenario.projectId)}/runs`}
              >
                AI runs
                <span className="sr-only">
                  {" "}
                  for <ScenarioTitle scenario={scenario} />
                </span>
              </a>
            </p>
          </li>
        ))}
      </ul>
    </main>
  );
}
