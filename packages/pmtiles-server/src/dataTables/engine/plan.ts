import { AsyncBuffer, FileMetaData, SchemaElement, parquetSchema } from "hyparquet";
import {
  hashParquetValue,
  readBloomFilter,
  sbbfContains,
} from "hyparquet/src/bloom.js";
import {
  ParsedQuery,
  QueryError,
  RawFilter,
  TemporalWhenFilter,
  WHEN_END_COLUMN,
  WHEN_START_COLUMN,
} from "../params";

export type ColumnKind = "string" | "number" | "boolean" | "timestamp";

export interface ColumnInfo {
  name: string;
  kind: ColumnKind;
}

/** A filter with its value(s) coerced to the column's type. */
export interface CompiledFilter extends Omit<RawFilter, "value" | "values"> {
  kind: ColumnKind;
  value?: string | number | boolean;
  values?: (string | number | boolean)[];
}

export interface ReadSpan {
  /** Global row index (inclusive) */
  rowStart: number;
  /** Global row index (exclusive) */
  rowEnd: number;
  /**
   * Column stats prove every row overlaps the query's `when` window, so the
   * per-row clock test can be skipped. `when.step` still needs each row's
   * interval to choose bins, so that path must read `_when_*` itself.
   */
  whenSaturated?: boolean;
}

/** One span per row group. Preview/query paths must not merge these. */
export function rowGroupReadSpans(metadata: FileMetaData): ReadSpan[] {
  const spans: ReadSpan[] = [];
  let rowStart = 0;
  for (const rowGroup of metadata.row_groups) {
    const numRows = Number(rowGroup.num_rows);
    if (numRows > 0) {
      spans.push({ rowStart, rowEnd: rowStart + numRows });
    }
    rowStart += numRows;
  }
  return spans;
}

/**
 * Max rows decoded in one hyparquet read. Matches a typical DuckDB row
 * group. Caps peak JS heap when a writer emits a huge group.
 */
export const MAX_DECODE_ROWS = 128 * 1024;

/** Split each span into chunks of at most MAX_DECODE_ROWS. */
export function* decodeSpans(spans: ReadSpan[]): Generator<ReadSpan> {
  for (const span of spans) {
    for (
      let start = span.rowStart;
      start < span.rowEnd;
      start += MAX_DECODE_ROWS
    ) {
      yield {
        rowStart: start,
        rowEnd: Math.min(start + MAX_DECODE_ROWS, span.rowEnd),
        whenSaturated: span.whenSaturated,
      };
    }
  }
}

export interface QueryPlan {
  columns: Map<string, ColumnInfo>;
  /** Survey filters (`q.*`). These alone prune row groups. */
  filters: CompiledFilter[];
  /** Subject and detail filters (`v.*`). Applied after a replicate is registered. */
  contributionFilters: CompiledFilter[];
  /**
   * Clock filter, only set when `_when_*` columns exist. Null when the
   * request omitted when.* or the table has not been reprocessed yet.
   */
  when: TemporalWhenFilter | null;
  /** Columns that must be read from the parquet file. undefined = all. */
  neededColumns: string[] | undefined;
  spans: ReadSpan[];
  rowGroupsTotal: number;
  rowGroupsScanned: number;
  totalRows: number;
}

function kindForSchemaElement(element: {
  type?: string;
  converted_type?: string;
  logical_type?: { type?: string };
}): ColumnKind {
  const logical = element.logical_type?.type;
  if (logical === "STRING" || element.converted_type === "UTF8") {
    return "string";
  }
  if (
    logical === "DATE" ||
    logical === "TIMESTAMP" ||
    element.converted_type === "DATE" ||
    element.converted_type === "TIMESTAMP_MILLIS" ||
    element.converted_type === "TIMESTAMP_MICROS" ||
    element.type === "INT96"
  ) {
    return "timestamp";
  }
  if (element.type === "BOOLEAN") {
    return "boolean";
  }
  if (
    element.type === "INT32" ||
    element.type === "INT64" ||
    element.type === "FLOAT" ||
    element.type === "DOUBLE" ||
    element.converted_type === "DECIMAL"
  ) {
    return "number";
  }
  // Unrecognized physical types (nested, byte arrays without UTF8, etc.)
  // are treated as strings for equality purposes.
  return "string";
}

