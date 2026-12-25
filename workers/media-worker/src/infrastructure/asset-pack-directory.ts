import { constants } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";
import {
  type AssetPackFiles,
  AssetRejected,
  type StagedAssetFile,
} from "../application/import-asset-pack.js";
import { AssetPackInvalid } from "../application/asset-pack.js";
import { type ObjectByteSource } from "./object-byte-source.js";
import { FileObjectStager } from "./object-stager.js";

const MAX_MANIFEST_BYTES = 1024 * 1024;

/** An asset pack on disk: manifest.json and the files that it names. */
export class AssetPackDirectory implements AssetPackFiles {
  private constructor(
    private readonly root: string,
    private readonly stagingRoot: string | null,
  ) {}

  static async open(directory: string, stagingRoot: string | null): Promise<AssetPackDirectory> {
    try {
      return new AssetPackDirectory(await realpath(directory), stagingRoot);
    } catch {
      throw new AssetPackInvalid("the directory cannot be read.");
    }
  }

  async manifest(): Promise<unknown> {
    let text: string;
    try {
      const { handle, size } = await this.openFile("manifest.json");
      try {
        if (size > MAX_MANIFEST_BYTES) throw new AssetPackInvalid("the manifest is too large.");
        // Reads the checked size only, also when the file grows meanwhile.
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(size), 0, size, 0);
        text = buffer.toString("utf8", 0, bytesRead);
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (error instanceof AssetRejected)
        throw new AssetPackInvalid("manifest.json is missing or is not a regular file.");
      throw error;
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new AssetPackInvalid("manifest.json is not JSON.");
    }
  }

  async stage(file: string, maxBytes: number, signal: AbortSignal): Promise<StagedAssetFile> {
    let byteSize = 0;
    const source: ObjectByteSource = {
      open: async () => {
        const { handle, size } = await this.openFile(file);
        if (size === 0 || size > maxBytes) {
          await handle.close();
          throw new AssetRejected(size === 0 ? "empty_media" : "file_size_limit_exceeded");
        }
        byteSize = size;
        // The end bound keeps the copy at the size that was checked.
        return {
          stream: handle.createReadStream({ start: 0, end: size - 1 }),
          contentLength: BigInt(size),
        };
      },
    };
    const staged = await new FileObjectStager({
      source,
      maxBytes: BigInt(maxBytes),
      ...(this.stagingRoot === null ? {} : { rootDir: this.stagingRoot }),
    }).stage(file, signal);
    return {
      filePath: staged.filePath,
      contentSha256: staged.contentSha256!,
      byteSize,
      release: staged.release,
    };
  }

  /** No part of the path may be a symbolic link, and the file must be a regular file. */
  private async openFile(file: string): Promise<{ handle: FileHandle; size: number }> {
    const wanted = path.join(this.root, file);
    if (!wanted.startsWith(this.root + path.sep) || file.includes("\0"))
      throw new AssetRejected("unsafe_path");
    let handle: FileHandle;
    try {
      if ((await realpath(wanted)) !== wanted) throw new AssetRejected("unsafe_path");
      // O_NONBLOCK: opening a named pipe must not hang.
      handle = await open(wanted, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      if (error instanceof AssetRejected) throw error;
      throw new AssetRejected(errorCode(error) === "ELOOP" ? "unsafe_path" : "file_missing");
    }
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) throw new AssetRejected("unsafe_path");
      return { handle, size: stats.size };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}
