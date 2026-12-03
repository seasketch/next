export const DEFAULT_R2_MULTIPART_PART_SIZE = 5 * 1024 * 1024;

export type R2UploadBucket = Pick<R2Bucket, "put" | "createMultipartUpload">;

function takeBytes(chunks: Uint8Array[], count: number): Uint8Array {
  const out = new Uint8Array(count);
  let offset = 0;
  while (offset < count) {
    const head = chunks[0];
    const needed = count - offset;
    if (head.byteLength <= needed) {
      out.set(head, offset);
      offset += head.byteLength;
      chunks.shift();
    } else {
      out.set(head.subarray(0, needed), offset);
      chunks[0] = head.subarray(needed);
      offset += needed;
    }
  }
  return out;
}

function concatChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 0) {
    return new Uint8Array(0);
  }
  if (chunks.length === 1 && chunks[0].byteLength === totalBytes) {
    return chunks[0];
  }
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Streams an unknown-length ReadableStream into an R2 bucket binding.
 *
 * R2's single-shot `put()` requires a known length, and R2 multipart uploads
 * require every non-final part to be >= 5 MiB and equal in size. Payloads at or
 * under `partSize` are written with a single `put()`; larger payloads are
 * sliced into exact `partSize` multipart parts so Worker memory stays bounded.
 */
export async function uploadStreamToR2(
  bucket: R2UploadBucket,
  key: string,
  readable: ReadableStream<Uint8Array>,
  options?: {
    contentType?: string;
    partSize?: number;
  }
): Promise<void> {
  const partSize = options?.partSize ?? DEFAULT_R2_MULTIPART_PART_SIZE;
  if (!Number.isInteger(partSize) || partSize <= 0) {
    throw new RangeError(`Invalid partSize: ${partSize}`);
  }

  const httpMetadata = options?.contentType
    ? { contentType: options.contentType }
    : undefined;

  const reader = readable.getReader();
  const pending: Uint8Array[] = [];
  let bufferedBytes = 0;
  let multipartUpload: R2MultipartUpload | null = null;
  const uploadedParts: R2UploadedPart[] = [];
  let partNumber = 1;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        pending.push(value);
        bufferedBytes += value.byteLength;
      }

      // Flush strictly when bufferedBytes > partSize so payloads <= partSize
      // stay a single put(), every non-final part is exact partSize, and at
      // least 1 byte remains for the final part.
      while (bufferedBytes > partSize) {
        if (!multipartUpload) {
          multipartUpload = await bucket.createMultipartUpload(key, {
            httpMetadata,
          });
        }
        const part = takeBytes(pending, partSize);
        bufferedBytes -= partSize;
        const uploaded = await multipartUpload.uploadPart(partNumber, part);
        uploadedParts.push(uploaded);
        partNumber += 1;
      }
    }

    const finalBytes = concatChunks(pending, bufferedBytes);
    if (!multipartUpload) {
      await bucket.put(key, finalBytes, { httpMetadata });
    } else {
      if (finalBytes.byteLength > 0) {
        const uploaded = await multipartUpload.uploadPart(
          partNumber,
          finalBytes
        );
        uploadedParts.push(uploaded);
      }
      await multipartUpload.complete(uploadedParts);
    }
  } catch (err) {
    await reader.cancel(err).catch(() => {});
    if (multipartUpload) {
      try {
        await multipartUpload.abort();
      } catch {
        // Ignore abort errors so the original error surfaces.
      }
    }
    throw err;
  } finally {
    reader.releaseLock();
  }
}
