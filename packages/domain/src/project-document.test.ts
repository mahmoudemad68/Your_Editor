import { expect, it } from "vitest";
import { projectId, userId } from "./kernel/id.js";
import { frameRate } from "./kernel/time.js";
import { AddZoom, ReframeTimeline, SetFontRole, applyCommand } from "./modules/editing/commands.js";
import { planReframe } from "./modules/editing/reframe-path.js";
import { Clip, Timeline, Track } from "./modules/editing/timeline.js";
import { planZoom } from "./modules/editing/zoom-plan.js";
import { Project } from "./modules/projects/project.js";
import { deserializeProject, projectDocument } from "./project-document.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;

it("US-310: a project with a crop path has version 1.3.0 and no older one", () => {
  const rate = frameRate(30n, 1n),
    plain = new Timeline(id(1), id(2), "0", {
      composition: { width: 1920, height: 1080, frameRate: rate, durationUs: 2000000n },
      sources: [{ id: id(4), kind: "video", durationUs: "2000000" }],
      tracks: [
        new Track(id(3), id(1), "video", [
          new Clip(id(5), id(3), "0", "2000000", { sourceId: id(4) }),
        ]),
      ],
    }),
    reframed = applyCommand(
      plain,
      ReframeTimeline(id(6), id(1), {
        aspect: "9:16",
        clips: [
          {
            clipId: id(5),
            effectId: id(7),
            reframe: planReframe({
              track: null,
              inPoint: 0n,
              outPoint: 2000000n,
              aspect: "9:16",
              frameRate: rate,
              noSubject: "blur",
            }),
          },
        ],
      }),
    ).timeline,
    project = Project.create(projectId(id(2)), "Reframed", userId(id(9)), 0n),
    document = projectDocument(project, reframed);
  expect(projectDocument(project, plain).schemaVersion).toBe(1);
  expect(document.schemaVersion).toBe("1.3.0");
  expect(deserializeProject(JSON.stringify(document)).timeline.toSnapshot()).toEqual(
    reframed.toSnapshot(),
  );
  for (const schemaVersion of [1, "1.1.0", "1.2.0", "9.9.9"])
    expect(() => deserializeProject({ ...document, schemaVersion })).toThrow();
});

it("US-407: a project with a font role has version 1.5.0 and no older one", () => {
  const plain = new Timeline(id(1), id(2), "0"),
    { timeline } = applyCommand(
      plain,
      SetFontRole(id(6), id(1), { role: "captions", fontId: "cairo" }),
    ),
    project = Project.create(projectId(id(2)), "Fonts", userId(id(9)), 0n),
    document = projectDocument(project, timeline);
  expect(document.schemaVersion).toBe("1.5.0");
  expect(deserializeProject(JSON.stringify(document)).timeline.toSnapshot()).toEqual(
    timeline.toSnapshot(),
  );
  for (const schemaVersion of [1, "1.1.0", "1.2.0", "1.3.0", "1.4.0"])
    expect(() => deserializeProject({ ...document, schemaVersion })).toThrow();
});

it("US-311: a project with a zoom has version 1.6.0 and no older one", () => {
  const plain = new Timeline(id(1), id(2), "0", {
      composition: {
        width: 1920,
        height: 1080,
        frameRate: frameRate(30n, 1n),
        durationUs: 2000000n,
      },
      sources: [{ id: id(4), kind: "video", durationUs: "2000000" }],
      tracks: [
        new Track(id(3), id(1), "video", [
          new Clip(id(5), id(3), "0", "2000000", { sourceId: id(4) }),
        ]),
      ],
    }),
    zoom = planZoom({
      startUs: "500000",
      endUs: "1500000",
      easeInUs: "0",
      easeOutUs: "0",
      easing: "linear",
      intensity: 2,
      track: null,
      reframe: null,
      composition: plain.composition,
      point: null,
    }),
    { timeline } = applyCommand(
      plain,
      AddZoom(id(6), id(1), { clipId: id(5), effectId: id(7), zoom }),
    ),
    project = Project.create(projectId(id(2)), "Zoomed", userId(id(9)), 0n),
    document = projectDocument(project, timeline);
  expect(document.schemaVersion).toBe("1.6.0");
  expect(deserializeProject(JSON.stringify(document)).timeline.toSnapshot()).toEqual(
    timeline.toSnapshot(),
  );
  for (const schemaVersion of [1, "1.1.0", "1.2.0", "1.3.0", "1.4.0", "1.5.0"])
    expect(() => deserializeProject({ ...document, schemaVersion })).toThrow();
});
