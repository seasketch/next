import {
  AcrossReplicateWeighting,
  isAcrossReplicateWeighting,
  isWithinReplicateOp,
  parseValueColumnCalculations,
  resolveValueColumnCalculation,
  ValueColumnCalculations,
  WithinReplicateOp,
} from "@seasketch/data-tables";
import { openR2File } from "../dataTables/engine/asyncBuffer";
import { executeV2 } from "./executeV2";
import { getV2ParquetMetadata } from "./parquetReader";
import {
  ParsedV2QueryRoute,
  V2QueryError,
  buildCanonicalV2QueryString,
  parseV2RequestParams,
  v2NocacheResponseHeaders,
} from "./params";
import { executeRawV2 } from "./rawV2";
import { r2SurveyedStore } from "./surveyedReader";

/** Browser cache lifetime for immutable revisioned v2 query JSON responses. */
const V2_BROWSER_MAX_AGE = 86400;
/** CDN/edge cache lifetime. Revisioned `v2/{rev}/` prefixes are immutable. */
const V2_EDGE_MAX_AGE = 604800;

interface CachedV2Meta {
  subjectColumn: string | null;
  hasSurveyedBin: boolean;
  columnCalculations: ValueColumnCalculations;
  withinReplicateOp: WithinReplicateOp | null;
  weightColumn: string | null;
  acrossReplicateWeighting: AcrossReplicateWeighting | null;
}

const MAX_V2_META_CACHE = 200;
const v2MetaCache = new Map<string, CachedV2Meta>();

export function resetV2MetaCache(): void {
  v2MetaCache.clear();
}

async function loadV2ColumnStatsMeta(
  bucket: R2Bucket,
  revPrefix: string,
): Promise<CachedV2Meta> {
  const cached = v2MetaCache.get(revPrefix);
  if (cached) return cached;

  let meta: CachedV2Meta = {
    subjectColumn: null,
    hasSurveyedBin: false,
    columnCalculations: {},
    withinReplicateOp: null,
    weightColumn: null,
    acrossReplicateWeighting: null,
  };
  try {
    const obj = await bucket.get(`${revPrefix}/column-stats.json`);
    if (obj) {
      const parsed = (await obj.json()) as {
        v2?: {
          subjectColumn?: unknown;
          hasSurveyedBin?: unknown;
          columnCalculations?: unknown;
          withinReplicateOp?: unknown;
          weightColumn?: unknown;
          acrossReplicateWeighting?: unknown;
        };
      };
      const v2 = parsed?.v2;
      if (v2 && typeof v2 === "object") {
        const subjectColumn =
          typeof v2.subjectColumn === "string" && v2.subjectColumn.length > 0
            ? v2.subjectColumn
            : null;
        const hasSurveyedBin =
          typeof v2.hasSurveyedBin === "boolean"
            ? v2.hasSurveyedBin
            : subjectColumn !== null;
        const columnCalculations = parseValueColumnCalculations(
          v2.columnCalculations,
        );
        const withinReplicateOp = isWithinReplicateOp(v2.withinReplicateOp)
          ? v2.withinReplicateOp
          : null;
        const weightColumn =
          typeof v2.weightColumn === "string" && v2.weightColumn.length > 0
            ? v2.weightColumn
            : null;
        const acrossReplicateWeighting = isAcrossReplicateWeighting(
          v2.acrossReplicateWeighting,
        )
          ? v2.acrossReplicateWeighting
          : null;
        meta = {
          subjectColumn,
          hasSurveyedBin,
          columnCalculations,
          withinReplicateOp,
          weightColumn,
          acrossReplicateWeighting,
        };
      }
    }
  } catch {
    // Fall back to empty metadata if column-stats.json is absent or unreadable.
  }

  if (v2MetaCache.size >= MAX_V2_META_CACHE) {
    const oldest = v2MetaCache.keys().next().value;
    if (oldest !== undefined) v2MetaCache.delete(oldest);
  }
  v2MetaCache.set(revPrefix, meta);
  return meta;
}

async function makeV2ETag(
  eventsEtag: string,
  obsEtag: string,
  canonicalQuery: string,
): Promise<string> {
  const data = new TextEncoder().encode(
    `v2|${eventsEtag}|${obsEtag}|${canonicalQuery}`,
  );
  const digest = await crypto.subtle.digest("SHA-1", data);
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `"${hex}"`;
}

