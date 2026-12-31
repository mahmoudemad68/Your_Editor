import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { musicMoods } from "@editagent/schemas";
import type { ReactNode } from "react";
import type { AgentRunAdmission, AgentRunEvent, AgentRunRecord } from "../agent-run-contract";
import {
  agentRun,
  COMPLETED_STREAM,
  plannedRun,
  RUN_ID,
  RUN_PROJECT,
  RUN_RENDER,
  RUN_TIMELINE,
  shortFormRun,
  UNPLANNED_STREAM,
} from "../agent-run-test-fixture";
import { liveTransports, scriptedRunEvents } from "../live-transports-test-fixture";
import { messagesFor } from "../presentation/i18n";
import { PreferencesProvider } from "../presentation/preferences-provider";
import { LiveRunDetail } from "../presentation/runs/live-run-detail";
import { runDuration } from "../presentation/runs/live-run-copy";
import { LiveRunList } from "../presentation/runs/live-run-list";
import { LiveRunStart } from "../presentation/runs/live-run-start";
import { WorkspaceProvider } from "../presentation/workspace/workspace-provider";
import { createLiveWorkspace, type LiveTransports } from "./live-capabilities";

afterEach(cleanup);

const en = messagesFor("en").liveRuns;
const ar = messagesFor("ar").liveRuns;
const NEXT = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e99";
const ok = <T,>(data: T) => ({ ok: true as const, data });
const refused = (status: number, message: string) => ({ ok: false as const, status, message });

const mount = (transports: LiveTransports, children: ReactNode, language: "en" | "ar" = "en") =>
  render(
    <PreferencesProvider language={language}>
      <WorkspaceProvider capabilities={createLiveWorkspace(transports)}>
        {children}
      </WorkspaceProvider>
    </PreferencesProvider>,
  );

/** Opens one run whose record and events the test controls. */
async function openRun(
  first: AgentRunRecord,
  change: Parameters<typeof liveTransports>[0] = {},
  language: "en" | "ar" = "en",
) {
  const events = scriptedRunEvents();
  const state: {
    record: AgentRunRecord;
    reads: number;
    failure: ReturnType<typeof refused> | null;
  } = { record: first, reads: 0, failure: null };
  const paths: string[] = [];
  mount(
    liveTransports({
      ...change,
      agentRunEvents: events.stream,
      agentRuns: {
        read: async () => {
          state.reads += 1;
          return state.failure ?? ok(state.record);
        },
        ...change.agentRuns,
      },
    }),
    <LiveRunDetail projectId={RUN_PROJECT} runId={RUN_ID} navigate={(path) => paths.push(path)} />,
    language,
  );
  await screen.findByRole("heading", { name: messagesFor(language).liveRuns.run });
  return {
    state,
    paths,
    events,
    send: (stream: readonly AgentRunEvent[]) =>
      act(async () => {
        for (const event of stream) for (const listener of events.listeners) listener.event(event);
      }),
    connection: (value: "open" | "reconnecting" | "closed") =>
      act(async () => {
        for (const listener of events.listeners) listener.connection(value);
      }),
  };
}
const stepTexts = () => screen.queryAllByRole("listitem").map((item) => item.textContent ?? "");

test("recorded steps appear as they are emitted and a finished run shows both videos", async () => {
  const run = await openRun(plannedRun());
  assert.ok(screen.getByText(en.stepsWaiting));
  await run.send(COMPLETED_STREAM.slice(0, 8));
  assert.equal(stepTexts().length, 7);
  assert.match(stepTexts().at(-1)!, /editing\.trim-video@1\.0\.0/);
  assert.ok(stepTexts().at(-1)!.includes(en.stepStatus.running));
  assert.ok(screen.getByRole("button", { name: en.cancel }));
  assert.equal(screen.queryByRole("heading", { name: en.result }), null);

  run.state.record = plannedRun({ state: "Completed", renderJobId: RUN_RENDER });
  await run.send(COMPLETED_STREAM.slice(8));
  await screen.findByRole("heading", { name: en.result });
  assert.equal(stepTexts().length, 10);
  assert.ok(stepTexts().every((text) => text.includes(en.stepStatus.completed)));
  assert.equal(screen.queryByRole("button", { name: en.cancel }), null);

  const original = await screen.findByLabelText(en.original);
  assert.equal(original.getAttribute("src"), "https://media.test/original.mp4");
  const edited = await screen.findByLabelText("Rendered export");
  assert.equal(edited.getAttribute("src"), "https://media.test/edited.mp4");
  const download = screen.getByRole("link", { name: "Download MP4" });
  assert.equal(download.getAttribute("href"), "https://media.test/edited.mp4?download");

  const hidden = (element: HTMLElement) => element.closest("[hidden]") !== null;
  assert.deepEqual([hidden(original), hidden(edited)], [false, false]);
  fireEvent.click(screen.getByRole("radio", { name: en.views.edited }));
  assert.deepEqual([hidden(original), hidden(edited)], [true, false]);
  fireEvent.click(screen.getByRole("radio", { name: en.views.original }));
  assert.deepEqual([hidden(original), hidden(edited)], [false, true]);
});