export function columnsFromMetadata(
  metadata: FileMetaData
): Map<string, ColumnInfo> {
  const columns = new Map<string, ColumnInfo>();
  const schema = parquetSchema(metadata);
  for (const child of schema.children) {
    const name = child.element.name;
    columns.set(name, { name, kind: kindForSchemaElement(child.element) });
  }
  return columns;
}

function unknownColumnError(
  name: string,
  columns: Map<string, ColumnInfo>
): QueryError {
  return new QueryError(`Unknown column "${name}".`, 400, {
    validColumns: [...columns.values()].map((c) => ({
      name: c.name,
      type: c.kind,
    })),
  });
}

function coerceValue(
  raw: string,
  column: ColumnInfo
): string | number | boolean {
  switch (column.kind) {
    case "number": {
      const n = Number(raw);
      if (raw.trim() === "" || Number.isNaN(n)) {
        throw new QueryError(
          `Invalid numeric value "${raw}" for column "${column.name}".`
        );
      }
      return n;
    }
    case "boolean": {
      if (raw === "true" || raw === "1") return true;
      if (raw === "false" || raw === "0") return false;
      throw new QueryError(
        `Invalid boolean value "${raw}" for column "${column.name}". Use true or false.`
      );
    }
    case "timestamp": {
      const t = Date.parse(raw);
      if (Number.isNaN(t)) {
        throw new QueryError(
          `Invalid date value "${raw}" for column "${column.name}". Use an ISO 8601 date.`
        );
      }
      // timestamps are compared as epoch millis
      return t;
    }
    default:
      return raw;
  }
}

const COMPARISON_OPS = new Set(["gt", "gte", "lt", "lte"]);

export function compileFilters(
  filters: RawFilter[],
  columns: Map<string, ColumnInfo>
): CompiledFilter[] {
  const compiledFilters: CompiledFilter[] = [];
  for (const filter of filters) {
    const column = columns.get(filter.column);
    if (!column) {
      throw unknownColumnError(filter.column, columns);
    }
    if (
      COMPARISON_OPS.has(filter.op) &&
      column.kind !== "number" &&
      column.kind !== "timestamp"
    ) {
      throw new QueryError(
        `Operator "${filter.op}" is only supported for numeric or date columns; "${column.name}" is a ${column.kind} column.`
      );
    }
    const compiled: CompiledFilter = {
      column: filter.column,
      op: filter.op,
      kind: column.kind,
    };
    if (filter.value !== undefined) {
      compiled.value = coerceValue(filter.value, column);
    }
    if (filter.values !== undefined) {
      if (filter.op === "notIn") {
        // Values that cannot exist in a typed column (for example, "NA" on a
        // numeric column whose CSV NA tokens became NULL at ingest) can never
        // match a cell, so excluding them is a no-op rather than an error.
        const values: (string | number | boolean)[] = [];
        for (const v of filter.values) {
          try {
            values.push(coerceValue(v, column));
          } catch (err) {
            if (!(err instanceof QueryError)) throw err;
          }
        }
        if (values.length === 0) {
          continue;
        }
        compiled.values = values;
      } else {
        compiled.values = filter.values.map((v) => coerceValue(v, column));
      }
    }
    compiledFilters.push(compiled);
  }
  return compiledFilters;
}

const compiledValueSets = new WeakMap<
  CompiledFilter,
  ReadonlySet<string | number | boolean>
>();

function filterValueSet(
  filter: CompiledFilter
): ReadonlySet<string | number | boolean> {
  let set = compiledValueSets.get(filter);
  if (!set) {
    set = new Set(filter.values ?? []);
    compiledValueSets.set(filter, set);
  }
  return set;
}

/**
 * Normalizes a runtime or statistics value into something directly comparable
 * with compiled filter values (number | string | boolean), or null.
 */
