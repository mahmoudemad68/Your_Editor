/**
 * Operator command: imports an asset pack into the registry (US-411).
 * The trust level is a statement by the operator, so it is an argument and not part of the pack.
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import {
  ASSET_TRUST_LEVELS,
  assetId,
  type AssetTrustLevel,
  createUuidV7,
  instant,
} from "@editagent/domain";
import { Pool } from "pg";
import { AssetPackInvalid, parseAssetPack } from "./application/asset-pack.js";
import { type AssetImportResult, importAssetPack } from "./application/import-asset-pack.js";
import { SandboxedAssetValidator } from "./infrastructure/asset-file-validator.js";
import { AssetPackDirectory } from "./infrastructure/asset-pack-directory.js";
import { loadMediaWorkerConfig } from "./infrastructure/config.js";
import { assertValidationSandbox } from "./infrastructure/media-validator.js";
import { PostgresAssetRepository } from "./infrastructure/postgres-asset-repository.js";
import { S3AssetObjects } from "./infrastructure/s3-asset-objects.js";
import { createMediaS3Client } from "./infrastructure/s3-object-stream.js";

export async function importAssets(
  directory: string,
  trustLevel: AssetTrustLevel,
  signal: AbortSignal,
): Promise<readonly AssetImportResult[]> {
  const config = loadMediaWorkerConfig();
  assertValidationSandbox();
  const files = await AssetPackDirectory.open(directory, config.probeTmpDir);
  const entries = parseAssetPack(await files.manifest(), trustLevel);
  const pool = new Pool({ connectionString: config.databaseUrl });
  const client = createMediaS3Client(config.objectStorage);
  try {
    return await importAssetPack(entries, signal, {
      files,
      validator: new SandboxedAssetValidator(
        config.validationPolicy,
        config.ffmpegPath,
        config.ffprobePath,
      ),
      objects: new S3AssetObjects(client, config.objectStorage.bucket),
      assets: new PostgresAssetRepository(pool),
      now: () => instant(BigInt(Date.now())),
      newId: (at) => assetId(createUuidV7(Number(at), randomBytes(10))),
    });
  } finally {
    client.destroy();
    await pool.end();
  }
}

/** File names passed the manifest pattern, so they are safe to print. */
export function describeImport(results: readonly AssetImportResult[]): string {
  const count = (status: AssetImportResult["status"]) =>
    results.filter((result) => result.status === status).length;
  const lines = results.flatMap((result) => {
    if (result.status === "rejected") return [`rejected ${result.file} ${result.code}`];
    if (result.status === "duplicate" && !result.sameRights)
      return [`rights-differ ${result.file} kept ${result.asset.id}`];
    return [];
  });
  lines.push(
    `imported=${count("imported")} duplicate=${count("duplicate")} rejected=${count("rejected")}`,
  );
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { trust: { type: "string", default: "untrusted" } },
  });
  const trust = ASSET_TRUST_LEVELS.find((level) => level === values.trust);
  if (positionals.length !== 1 || trust === undefined) throw new TypeError("usage");
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"] as const) process.once(name, () => stop.abort());
  const results = await importAssets(positionals[0]!, trust, stop.signal);
  process.stdout.write(describeImport(results));
  return results.some(({ status }) => status === "rejected") ? 1 : 0;
}

if (require.main === module)
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      // Other errors can hold connection details, so only known messages are printed.
      const known =
        error instanceof TypeError
          ? `usage: node dist/import-assets.js <packDirectory> [--trust ${ASSET_TRUST_LEVELS.join("|")}]`
          : error instanceof AssetPackInvalid
            ? error.message
            : "Asset import failed.";
      process.stderr.write(`${known}\n`);
      process.exitCode = 1;
    },
  );