test("a run without a planner explains why it stopped and can be run again", async () => {
  const admissions: AgentRunAdmission[] = [];
  const run = await openRun(
    agentRun({ source: { timelineId: RUN_TIMELINE, stateSha256: "a".repeat(64) } }),
    {
      agentRuns: {
        start: async (_project, admission) => {
          admissions.push(admission);
          return admissions.length === 1
            ? refused(502, "AGENT_RUN_REQUEST_FAILED")
            : ok(agentRun({ id: NEXT }));
        },
      },
    },
  );
  run.state.record = agentRun({
    state: "Failed",
    stopReason: "PLANNER_NOT_CONFIGURED",
    source: { timelineId: RUN_TIMELINE, stateSha256: "a".repeat(64) },
  });
  await run.send(UNPLANNED_STREAM);
  await screen.findByText(en.reasons.PLANNER_NOT_CONFIGURED);
  assert.equal(document.body.textContent?.includes("PLANNER_NOT_CONFIGURED"), false);
  assert.equal(screen.queryByRole("heading", { name: en.result }), null);

  fireEvent.change(screen.getByRole("combobox", { name: en.target.platform }), {
    target: {
      value: screen.getByRole<HTMLOptionElement>("option", { name: en.target.notShortForm }).value,
    },
  });
  fireEvent.click(screen.getByRole("button", { name: en.retry }));
  await screen.findByText(en.startFailed);
  assert.deepEqual(run.paths, []);
  fireEvent.click(screen.getByRole("button", { name: en.retry }));
  await waitFor(() => assert.deepEqual(run.paths, [`/projects/${RUN_PROJECT}/runs/${NEXT}`]));
  // The retry is bound to the timeline as it is saved now, and a lost response is not run twice.
  assert.deepEqual(admissions[0]!.source, {
    timelineId: RUN_TIMELINE,
    stateSha256: "b".repeat(64),
  });
  assert.equal(admissions[1]!.idempotencyKey, admissions[0]!.idempotencyKey);
  assert.ok(!("target" in admissions[0]!.source!));
});

test("a run without a timeline has no fields for a platform and a length", async () => {
  await openRun(agentRun({ state: "Failed", stopReason: "PLANNER_NOT_CONFIGURED", source: null }));
  assert.ok(await screen.findByRole("button", { name: en.retry }));
  assert.equal(screen.queryByRole("group", { name: en.target.legend }), null);
});

test("cancel reports a refusal, then shows the cancelled run", async () => {
  let attempts = 0;
  const run = await openRun(agentRun({ state: "Planning" }), {
    agentRuns: {
      cancel: async () =>
        ++attempts === 1
          ? refused(403, "AGENT_RUN_ROLE")
          : ok(agentRun({ state: "Cancelled", stopReason: "CANCELLED" })),
    },
  });
  await run.send(UNPLANNED_STREAM.slice(0, 3));
  fireEvent.click(screen.getByRole("button", { name: en.cancel }));
  await screen.findByText(en.cancelFailed);
  assert.ok(screen.getByRole("button", { name: en.cancel }));
  fireEvent.click(screen.getByRole("button", { name: en.cancel }));
  await screen.findByText(en.cancelledTitle);
  assert.ok(screen.getByText(en.reasons.CANCELLED));
  assert.equal(screen.queryByText(en.cancelFailed), null);
  assert.equal(screen.queryByRole("button", { name: en.cancel }), null);
  assert.ok(document.activeElement === screen.getByRole("heading", { name: en.run }));
});

test("a dropped stream is visible and a closed one can be opened again", async () => {
  const run = await openRun(agentRun({ state: "Observing" }));
  await run.send(UNPLANNED_STREAM.slice(0, 2));
  await run.connection("reconnecting");
  assert.ok(screen.getByText(en.reconnecting));
  await run.connection("open");
  assert.equal(screen.queryByText(en.reconnecting), null);
  assert.equal(stepTexts().length, 2);
  await run.connection("closed");
  assert.ok(screen.getByText(en.updatesStopped));
  fireEvent.click(screen.getByRole("button", { name: en.refresh }));
  await waitFor(() => assert.equal(screen.queryByText(en.updatesStopped), null));
  // The new subscription replays from the first event, so the old steps must not stay.
  await run.send(UNPLANNED_STREAM.slice(0, 3));
  assert.equal(stepTexts().length, 3);
});

for (const language of ["en", "ar"] as const) {
  const { liveRuns: copy, common, project } = messagesFor(language);

  test(`${language}: a failed re-read before the first step keeps the run and offers a retry`, async () => {
    const run = await openRun(agentRun({ state: "Planning" }), {}, language);
    run.state.failure = refused(502, "AGENT_RUN_REQUEST_FAILED");
    await run.connection("reconnecting");
    const alert = await screen.findByRole("alert");
    assert.ok(alert.textContent!.includes(copy.loadOneFailed));
    assert.equal(document.body.textContent!.includes("AGENT_RUN"), false);
    assert.ok(screen.getByRole("heading", { name: copy.run }));
    assert.ok(screen.getByText(copy.status.planning));
    assert.ok(screen.getByRole("button", { name: copy.cancel }));
    assert.ok(screen.getByText(copy.stepsWaiting));

    run.state.failure = null;
    run.state.record = agentRun({ state: "Failed", stopReason: "PLANNER_NOT_CONFIGURED" });
    fireEvent.click(screen.getByRole("button", { name: common.retry }));
    await screen.findByText(copy.reasons.PLANNER_NOT_CONFIGURED);
    assert.equal(screen.queryByText(copy.loadOneFailed), null);
  });

  test(`${language}: a failed re-read keeps the stop reason of a finished run`, async () => {
    const run = await openRun(
      agentRun({ state: "Failed", stopReason: "PLANNER_NOT_CONFIGURED" }),
      {},
      language,
    );
    run.state.failure = refused(502, "AGENT_RUN_REQUEST_FAILED");
    await run.connection("reconnecting");
    await screen.findByText(copy.loadOneFailed);
    assert.ok(screen.getByRole("button", { name: common.retry }));
    assert.ok(screen.getByText(copy.failedTitle));
    assert.ok(screen.getByText(copy.reasons.PLANNER_NOT_CONFIGURED));
  });

  test(`${language}: Refresh after access was lost shows the no-access state, not a blank page`, async () => {
    const run = await openRun(agentRun({ state: "Planning" }), {}, language);
    await run.send(UNPLANNED_STREAM.slice(0, 3));
    await run.connection("closed");
    await screen.findByText(copy.updatesStopped);
    run.state.failure = refused(404, "AGENT_RUN_ACCESS");
    fireEvent.click(screen.getByRole("button", { name: copy.refresh }));
    const alert = await screen.findByRole("alert");
    assert.ok(alert.textContent!.includes(copy.noAccess));
    assert.ok(alert.textContent!.includes(copy.notFound));
    // Nothing of the run stays on screen, also when the new stream is refused.
    await run.connection("closed");
    assert.ok(screen.getByText(copy.noAccess));
    assert.equal(screen.queryByRole("heading", { name: copy.run }), null);
    assert.deepEqual(stepTexts(), []);

    // A later outage must not bring the hidden run back.
    run.state.failure = refused(502, "AGENT_RUN_REQUEST_FAILED");
    fireEvent.click(screen.getByRole("button", { name: common.retry }));
    await screen.findByText(copy.loadOneFailed);
    assert.equal(screen.queryByRole("heading", { name: copy.run }), null);
    run.state.failure = null;
    fireEvent.click(screen.getByRole("button", { name: common.retry }));
    await screen.findByRole("heading", { name: copy.run });
    assert.equal(screen.queryByRole("alert"), null);
  });

  test(`${language}: a refused read names the right reason for 401 and 403`, async () => {
    const run = await openRun(agentRun({ state: "Planning" }), {}, language);
    run.state.failure = refused(403, "AGENT_RUN_ROLE");
    await run.connection("closed");
    await screen.findByText(copy.noAccess);
    assert.ok(screen.getByText(copy.notFound));
    assert.equal(screen.queryByRole("link", { name: project.signInAgain }), null);

    run.state.failure = refused(401, "AGENT_RUN_ACCESS");
    fireEvent.click(screen.getByRole("button", { name: common.retry }));
    await screen.findByText(copy.signIn);
    assert.ok(screen.getByText(project.unauthorizedTitle));
    assert.equal(
      screen.getByRole("link", { name: project.signInAgain }).getAttribute("href"),
      `/sign-in?returnTo=${encodeURIComponent(`/projects/${RUN_PROJECT}/runs/${RUN_ID}`)}`,
    );
  });
}

