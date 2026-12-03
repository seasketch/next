import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uploadStreamToR2 } from "../src/r2Upload.ts";
import { FeatureCollectionBuffer } from "../src/featureCollectionBuffer.ts";

class FakeR2Bucket {
  puts: Array<{
    key: string;
    bytes: Uint8Array;
    contentType?: string;
  }> = [];
  multipartCreations: Array<{
    key: string;
    contentType?: string;
    parts: Array<{ partNumber: number; bytes: Uint8Array; etag: string }>;
    completedParts?: Array<{ partNumber: number; etag: string }>;
    aborted: boolean;
  }> = [];
  stored = new Map<string, Uint8Array>();
  failOnPart?: number;

  async put(
    key: string,
    value: Uint8Array,
    options?: { httpMetadata?: { contentType?: string } }
  ) {
    const copy = new Uint8Array(value);
    this.puts.push({
      key,
      bytes: copy,
      contentType: options?.httpMetadata?.contentType,
    });
    this.stored.set(key, copy);
    return null as any;
  }

  async createMultipartUpload(
    key: string,
    options?: { httpMetadata?: { contentType?: string } }
  ) {
    const record = {
      key,
      contentType: options?.httpMetadata?.contentType,
      parts: [] as Array<{
        partNumber: number;
        bytes: Uint8Array;
        etag: string;
      }>,
      completedParts: undefined as
        | Array<{ partNumber: number; etag: string }>
        | undefined,
      aborted: false,
    };
    this.multipartCreations.push(record);
    const self = this;
    return {
      key,
      uploadId: `upload-${this.multipartCreations.length}`,
      async uploadPart(partNumber: number, value: Uint8Array) {
        if (self.failOnPart === partNumber) {
          throw new Error(`Simulated R2 failure on part ${partNumber}`);
        }
        const copy = new Uint8Array(value);
        const etag = `etag-${partNumber}-${copy.byteLength}`;
        record.parts.push({ partNumber, bytes: copy, etag });
        return { partNumber, etag };
      },
      async complete(parts: Array<{ partNumber: number; etag: string }>) {
        record.completedParts = parts;
        const total = record.parts.reduce(
          (sum, part) => sum + part.bytes.byteLength,
          0
        );
        const combined = new Uint8Array(total);
        let offset = 0;
        for (const part of record.parts) {
          combined.set(part.bytes, offset);
          offset += part.bytes.byteLength;
        }
        self.stored.set(key, combined);
        return null as any;
      },
      async abort() {
        record.aborted = true;
      },
    } as any;
  }
}

function streamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

function makePatternBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    bytes[i] = i % 251;
  }
  return bytes;
}

