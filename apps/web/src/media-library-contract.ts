import type { components } from "./generated/schema";
import type { ApiResult, RequestOptions } from "./project-contract";

export type LibraryItem = components["schemas"]["MediaLibraryItemDto"] & {
  readonly demoStage?: "probing" | "transcribing";
};
export type MediaPreview = components["schemas"]["MediaPreviewResponseDto"];
export type SpriteLayout = components["schemas"]["SpriteLayoutDto"];
export interface MediaPreviewOptions extends RequestOptions {
  /** Also asks for the extracted speech of the source. Only for a cut that is about to play. */
  readonly speechAudio?: boolean;
}
export interface MediaLibraryApi {
  listMedia(
    projectId: string,
    options?: RequestOptions,
  ): Promise<ApiResult<readonly LibraryItem[]>>;
  getMediaPreview(
    projectId: string,
    mediaId: string,
    options?: MediaPreviewOptions,
  ): Promise<ApiResult<MediaPreview>>;
}