test("a cancelled run is hidden too when access is lost afterwards", async () => {
  const run = await openRun(agentRun({ state: "Planning" }), {
    agentRuns: {
      cancel: async () => ok(agentRun({ state: "Cancelled", stopReason: "CANCELLED" })),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: en.cancel }));
  await screen.findByText(en.cancelledTitle);
  run.state.failure = refused(404, "AGENT_RUN_ACCESS");
  await run.connection("closed");
  await screen.findByText(en.noAccess);
  assert.equal(screen.queryByText(en.cancelledTitle), null);
});

test("a missing run and a finished run without a render have their own states", async () => {
  mount(
    liveTransports({ agentRuns: { read: async () => refused(404, "AGENT_RUN_ACCESS") } }),
    <LiveRunDetail projectId={RUN_PROJECT} runId={RUN_ID} />,
  );
  await screen.findByText(en.noAccess);
  assert.ok(screen.getByText(en.notFound));
  cleanup();
  await openRun(plannedRun({ state: "Completed" }));
  await screen.findByText(en.noResult);
});

for (const [language, copy, platform] of [
  ["en", en, "TikTok"],
  ["ar", ar, "تيك توك"],
] as const) {
  test(`${language}: a request above the platform cap states the cap, in the run and in the list`, async () => {
    const refusedRun = shortFormRun({
      state: "Failed",
      stopReason: "TOOL_FAILED",
      planning: {
        stopReason: "CAPABILITY_UNAVAILABLE",
        refusal: {
          type: "urn:editagent:problem:duration-above-cap",
          title: "Duration above the platform limit",
          status: 422,
          detail: "English server text",
          code: "duration_above_cap",
          platform: "tiktok",
          requestedDurationUs: "90000000",
          maximumDurationUs: "60000000",
        },
      },
    });
    const text = copy.durationAboveCap(platform, 90, 60);
    assert.ok(text.includes(platform) && text.includes("60"));
    await openRun(refusedRun, {}, language);
    await screen.findByText(text);
    assert.equal(screen.queryByText(copy.reasons.CAPABILITY_UNAVAILABLE), null);
    assert.equal(screen.queryByText("English server text"), null);
    cleanup();
    mount(
      liveTransports({
        agentRuns: {
          list: async () =>
            ok({ schemaVersion: "1.0.0" as const, runs: [refusedRun], hasMore: false }),
        },
      }),
      <LiveRunList projectId={RUN_PROJECT} />,
      language,
    );
    await screen.findByText(text);
  });

  test(`${language}: a short-form run without its two fields asks for them`, async () => {
    await openRun(
      shortFormRun({
        state: "Failed",
        stopReason: "TOOL_FAILED",
        planning: {
          stopReason: "CAPABILITY_UNAVAILABLE",
          refusal: {
            type: "urn:editagent:problem:target-required",
            title: "Platform and length needed",
            status: 422,
            detail: "English server text",
            code: "target_required",
            platform: null,
            requestedDurationUs: null,
            maximumDurationUs: null,
          },
        },
      }),
      {},
      language,
    );
    await screen.findByText(copy.targetRequired);
    assert.equal(screen.queryByText("English server text"), null);
  });

  test(`${language}: the next run gets the platform and the length of the two fields`, async () => {
    const { target } = copy,
      admissions: AgentRunAdmission[] = [],
      run = await openRun(
        shortFormRun({
          state: "Failed",
          stopReason: "TOOL_FAILED",
          source: { timelineId: RUN_TIMELINE, stateSha256: "a".repeat(64) },
          planning: {
            stopReason: "CAPABILITY_UNAVAILABLE",
            refusal: {
              type: "urn:editagent:problem:target-required",
              title: "Platform and length needed",
              status: 422,
              detail: "English server text",
              code: "target_required",
              platform: null,
              requestedDurationUs: null,
              maximumDurationUs: null,
            },
          },
        }),
        {
          agentRuns: {
            start: async (_project, admission) => {
              admissions.push(admission);
              return admissions.length < 3
                ? refused(502, "AGENT_RUN_REQUEST_FAILED")
                : ok(agentRun({ id: NEXT }));
            },
          },
        },
        language,
      ),
      group = await screen.findByRole("group", { name: target.legend }),
      select = within(group).getByRole<HTMLSelectElement>("combobox", { name: target.platform }),
      seconds = within(group).getByRole<HTMLInputElement>("textbox", { name: target.seconds }),
      described = (field: HTMLElement) =>
        (field.getAttribute("aria-describedby") ?? "")
          .split(" ")
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" "),
      send = () => fireEvent.click(screen.getByRole("button", { name: copy.retry })),
      problem = (field: HTMLElement, text: string) => {
        assert.equal(within(group).getByRole("alert").textContent, text);
        assert.equal(field.getAttribute("aria-invalid"), "true");
        assert.ok(described(field).includes(text));
      };
    // Both fields are empty and required, and the form says that they alone set the video. A
    // short-form run cannot become another kind of run here.
    assert.deepEqual([select.value, seconds.value], ["", ""]);
    assert.deepEqual([select.required, seconds.required], [true, true]);
    assert.ok(described(group).includes(target.help));
    assert.ok(described(seconds).includes(target.limitOfPlatform));
    assert.equal(within(group).queryByRole("option", { name: target.notShortForm }), null);
    assert.equal(seconds.getAttribute("inputmode"), "numeric");
    assert.equal(within(group).queryByRole("alert"), null);

    // Nothing is sent without both, and focus goes to the first one that is missing.
    send();
    assert.deepEqual(
      within(group)
        .getAllByRole("alert")
        .map((alert) => alert.textContent),
      [target.platformRequired, target.secondsMissing],
    );
    assert.equal(document.activeElement, select);
    fireEvent.change(select, { target: { value: "tiktok" } });
    assert.ok(described(seconds).includes(target.limit(platform, 60)));
    send();
    problem(seconds, target.secondsMissing);
    assert.equal(document.activeElement, seconds);
    for (const [text, expected] of [
      ["61", target.aboveLimit(platform, 60)],
      ["٦١", target.aboveLimit(platform, 60)],
      ["45.5", target.secondsInvalid],
      ["1:00", target.secondsInvalid],
      ["0", target.secondsInvalid],
    ] as const) {
      fireEvent.change(seconds, { target: { value: text } });
      // Not while somebody types, and not under the click that leaves the field.
      fireEvent.blur(seconds);
      assert.equal(within(group).queryByRole("alert"), null);
      send();
      problem(seconds, expected);
      assert.equal(document.activeElement, seconds);
    }
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.change(seconds, { target: { value: "45" } });
    send();
    problem(select, target.platformRequired);
    assert.equal(document.activeElement, select);
    assert.equal(admissions.length, 0);

    // Arabic digits are digits. The key stands for the target too.
    fireEvent.change(select, { target: { value: "tiktok" } });
    for (const [text, durationUs] of [
      ["٤٥", "45000000"],
      ["۴۵", "45000000"],
      [" 60 ", "60000000"],
    ] as const) {
      fireEvent.change(seconds, { target: { value: text } });
      const before: number = admissions.length;
      // The button has its name again when the last request has ended.
      fireEvent.click(await screen.findByRole("button", { name: copy.retry }));
      await waitFor(() => assert.equal(admissions.length, before + 1));
      assert.deepEqual(admissions[before]!.source?.target, { platform: "tiktok", durationUs });
    }
    assert.equal(admissions[1]!.idempotencyKey, admissions[0]!.idempotencyKey);
    assert.notEqual(admissions[2]!.idempotencyKey, admissions[0]!.idempotencyKey);
    await waitFor(() => assert.equal(run.paths.length, 1));

    // Music is a choice of its own, off by default. It never blocks the form.
    const music = within(group).getByRole<HTMLSelectElement>("combobox", { name: target.music });
    assert.deepEqual([music.value, music.required], ["", false]);
    assert.equal(music.selectedOptions[0]!.textContent, target.noMusic);
    assert.ok(described(music).includes(target.musicHelp));
    assert.deepEqual(
      [...music.options].slice(1).map(({ value }) => value),
      [...musicMoods],
    );
    const keys = new Set(admissions.map(({ idempotencyKey }) => idempotencyKey));
    for (const musicMood of ["calm", undefined] as const) {
      fireEvent.change(music, { target: { value: musicMood ?? "" } });
      const before: number = admissions.length;
      fireEvent.click(await screen.findByRole("button", { name: copy.retry }));
      await waitFor(() => assert.equal(admissions.length, before + 1));
      assert.deepEqual(admissions[before]!.source?.target, {
        platform: "tiktok",
        durationUs: "60000000",
        ...(musicMood ? { musicMood } : {}),
      });
      if (musicMood) assert.ok(!keys.has(admissions[before]!.idempotencyKey));
    }

    // So is B-roll.
    const broll = within(group).getByRole<HTMLInputElement>("checkbox", { name: target.broll });
    assert.deepEqual([broll.checked, broll.required], [false, false]);
    assert.ok(described(broll).includes(target.brollHelp));
    const used = new Set(admissions.map(({ idempotencyKey }) => idempotencyKey));
    for (const checked of [true, false]) {
      fireEvent.click(broll);
      assert.equal(broll.checked, checked);
      const before: number = admissions.length;
      fireEvent.click(await screen.findByRole("button", { name: copy.retry }));
      await waitFor(() => assert.equal(admissions.length, before + 1));
      assert.deepEqual(admissions[before]!.source?.target, {
        platform: "tiktok",
        durationUs: "60000000",
        ...(checked ? { broll: true } : {}),
      });
      if (checked) assert.ok(!used.has(admissions[before]!.idempotencyKey));
    }
  });

  test(`${language}: a run above the cap starts its form with the refused values`, async () => {
    const { target } = copy;
    await openRun(
      shortFormRun({
        state: "Failed",
        stopReason: "TOOL_FAILED",
        source: { timelineId: RUN_TIMELINE, stateSha256: "a".repeat(64) },
        planning: {
          stopReason: "CAPABILITY_UNAVAILABLE",
          refusal: {
            type: "urn:editagent:problem:duration-above-cap",
            title: "Duration above the platform limit",
            status: 422,
            detail: "English server text",
            code: "duration_above_cap",
            platform: "tiktok",
            requestedDurationUs: "61000000",
            maximumDurationUs: "60000000",
          },
        },
      }),
      {},
      language,
    );
    const group = await screen.findByRole("group", { name: target.legend }),
      seconds = within(group).getByRole<HTMLInputElement>("textbox", { name: target.seconds });
    assert.equal(
      within(group).getByRole<HTMLSelectElement>("combobox", { name: target.platform }).value,
      "tiktok",
    );
    assert.equal(seconds.value, "61");
    // It is no shorter by itself: the same values are refused here, with the limit.
    fireEvent.click(screen.getByRole("button", { name: copy.retry }));
    assert.equal(within(group).getByRole("alert").textContent, target.aboveLimit(platform, 60));
    assert.equal(document.activeElement, seconds);
  });

  test(`${language}: a run of another kind needs the choice that it is not short-form`, async () => {
    const { target } = copy,
      admissions: AgentRunAdmission[] = [],
      run = await openRun(
        agentRun({
          state: "Failed",
          stopReason: "TOOL_FAILED",
          source: { timelineId: RUN_TIMELINE, stateSha256: "a".repeat(64) },
        }),
        {
          agentRuns: {
            start: async (_project, admission) => {
              admissions.push(admission);
              return ok(agentRun({ id: NEXT }));
            },
          },
        },
        language,
      ),
      group = await screen.findByRole("group", { name: target.legend }),
      select = within(group).getByRole<HTMLSelectElement>("combobox", { name: target.platform }),
      seconds = () => within(group).queryByRole("textbox", { name: target.seconds }),
      send = () => fireEvent.click(screen.getByRole("button", { name: copy.retry }));
    // Nothing is chosen for the creator, so a video without a length is never an accident.
    assert.equal(select.value, "");
    for (const text of ["", "45"]) {
      fireEvent.change(seconds()!, { target: { value: text } });
      send();
      assert.equal(within(group).getByRole("alert").textContent, target.platformMissing);
    }
    assert.equal(document.activeElement, select);
    assert.equal(admissions.length, 0);
    fireEvent.change(select, {
      target: {
        value: within(group).getByRole<HTMLOptionElement>("option", { name: target.notShortForm })
          .value,
      },
    });
    assert.equal(seconds(), null);
    // Only a short-form run can add music or B-roll.
    assert.equal(within(group).queryByRole("combobox", { name: target.music }), null);
    assert.equal(within(group).queryByRole("checkbox", { name: target.broll }), null);
    send();
    await waitFor(() => assert.equal(run.paths.length, 1));
    assert.deepEqual(admissions[0]!.source, {
      timelineId: RUN_TIMELINE,
      stateSha256: admissions[0]!.source!.stateSha256,
    });
  });

  test(`${language}: a finished run says that its captions are missing`, async () => {
    await openRun(
      shortFormRun({
        state: "Completed",
        planning: {
          skippedStages: [
            { stage: "cleanup", reason: "nothing_to_remove" },
            { stage: "captions", reason: "tool_rejected" },
          ],
        },
      }),
      {},
      language,
    );
    const notice = (await screen.findByText(copy.skippedTitle)).closest("[role=status]")!;
    assert.deepEqual(
      [...notice.querySelectorAll("li")].map((item) => item.textContent),
      [
        `${copy.editStages.cleanup}: ${copy.skipReasons.nothing_to_remove}`,
        `${copy.editStages.captions}: ${copy.skipReasons.tool_rejected}`,
      ],
    );
    assert.match(notice.className, /warning/);
  });

  test(`${language}: QA-414-1, US-413 a finished run says that the music or the B-roll is missing`, async () => {
    for (const [stage, reason, text] of [
      ["music", "tool_rejected", copy.libraryRejected.music],
      ["music", "evidence_unavailable", copy.skipReasons.evidence_unavailable],
      ["broll", "tool_rejected", copy.libraryRejected.broll],
      ["broll", "evidence_unavailable", copy.skipReasons.evidence_unavailable],
    ] as const) {
      await openRun(
        shortFormRun({
          state: "Completed",
          planning: { skippedStages: [{ stage, reason }] },
        }),
        {},
        language,
      );
      const notice = (await screen.findByText(copy.skippedTitle)).closest("[role=status]")!;
      assert.equal(notice.querySelector("li")!.textContent, `${copy.editStages[stage]}: ${text}`);
      assert.match(notice.className, /warning/);
      cleanup();
    }
  });

  test(`${language}: a render over its budget has its own reason`, async () => {
    await openRun(
      shortFormRun({
        state: "Failed",
        stopReason: "DEADLINE_EXCEEDED",
        planning: { stopReason: "RENDER_BUDGET" },
      }),
      {},
      language,
    );
    await screen.findByText(copy.reasons.RENDER_BUDGET);
  });
}