export function matchesCompiledFilter(
  raw: unknown,
  filter: CompiledFilter
): boolean {
  const value = normalizeValue(raw, filter.kind);
  switch (filter.op) {
    case "isNull":
      return value === null;
    case "notNull":
      return value !== null;
    case "eq":
      return value !== null && value === filter.value;
    case "neq":
      return value !== null && value !== filter.value;
    case "in":
      return value !== null && filterValueSet(filter).has(value);
    case "notIn":
      // Rows to ignore name specific values. A blank cell is not one of
      // them, so it stays.
      return value === null || !filterValueSet(filter).has(value);
    case "gt":
      return value !== null && value > filter.value!;
    case "gte":
      return value !== null && value >= filter.value!;
    case "lt":
      return value !== null && value < filter.value!;
    case "lte":
      return value !== null && value <= filter.value!;
  }
}

export function normalizeValue(
  value: unknown,
  kind: ColumnKind
): string | number | boolean | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (kind === "number" && typeof value !== "number") {
    const n = Number(value);
    return Number.isNaN(n) ? null : n;
  }
  if (kind === "timestamp" && typeof value === "number") {
    return value;
  }
  if (value instanceof Uint8Array) {
    return new TextDecoder().decode(value);
  }
  return value as string | number | boolean;
}

/**
 * Bloom-filter pruning for eq/in filters. Statistics min/max rarely help for
 * high-cardinality string columns (e.g. species codes span the alphabet in
 * every row group), but split-block bloom filters written by DuckDB prove a
 * value's *absence*, letting us skip whole row groups. Filters are tiny
 * (tens to hundreds of bytes) and live next to the footer, so reads are
 * served from the cached tail blocks.
 *
 * Returns false if a bloom filter proves the row group cannot match.
 */
async function rowGroupPassesBloomFilters(
  file: AsyncBuffer,
  rowGroup: FileMetaData["row_groups"][number],
  filters: CompiledFilter[],
  schemaElements: Map<string, SchemaElement>
): Promise<boolean> {
  for (const filter of filters) {
    if (filter.op !== "eq" && filter.op !== "in") continue;
    const element = schemaElements.get(filter.column);
    if (!element) continue;
    const meta = rowGroup.columns.find(
      (c) => c.meta_data?.path_in_schema.join(".") === filter.column
    )?.meta_data;
    if (!meta?.bloom_filter_offset || !meta.bloom_filter_length) continue;

    const values = filter.op === "eq" ? [filter.value!] : filter.values!;
    const hashes = values.map((v) => hashParquetValue(v, element));
    // undefined = ambiguous type mapping; the bloom filter can't help.
    if (hashes.some((h) => h === undefined)) continue;

    const start = Number(meta.bloom_filter_offset);
    const buffer = await file.slice(start, start + meta.bloom_filter_length);
    const bloom = readBloomFilter({ view: new DataView(buffer), offset: 0 });
    if (!bloom) continue;
    if (hashes.every((h) => !sbbfContains(bloom.blocks, h!))) {
      return false;
    }
  }
  return true;
}

/**
 * Tests whether a row group could possibly contain rows matching the filter,
 * based on column chunk statistics. Conservative: returns true when unsure.
 */
function rowGroupMayMatch(
  filter: CompiledFilter,
  stats:
    | {
        min_value?: unknown;
        max_value?: unknown;
        null_count?: bigint | number;
      }
    | undefined,
  rowCount: number
): boolean {
  if (!stats) return true;
  const nullCount =
    stats.null_count === undefined ? undefined : Number(stats.null_count);

  if (filter.op === "isNull") {
    return nullCount === undefined || nullCount > 0;
  }
  if (filter.op === "notNull") {
    return nullCount === undefined || nullCount < rowCount;
  }

  // Timestamp statistics units vary by writer (millis/micros/DATE days).
  // Filter values are epoch millis; only prune when stats decoded to Dates.
  if (
    filter.kind === "timestamp" &&
    !(stats.min_value instanceof Date) &&
    !(stats.max_value instanceof Date)
  ) {
    return true;
  }
  const min = normalizeValue(stats.min_value, filter.kind);
  const max = normalizeValue(stats.max_value, filter.kind);
  if (min === null || max === null) return true;

  switch (filter.op) {
    case "eq":
      return filter.value! >= min && filter.value! <= max;
    case "in":
      return filter.values!.some((v) => v >= min && v <= max);
    case "gt":
      return max > filter.value!;
    case "gte":
      return max >= filter.value!;
    case "lt":
      return min < filter.value!;
    case "lte":
      return min <= filter.value!;
    default:
      // neq can only be pruned when min === max === value; rarely useful.
      // notIn keeps blank cells, so a group is only skipped when it has no
      // nulls and every value is the single excluded one.
      if (filter.op === "notIn") {
        return !(
          nullCount === 0 &&
          min === max &&
          filterValueSet(filter).has(min)
        );
      }
      return !(
        filter.op === "neq" &&
        min === max &&
        min === filter.value
      );
  }
}

