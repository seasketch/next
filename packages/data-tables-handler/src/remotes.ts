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
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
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

export async function putObject(
  filepath: string,
  remote: string,
  contentType?: string,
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
  if (fileSizeBytes > 500 * 1024 * 1024) {
    const upload = new Upload({
      client,
      params: { Bucket, Key, Body: fileStream, ContentType: contentType },
    });
    await upload.done();
  } else {
    await client.send(
      new PutObjectCommand({
        Bucket,
        Key,
        Body: fileStream,
        ContentType: contentType,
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
  const bucket = process.env.R2_TILES_BUCKET || process.env.TILES_REMOTE?.replace("r2://", "").split("/")[0];
  if (!bucket) {
    throw new Error("R2_TILES_BUCKET or TILES_REMOTE must be set");
  }
  if (!sourceUuid) {
    throw new Error("sourceUuid is required to store data tables under the parent layer path");
  }
  const key = `projects/${slug}/public/${sourceUuid}/dataTables/${uploadId}/${filename}`;
  return { remote: `r2://${bucket}/${key}`, key, bucket };
}