test("stages that nobody asked for are information, and an unfinished run lists none", async () => {
  const planning = { skippedStages: [{ stage: "captions", reason: "not_requested" }] as const };
  await openRun(shortFormRun({ state: "Completed", planning }));
  const notice = (await screen.findByText(en.skippedTitle)).closest("[role=status]")!;
  assert.doesNotMatch(notice.className, /warning/);
  cleanup();
  await openRun(shortFormRun({ state: "Rendering", planning }));
  assert.equal(screen.queryByText(en.skippedTitle), null);
});

for (const language of ["en", "ar"] as const) {
  test(`${language}: QA-413-1 the first run of a timeline can ask for B-roll, which is off by default`, async () => {
    const copy = messagesFor(language).liveRuns,
      { target } = copy,
      admissions: AgentRunAdmission[] = [],
      paths: string[] = [];
    mount(
      liveTransports({
        agentRuns: {
          start: async (_project, admission) => {
            admissions.push(admission);
            return admissions.length === 1
              ? refused(409, "AGENT_RUN_CONFLICT")
              : ok(agentRun({ id: NEXT }));
          },
        },
      }),
      <LiveRunStart
        projectId={RUN_PROJECT}
        timelineId={RUN_TIMELINE}
        loading={false}
        blocked={null}
        navigate={(path) => paths.push(path)}
      />,
      language,
    );
    const form = within(screen.getByRole("form", { name: copy.assistant.title })),
      select = form.getByRole<HTMLSelectElement>("combobox", { name: target.platform }),
      seconds = form.getByRole<HTMLInputElement>("textbox", { name: target.seconds }),
      broll = form.getByRole<HTMLInputElement>("checkbox", { name: target.broll }),
      send = () => fireEvent.click(form.getByRole("button", { name: copy.start }));
    assert.equal(broll.checked, false);
    assert.equal(form.queryByRole("option", { name: target.notShortForm }), null);
    // Nothing is sent before the two required fields have a value.
    send();
    assert.equal(form.getAllByRole("alert").length, 2);
    assert.equal(document.activeElement, select);
    fireEvent.change(select, { target: { value: "reels" } });
    fireEvent.change(seconds, { target: { value: "30" } });

    // The error keeps the form, and the next try is the same request with the same key.
    send();
    const alert = await screen.findByRole("alert");
    assert.ok(alert.textContent!.includes(copy.startFailed));
    send();
    await waitFor(() => assert.equal(paths.length, 1));
    fireEvent.click(broll);
    assert.equal(broll.checked, true);
    send();
    await waitFor(() => assert.equal(paths.length, 2));
    assert.deepEqual(paths, Array(2).fill(`/projects/${RUN_PROJECT}/runs/${NEXT}`));
    const source = {
      timelineId: RUN_TIMELINE,
      stateSha256: "b".repeat(64),
      target: { platform: "reels", durationUs: "30000000" },
    };
    assert.deepEqual(
      admissions.map((admission) => admission.source),
      [source, source, { ...source, target: { ...source.target, broll: true } }],
    );
    assert.equal(admissions[0]!.idempotencyKey, admissions[1]!.idempotencyKey);
    assert.notEqual(admissions[1]!.idempotencyKey, admissions[2]!.idempotencyKey);
  });

  test(`${language}: QA-413-1 no run starts without a timeline or while the editor blocks it`, async () => {
    const copy = messagesFor(language).liveRuns,
      admissions: AgentRunAdmission[] = [],
      transports = liveTransports({
        agentRuns: {
          start: async (_project, admission) => {
            admissions.push(admission);
            return ok(agentRun({ id: NEXT }));
          },
        },
      }),
      show = (props: { timelineId?: string; loading?: boolean; blocked?: string }) =>
        mount(
          transports,
          <LiveRunStart
            projectId={RUN_PROJECT}
            timelineId={props.timelineId}
            loading={props.loading ?? false}
            blocked={props.blocked ?? null}
            navigate={() => undefined}
          />,
          language,
        );
    show({ loading: true });
    assert.equal(screen.getByRole("status").textContent, copy.assistant.loading);
    cleanup();
    show({});
    assert.ok(screen.getByText(copy.assistant.noTimeline));
    assert.equal(screen.queryByRole("button"), null);
    cleanup();
    show({ timelineId: RUN_TIMELINE, blocked: "The reason" });
    const button = screen.getByRole<HTMLButtonElement>("button", { name: copy.start });
    assert.equal(button.disabled, true);
    assert.equal(
      document.getElementById(button.getAttribute("aria-describedby")!)!.textContent,
      "The reason",
    );
    fireEvent.change(screen.getByRole("combobox", { name: copy.target.platform }), {
      target: { value: "reels" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: copy.target.seconds }), {
      target: { value: "30" },
    });
    fireEvent.submit(screen.getByRole("form"));
    await act(async () => undefined);
    assert.deepEqual(admissions, []);
  });
}

