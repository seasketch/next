import { WorkerEntrypoint } from "cloudflare:workers";
import { FileMetaData, parquetMetadataAsync } from "hyparquet";
import { openR2File } from "./dataTables/engine/asyncBuffer";
import {
  SURVEY_EVENTS_SIDECAR_FILE,
  SurveyEventsSource,
  executeQuery,
} from "./dataTables/engine/execute";
import { planQuery } from "./dataTables/engine/plan";
import {
  canonicalQueryString,
  nocacheRequested,
  nocacheResponseHeaders,
  parseQueryParams,
  QueryError,
} from "./dataTables/params";
import {
  parseTemporalPreviewConfig,
  previewTemporalMapping,
  TemporalPreviewColumnStats,
} from "./dataTables/temporalPreview";
import {
  parseNodataPreviewConfig,
  previewNodataValues,
} from "./dataTables/nodataPreview";
import { queryUiHtml } from "./dataTables/ui/html";
import { handleOrgQuery } from "./dataTables/orgQuery";
import { isOrgQueryPath } from "./dataTables/orgQueryParams";
import {
  loadCoverageFile,
  r2CoverageBucket,
} from "./dataTables/coverageCache";

/** Browser cache lifetime for query JSON responses. */
const BROWSER_MAX_AGE = 86400;
/** CDN/edge cache lifetime. Table paths are versioned per uploadId. */
const EDGE_MAX_AGE = 604800;
/** Default page size for raw-row queries when the client omits `limit`;
 * prevents accidentally materializing an entire table as JSON. */
const RAW_DEFAULT_LIMIT = 10000;

/** Parsed parquet footers are small and immutable per etag. */
const MAX_METADATA_ENTRIES = 100;
const metadataCache = new Map<string, FileMetaData>();
const surveyEventsSidecarCache = new Map<
  string,
  Promise<SurveyEventsSource | null>
>();

/**
 * Cached entrypoint: runs hyparquet aggregations over
 * `projects/{slug}/public/{uuid}/dataTables/{uploadId}/data.parquet`.
 *
 * Auth is enforced by the default gateway before this entrypoint is invoked;
 * data-table paths classify as `published` under the parent layer UUID.
 */
export class DataTablesBackend extends WorkerEntrypoint<Env> {
  async fetch(request: Request): Promise<Response> {
    return handleDataTableQuery(request, this.env);
  }
}

