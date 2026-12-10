import {
  isDataTableV2Config,
  type AuthoringCoverageSummary,
} from "@seasketch/data-tables";
import { withDuckDb } from "../duckDb";
import type { AuthoringCoverageLambdaEvent } from "../types";
import { getCachedRemoteFile } from "./cache";
import { loadOverlayFeatureIndex } from "./overlayFeatureIndex";
import {
  buildV2SourcePipeline,
  computeAuthoringCoverageSummary,
} from "./sourcePipeline";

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

  return withDuckDb(async (conn) => {
    const ctx = await buildV2SourcePipeline(conn, {
      sourceParquetPath,
      config: event.config,
    });

    return computeAuthoringCoverageSummary(conn, ctx, {
      startTimeMs,
      overlayIndex,
      taxonSourcePath,
      preferredResolution: event.preferredResolution,
      maxTimelineColumns: event.maxTimelineColumns,
      siteMatrixDimensionColumn: event.siteMatrixDimensionColumn,
    });
  });
}