test("the run list shows real runs, their stop reason and the planner notice", async () => {
  const admissions: AgentRunAdmission[] = [];
  const paths: string[] = [];
  mount(
    liveTransports({
      agentRuns: {
        list: async () =>
          ok({
            schemaVersion: "1.0.0" as const,
            runs: [
              agentRun({ id: NEXT, state: "Planning" }),
              agentRun({ state: "Failed", stopReason: "PLANNER_NOT_CONFIGURED" }),
            ],
            hasMore: false,
          }),
        start: async (_project, admission) => {
          admissions.push(admission);
          return ok(agentRun());
        },
      },
    }),
    <LiveRunList projectId={RUN_PROJECT} navigate={(path) => paths.push(path)} />,
  );
  const items = await screen.findAllByRole("listitem");
  assert.equal(items.length, 2);
  assert.ok(items[0]!.textContent!.includes(en.status.planning));
  assert.ok(items[1]!.textContent!.includes(en.reasons.PLANNER_NOT_CONFIGURED));
  assert.equal(document.body.textContent?.includes("PLANNER_NOT_CONFIGURED"), false);
  assert.equal(screen.queryByRole("button", { name: en.older }), null);
  assert.equal(
    items[0]!.querySelector("a")?.getAttribute("href"),
    `/projects/${RUN_PROJECT}/runs/${NEXT}`,
  );
  assert.ok(screen.getByText(en.plannerBody));
  fireEvent.click(screen.getByRole("button", { name: en.start }));
  await waitFor(() => assert.deepEqual(paths, [`/projects/${RUN_PROJECT}/runs/${RUN_ID}`]));
  assert.deepEqual(Object.keys(admissions[0]!), ["idempotencyKey"]);
});

