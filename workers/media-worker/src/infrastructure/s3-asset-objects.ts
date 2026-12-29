import { createReadStream } from "node:fs";
import { PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { type Asset } from "@editagent/domain";
import { type AssetObjects } from "../application/import-asset-pack.js";

/** Streams a validated file. The store refuses a body whose digest is not the registered one. */
export class S3AssetObjects implements AssetObjects {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {}

  async put(asset: Asset, filePath: string, signal: AbortSignal): Promise<void> {
    const body = createReadStream(filePath);
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: asset.storageKey,
          ContentType: asset.technical.mimeType,
          ContentLength: asset.byteSize,
          ChecksumSHA256: Buffer.from(asset.contentSha256, "hex").toString("base64"),
          Body: body,
        }),
        { abortSignal: signal },
      );
    } catch (error) {
      signal.throwIfAborted();
      throw new Error("Asset upload failed.", { cause: error });
    } finally {
      body.destroy();
    }
  }
}