export async function planQuery(
  metadata: FileMetaData,
  query: ParsedQuery,
  /** When provided, bloom filters are consulted to prune row groups that
   * pass the min/max statistics check. */
  file?: AsyncBuffer
): Promise<QueryPlan> {
  const columns = columnsFromMetadata(metadata);

  // Validate built-in column references
  for (const name of query.groupBy) {
    if (!columns.has(name)) {
      throw unknownColumnError(name, columns);
    }
  }
  if (query.ops.length > 0) {
    for (const name of query.replicateBy) {
      if (!columns.has(name)) {
        throw unknownColumnError(name, columns);
      }
    }
  }
  if (
    query.ops.length > 0 &&
    (query.within === "sum" || query.within === "mean")
  ) {
    const column = query.column ? columns.get(query.column) : undefined;
    if (!column || (column.kind !== "number" && column.kind !== "timestamp")) {
      throw new QueryError(
        `within=${query.within} requires a numeric column.`
      );
    }
  }
  if (query.column !== null) {
    if (!columns.has(query.column)) {
      throw unknownColumnError(query.column, columns);
    }
    const kind = columns.get(query.column)!.kind;
    const numericOps = query.ops.filter(
      (op) => op !== "count" && op !== "min" && op !== "max"
    );
    if (numericOps.length > 0 && kind !== "number" && kind !== "timestamp") {
      throw new QueryError(
        `Aggregations ${numericOps.join(", ")} require a numeric column; "${
          query.column
        }" is a ${kind} column.`
      );
    }
  }

  const filters = compileFilters(query.filters, columns);
  const contributionFilters = compileFilters(
    query.contributionFilters,
    columns
  );
  if (
    query.whenStep &&
    (!columns.has(WHEN_START_COLUMN) || !columns.has(WHEN_END_COLUMN))
  ) {
    throw new QueryError(
      "when.step requires _when_start and _when_end columns. Reprocess the table with a temporal mapping first."
    );
  }

  const when =
    query.when &&
    columns.has(WHEN_START_COLUMN) &&
    columns.has(WHEN_END_COLUMN)
      ? query.when
      : null;

  // Determine which columns need to be read
  let neededColumns: string[] | undefined;
  if (query.ops.length > 0) {
    const needed = new Set<string>([...query.groupBy, ...query.replicateBy]);
    if (query.column) needed.add(query.column);
    for (const f of filters) needed.add(f.column);
    for (const f of contributionFilters) needed.add(f.column);
    if (query.effortMarkers.length > 0) {
      if (query.subjectColumn) needed.add(query.subjectColumn);
      for (const name of query.detailColumns) needed.add(name);
    }
    if (when) {
      needed.add(WHEN_START_COLUMN);
      needed.add(WHEN_END_COLUMN);
    }
    neededColumns = [...needed];
  } else {
    // raw row output returns all columns except hidden _when_*
    neededColumns = undefined;
  }

  // Row group pruning, first via column chunk statistics (free -- already in
  // the footer), then via bloom filters for surviving row groups.
  const pruned = await pruneRowGroups(metadata, filters, when, file);

  return {
    columns,
    filters,
    contributionFilters,
    when,
    neededColumns,
    spans: pruned.spans,
    rowGroupsTotal: metadata.row_groups.length,
    rowGroupsScanned: pruned.scanned,
    totalRows: Number(metadata.num_rows),
  };
}

/**
 * Row groups that may hold a row passing `filters` and `when`. Statistics
 * first, then bloom filters for eq/in. One span per surviving group.
 * Exported so the replicate value pass can prune on subject filters too.
 */
