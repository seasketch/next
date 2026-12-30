/**
 * Minimal `{tablePath}/v2/{rev}/query` wire parameter parser and serializer.
 *
 * Across-replicate aggregation is always `mean` in v2, and exclusions,
 * coverage mode, sentinels, and replicate keys are baked into the compiled
 * `v2/{rev}/` artifacts — so the wire contract carries only:
 *   - `groupBy`: join column
 *   - `column`: value column
 *   - `within`: `"sum"` | `"mean"` (table-level within-replicate op)
 *   - `q.<col>`: survey-context filters (evaluated on `events.parquet`)
 *   - `v.<col>`: subject & observation-detail filters (evaluated on `observations.parquet` + `surveyed.bin`)
 *   - `when.start`, `when.end`, `when.step`: UTC epoch-second half-open window
 *   - `raw=1` / `explain=1`, `limit`, `offset`, `orderBy`
 */
import {
  AcrossReplicateWeighting,
  WithinReplicateOp,
  isAcrossReplicateWeighting,
  isWithinReplicateOp,
} from "./config.js";
import { TimelineResolution, isTimelineResolution } from "./diagnostics.js";

/** Wire filter operator used in `q.<col>` and `v.<col>` query string parameters. */
export type V2FilterOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "in"
  | "notIn"
  | "isNull"
  | "notNull";

/** Single parsed `q.<col>` (survey-context) or `v.<col>` (subject/detail) filter predicate. */
export interface V2Filter {
  column: string;
  op: V2FilterOp;
  /** Scalar operand for `eq`, `neq`, `gt`, `gte`, `lt`, `lte`. */
  value?: string;
  /** List of operands for `in` and `notIn`. */
  values?: string[];
}

/** Half-open UTC epoch-second time window (`[startSec, endSec)`) parsed from `when.*`. */
export interface V2WhenFilter {
  /** Inclusive UTC Unix epoch seconds (`when.start`). */
  startSec: number;
  /** Exclusive UTC Unix epoch seconds (`when.end`, must be `> startSec`). */
  endSec: number;
  /** Optional time-series bucketing step (`when.step`). */
  step?: TimelineResolution;
}

/** Sort specification parsed from `orderBy=<key>:<asc|desc>`. */
export interface V2OrderBy {
  /** Column or metric key to sort by. */
  key: string;
  direction: "asc" | "desc";
}

/** Normalized representation of a `{tablePath}/v2/{rev}/query` request. */
export interface ParsedV2Query {
  /** Overlay join column to group aggregated results by (may be empty only when `raw` is true). */
  groupBy: string;
  /** Measurement column to aggregate, or `null` for raw/event-count queries. */
  column: string | null;
  /** Within-replicate aggregation op (`"sum"` default, or `"mean"`). Across-replicate is always `"mean"`. */
  within: WithinReplicateOp;
  /** Optional numeric weight column (`?weight=<col>`), or `null` when unweighted. */
  weightColumn?: string | null;
  /** Across-replicate weighting mode (`?acrossWeighting=equal|weighted`). */
  acrossWeighting?: AcrossReplicateWeighting;
  /** Survey-context predicates (`q.<col>`) evaluated against `events.parquet`. */
  surveyFilters: V2Filter[];
  /** Subject and observation-detail predicates (`v.<col>`) evaluated against `observations.parquet` + `surveyed.bin`. */
  observationFilters: V2Filter[];
  /** Optional temporal window (`when.start` / `when.end` / `when.step`). */
  when: V2WhenFilter | null;
  /** When true (`raw=1` or `explain=1`), returns underlying replicate/observation rows rather than site aggregates. */
  raw: boolean;
  /** When true (`explain=1`), returns per-replicate calculation trace details for admin/user inspection. */
  explain: boolean;
  /** Optional page size (`null` = unpaginated). */
  limit: number | null;
  /** Zero-based row offset for paginated `raw` queries. */
  offset: number;
  orderBy: V2OrderBy | null;
}

export class V2QueryParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "V2QueryParseError";
  }
}

function parseListItems(raw: string): string[] {
  const inner = raw.trim();
  if (!inner.startsWith("(") || !inner.endsWith(")")) {
    throw new V2QueryParseError(
      `List filter must be enclosed in parentheses: "${raw}"`
    );
  }
  const body = inner.slice(1, -1);
  if (body.length === 0) {
    throw new V2QueryParseError("List filter cannot be empty");
  }
  const items: string[] = [];
  let i = 0;
  while (i < body.length) {
    if (body[i] === '"') {
      i++;
      let item = "";
      let closed = false;
      while (i < body.length) {
        if (body[i] === '"') {
          if (i + 1 < body.length && body[i + 1] === '"') {
            item += '"';
            i += 2;
          } else {
            closed = true;
            i++;
            break;
          }
        } else {
          item += body[i];
          i++;
        }
      }
      if (!closed) {
        throw new V2QueryParseError(`Unterminated quoted item in list: "${raw}"`);
      }
      items.push(item);
      if (i < body.length) {
        if (body[i] !== ",") {
          throw new V2QueryParseError(`Expected comma after quoted item in "${raw}"`);
        }
        i++;
      }
    } else {
      const nextComma = body.indexOf(",", i);
      if (nextComma === -1) {
        items.push(body.slice(i));
        break;
      } else {
        items.push(body.slice(i, nextComma));
        i = nextComma + 1;
      }
    }
  }
  return items;
}

