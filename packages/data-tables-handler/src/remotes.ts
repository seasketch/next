import {
  createReadStream,
  createWriteStream,
  statSync,
  unlinkSync,
} from "fs";
import { tmpdir } from "os";
import { pipeline } from "stream/promises";
import {
  S3Client,
  CopyObjectCommand,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import bytes from "bytes";
import { Readable } from "stream";

let r2Client: S3Client | undefined;

function ownedBucketNames(): string[] {
  const names = [
    process.env.R2_TILES_BUCKET,
    process.env.SPATIAL_UPLOADS_BUCKET,
    process.env.BUCKET,
  ];
  const tilesRemote = process.env.TILES_REMOTE;
  if (tilesRemote && tilesRemote.startsWith("r2://")) {
    names.push(tilesRemote.replace(/^r2:\/\//, "").split("/")[0]);
  }
  return names.filter((name): name is string => !!name);
}

export function ownsRemote(remote: string): boolean {
  const match = /^(?:r2|s3):\/\/([^/]+)\//.exec(remote);
  return match !== null && ownedBucketNames().includes(match[1]);
}

function assertOwned(remote: string) {
  if (!ownsRemote(remote)) {
    throw new Error(`Refusing to access foreign remote ${remote}`);
  }
}

function getR2Client() {
  if (!r2Client) {
    r2Client = new S3Client({
      region: "auto",
      endpoint: process.env.R2_ENDPOINT!,
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID!,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
      },
    });
  }
  return r2Client;
}

export interface PutObjectOptions {
  contentDisposition?: string;
}

/**
 * Formats an RFC 6266 `attachment` Content-Disposition header for an uploaded
 * CSV filename, stripping control characters and quotes.
 */
export function buildCsvContentDisposition(filename: string): string {
  const safe = storedCsvObjectName(filename)
    .replace(/["\\\r\n]/g, "_")
    .trim();
  const encoded = encodeURIComponent(safe);
  return `attachment; filename="${safe}"; filename*=UTF-8''${encoded}`;
}

export async function putObject(
  filepath: string,
  remote: string,
  contentType?: string,
  options?: PutObjectOptions,
) {
  if (!/r2:/.test(remote) && !/s3:/.test(remote)) {
    throw new Error(`Invalid remote ${remote}`);
  }
  assertOwned(remote);
  const parts = remote.replace(/\w+:\/\//, "").split("/");
  const client = getR2Client();
  const Bucket = parts[0];
  const Key = parts.slice(1).join("/");
  const fileSizeBytes = statSync(filepath).size;
  const fileStream = createReadStream(filepath);
  const ContentDisposition = options?.contentDisposition;
  if (fileSizeBytes > 500 * 1024 * 1024) {
    const upload = new Upload({
      client,
      params: {
        Bucket,
        Key,
        Body: fileStream,
        ContentType: contentType,
        ...(ContentDisposition ? { ContentDisposition } : {}),
      },
    });
    await upload.done();
  } else {
    await client.send(
      new PutObjectCommand({
        Bucket,
        Key,
        Body: fileStream,
        ContentType: contentType,
        ...(ContentDisposition ? { ContentDisposition } : {}),
      }),
    );
  }
  console.log(`putObject ${filepath} (${bytes(fileSizeBytes)}) to ${remote}`);
}

/** Original uploaded CSV, stored beside data.parquet under its upload name. */
export const CSV_CONTENT_TYPE = "text/csv";

const RESERVED_TABLE_OBJECTS = new Set([
  "data.parquet",
  "source.parquet",
  "column-stats.json",
  "coverage.json",
  "organism-catalog.parquet",
  "organism-preview.json",
  "organism-search.json",
]);

/**
 * Object name for the stored upload. Keeps the uploaded basename. A name that
 * would overwrite another artifact in the same prefix gets an `original-` prefix.
 */
export function storedCsvObjectName(uploadFilename: string): string {
  const base = uploadFilename
    .split(/[/\\]/)
    .pop()
    ?.replace(/[\u0000-\u001f?#]/g, "")
    .trim();
  if (!base || base === "." || base === "..") {
    return "data.csv";
  }
  if (RESERVED_TABLE_OBJECTS.has(base.toLowerCase())) {
    return `original-${base}`;
  }
  return base;
}

/** Sibling object next to data.parquet (catalog, search index, preview). */
export function siblingRemote(
  parquetRemote: string | null | undefined,
  filename: string
): string | null {
  if (!parquetRemote || typeof parquetRemote !== "string") return null;
  if (!parquetRemote.endsWith("/data.parquet")) return null;
  return `${parquetRemote.slice(0, -"/data.parquet".length)}/${filename}`;
}

export async function deleteR2Object(remote: string): Promise<void> {
  if (!/^r2:\/\//.test(remote)) {
    throw new Error(`Expected r2:// remote, got ${remote}`);
  }
  assertOwned(remote);
  const parts = remote.replace(/^r2:\/\//, "").split("/");
  const Bucket = parts[0];
  const Key = parts.slice(1).join("/");
  await getR2Client().send(new DeleteObjectCommand({ Bucket, Key }));
}

/** Download an existing hosted parquet (or other object) from R2. */
export async function getR2Object(
  remote: string,
  filepath: string,
): Promise<void> {
  if (!/^r2:\/\//.test(remote)) {
    throw new Error(`Expected r2:// remote, got ${remote}`);
  }
  assertOwned(remote);
  const parts = remote.replace(/^r2:\/\//, "").split("/");
  const Bucket = parts[0];
  const Key = parts.slice(1).join("/");
  const response = await getR2Client().send(
    new GetObjectCommand({ Bucket, Key }),
  );
  const body = response.Body as Readable;
  await pipeline(body, createWriteStream(filepath));
}

/**
 * Copy a sidecar from one data.parquet prefix to another.
 * Returns false when the source object is missing. Other errors propagate.
 */
export async function copySiblingObject(
  fromParquetRemote: string,
  toParquetRemote: string,
  filename: string,
  contentType: string,
): Promise<boolean> {
  const from = siblingRemote(fromParquetRemote, filename);
  const to = siblingRemote(toParquetRemote, filename);
  if (!from || !to || from === to) return false;
  const tmp = `${tmpdir()}/dt-copy-${process.pid}-${Date.now()}-${filename.replace(/[^\w.-]/g, "_")}`;
  try {
    const found = await tryGetR2Object(from, tmp);
    if (!found) return false;
    await putObject(tmp, to, contentType);
    return true;
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      // The object was missing, so nothing was written.
    }
  }
}

/** Like getR2Object, but returns false when the key is missing. */
export async function tryGetR2Object(
  remote: string,
  filepath: string,
): Promise<boolean> {
  try {
    await getR2Object(remote, filepath);
    return true;
  } catch (error) {
    const name = (error as { name?: string }).name;
    const status = (error as { $metadata?: { httpStatusCode?: number } })
      .$metadata?.httpStatusCode;
    if (name === "NoSuchKey" || name === "NotFound" || status === 404) {
      return false;
    }
    throw error;
  }
}

/** Download the user's raw upload from the R2 staging bucket. */
export async function getStagingObject(
  filepath: string,
  objectKey: string,
): Promise<void> {
  const bucket = process.env.BUCKET!;
  const response = await getR2Client().send(
    new GetObjectCommand({ Bucket: bucket, Key: objectKey }),
  );
  const body = response.Body as Readable;
  await pipeline(body, createWriteStream(filepath));
}

/**
 * Store data tables under the parent layer's hosted UUID so objects classify
 * as `published` in the tiles ACL gateway and inherit the layer's ACL.
 *
 * `projects/{slug}/public/{sourceUuid}/dataTables/{uploadId}/{filename}`
 */
export function buildR2Remote(
  slug: string,
  sourceUuid: string,
  uploadId: string,
  filename: string,
) {
  const bucket = resolveTilesBucket();
  if (!sourceUuid) {
    throw new Error("sourceUuid is required to store data tables under the parent layer path");
  }
  const key = `projects/${slug}/public/${sourceUuid}/dataTables/${uploadId}/${filename}`;
  return { remote: `r2://${bucket}/${key}`, key, bucket };
}

function resolveTilesBucket(): string {
  const bucket =
    process.env.R2_TILES_BUCKET ||
    process.env.TILES_REMOTE?.replace("r2://", "").split("/")[0];
  if (!bucket) {
    throw new Error("R2_TILES_BUCKET or TILES_REMOTE must be set");
  }
  return bucket;
}

/**
 * Versioned source storage under a table's `stableId`:
 * `projects/{slug}/public/{sourceUuid}/dataTables/{stableId}/sources/{uploadId}/{filename}`
 */
export function buildV2SourceRemote(
  slug: string,
  sourceUuid: string,
  stableId: string,
  uploadId: string,
  filename: string,
) {
  const bucket = resolveTilesBucket();
  if (!sourceUuid || !stableId) {
    throw new Error("sourceUuid and stableId are required for v2 source remotes");
  }
  const key = `projects/${slug}/public/${sourceUuid}/dataTables/${stableId}/sources/${uploadId}/${filename}`;
  return { remote: `r2://${bucket}/${key}`, key, bucket };
}

/**
 * Immutable v2 derived revision directory (or a file inside it):
 * `projects/{slug}/public/{sourceUuid}/dataTables/{stableId}/v2/{revision}[/{filename}]`
 */
export function buildV2RevisionRemote(
  slug: string,
  sourceUuid: string,
  stableId: string,
  revision: number,
  filename?: string,
) {
  const bucket = resolveTilesBucket();
  if (!sourceUuid || !stableId) {
    throw new Error("sourceUuid and stableId are required for v2 revision remotes");
  }
  if (!Number.isInteger(revision) || revision <= 0) {
    throw new Error(`Invalid v2 revision: ${revision}`);
  }
  const baseKey = `projects/${slug}/public/${sourceUuid}/dataTables/${stableId}/v2/${revision}`;
  const key = filename ? `${baseKey}/${filename}` : baseKey;
  return { remote: `r2://${bucket}/${key}`, key, bucket };
}

/**
 * Persisted normalized taxonomy DB for a table:
 * `projects/{slug}/public/{sourceUuid}/dataTables/{stableId}/taxon/taxon-source.parquet`
 */
export function buildTaxonSourceRemote(
  slug: string,
  sourceUuid: string,
  stableId: string,
) {
  const bucket = resolveTilesBucket();
  if (!sourceUuid || !stableId) {
    throw new Error("sourceUuid and stableId are required for taxon source remote");
  }
  const key = `projects/${slug}/public/${sourceUuid}/dataTables/${stableId}/taxon/taxon-source.parquet`;
  return { remote: `r2://${bucket}/${key}`, key, bucket };
}

/**
 * Preserved original Taxonomic Table CSV for admin download and re-mapping:
 * `projects/{slug}/public/{sourceUuid}/dataTables/{stableId}/taxon/original/{filename}`
 */
export function buildTaxonSourceCsvRemote(
  slug: string,
  sourceUuid: string,
  stableId: string,
  filename: string,
) {
  const bucket = resolveTilesBucket();
  if (!sourceUuid || !stableId) {
    throw new Error("sourceUuid and stableId are required for taxon CSV remote");
  }
  const safeName = storedCsvObjectName(filename);
  const key = `projects/${slug}/public/${sourceUuid}/dataTables/${stableId}/taxon/original/${safeName}`;
  return { remote: `r2://${bucket}/${key}`, key, bucket, filename: safeName };
}

/**
 * Immutable independent taxonomy product revision directory (or a file inside it):
 * `projects/{slug}/public/{sourceUuid}/dataTables/{stableId}/taxon/{revision}[/{filename}]`
 */
export function buildTaxonProductRemote(
  slug: string,
  sourceUuid: string,
  stableId: string,
  revision: number,
  filename?: string,
) {
  const bucket = resolveTilesBucket();
  if (!sourceUuid || !stableId) {
    throw new Error("sourceUuid and stableId are required for taxon product remote");
  }
  if (!Number.isInteger(revision) || revision <= 0) {
    throw new Error(`Invalid taxon product revision: ${revision}`);
  }
  const baseKey = `projects/${slug}/public/${sourceUuid}/dataTables/${stableId}/taxon/${revision}`;
  const key = filename ? `${baseKey}/${filename}` : baseKey;
  return { remote: `r2://${bucket}/${key}`, key, bucket };
}

/**
 * Fetch ETag / ContentLength metadata for an R2 object without downloading its body.
 * Returns `null` if the object does not exist.
 */
export async function headR2Object(
  remote: string,
): Promise<{ etag?: string; contentLength?: number } | null> {
  if (!/^r2:\/\//.test(remote)) {
    throw new Error(`Expected r2:// remote, got ${remote}`);
  }
  assertOwned(remote);
  const parts = remote.replace(/^r2:\/\//, "").split("/");
  const Bucket = parts[0];
  const Key = parts.slice(1).join("/");
  try {
    const res = await getR2Client().send(
      new HeadObjectCommand({ Bucket, Key }),
    );
    return {
      etag: res.ETag?.replace(/^"+|"+$/g, ""),
      contentLength:
        typeof res.ContentLength === "number" ? res.ContentLength : undefined,
    };
  } catch (error) {
    const name = (error as { name?: string }).name;
    const status = (error as { $metadata?: { httpStatusCode?: number } })
      .$metadata?.httpStatusCode;
    if (name === "NoSuchKey" || name === "NotFound" || status === 404) {
      return null;
    }
    throw error;
  }
}

/**
 * Server-side copies an object between two owned `r2://` remotes without
 * downloading or re-uploading its body.
 */
export async function copyR2Object(
  sourceRemote: string,
  destinationRemote: string,
) {
  if (!/^r2:\/\//.test(sourceRemote) || !/^r2:\/\//.test(destinationRemote)) {
    throw new Error(
      `Expected r2:// remotes for copyR2Object, got ${sourceRemote} -> ${destinationRemote}`,
    );
  }
  assertOwned(sourceRemote);
  assertOwned(destinationRemote);
  const srcParts = sourceRemote.replace(/^r2:\/\//, "").split("/");
  const dstParts = destinationRemote.replace(/^r2:\/\//, "").split("/");
  const srcBucket = srcParts[0];
  const srcKey = srcParts.slice(1).join("/");
  const dstBucket = dstParts[0];
  const dstKey = dstParts.slice(1).join("/");
  const CopySource = `${srcBucket}/${srcKey
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
  await getR2Client().send(
    new CopyObjectCommand({
      Bucket: dstBucket,
      Key: dstKey,
      CopySource,
    }),
  );
  console.log(`copyR2Object ${sourceRemote} -> ${destinationRemote}`);
}

/**
 * Recursively deletes every R2 object under a `v2/{rev}` or `taxon/{rev}` directory prefix.
 * Refuses to run unless the prefix ends in `/v2/<positive-int>` or `/taxon/<positive-int>` as a safety rail.
 */
export async function deleteR2Prefix(prefixRemote: string): Promise<number> {
  if (!/^r2:\/\//.test(prefixRemote)) {
    throw new Error(`Expected r2:// prefix, got ${prefixRemote}`);
  }
  assertOwned(prefixRemote);
  const normalized = prefixRemote.replace(/\/+$/, "");
  if (!/\/(?:v2|taxon)\/[1-9][0-9]*$/.test(normalized)) {
    throw new Error(
      `Refusing to delete non-revision prefix: ${prefixRemote}`,
    );
  }
  const parts = normalized.replace(/^r2:\/\//, "").split("/");
  const Bucket = parts[0];
  const Prefix = `${parts.slice(1).join("/")}/`;
  const client = getR2Client();
  let deleted = 0;
  let ContinuationToken: string | undefined;
  do {
    const list = await client.send(
      new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken }),
    );
    const keys = (list.Contents || [])
      .map((item) => item.Key)
      .filter((k): k is string => Boolean(k));
    if (keys.length > 0) {
      if (keys.length === 1) {
        await client.send(new DeleteObjectCommand({ Bucket, Key: keys[0] }));
      } else {
        await client.send(
          new DeleteObjectsCommand({
            Bucket,
            Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
          }),
        );
      }
      deleted += keys.length;
    }
    ContinuationToken = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return deleted;
}
