/** Sources for profile-proof.cjs: a 1080p portrait reel with its real US-128 proxy, a row that lies,
 * the US-310 landscape source with its subject track, and the US-314 voices and music. */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { URL } from "node:url";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { MUSIC_SECONDS, createMixSources } from "./audio-mix-check.mjs";
import { createReframeSource } from "./reframe-check.mjs";

const { buildDerivativePreset } = createRequire(
  new URL("../../workers/render-worker/package.json", import.meta.url),
)("@editagent/media-core");

/**
 * Every extra second costs about six in the profile proof. At five seconds the fixed job overhead
 * still leaves the preview well clear of the threefold limit.
 */
export const PROFILE_REEL_SECONDS = 5;

export async function prepareProfileFixtures({ pool, s3, project, newId, directory }) {
  const durationUs = String(PROFILE_REEL_SECONDS * 1000000);
  const ffmpeg = (args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  const upload = async (file, key) => {
    const bytes = await readFile(file);
    await s3.send(
      new PutObjectCommand({
        Bucket: "editagent",
        Key: key,
        Body: bytes,
        ContentType: "video/mp4",
      }),
    );
    return bytes.length;
  };
  const sha256 = async (file) =>
    createHash("sha256")
      .update(await readFile(file))
      .digest("hex");
  const register = async (file, audioCodec, size = [1080, 1920], duration = durationUs) => {
    const id = newId(),
      sha = await sha256(file),
      key = `projects/${project}/media/sha256/${sha}`,
      byteSize = await upload(file, key);
    await pool.query(
      `INSERT INTO media_assets(id,project_id,kind,storage_key,display_filename,mime_type,byte_size,content_sha256,upload_state,duration,created_at,updated_at,inspection_status,container,video_codec,audio_codec,audio_channels,sample_rate,width,height,frame_rate_numerator,frame_rate_denominator,frame_rate_mode,validation_status,validation_policy_signature,validation_source_sha256,validation_checked_at)
       VALUES($1,$2,'video',$3,'profile-fixture.mp4','video/mp4',$4,$5,'uploaded',$6,0,0,'completed','mp4','h264',$7,2,48000,$9,$10,30,1,'constant','validated',$8,$5,0)`,
      [id, project, key, byteSize, sha, duration, audioCodec, "a".repeat(64), ...size],
    );
    return { id, sha256: sha, durationUs: duration };
  };
  // Moving detail plus noise, so that neither encoder profile gets a trivially static picture.
  const reelFile = directory + "/profile-reel.mp4";
  ffmpeg([
    ...["-f", "lavfi", "-i", `testsrc2=s=1080x1920:r=30:d=${PROFILE_REEL_SECONDS}`],
    ...["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:d=${PROFILE_REEL_SECONDS}`],
    ...["-vf", "noise=alls=12:allf=t", "-af", "volume=2", "-ac", "2", "-c:a", "aac"],
    ...["-c:v", "libx264", "-preset", "ultrafast", "-b:v", "14M", "-maxrate", "16M"],
    // One thread: with a fixed bitrate the picture otherwise depends on the number of CPUs (US-425).
    ...["-bufsize", "28M", "-pix_fmt", "yuv420p", "-threads", "1", reelFile],
  ]);
  const reel = await register(reelFile, "aac");
  const proxyFile = directory + "/profile-proxy.mp4",
    parameters = {
      version: "us128-v1",
      sourceSha256: reel.sha256,
      sourceDurationUs: durationUs,
      targetHeight: 540,
    };
  execFileSync(
    "ffmpeg",
    buildDerivativePreset(reelFile, proxyFile, { variant: "proxy", parameters }),
  );
  const signature = "e".repeat(64),
    proxyKey = `projects/${project}/derived/${reel.id}/proxy/${signature}/proxy.mp4`,
    proxySha256 = await sha256(proxyFile);
  await pool.query(
    `INSERT INTO derived_assets(id,media_asset_id,project_id,kind,storage_key,parameter_signature,mime_type,byte_size,content_sha256,metadata,created_at,updated_at)
     VALUES($1,$2,$3,'proxy',$4,$5,'video/mp4',$6,$7,$8::jsonb,0,0)`,
    [
      newId(),
      reel.id,
      project,
      proxyKey,
      signature,
      await upload(proxyFile, proxyKey),
      proxySha256,
      JSON.stringify({ variant: "proxy", parameters }),
    ],
  );
  // Its inspection row claims sound the file does not have, so a finished render must be refused.
  const mislabelledFile = directory + "/profile-mislabelled.mp4";
  ffmpeg(["-i", reelFile, "-an", "-c", "copy", mislabelledFile]);
  const mislabelled = await register(mislabelledFile, "aac");
  const landscapeFile = directory + "/reframe-source.mp4",
    { track, size } = createReframeSource(landscapeFile);
  const landscape = await register(landscapeFile, "aac", size, track.sourceDurationUs);
  const mix = createMixSources(directory),
    sound = (file, seconds) => register(file, "aac", [320, 180], String(seconds * 1000000));
  const voices = [];
  for (const { file, ...voice } of mix.voices)
    voices.push({ ...voice, ...(await sound(file, voice.seconds)) });
  const music = await sound(mix.music, MUSIC_SECONDS);
  // Only the renders are evidence; the sources would double the uploaded artifact.
  for (const file of [
    ...[reelFile, proxyFile, mislabelledFile, landscapeFile, mix.music],
    ...mix.voices.map((voice) => voice.file),
  ])
    await rm(file);
  return {
    reel,
    proxySha256,
    mislabelled,
    landscape: {
      ...landscape,
      track: { ...track, assetId: landscape.id, sourceSha256: landscape.sha256 },
    },
    voices,
    music,
    // One source for the Arabic texts of the preview gallery and of the reference frames (US-402).
    arabicSamples: JSON.parse(
      await readFile(
        new URL(
          "../../apps/web/src/presentation/motion-graphics/arabic-samples.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  };
}
