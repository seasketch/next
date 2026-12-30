import {
  ParsedV2Query,
  V2QueryParseError,
  parseV2QueryParams,
  serializeV2QueryParams,
} from "@seasketch/data-tables";

export const V2_WHEN_START_COLUMN = "_when_start";
export const V2_WHEN_END_COLUMN = "_when_end";
export const V2_EVENT_ID_COLUMN = "event_id";
export const V2_REPLICATE_ID_COLUMN = "replicate_id";

export const V2_RAW_DEFAULT_LIMIT = 10000;
export const V2_RAW_MAX_LIMIT = 50000;

export class V2QueryError extends Error {
  constructor(
    message: string,
    public status = 400,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "V2QueryError";
  }
}

export interface ParsedV2QueryRoute {
  /** Base table prefix, e.g. `projects/slug/public/{uuid}/dataTables/{stableId}` */
  tablePath: string;
  /** Positive integer revision number from `/v2/{rev}/query` */
  revision: number;
  /** Full R2 directory prefix for this immutable revision, e.g. `{tablePath}/v2/{rev}` */
  revPrefix: string;
}

const V2_QUERY_PATH_RE = /^\/?(.+\/dataTables\/[^/]+)\/v2\/([1-9]\d*)\/query$/;

/**
 * Matches `{tablePath}/v2/{rev}/query` where `rev` is a positive integer.
 * Returns `null` for legacy v1 `{tablePath}/query` or any other path.
 */
export function parseV2QueryPath(pathname: string): ParsedV2QueryRoute | null {
  const match = pathname.match(V2_QUERY_PATH_RE);
  if (!match) return null;
  const tablePath = match[1].replace(/^\/+/, "");
  const revision = Number(match[2]);
  if (!tablePath || !Number.isSafeInteger(revision) || revision < 1) {
    return null;
  }
  return {
    tablePath,
    revision,
    revPrefix: `${tablePath}/v2/${revision}`,
  };
}

export function isV2DataTableQueryPath(pathname: string): boolean {
  return V2_QUERY_PATH_RE.test(pathname);
}

export function v2NocacheRequested(search: URLSearchParams): boolean {
  const raw = search.get("nocache");
  return raw === "1" || raw === "true";
}

export function v2NocacheResponseHeaders(): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "CDN-Cache-Control": "no-store",
  };
}

export function isV2RawRequest(search: URLSearchParams): boolean {
  const raw = search.get("raw");
  const explain = search.get("explain");
  return raw === "1" || raw === "true" || explain === "1" || explain === "true";
}

export interface ParsedV2RequestParams {
  query: ParsedV2Query;
  /** Whether the request explicitly provided `within=...` (vs. using the parser default). */
  withinExplicit: boolean;
  /** Whether the request explicitly provided `weight=...` (including empty `?weight=` to disable). */
  weightExplicit: boolean;
  /** Whether the request explicitly provided `acrossWeighting=...`. */
  acrossWeightingExplicit: boolean;
  /** Include hidden `_when_start` / `_when_end` in raw rows (debug/QA option). */
  includeWhen: boolean;
  nocache: boolean;
  canonicalQuery: string;
}

export function parseV2RequestParams(
  search: URLSearchParams,
): ParsedV2RequestParams {
  let query: ParsedV2Query;
  try {
    query = parseV2QueryParams(search);
  } catch (error) {
    if (error instanceof V2QueryParseError) {
      throw new V2QueryError(error.message, 400);
    }
    throw error;
  }

  if (query.raw && query.limit === null) {
    query = { ...query, limit: V2_RAW_DEFAULT_LIMIT };
  }
  if (query.limit !== null && query.limit > V2_RAW_MAX_LIMIT) {
    throw new V2QueryError(
      `limit cannot exceed ${V2_RAW_MAX_LIMIT}`,
      400,
    );
  }

  const withinRaw = search.get("within");
  const withinExplicit = withinRaw !== null && withinRaw !== "";
  const weightExplicit = search.has("weight");
  const acrossWeightingRaw = search.get("acrossWeighting");
  const acrossWeightingExplicit =
    acrossWeightingRaw !== null && acrossWeightingRaw !== "";
  const includeWhen =
    search.get("includeWhen") === "1" || search.get("includeWhen") === "true";
  const nocache = v2NocacheRequested(search);

  const canonical = buildCanonicalV2QueryString(query, includeWhen);

  return {
    query,
    withinExplicit,
    weightExplicit,
    acrossWeightingExplicit,
    includeWhen,
    nocache,
    canonicalQuery: canonical,
  };
}

export function buildCanonicalV2QueryString(
  query: ParsedV2Query,
  includeWhen = false,
): string {
  const sortedSurvey = [...query.surveyFilters].sort(
    (a, b) =>
      a.column.localeCompare(b.column) ||
      a.op.localeCompare(b.op) ||
      (a.value ?? "").localeCompare(b.value ?? "") ||
      (a.values ?? []).join(",").localeCompare((b.values ?? []).join(",")),
  );
  const sortedObs = [...query.observationFilters].sort(
    (a, b) =>
      a.column.localeCompare(b.column) ||
      a.op.localeCompare(b.op) ||
      (a.value ?? "").localeCompare(b.value ?? "") ||
      (a.values ?? []).join(",").localeCompare((b.values ?? []).join(",")),
  );
  const params = serializeV2QueryParams({
    ...query,
    surveyFilters: sortedSurvey,
    observationFilters: sortedObs,
  });
  if (includeWhen) params.set("includeWhen", "1");
  const entries = [...params.entries()].sort(
    ([ka, va], [kb, vb]) => ka.localeCompare(kb) || va.localeCompare(vb),
  );
  return new URLSearchParams(entries).toString();
}