test("the run list has empty, error and retry states in Arabic", async () => {
  let fail = true;
  mount(
    liveTransports({
      agentRuns: {
        list: async () =>
          fail
            ? refused(502, "AGENT_RUN_REQUEST_FAILED")
            : ok({ schemaVersion: "1.0.0" as const, runs: [], hasMore: false }),
      },
    }),
    <LiveRunList projectId={RUN_PROJECT} />,
    "ar",
  );
  await screen.findByText(ar.loadFailed);
  assert.equal(document.body.textContent?.includes("AGENT_RUN"), false);
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: messagesFor("ar").common.retry }));
  await screen.findByText(ar.empty);
  assert.ok(screen.getByText(ar.emptyBody));
});

/** Value of one fact of a run in the list. */
const fact = (item: HTMLElement, label: string) =>
  within(item).getByText(label, { selector: "dt" }).nextElementSibling?.textContent;
const STARTED = agentRun().createdAtMs;
const runPage = (runs: readonly AgentRunRecord[], hasMore = false) =>
  ok({ schemaVersion: "1.0.0" as const, runs: [...runs], hasMore });
const olderRunId = (n: number) => `018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d4${String(n).padStart(3, "0")}`;

for (const language of ["en", "ar"] as const) {
  const { liveRuns: copy, locale } = messagesFor(language);

  test(`${language}: every run shows its facts and links to its audit trail and render`, async () => {
    mount(
      liveTransports({
        agentRuns: {
          list: async () =>
            runPage([
              agentRun({ id: olderRunId(1), state: "Planning", updatedAtMs: STARTED + 5_000 }),
              plannedRun({
                state: "Completed",
                renderJobId: RUN_RENDER,
                updatedAtMs: STARTED + 327_000,
              }),
              plannedRun({
                id: olderRunId(2),
                state: "Failed",
                stopReason: "DEADLINE_EXCEEDED",
                updatedAtMs: STARTED + 1_020_000,
                planning: {
                  schemaVersion: "1.0.0",
                  stopReason: "RENDER_BUDGET",
                  renderJobId: null,
                  toolAttempts: 1,
                },
              }),
              plannedRun({ id: olderRunId(3), state: "Completed" }),
            ]),
        },
      }),
      <LiveRunList projectId={RUN_PROJECT} />,
      language,
    );
    const [active, completed, failed, unrendered] = await screen.findAllByRole("listitem");
    const link = (item: HTMLElement, label: string) =>
      within(item).queryByRole("link", { name: (name) => name.startsWith(label) });

    assert.ok(within(completed!).getByText(copy.status.completed));
    assert.equal(
      link(completed!, copy.audit)?.getAttribute("href"),
      `/projects/${RUN_PROJECT}/runs/${RUN_ID}`,
    );
    assert.equal(
      link(completed!, copy.openRender)?.getAttribute("href"),
      `/projects/${RUN_PROJECT}/renders?job=${RUN_RENDER}&timeline=${RUN_TIMELINE}`,
    );
    assert.equal(fact(completed!, copy.duration), runDuration(327_000, locale));

    // Nothing records a prompt or a cost, so neither is a blank, a zero or a guess.
    for (const item of [active!, completed!, failed!]) {
      assert.equal(fact(item, copy.prompt), copy.promptHidden);
      assert.equal(fact(item, copy.cost), copy.costUnavailable);
    }

    assert.equal(fact(active!, copy.duration), copy.stepStatus.running);
    assert.ok(within(failed!).getByText(copy.reasons.RENDER_BUDGET));
    assert.ok(link(failed!, copy.audit));
    assert.equal(link(failed!, copy.openRender), null);
    assert.equal(link(unrendered!, copy.openRender), null);
    assert.ok(within(unrendered!).getByText(copy.noResult));
    assert.doesNotMatch(document.body.textContent!, /RENDER_BUDGET|DEADLINE_EXCEEDED/);
  });

  test(`${language}: older runs are added below, and focus moves to the first of them`, async () => {
    const asked: (string | undefined)[] = [];
    let fail = true;
    mount(
      liveTransports({
        agentRuns: {
          list: async (_project, before) => {
            asked.push(before);
            if (before === undefined) return runPage([agentRun()], true);
            if (fail) return refused(502, "AGENT_RUN_REQUEST_FAILED");
            return before === RUN_ID
              ? runPage([agentRun({ id: olderRunId(1) }), agentRun({ id: olderRunId(2) })], true)
              : runPage([agentRun({ id: olderRunId(3) })]);
          },
        },
      }),
      <LiveRunList projectId={RUN_PROJECT} />,
      language,
    );
    const more = () => screen.getByRole("button", { name: copy.older });
    fireEvent.click(await screen.findByRole("button", { name: copy.older }));
    await screen.findByText(copy.olderFailed);
    assert.equal(screen.getAllByRole("listitem").length, 1);

    fail = false;
    fireEvent.click(more());
    await waitFor(() => assert.equal(screen.getAllByRole("listitem").length, 3));
    assert.equal(screen.queryByText(copy.olderFailed), null);
    assert.ok(screen.getAllByRole("listitem")[1]!.contains(document.activeElement));
    fireEvent.click(more());
    await waitFor(() => assert.equal(screen.getAllByRole("listitem").length, 4));
    assert.ok(screen.getAllByRole("listitem")[3]!.contains(document.activeElement));
    assert.equal(screen.queryByRole("button", { name: copy.older }), null);
    assert.ok(screen.getByText(copy.shown(new Intl.NumberFormat(locale).format(4))));
    assert.deepEqual(asked, [undefined, RUN_ID, RUN_ID, olderRunId(2)]);

    // A refresh starts again from the newest page.
    fireEvent.click(screen.getByRole("button", { name: copy.refresh }));
    await waitFor(() => assert.equal(screen.getAllByRole("listitem").length, 1));
    assert.ok(more());
  });
}

