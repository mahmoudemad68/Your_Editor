/** US-225: creator-reviewed silence removal on the running production services of the demo. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { makeSilenceFixture, silenceFixture } from "../../tests/fixtures/silence/generate.mjs";

const sha = async (file) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

export async function runSilenceProof({ root, hostEnv, webUrl, launch, probe, codeIdentity }) {
  const privateDir = path.join(root, ".local/silence-private"),
    publicDir = path.join(root, ".local/silence-public"),
    resultFile = path.join(privateDir, "browser-result.json");
  await mkdir(privateDir, { recursive: true });
  await mkdir(publicDir, { recursive: true });
  await rm(resultFile, { force: true });
  let phase = "fixture",
    result = {},
    browser;
  const report = (status, extra = {}) =>
    writeFile(
      path.join(publicDir, "report.json"),
      JSON.stringify({ ...result, ...extra, ...codeIdentity, status, phase, mockData: false }) +
        "\n",
    );
  try {
    const source = path.join(privateDir, silenceFixture.file);
    makeSilenceFixture(source);
    phase = "browser";
    browser = launch(
      process.execPath,
      [
        createRequire(path.join(root, "apps/web/package.json")).resolve("@playwright/test/cli"),
        "test",
        "--config",
        "tests/silence-demo.config.ts",
      ],
      {
        cwd: path.join(root, "apps/web"),
        env: {
          ...process.env,
          SILENCE_DEMO_URL: webUrl,
          SILENCE_DEMO_API_URL: `http://127.0.0.1:${hostEnv.PORT}`,
        },
        log: path.join(privateDir, "browser.log"),
      },
    );
    // Longer than the 330 seconds of the test, so that Playwright can report its own timeout.
    const code = await browser.wait(350_000);
    result = JSON.parse(await readFile(resultFile, "utf8").catch(() => "{}"));
    if (code !== 0 || result.status !== "PASS") {
      if (/^[a-z-]{1,40}$/.test(result.phase ?? "")) phase = `browser-${result.phase}`;
      throw new Error("The browser journey did not pass.");
    }
    phase = "independent-media-verification";
    const file = path.join(privateDir, "silence-export.mp4"),
      media = probe(file),
      video = media.streams.find((stream) => stream.codec_type === "video"),
      frames = Math.round((result.renderedDurationUs * silenceFixture.frameRate) / 1e6);
    // The analyses belong to the uploaded fixture and to the downloaded export.
    assert.equal(result.sourceSha256, await sha(source));
    assert.equal(result.exportSha256, await sha(file));
    assert.equal(video.avg_frame_rate, `${silenceFixture.frameRate}/1`);
    assert.equal(Number(video.nb_read_frames), frames);
    assert.ok(Math.abs(Number(media.format.duration) - result.renderedDurationUs / 1e6) < 0.03);
    assert.ok(media.streams.some((stream) => stream.codec_type === "audio"));
    phase = "complete";
    await report("PASS", { framesVerified: frames });
    return result;
  } catch (error) {
    await writeFile(path.join(privateDir, "driver-error.txt"), String(error.stack ?? error), {
      mode: 0o600,
    });
    await report("FAIL");
  } finally {
    if (browser) await browser.close();
  }
  throw new Error(`Silence review proof failed at ${phase}; private details are not published.`);
}