export function parseV2FilterExpression(
  column: string,
  expr: string
): V2Filter {
  if (expr === "is.null") {
    return { column, op: "isNull" };
  }
  if (expr === "not.null") {
    return { column, op: "notNull" };
  }
  if (expr.startsWith("not.in.")) {
    return {
      column,
      op: "notIn",
      values: parseListItems(expr.slice("not.in.".length)),
    };
  }
  if (expr.startsWith("in.")) {
    return {
      column,
      op: "in",
      values: parseListItems(expr.slice("in.".length)),
    };
  }
  const prefixOps: Array<[string, V2FilterOp]> = [
    ["neq.", "neq"],
    ["gte.", "gte"],
    ["lte.", "lte"],
    ["gt.", "gt"],
    ["lt.", "lt"],
    ["eq.", "eq"],
  ];
  for (const [prefix, op] of prefixOps) {
    if (expr.startsWith(prefix)) {
      return { column, op, value: expr.slice(prefix.length) };
    }
  }
  return { column, op: "eq", value: expr };
}

export function serializeV2FilterExpression(filter: V2Filter): string {
  switch (filter.op) {
    case "isNull":
      return "is.null";
    case "notNull":
      return "not.null";
    case "in":
    case "notIn": {
      const items = filter.values ?? [];
      if (items.length === 0) {
        throw new V2QueryParseError(
          `Filter "${filter.column}" with op "${filter.op}" requires at least one value`
        );
      }
      const encoded = items.map((item) => {
        if (item.includes(",") || item.includes('"') || item.includes(")")) {
          return `"${item.replace(/"/g, '""')}"`;
        }
        return item;
      });
      return `${filter.op === "notIn" ? "not.in" : "in"}.(${encoded.join(",")})`;
    }
    case "eq": {
      const v = filter.value ?? "";
      if (
        v === "is.null" ||
        v === "not.null" ||
        /^(?:not\.in|in|neq|gte|lte|gt|lt|eq)\./.test(v)
      ) {
        return `eq.${v}`;
      }
      return v;
    }
    case "neq":
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      if (filter.value === undefined) {
        throw new V2QueryParseError(
          `Filter "${filter.column}" with op "${filter.op}" requires a value`
        );
      }
      return `${filter.op}.${filter.value}`;
  }
}