/** Opens the run list. The test answers every request itself, in the order it chooses. */
async function openRunList(language: "en" | "ar" = "en") {
  type Page = ReturnType<typeof runPage> | ReturnType<typeof refused>;
  const requests: {
    before: string | undefined;
    aborted: () => boolean | undefined;
    answer: (page: Page) => Promise<void>;
  }[] = [];
  const list = (_project: string, before?: string, signal?: AbortSignal) =>
    new Promise<Page>((resolve) => {
      requests.push({
        before,
        aborted: () => signal?.aborted,
        answer: (page) => act(async () => resolve(page)),
      });
    });
  mount(liveTransports({ agentRuns: { list } }), <LiveRunList projectId={RUN_PROJECT} />, language);
  const copy = messagesFor(language).liveRuns;
  const button = (name: string) => screen.getByRole("button", { name });
  const press = (name: string) => {
    button(name).focus();
    fireEvent.click(button(name));
  };
  await requests[0]!.answer(runPage([agentRun({ id: olderRunId(9) })], true));
  return {
    copy,
    requests,
    button,
    press,
    /** Ids of the runs on screen, in order. */
    shown: () =>
      screen
        .queryAllByRole("listitem")
        .map((item) => item.querySelector("a")!.getAttribute("href")!.split("/").at(-1)),
    announced: () =>
      screen
        .getAllByRole("status")
        .map((region) => region.textContent)
        .filter(Boolean),
    count: (runs: number) =>
      copy.shown(new Intl.NumberFormat(messagesFor(language).locale).format(runs)),
  };
}