export async function pruneRowGroups(
  metadata: FileMetaData,
  filters: CompiledFilter[],
  when: TemporalWhenFilter | null,
  file?: AsyncBuffer
): Promise<{ spans: ReadSpan[]; scanned: number }> {
  const statsPass = metadata.row_groups.map((rowGroup) => {
    const numRows = Number(rowGroup.num_rows);
    if (numRows === 0) return false;
    for (const filter of filters) {
      const chunk = rowGroup.columns.find(
        (c) => c.meta_data?.path_in_schema.join(".") === filter.column
      );
      if (!chunk?.meta_data) continue;
      if (!rowGroupMayMatch(filter, chunk.meta_data.statistics, numRows)) {
        return false;
      }
    }
    if (when && !rowGroupMayMatchWhen(rowGroup, when)) {
      return false;
    }
    return true;
  });

  let mayMatch = statsPass;
  const hasBloomEligibleFilter = filters.some(
    (f) => f.op === "eq" || f.op === "in"
  );
  if (file && hasBloomEligibleFilter && statsPass.some((p) => p)) {
    const schemaElements = new Map<string, SchemaElement>();
    for (const child of parquetSchema(metadata).children) {
      schemaElements.set(child.element.name, child.element);
    }
    mayMatch = await Promise.all(
      metadata.row_groups.map((rowGroup, i) =>
        statsPass[i]
          ? rowGroupPassesBloomFilters(file, rowGroup, filters, schemaElements)
          : Promise.resolve(false)
      )
    );
  }

  // One span per surviving row group. Merging contiguous groups into a
  // single 11M-row read materializes whole string columns in JS and OOMs
  // the Worker. Zero-filled taxa tables cannot prune (every code appears
  // in every group), so this bound matters for the common species filter.
  const spans: ReadSpan[] = [];
  let rowStart = 0;
  let scanned = 0;
  metadata.row_groups.forEach((rowGroup, i) => {
    const numRows = Number(rowGroup.num_rows);
    if (mayMatch[i]) {
      scanned++;
      spans.push({
        rowStart,
        rowEnd: rowStart + numRows,
        whenSaturated: when
          ? rowGroupFullyInsideWhen(rowGroup, when)
          : undefined,
      });
    }
    rowStart += numRows;
  });
  return { spans, scanned };
}

function columnStats(
  rowGroup: FileMetaData["row_groups"][number],
  name: string
) {
  return rowGroup.columns.find(
    (c) => c.meta_data?.path_in_schema.join(".") === name
  )?.meta_data?.statistics;
}

/**
 * True when every non-null row interval in the group overlaps `when`.
 * Nulls are not covered by min/max, so any null keeps the per-row test.
 */
function rowGroupFullyInsideWhen(
  rowGroup: FileMetaData["row_groups"][number],
  when: TemporalWhenFilter
): boolean {
  const startStats = columnStats(rowGroup, WHEN_START_COLUMN);
  const endStats = columnStats(rowGroup, WHEN_END_COLUMN);
  if (!startStats || !endStats) return false;
  if (Number(startStats.null_count ?? 0) > 0) return false;
  if (Number(endStats.null_count ?? 0) > 0) return false;
  const maxStart = normalizeValue(startStats.max_value, "number");
  const minEnd = normalizeValue(endStats.min_value, "number");
  if (typeof maxStart !== "number" || typeof minEnd !== "number") return false;
  return maxStart < when.endSec && minEnd > when.startSec;
}

/**
 * `_when_start < clockEnd && _when_end > clockStart`. Conservative: keep
 * the group when stats are missing.
 */
function rowGroupMayMatchWhen(
  rowGroup: FileMetaData["row_groups"][number],
  when: TemporalWhenFilter
): boolean {
  const startStats = columnStats(rowGroup, WHEN_START_COLUMN);
  const endStats = columnStats(rowGroup, WHEN_END_COLUMN);
  const minStart = startStats
    ? normalizeValue(startStats.min_value, "number")
    : null;
  const maxEnd = endStats ? normalizeValue(endStats.max_value, "number") : null;
  if (typeof minStart === "number" && minStart >= when.endSec) return false;
  if (typeof maxEnd === "number" && maxEnd <= when.startSec) return false;
  return true;
}