export async function handleDataTableQuery(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET" },
    });
  }

  const url = new URL(request.url);
  if (isOrgQueryPath(url.pathname)) {
    return handleOrgQuery(request, env);
  }
  const pathname = url.pathname;
  const isTemporalPreview = pathname.endsWith("/temporal-preview");
  const isNodataPreview = pathname.endsWith("/nodata-preview");
  const isCoveragePreview = pathname.endsWith("/coverage-preview");
  const isQuery = pathname.endsWith("/query");
  if (!isTemporalPreview && !isNodataPreview && !isCoveragePreview && !isQuery) {
    return jsonError(
      "Not found. Endpoints are {tablePath}/query, {tablePath}/temporal-preview, {tablePath}/nodata-preview, and {tablePath}/coverage-preview",
      404
    );
  }
  const suffix = isTemporalPreview
    ? "/temporal-preview"
    : isNodataPreview
    ? "/nodata-preview"
    : isCoveragePreview
    ? "/coverage-preview"
    : "/query";
  const tablePath = pathname.replace(/^\/+/, "").slice(0, -suffix.length);
  if (!tablePath) {
    return jsonError("Missing table path", 404);
  }

  if (isTemporalPreview) {
    return handleTemporalPreview(request, env, url, tablePath);
  }
  if (isNodataPreview) {
    return handleNodataPreview(request, env, url, tablePath);
  }
  if (isCoveragePreview) {
    return handleCoveragePreview(env, url, tablePath);
  }

  const requestStart = Date.now();
  const timer = new Timer(requestStart);

  let query;
  try {
    query = parseQueryParams(url.searchParams);
  } catch (error) {
    return errorResponse(error);
  }
  if (query.ops.length === 0 && query.limit === null) {
    query = { ...query, limit: RAW_DEFAULT_LIMIT };
  }
  timer.mark("parse");

  // Format depends only on the URL (`f=html`), never the Accept header: the
  // Workers cache key is path+query, so Accept-based negotiation would let a
  // cached HTML response be served to JSON clients and vice versa.
  if (query.format === "html") {
    const nocache = nocacheRequested(url.searchParams);
    return new Response(queryUiHtml(tablePath), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": nocache ? "no-store" : "public, max-age=300",
        ...(nocache ? { "CDN-Cache-Control": "no-store" } : {}),
      },
    });
  }

  const canonicalQuery = canonicalQueryString(url.searchParams);
  const started = Date.now();
  try {
    const source = await openR2File({
      bucket: env.TILES_BUCKET,
      key: `${tablePath}/data.parquet`,
    });
    timer.mark("open");
    if (!source) {
      throw new QueryError(
        `No data table found at "${tablePath}/data.parquet".`,
        404,
      );
    }

    const metadata = await getParquetMetadata(source);
    timer.mark("metadata");
    let coverage = null;
    if (query.coverageMode === "coverage_file") {
      if (!query.subjectColumn) {
        throw new QueryError(
          "coverageMode=coverage_file requires subjectColumn."
        );
      }
      const loaded = await loadCoverageFile(
        r2CoverageBucket(env.TILES_BUCKET),
        tablePath,
        query.subjectColumn
      );
      if (!loaded) {
        throw new QueryError(
          `No coverage file at "${tablePath}/coverage.json".`,
          404
        );
      }
      coverage = loaded.index;
    }
    const planned = Date.now();
    const plan = await planQuery(metadata, query, source.buffer);
    timer.mark("plan");
    const cacheKey = `${tablePath}@${source.etag}`;
    const result = await executeQuery({
      file: source.buffer,
      metadata,
      query,
      plan,
      cacheKey,
      coverage,
      loadSurveyEvents: () =>
        loadSurveyEventsSidecar(env.TILES_BUCKET, tablePath, source.etag),
    });
    timer.mark("execute");
    const finished = Date.now();

    const body = {
      table: tablePath,
      totalRows: plan.totalRows,
      rowsScanned: result.rowsScanned,
      rowsMatched: result.rowsMatched,
      rowGroups: {
        total: plan.rowGroupsTotal,
        scanned: plan.rowGroupsScanned,
      },
      timing: {
        metadataMs: planned - started,
        executeMs: finished - planned,
        totalMs: finished - started,
      },
      ...(result.groups !== undefined
        ? { groups: result.groups }
        : { rows: result.rows }),
      ...(result.series !== undefined ? { series: result.series } : {}),
      ...(result.replicates !== undefined
        ? { replicates: result.replicates }
        : {}),
    };
    timer.mark("serialize");

    const etag = await makeETag(source.etag, canonicalQuery);
    const isRaw = query.ops.length === 0;
    const nocache = nocacheRequested(url.searchParams);
    const headers: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "Server-Timing": timer.header(),
      "Access-Control-Allow-Origin": "*",
      "Timing-Allow-Origin": "*",
      // Raw-row payloads are large and unique per site; caching them is
      // what produces the "first request 503, retry works" pattern.
      // nocache=true also drops the aggregate response's browser and CDN
      // cache headers so a debugger always sees a fresh body.
      ...(nocache
        ? nocacheResponseHeaders()
        : {
            ETag: etag,
            "Cache-Control": isRaw
              ? "private, no-store"
              : `public, max-age=${BROWSER_MAX_AGE}, s-maxage=${EDGE_MAX_AGE}, immutable`,
          }),
    };
    if (!nocache && request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(JSON.stringify(body), { headers });
  } catch (error) {
    return errorResponse(error);
  }
}