class V2Timer {
  private marks: Array<[string, number]> = [];
  private last: number;

  constructor(start: number) {
    this.last = start;
  }

  mark(name: string): void {
    const now = Date.now();
    this.marks.push([name, now - this.last]);
    this.last = now;
  }

  header(): string {
    return this.marks.map(([name, dur]) => `${name};dur=${dur}`).join(", ");
  }
}

function v2ErrorResponse(error: unknown): Response {
  if (error instanceof V2QueryError) {
    return Response.json(
      { error: error.message, ...error.details },
      {
        status: error.status,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
        },
      },
    );
  }
  console.error(
    JSON.stringify({
      message: "data table v2 query failed",
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    }),
  );
  return Response.json(
    { error: "Internal server error" },
    {
      status: 500,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    },
  );
}

/**
 * Worker handler for `GET /{tablePath}/v2/{rev}/query`.
 *
 * Auth is enforced upstream by the gateway under the parent layer UUID's ACL
 * before this handler runs. Every `v2/{rev}/` prefix is immutable, so
 * aggregated responses carry `Cache-Control: immutable`; `raw`/`explain`
 * responses use `private, no-store`.
 */
export async function handleV2DataTableQuery(
  request: Request,
  env: Env,
  route: ParsedV2QueryRoute,
): Promise<Response> {
  const requestStart = Date.now();
  const timer = new V2Timer(requestStart);
  const url = new URL(request.url);

  let parsedReq;
  try {
    parsedReq = parseV2RequestParams(url.searchParams);
  } catch (error) {
    return v2ErrorResponse(error);
  }
  timer.mark("parse");

  const started = Date.now();
  try {
    const { revPrefix } = route;
    const eventsKey = `${revPrefix}/events.parquet`;
    const obsKey = `${revPrefix}/observations.parquet`;
    const surveyedKey = `${revPrefix}/surveyed.bin`;

    const [eventsSource, obsSource, v2Meta] = await Promise.all([
      openR2File({ bucket: env.TILES_BUCKET, key: eventsKey }),
      openR2File({ bucket: env.TILES_BUCKET, key: obsKey }),
      loadV2ColumnStatsMeta(env.TILES_BUCKET, revPrefix),
    ]);
    timer.mark("open");

    if (!eventsSource || !obsSource) {
      throw new V2QueryError(
        `No compiled v2 data table found at "${revPrefix}".`,
        404,
      );
    }

    const [eventsMetadata, observationsMetadata] = await Promise.all([
      getV2ParquetMetadata(eventsSource),
      getV2ParquetMetadata(obsSource),
    ]);
    timer.mark("metadata");
    const metadataDone = Date.now();

    // Respect explicit `?within=`, `?weight=`, and `?acrossWeighting=`;
    // otherwise resolve per-column defaults from the compiled v2 metadata.
    const colDefaults = resolveValueColumnCalculation(
      v2Meta,
      parsedReq.query.column,
    );
    const effectiveWithin = parsedReq.withinExplicit
      ? parsedReq.query.within
      : colDefaults.withinReplicateOp;
    const effectiveWeightColumn = parsedReq.weightExplicit
      ? (parsedReq.query.weightColumn ?? null)
      : colDefaults.weightColumn;
    const rawAcrossWeighting: AcrossReplicateWeighting =
      parsedReq.acrossWeightingExplicit
        ? (parsedReq.query.acrossWeighting ?? "equal")
        : colDefaults.acrossReplicateWeighting;
    const effectiveAcrossWeighting: AcrossReplicateWeighting =
      !effectiveWeightColumn
        ? "equal"
        : effectiveWithin === "sum"
          ? "weighted"
          : rawAcrossWeighting;

    const effectiveQuery = {
      ...parsedReq.query,
      within: effectiveWithin,
      weightColumn: effectiveWeightColumn,
      acrossWeighting: effectiveAcrossWeighting,
    };

    const queryInput = {
      eventsFile: eventsSource.buffer,
      eventsMetadata,
      observationsFile: obsSource.buffer,
      observationsMetadata,
      surveyedStore: v2Meta.hasSurveyedBin
        ? r2SurveyedStore(env.TILES_BUCKET)
        : null,
      surveyedKey: v2Meta.hasSurveyedBin ? surveyedKey : null,
      subjectColumn: v2Meta.subjectColumn,
      query: effectiveQuery,
      eventsCacheKey: `${eventsKey}@${eventsSource.etag}`,
      observationsCacheKey: `${obsKey}@${obsSource.etag}`,
    };

    let body: Record<string, unknown>;
    if (effectiveQuery.raw) {
      const rawRes = await executeRawV2(queryInput, {
        includeWhen: parsedReq.includeWhen,
      });
      timer.mark("execute");
      const finished = Date.now();
      body = {
        version: 2,
        table: revPrefix,
        within: effectiveQuery.within,
        ...(effectiveQuery.weightColumn
          ? {
              weightColumn: effectiveQuery.weightColumn,
              acrossWeighting: effectiveQuery.acrossWeighting,
            }
          : {}),
        events: {
          total: rawRes.stats.eventsTotal,
          scanned: rawRes.stats.eventsScanned,
          matched: rawRes.stats.eventsMatched,
        },
        observations: {
          total: rawRes.stats.observationsTotal,
          scanned: rawRes.stats.observationsScanned,
          matched: rawRes.stats.observationsMatched,
        },
        rowGroups: {
          events: {
            total: rawRes.stats.eventRowGroupsTotal,
            scanned: rawRes.stats.eventRowGroupsScanned,
          },
          observations: {
            total: rawRes.stats.observationRowGroupsTotal,
            scanned: rawRes.stats.observationRowGroupsScanned,
          },
        },
        timing: {
          metadataMs: metadataDone - started,
          eventsMs: rawRes.stats.eventsMs,
          surveyedMs: rawRes.stats.surveyedMs,
          observationsMs: rawRes.stats.observationsMs,
          finalizeMs: rawRes.stats.finalizeMs,
          totalMs: finished - started,
        },
        rows: rawRes.rows,
        totalMatchedRows: rawRes.totalMatchedRows,
        ...(rawRes.replicates !== undefined
          ? { replicates: rawRes.replicates }
          : {}),
        ...(rawRes.groups !== undefined ? { groups: rawRes.groups } : {}),
      };
    } else {
      const aggRes = await executeV2(queryInput);
      timer.mark("execute");
      const finished = Date.now();
      body = {
        version: 2,
        table: revPrefix,
        within: effectiveQuery.within,
        ...(effectiveQuery.weightColumn
          ? {
              weightColumn: effectiveQuery.weightColumn,
              acrossWeighting: effectiveQuery.acrossWeighting,
            }
          : {}),
        events: {
          total: aggRes.stats.eventsTotal,
          scanned: aggRes.stats.eventsScanned,
          matched: aggRes.stats.eventsMatched,
        },
        observations: {
          total: aggRes.stats.observationsTotal,
          scanned: aggRes.stats.observationsScanned,
          matched: aggRes.stats.observationsMatched,
        },
        rowGroups: {
          events: {
            total: aggRes.stats.eventRowGroupsTotal,
            scanned: aggRes.stats.eventRowGroupsScanned,
          },
          observations: {
            total: aggRes.stats.observationRowGroupsTotal,
            scanned: aggRes.stats.observationRowGroupsScanned,
          },
        },
        timing: {
          metadataMs: metadataDone - started,
          eventsMs: aggRes.stats.eventsMs,
          surveyedMs: aggRes.stats.surveyedMs,
          observationsMs: aggRes.stats.observationsMs,
          finalizeMs: aggRes.stats.finalizeMs,
          totalMs: finished - started,
        },
        groups: aggRes.groups,
        ...(aggRes.series !== undefined ? { series: aggRes.series } : {}),
      };
    }
    timer.mark("serialize");

    const etag = await makeV2ETag(
      eventsSource.etag,
      obsSource.etag,
      buildCanonicalV2QueryString(effectiveQuery, parsedReq.includeWhen),
    );
    const headers: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "Server-Timing": timer.header(),
      "Access-Control-Allow-Origin": "*",
      "Timing-Allow-Origin": "*",
      ...(parsedReq.nocache
        ? v2NocacheResponseHeaders()
        : {
            ETag: etag,
            "Cache-Control": effectiveQuery.raw
              ? "private, no-store"
              : `public, max-age=${V2_BROWSER_MAX_AGE}, s-maxage=${V2_EDGE_MAX_AGE}, immutable`,
          }),
    };

    if (!parsedReq.nocache && request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(JSON.stringify(body), { headers });
  } catch (error) {
    return v2ErrorResponse(error);
  }
}