for (const language of ["en", "ar"] as const) {
  test(`${language}: "Show older runs" keeps focus while it loads and after it fails`, async () => {
    const { copy, requests, button, press, shown, announced, count } = await openRunList(language);
    assert.deepEqual(announced(), [count(1)]);
    press(copy.older);
    const busy = button(copy.olderLoading);
    // A disabled button would lose focus in a browser. The test DOM does not show that.
    assert.equal(busy.hasAttribute("disabled"), false);
    assert.equal(busy.getAttribute("aria-disabled"), "true");
    assert.equal(busy.getAttribute("aria-busy"), "true");
    assert.ok(document.activeElement === busy);
    assert.deepEqual(announced(), [copy.olderLoading, count(1)]);
    fireEvent.click(busy);
    assert.equal(requests.length, 2);

    await requests[1]!.answer(refused(502, "AGENT_RUN_REQUEST_FAILED"));
    assert.ok(screen.getByRole("alert").textContent!.includes(copy.olderFailed));
    assert.ok(document.activeElement === button(copy.older));
    assert.equal(button(copy.older).getAttribute("aria-disabled"), null);
    assert.deepEqual(announced(), [count(1)]);

    press(copy.older);
    assert.equal(screen.queryByRole("alert"), null);
    await requests[2]!.answer(runPage([agentRun({ id: olderRunId(8) })]));
    assert.deepEqual(shown(), [olderRunId(9), olderRunId(8)]);
    assert.ok(screen.getAllByRole("listitem")[1]!.contains(document.activeElement));
  });

  test(`${language}: older runs asked for during a refresh continue the refreshed list`, async () => {
    const { copy, requests, button, press, shown } = await openRunList(language);
    press(copy.refresh);
    press(copy.older);
    assert.ok(document.activeElement === button(copy.olderLoading));
    assert.deepEqual(
      requests.map(({ before }) => before),
      [undefined, undefined],
    );

    // A new run pushed run 9 to the next page.
    await requests[1]!.answer(runPage([agentRun({ id: olderRunId(10) })], true));
    assert.equal(requests[2]!.before, olderRunId(10));
    assert.ok(document.activeElement === button(copy.olderLoading));
    await requests[2]!.answer(
      runPage([agentRun({ id: olderRunId(9) }), agentRun({ id: olderRunId(8) })]),
    );
    assert.deepEqual(shown(), [olderRunId(10), olderRunId(9), olderRunId(8)]);
    assert.ok(screen.getAllByRole("listitem")[1]!.contains(document.activeElement));
    assert.equal(requests.length, 3);
  });
}

test("a refresh during the loading of older runs asks for them again, after the new list", async () => {
  const { copy, requests, button, press, shown } = await openRunList();
  press(copy.older);
  press(copy.refresh);
  assert.equal(requests[1]!.aborted(), true);
  // The late answer belongs to the old list.
  await requests[1]!.answer(runPage([agentRun({ id: olderRunId(8) })]));
  assert.deepEqual(shown(), [olderRunId(9)]);
  assert.ok(button(copy.olderLoading));

  await requests[2]!.answer(runPage([agentRun({ id: olderRunId(10) })], true));
  assert.equal(requests[3]!.before, olderRunId(10));
  await requests[3]!.answer(runPage([agentRun({ id: olderRunId(9) })]));
  assert.deepEqual(shown(), [olderRunId(10), olderRunId(9)]);
  // The user went on to Refresh, so the new runs do not take focus from it.
  assert.ok(document.activeElement === button(copy.refresh));
});

test("a refresh that fails while older runs wait shows its error and keeps focus on the page", async () => {
  const { copy, requests, button, press, shown } = await openRunList();
  press(copy.refresh);
  press(copy.older);
  await requests[1]!.answer(refused(502, "AGENT_RUN_REQUEST_FAILED"));
  assert.ok(screen.getByRole("alert").textContent!.includes(copy.loadFailed));
  assert.ok(document.activeElement === button(copy.refresh));

  // The list starts again without the older runs that were asked for before it failed.
  press(messagesFor("en").common.retry);
  await requests[2]!.answer(runPage([agentRun({ id: olderRunId(9) })], true));
  assert.deepEqual(shown(), [olderRunId(9)]);
  assert.ok(document.activeElement === button(copy.refresh));
  assert.ok(button(copy.older));
  assert.equal(requests.length, 3);
});

test("a refusal of only the older runs is shown once the list is read again", async () => {
  const { copy, requests, button, press, shown } = await openRunList();
  press(copy.older);
  await requests[1]!.answer(refused(404, "AGENT_RUN_ACCESS"));
  assert.equal(screen.queryByRole("alert"), null);
  await requests[2]!.answer(runPage([agentRun({ id: olderRunId(9) })], true));
  assert.ok(screen.getByRole("alert").textContent!.includes(copy.olderFailed));
  assert.deepEqual(shown(), [olderRunId(9)]);
  assert.ok(document.activeElement === button(copy.older));
  assert.equal(requests.length, 3);
});

test("losing access while older runs load hides the list", async () => {
  let lost = false;
  mount(
    liveTransports({
      agentRuns: {
        list: async (_project, before) => {
          if (before !== undefined) lost = true;
          return lost ? refused(404, "AGENT_RUN_ACCESS") : runPage([agentRun()], true);
        },
      },
    }),
    <LiveRunList projectId={RUN_PROJECT} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: en.older }));
  await screen.findByText(en.loadFailed);
  assert.equal(screen.queryByRole("listitem"), null);
});

test("a run duration reads as words in both languages", () => {
  assert.equal(runDuration(40, "en-US"), "0.1 seconds");
  assert.equal(runDuration(1_000, "en-US"), "1 second");
  assert.equal(runDuration(9_960, "en-US"), "10 seconds");
  assert.equal(runDuration(60_000, "en-US"), "1 minute");
  assert.equal(runDuration(327_400, "en-US"), "5 minutes, 27 seconds");
  assert.equal(runDuration(3_725_000, "en-US"), "1 hour, 2 minutes");
  assert.match(runDuration(327_400, "ar"), /دقائق.*ثانية/);
});