async function loadColumnStatsJson(
  env: Env,
  tablePath: string
): Promise<TemporalPreviewColumnStats | undefined> {
  try {
    const object = await env.TILES_BUCKET.get(`${tablePath}/column-stats.json`);
    if (!object) return undefined;
    const parsed = (await object.json()) as TemporalPreviewColumnStats;
    if (!parsed || typeof parsed !== "object") return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

async function getParquetMetadata(source: {
  buffer: Parameters<typeof parquetMetadataAsync>[0];
  etag: string;
}): Promise<FileMetaData> {
  const cached = metadataCache.get(source.etag);
  if (cached) {
    return cached;
  }
  const metadata = await parquetMetadataAsync(source.buffer);
  if (metadataCache.size >= MAX_METADATA_ENTRIES) {
    const oldest = metadataCache.keys().next().value;
    if (oldest !== undefined) {
      metadataCache.delete(oldest);
    }
  }
  metadataCache.set(source.etag, metadata);
  return metadata;
}

function loadSurveyEventsSidecar(
  bucket: R2Bucket,
  tablePath: string,
  parentEtag: string
): Promise<SurveyEventsSource | null> {
  const cacheKey = `${tablePath}@${parentEtag}`;
  const cached = surveyEventsSidecarCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const promise = (async (): Promise<SurveyEventsSource | null> => {
    try {
      const sidecar = await openR2File({
        bucket,
        key: `${tablePath}/${SURVEY_EVENTS_SIDECAR_FILE}`,
      });
      if (!sidecar) return null;
      const metadata = await getParquetMetadata(sidecar);
      return { file: sidecar.buffer, metadata };
    } catch {
      surveyEventsSidecarCache.delete(cacheKey);
      return null;
    }
  })();
  if (surveyEventsSidecarCache.size >= MAX_METADATA_ENTRIES) {
    const oldest = surveyEventsSidecarCache.keys().next().value;
    if (oldest !== undefined) {
      surveyEventsSidecarCache.delete(oldest);
    }
  }
  surveyEventsSidecarCache.set(cacheKey, promise);
  return promise;
}

async function handleCoveragePreview(
  env: Env,
  url: URL,
  tablePath: string
): Promise<Response> {
  const subjectColumn = url.searchParams.get("subjectColumn")?.trim() || "";
  const subject = url.searchParams.get("subject")?.trim() || "";
  if (!subjectColumn || !subject) {
    return jsonError("subjectColumn and subject are required.", 400);
  }
  try {
    const loaded = await loadCoverageFile(
      r2CoverageBucket(env.TILES_BUCKET),
      tablePath,
      subjectColumn
    );
    if (!loaded) {
      return jsonError(`No coverage file at "${tablePath}/coverage.json".`, 404);
    }
    const periods = loaded.records.filter(
      (record) => record.subject[subjectColumn] === subject
    );
    const replicateBy = url.searchParams.get("replicateBy")?.trim() || "";
    const column = url.searchParams.get("column")?.trim() || "";
    let replicatesCovered = 0;
    let replicatesNotSurveyed = 0;
    let replicatesOutside = 0;
    if (replicateBy && column) {
      const params = new URLSearchParams();
      params.set("op", "sum");
      params.set("column", column);
      params.set("replicateBy", replicateBy);
      params.set("within", "sum");
      params.set("coverageMode", "coverage_file");
      params.set("subjectColumn", subjectColumn);
      params.set(`v.${subjectColumn}`, subject);
      const groupBy = url.searchParams.get("groupBy");
      if (groupBy) params.set("groupBy", groupBy);
      const query = parseQueryParams(params);
      const source = await openR2File({
        bucket: env.TILES_BUCKET,
        key: `${tablePath}/data.parquet`,
      });
      if (source) {
        const metadata = await getParquetMetadata(source);
        const plan = await planQuery(metadata, query, source.buffer);
        const result = await executeQuery({
          file: source.buffer,
          metadata,
          query,
          plan,
          cacheKey: `${tablePath}@${source.etag}`,
          coverage: loaded.index,
          loadSurveyEvents: () =>
            loadSurveyEventsSidecar(env.TILES_BUCKET, tablePath, source.etag),
        });
        for (const group of result.groups || []) {
          replicatesCovered += Number(group.replicatesSurveyed) || 0;
          replicatesNotSurveyed += Number(group.replicatesNotSurveyed) || 0;
        }
        replicatesOutside = replicatesNotSurveyed;
      }
    }
    return new Response(
      JSON.stringify({
        subject,
        subjectColumn,
        periods,
        replicatesCovered,
        replicatesNotSurveyed,
        replicatesOutside,
      }),
      {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
        },
      }
    );
  } catch (error) {
    return errorResponse(error);
  }
}

async function makeETag(objectEtag: string, canonicalQuery: string) {
  const data = new TextEncoder().encode(`${objectEtag}|${canonicalQuery}`);
  const digest = await crypto.subtle.digest("SHA-1", data);
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `"${hex}"`;
}

class Timer {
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

function errorResponse(error: unknown): Response {
  if (error instanceof QueryError) {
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
      message: "data table query failed",
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    }),
  );
  return jsonError("Internal server error", 500);
}