export function parseV2QueryParams(
  input: URLSearchParams | string
): ParsedV2Query {
  const params =
    typeof input === "string" ? new URLSearchParams(input) : input;

  const groupBy = (params.get("groupBy") ?? "").trim();
  const rawFlag = params.get("raw") === "1" || params.get("raw") === "true";
  const explainFlag =
    params.get("explain") === "1" || params.get("explain") === "true";

  if (!groupBy && !rawFlag && !explainFlag) {
    throw new V2QueryParseError("Missing required parameter: groupBy");
  }

  const columnRaw = params.get("column");
  const column = columnRaw && columnRaw.trim().length > 0 ? columnRaw.trim() : null;

  const withinRaw = params.get("within");
  let within: WithinReplicateOp = "sum";
  if (withinRaw !== null && withinRaw !== "") {
    if (!isWithinReplicateOp(withinRaw)) {
      throw new V2QueryParseError(
        `Invalid within parameter "${withinRaw}" (expected "sum" or "mean")`
      );
    }
    within = withinRaw;
  }

  const weightRaw = params.get("weight");
  const weightColumn =
    weightRaw && weightRaw.trim().length > 0 ? weightRaw.trim() : null;

  const acrossWeightingRaw = params.get("acrossWeighting");
  let acrossWeighting: AcrossReplicateWeighting | undefined;
  if (acrossWeightingRaw !== null && acrossWeightingRaw !== "") {
    if (!isAcrossReplicateWeighting(acrossWeightingRaw)) {
      throw new V2QueryParseError(
        `Invalid acrossWeighting parameter "${acrossWeightingRaw}" (expected "equal" or "weighted")`
      );
    }
    acrossWeighting = acrossWeightingRaw;
  }

  const surveyFilters: V2Filter[] = [];
  const observationFilters: V2Filter[] = [];

  params.forEach((value, key) => {
    if (key.startsWith("q.")) {
      const col = key.slice(2);
      if (!col) throw new V2QueryParseError("Empty column name in q. filter");
      surveyFilters.push(parseV2FilterExpression(col, value));
    } else if (key.startsWith("v.")) {
      const col = key.slice(2);
      if (!col) throw new V2QueryParseError("Empty column name in v. filter");
      observationFilters.push(parseV2FilterExpression(col, value));
    }
  });

  // Temporal window
  const whenStartRaw = params.get("when.start");
  const whenEndRaw = params.get("when.end");
  const whenStepRaw = params.get("when.step");
  let when: V2WhenFilter | null = null;
  if (whenStartRaw !== null || whenEndRaw !== null) {
    if (whenStartRaw === null || whenEndRaw === null) {
      throw new V2QueryParseError(
        "Both when.start and when.end are required when filtering by time"
      );
    }
    const startSec = Number(whenStartRaw);
    const endSec = Number(whenEndRaw);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) {
      throw new V2QueryParseError("when.start and when.end must be finite epoch seconds");
    }
    if (endSec <= startSec) {
      throw new V2QueryParseError("when.end must be strictly greater than when.start");
    }
    let step: TimelineResolution | undefined;
    if (whenStepRaw !== null && whenStepRaw !== "") {
      if (!isTimelineResolution(whenStepRaw)) {
        throw new V2QueryParseError(`Invalid when.step "${whenStepRaw}"`);
      }
      step = whenStepRaw;
    }
    when = { startSec, endSec, ...(step ? { step } : {}) };
  }

  // Pagination & ordering
  const limitRaw = params.get("limit");
  let limit: number | null = null;
  if (limitRaw !== null && limitRaw !== "") {
    const parsedLimit = Number(limitRaw);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 0) {
      throw new V2QueryParseError(`Invalid limit "${limitRaw}"`);
    }
    limit = parsedLimit;
  }

  const offsetRaw = params.get("offset");
  let offset = 0;
  if (offsetRaw !== null && offsetRaw !== "") {
    const parsedOffset = Number(offsetRaw);
    if (!Number.isInteger(parsedOffset) || parsedOffset < 0) {
      throw new V2QueryParseError(`Invalid offset "${offsetRaw}"`);
    }
    offset = parsedOffset;
  }

  const orderByRaw = params.get("orderBy");
  let orderBy: V2OrderBy | null = null;
  if (orderByRaw !== null && orderByRaw !== "") {
    const sep = orderByRaw.lastIndexOf(":");
    const key = sep === -1 ? orderByRaw : orderByRaw.slice(0, sep);
    const dir = sep === -1 ? "asc" : orderByRaw.slice(sep + 1);
    if (!key) {
      throw new V2QueryParseError(`Invalid orderBy "${orderByRaw}"`);
    }
    if (dir !== "asc" && dir !== "desc") {
      throw new V2QueryParseError(
        `Invalid orderBy direction "${dir}" (expected "asc" or "desc")`
      );
    }
    orderBy = { key, direction: dir };
  }

  return {
    groupBy,
    column,
    within,
    ...(weightColumn ? { weightColumn } : {}),
    ...(acrossWeighting ? { acrossWeighting } : {}),
    surveyFilters,
    observationFilters,
    when,
    raw: rawFlag || explainFlag,
    explain: explainFlag,
    limit,
    offset,
    orderBy,
  };
}

export function serializeV2QueryParams(
  query: Partial<ParsedV2Query>
): URLSearchParams {
  const params = new URLSearchParams();
  if (query.groupBy) params.set("groupBy", query.groupBy);
  if (query.column) params.set("column", query.column);
  if (query.within) params.set("within", query.within);
  if (query.weightColumn) params.set("weight", query.weightColumn);
  if (query.acrossWeighting) {
    params.set("acrossWeighting", query.acrossWeighting);
  }

  for (const f of query.surveyFilters ?? []) {
    params.append(`q.${f.column}`, serializeV2FilterExpression(f));
  }
  for (const f of query.observationFilters ?? []) {
    params.append(`v.${f.column}`, serializeV2FilterExpression(f));
  }
  if (query.when) {
    params.set("when.start", String(query.when.startSec));
    params.set("when.end", String(query.when.endSec));
    if (query.when.step) params.set("when.step", query.when.step);
  }
  if (query.explain) {
    params.set("explain", "1");
  } else if (query.raw) {
    params.set("raw", "1");
  }
  if (query.orderBy) {
    params.set("orderBy", `${query.orderBy.key}:${query.orderBy.direction}`);
  }
  if (query.limit !== undefined && query.limit !== null) {
    params.set("limit", String(query.limit));
  }
  if (query.offset !== undefined && query.offset > 0) {
    params.set("offset", String(query.offset));
  }
  return params;
}

/**
 * Builds canonical revisioned v2 endpoints (`{tablePath}/v2/{rev}/query`, etc.)
 * from a revision prefix (e.g. `https://tiles.seasketch.org/projects/.../v2/3`).
 */
export function buildV2TableUrl(
  revisionPrefix: string,
  endpoint: "query" | "column-stats.json" | "diagnostics.json"
): string {
  const normalized = revisionPrefix.replace(/\/+$/, "");
  return `${normalized}/${endpoint}`;
}
