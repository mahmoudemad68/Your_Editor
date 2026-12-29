import { parseSubjectTrack, type SubjectTrackV1 } from "@editagent/domain";
import { withAbort, type ToolAuthority } from "./executor.js";
import type { ToolContext } from "./registry.js";
import { ToolError } from "./validation.js";

/** Port to the persisted subject tracks that US-207 will produce. An implementation checks that
 * the asset still has this source hash and that the stored document has this track hash. */
export interface SubjectTrackReader {
  read(
    project: string,
    asset: string,
    sourceSha256: string,
    trackSha256: string,
    signal: AbortSignal,
  ): Promise<{
    /** Display size from the validated media inspection, not from the track. */
    readonly width: number;
    readonly height: number;
    /** Untrusted detector output. */
    readonly track: unknown;
  }>;
}
/** How a tool call names a persisted track. */
export interface SubjectReference {
  readonly assetId: string;
  readonly sourceSha256: string;
  readonly trackSha256: string;
}
/** Authorizes the asset and reads its track, which has to describe exactly the source that the
 * timeline shows. */
export async function readSubjectTrack(
  authority: ToolAuthority,
  tracks: SubjectTrackReader,
  context: ToolContext,
  subject: SubjectReference,
  durationUs: string,
  signal: AbortSignal,
): Promise<SubjectTrackV1> {
  const { assetId, sourceSha256, trackSha256 } = subject;
  await withAbort(
    authority.authorize({ ...context, resource: { kind: "asset", id: assetId } }, [
      "project.read",
      "asset.read",
      "analysis.read",
    ]),
    signal,
  );
  const evidence = await withAbort(
    tracks.read(context.projectId, assetId, sourceSha256, trackSha256, signal),
    signal,
  );
  let track: SubjectTrackV1;
  try {
    track = parseSubjectTrack(evidence.track);
  } catch {
    throw new ToolError("invalid_subject");
  }
  if (
    track.assetId !== assetId ||
    track.sourceSha256 !== sourceSha256 ||
    track.sourceDurationUs !== durationUs ||
    track.width !== evidence.width ||
    track.height !== evidence.height
  )
    throw new ToolError("invalid_subject");
  return track;
}