describe("uploadStreamToR2", () => {
  test("uses single put() for payloads smaller than partSize", async () => {
    const bucket = new FakeR2Bucket();
    const payload = makePatternBytes(123);
    await uploadStreamToR2(
      bucket as any,
      "abc/layer.geojson.json",
      streamFromChunks([payload.subarray(0, 50), payload.subarray(50)]),
      { contentType: "application/json", partSize: 256 }
    );

    assert.equal(bucket.puts.length, 1);
    assert.equal(bucket.multipartCreations.length, 0);
    assert.equal(bucket.puts[0].contentType, "application/json");
    assert.deepEqual(bucket.stored.get("abc/layer.geojson.json"), payload);
  });

  test("uses single put() when payload length equals partSize exactly", async () => {
    const bucket = new FakeR2Bucket();
    const payload = makePatternBytes(256);
    await uploadStreamToR2(
      bucket as any,
      "abc/exact.geojson.json",
      streamFromChunks([payload.subarray(0, 100), payload.subarray(100)]),
      { contentType: "application/json", partSize: 256 }
    );

    assert.equal(bucket.puts.length, 1);
    assert.equal(bucket.multipartCreations.length, 0);
    assert.deepEqual(bucket.stored.get("abc/exact.geojson.json"), payload);
  });

  test("slices payloads larger than partSize into equal non-final multipart parts", async () => {
    const bucket = new FakeR2Bucket();
    const payload = makePatternBytes(700);
    // Feed irregularly sized chunks, including one larger than partSize
    const chunks = [
      payload.subarray(0, 50),
      payload.subarray(50, 400),
      payload.subarray(400, 699),
      payload.subarray(699, 700),
    ];
    await uploadStreamToR2(
      bucket as any,
      "abc/large.geojson.json",
      streamFromChunks(chunks),
      { contentType: "application/json", partSize: 256 }
    );

    assert.equal(bucket.puts.length, 0);
    assert.equal(bucket.multipartCreations.length, 1);
    const mpu = bucket.multipartCreations[0];
    assert.equal(mpu.aborted, false);
    assert.equal(mpu.contentType, "application/json");
    assert.deepEqual(
      mpu.parts.map((p) => p.bytes.byteLength),
      [256, 256, 188]
    );
    assert.deepEqual(
      mpu.completedParts?.map((p) => p.partNumber),
      [1, 2, 3]
    );
    assert.deepEqual(bucket.stored.get("abc/large.geojson.json"), payload);
  });

  test("handles exact multiple of partSize via multipart with equal parts", async () => {
    const bucket = new FakeR2Bucket();
    const payload = makePatternBytes(512);
    await uploadStreamToR2(
      bucket as any,
      "abc/double.geojson.json",
      streamFromChunks([payload.subarray(0, 300), payload.subarray(300)]),
      { contentType: "application/json", partSize: 256 }
    );

    assert.equal(bucket.puts.length, 0);
    assert.equal(bucket.multipartCreations.length, 1);
    const mpu = bucket.multipartCreations[0];
    assert.deepEqual(
      mpu.parts.map((p) => p.bytes.byteLength),
      [256, 256]
    );
    assert.deepEqual(bucket.stored.get("abc/double.geojson.json"), payload);
  });

  test("aborts multipart upload when the input stream errors mid-transfer", async () => {
    const bucket = new FakeR2Bucket();
    const chunk1 = makePatternBytes(300);
    let pulled = 0;
    const failingStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled === 0) {
          pulled += 1;
          controller.enqueue(chunk1);
        } else {
          controller.error(new Error("ArcGIS upstream failure"));
        }
      },
    });

    await assert.rejects(
      () =>
        uploadStreamToR2(bucket as any, "abc/failed.geojson.json", failingStream, {
          contentType: "application/json",
          partSize: 256,
        }),
      /ArcGIS upstream failure/
    );

    assert.equal(bucket.multipartCreations.length, 1);
    assert.equal(bucket.multipartCreations[0].aborted, true);
    assert.equal(bucket.stored.has("abc/failed.geojson.json"), false);
  });

  test("aborts multipart upload when uploadPart fails", async () => {
    const bucket = new FakeR2Bucket();
    bucket.failOnPart = 2;
    const payload = makePatternBytes(600);

    await assert.rejects(
      () =>
        uploadStreamToR2(
          bucket as any,
          "abc/r2-fail.geojson.json",
          streamFromChunks([payload]),
          { contentType: "application/json", partSize: 256 }
        ),
      /Simulated R2 failure on part 2/
    );

    assert.equal(bucket.multipartCreations.length, 1);
    assert.equal(bucket.multipartCreations[0].aborted, true);
    assert.equal(bucket.stored.has("abc/r2-fail.geojson.json"), false);
  });
});

describe("FeatureCollectionBuffer", () => {
  test("buffers all pages below streaming threshold into toJSON()", () => {
    const { writable } = new TransformStream<Uint8Array, Uint8Array>();
    const buffer = new FeatureCollectionBuffer(writable.getWriter(), 1024 * 1024, 3);

    buffer.writePage({
      pagesFetched: 1,
      features: [
        {
          type: "Feature",
          id: 1,
          geometry: { type: "Point", coordinates: [0, 0] },
          properties: { name: "a" },
        },
      ],
    });
    buffer.writePage({
      pagesFetched: 2,
      features: [
        {
          type: "Feature",
          id: 2,
          geometry: { type: "Point", coordinates: [1, 1] },
          properties: { name: "b" },
        },
      ],
    });

    const parsed = JSON.parse(buffer.toJSON());
    assert.equal(parsed.type, "FeatureCollection");
    assert.equal(parsed.features.length, 2);
    assert.equal(parsed.features[1].properties.name, "b");
  });
});