async function handleTemporalPreview(
  request: Request,
  env: Env,
  url: URL,
  tablePath: string
): Promise<Response> {
  const requestStart = Date.now();
  const timer = new Timer(requestStart);
  let config;
  try {
    config = parseTemporalPreviewConfig(url.searchParams.get("config"));
  } catch (error) {
    return errorResponse(error);
  }
  timer.mark("parse");

  const started = Date.now();
  try {
    const source = await openR2File({
      bucket: env.TILES_BUCKET,
      key: `${tablePath}/data.parquet`,
    });
    timer.mark("open");
    if (!source) {
      throw new QueryError(
        `No data table found at "${tablePath}/data.parquet".`,
        404
      );
    }
    const metadata = await getParquetMetadata(source);
    timer.mark("metadata");
    const columnStats = await loadColumnStatsJson(env, tablePath);
    timer.mark("columnStats");
    const result = await previewTemporalMapping({
      file: source.buffer,
      metadata,
      config,
      columnStats,
    });
    timer.mark("preview");
    const body = {
      table: tablePath,
      ...result,
      timing: { totalMs: Date.now() - started },
    };
    return new Response(JSON.stringify(body), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Server-Timing": timer.header(),
        "Access-Control-Allow-Origin": "*",
        "Timing-Allow-Origin": "*",
        "Cache-Control": "private, max-age=60",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

async function handleNodataPreview(
  request: Request,
  env: Env,
  url: URL,
  tablePath: string
): Promise<Response> {
  const requestStart = Date.now();
  const timer = new Timer(requestStart);
  let config;
  try {
    config = parseNodataPreviewConfig(url.searchParams.get("config"));
  } catch (error) {
    return errorResponse(error);
  }
  timer.mark("parse");

  const started = Date.now();
  try {
    const source = await openR2File({
      bucket: env.TILES_BUCKET,
      key: `${tablePath}/data.parquet`,
    });
    timer.mark("open");
    if (!source) {
      throw new QueryError(
        `No data table found at "${tablePath}/data.parquet".`,
        404
      );
    }
    const metadata = await getParquetMetadata(source);
    timer.mark("metadata");
    const result = await previewNodataValues({
      file: source.buffer,
      metadata,
      config,
      joinColumn: url.searchParams.get("joinColumn"),
    });
    timer.mark("preview");
    const body = {
      table: tablePath,
      ...result,
      timing: { totalMs: Date.now() - started },
    };
    return new Response(JSON.stringify(body), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Server-Timing": timer.header(),
        "Access-Control-Allow-Origin": "*",
        "Timing-Allow-Origin": "*",
        "Cache-Control": "private, max-age=60",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  });
}
