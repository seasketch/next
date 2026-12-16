import { createHash } from "crypto";
import { statSync } from "fs";
import {
  isDataTableV2Config,
  type AuthoringCoverageSummary,
} from "@seasketch/data-tables";
import { withDuckDb } from "../duckDb";
import type { AuthoringCoverageLambdaEvent } from "../types";
import { getCachedRemoteFile } from "./cache";
import {
  loadOverlayFeatureIndex,
  type OverlayFeatureIndex,
} from "./overlayFeatureIndex";
import {
  buildV2SourcePipeline,
  computeAuthoringCoverageSummary,
} from "./sourcePipeline";

const SUMMARY_CACHE_MAX = 24;
const summaryCache = new Map<string, AuthoringCoverageSummary>();
const inFlightSummaries = new Map<string, Promise<AuthoringCoverageSummary>>();

function fileFingerprint(filePath: string | null): string | null {
  if (!filePath) return null;
  try {
    const st = statSync(filePath);
    return `${filePath}:${st.size}:${st.mtimeMs}`;
  } catch {
    return filePath;
  }
}

function overlayFingerprint(overlayIndex: OverlayFeatureIndex | null): string {
  if (!overlayIndex) return "none";
  const h = createHash("sha256");
  h.update(`${overlayIndex.distinctCount}:${overlayIndex.byKey.size}:`);
  for (const s of overlayIndex.byKey.values()) {
    h.update(`${s.joinKey}|${s.lon}|${s.lat}|${s.label ?? ""};`);
  }
  return h.digest("hex");
}

function buildSummaryCacheKey(params: {
  sourceParquetPath: string;
  taxonSourcePath: string | null;
  overlayIndex: OverlayFeatureIndex | null;
  event: AuthoringCoverageLambdaEvent;
}): string {
  const payload = JSON.stringify({
    src: fileFingerprint(params.sourceParquetPath),
    taxon: fileFingerprint(params.taxonSourcePath),
    overlay: overlayFingerprint(params.overlayIndex),
    config: params.event.config,
    preferredResolution: params.event.preferredResolution ?? null,
    maxTimelineColumns: params.event.maxTimelineColumns ?? null,
    siteMatrixDimensionColumn: params.event.siteMatrixDimensionColumn ?? null,
  });
  return createHash("sha256").update(payload).digest("hex");
}

function getCachedSummary(key: string): AuthoringCoverageSummary | null {
  const hit = summaryCache.get(key);
  if (!hit) return null;
  summaryCache.delete(key);
  summaryCache.set(key, hit);
  return hit;
}

function setCachedSummary(key: string, value: AuthoringCoverageSummary): void {
  if (summaryCache.has(key)) {
    summaryCache.delete(key);
  } else if (summaryCache.size >= SUMMARY_CACHE_MAX) {
    const oldest = summaryCache.keys().next().value;
    if (oldest !== undefined) summaryCache.delete(oldest);
  }
  summaryCache.set(key, value);
}

/**
 * Synchronous, read-only `action: "authoringCoverage"` entrypoint.
 *
 * Uses `/tmp` ETag-keyed caching for `source.parquet`, `taxon-source.parquet`,
 * and parent overlay geometry, runs the shared DuckDB CTE pipeline in-memory,
 * and returns `AuthoringCoverageSummary` without writing to R2 or Postgres.
 */
export async function handleAuthoringCoverage(
  event: AuthoringCoverageLambdaEvent,
): Promise<AuthoringCoverageSummary> {
  const startTimeMs = Date.now();
  if (!event.sourceParquetRemote) {
    throw new Error("sourceParquetRemote is required for authoringCoverage");
  }
  if (!isDataTableV2Config(event.config)) {
    throw new Error("config is not a valid DataTableV2Config");
  }

  const [sourceParquetPath, taxonSourcePath, overlayIndex] = await Promise.all([
    getCachedRemoteFile(event.sourceParquetRemote, {
      prefix: "source",
      ext: ".parquet",
    }),
    event.taxonSourceRemote
      ? getCachedRemoteFile(event.taxonSourceRemote, {
          prefix: "taxon",
          ext: ".parquet",
          optional: true,
        })
      : Promise.resolve(null),
    loadOverlayFeatureIndex(
      event.overlayGeometryRemote,
      event.overlayJoinColumn || event.config.overlayJoinColumn,
    ).catch((err) => {
      console.warn(
        `[data-tables-handler] overlay feature index load failed (continuing without overlay coordinates): ${(err as Error).message}`,
      );
      return null;
    }),
  ]);

  if (!sourceParquetPath) {
    throw new Error(
      `Source parquet not found at ${event.sourceParquetRemote}`,
    );
  }

  const cacheKey = buildSummaryCacheKey({
    sourceParquetPath,
    taxonSourcePath,
    overlayIndex,
    event,
  });

  const cached = getCachedSummary(cacheKey);
  if (cached) {
    return {
      ...cached,
      computedAt: new Date().toISOString(),
      durationMs: Date.now() - startTimeMs,
    };
  }

  const existingInFlight = inFlightSummaries.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const work = withDuckDb(async (conn) => {
    const ctx = await buildV2SourcePipeline(conn, {
      sourceParquetPath,
      config: event.config,
      mode: "preview",
    });

    const summary = await computeAuthoringCoverageSummary(conn, ctx, {
      startTimeMs,
      overlayIndex,
      taxonSourcePath,
      preferredResolution: event.preferredResolution,
      maxTimelineColumns: event.maxTimelineColumns,
      siteMatrixDimensionColumn: event.siteMatrixDimensionColumn,
    });
    setCachedSummary(cacheKey, summary);
    return summary;
  });

  inFlightSummaries.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlightSummaries.delete(cacheKey);
  }
}
