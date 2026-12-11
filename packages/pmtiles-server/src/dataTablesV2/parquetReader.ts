import {
  AsyncBuffer,
  FileMetaData,
  SchemaElement,
  parquetMetadataAsync,
  parquetSchema,
} from "hyparquet";
import {
  hashParquetValue,
  readBloomFilter,
  sbbfContains,
} from "hyparquet/src/bloom.js";
import { parquetReadColumn } from "hyparquet/src/read.js";
import { V2Filter, V2WhenFilter } from "@seasketch/data-tables";
import { ByteBudgetCache } from "../dataTables/engine/blockReader";
import {
  V2QueryError,
  V2_WHEN_END_COLUMN,
  V2_WHEN_START_COLUMN,
} from "./params";

export type V2ColumnKind = "string" | "number" | "boolean" | "timestamp";

export interface V2ColumnInfo {
  name: string;
  kind: V2ColumnKind;
}

export interface CompiledV2Filter {
  column: string;
  op: V2Filter["op"];
  kind: V2ColumnKind;
  value?: string | number | boolean;
  values?: (string | number | boolean)[];
  valueSet?: Set<string | number | boolean>;
}

export interface V2ReadSpan {
  rowStart: number;
  rowEnd: number;
  whenSaturated?: boolean;
}

export const V2_MAX_DECODE_ROWS = 128 * 1024;

const MAX_METADATA_ENTRIES = 120;
const v2MetadataCache = new Map<string, FileMetaData>();

const V2_DECODED_COLUMN_BUDGET = 48 * 1024 * 1024;
const v2DecodedColumns = new ByteBudgetCache<unknown[]>(
  V2_DECODED_COLUMN_BUDGET,
);

const textDecoder = new TextDecoder();

export function resetV2ParquetCaches(): void {
  v2MetadataCache.clear();
  v2DecodedColumns.clear();
}

export async function getV2ParquetMetadata(source: {
  buffer: AsyncBuffer;
  etag: string;
}): Promise<FileMetaData> {
  const cached = v2MetadataCache.get(source.etag);
  if (cached) return cached;
  const metadata = await parquetMetadataAsync(source.buffer);
  if (v2MetadataCache.size >= MAX_METADATA_ENTRIES) {
    const oldest = v2MetadataCache.keys().next().value;
    if (oldest !== undefined) v2MetadataCache.delete(oldest);
  }
  v2MetadataCache.set(source.etag, metadata);
  return metadata;
}

function kindForSchemaElement(element: {
  type?: string;
  converted_type?: string;
  logical_type?: { type?: string };
}): V2ColumnKind {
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
  return "string";
}

export function extractV2Columns(
  metadata: FileMetaData,
): Map<string, V2ColumnInfo> {
  const root = parquetSchema(metadata);
  const cols = new Map<string, V2ColumnInfo>();
  for (const child of root.children) {
    cols.set(child.element.name, {
      name: child.element.name,
      kind: kindForSchemaElement(child.element),
    });
  }
  return cols;
}

export function normalizeV2Value(
  raw: unknown,
  kind: V2ColumnKind,
): string | number | boolean | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Uint8Array) {
    return textDecoder.decode(raw);
  }
  if (kind === "timestamp") {
    if (raw instanceof Date) return raw.getTime();
    if (typeof raw === "bigint") return Number(raw);
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
    const ms = Date.parse(String(raw));
    return Number.isNaN(ms) ? null : ms;
  }
  if (kind === "number") {
    if (typeof raw === "bigint") return Number(raw);
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  if (kind === "boolean") {
    return Boolean(raw);
  }
  return typeof raw === "string" ? raw : String(raw);
}

function coerceFilterScalar(
  raw: string,
  kind: V2ColumnKind,
  column: string,
): string | number | boolean {
  if (kind === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      throw new V2QueryError(
        `Filter on numeric column "${column}" expects a number, got "${raw}".`,
      );
    }
    return n;
  }
  if (kind === "timestamp") {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && raw.trim() !== "") return asNum;
    const ms = Date.parse(raw);
    if (Number.isNaN(ms)) {
      throw new V2QueryError(
        `Filter on timestamp column "${column}" expects an ISO date or epoch value, got "${raw}".`,
      );
    }
    return ms;
  }
  if (kind === "boolean") {
    const lower = raw.toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
    throw new V2QueryError(
      `Filter on boolean column "${column}" expects true or false, got "${raw}".`,
    );
  }
  return raw;
}

export function compileV2Filters(
  filters: V2Filter[],
  columns: Map<string, V2ColumnInfo>,
  tableLabel: string,
): CompiledV2Filter[] {
  const compiled: CompiledV2Filter[] = [];
  for (const f of filters) {
    const col = columns.get(f.column);
    if (!col) {
      throw new V2QueryError(
        `Unknown column "${f.column}" in ${tableLabel}.`,
        400,
      );
    }
    if (f.op === "isNull" || f.op === "notNull") {
      compiled.push({ column: f.column, op: f.op, kind: col.kind });
      continue;
    }
    if (f.op === "in" || f.op === "notIn") {
      const coerced = (f.values ?? []).map((v) =>
        coerceFilterScalar(v, col.kind, f.column),
      );
      compiled.push({
        column: f.column,
        op: f.op,
        kind: col.kind,
        values: coerced,
        valueSet: new Set(coerced),
      });
      continue;
    }
    if (f.value === undefined) {
      throw new V2QueryError(
        `Filter "${f.column}" (${f.op}) requires a value.`,
      );
    }
    compiled.push({
      column: f.column,
      op: f.op,
      kind: col.kind,
      value: coerceFilterScalar(f.value, col.kind, f.column),
    });
  }
  return compiled;
}

export function matchesV2Filter(
  raw: unknown,
  filter: CompiledV2Filter,
): boolean {
  const val = normalizeV2Value(raw, filter.kind);
  switch (filter.op) {
    case "isNull":
      return val === null;
    case "notNull":
      return val !== null;
    case "eq":
      return val !== null && val === filter.value;
    case "neq":
      return val !== null && val !== filter.value;
    case "in":
      return val !== null && (filter.valueSet?.has(val) ?? false);
    case "notIn":
      return val !== null && !(filter.valueSet?.has(val) ?? false);
    case "gt":
      return val !== null && filter.value !== undefined && val > filter.value;
    case "gte":
      return val !== null && filter.value !== undefined && val >= filter.value;
    case "lt":
      return val !== null && filter.value !== undefined && val < filter.value;
    case "lte":
      return val !== null && filter.value !== undefined && val <= filter.value;
  }
}

export function rowMatchesV2When(
  startRaw: unknown,
  endRaw: unknown,
  when: V2WhenFilter,
): boolean {
  const start = normalizeV2Value(startRaw, "number");
  const end = normalizeV2Value(endRaw, "number");
  if (typeof start !== "number" || typeof end !== "number") return false;
  if (end <= start) {
    // Point-in-time event: included in half-open window [startSec, endSec).
    return start >= when.startSec && start < when.endSec;
  }
  return start < when.endSec && end > when.startSec;
}

function rowGroupMatchesFilterStats(
  minRaw: unknown,
  maxRaw: unknown,
  nullCount: number | undefined,
  numRows: number,
  filter: CompiledV2Filter,
): boolean {
  if (filter.op === "isNull") {
    if (nullCount !== undefined && nullCount === 0) return false;
    return true;
  }
  if (filter.op === "notNull") {
    if (nullCount !== undefined && nullCount >= numRows) return false;
    return true;
  }
  if (nullCount !== undefined && nullCount >= numRows) {
    return false;
  }
  const min = normalizeV2Value(minRaw, filter.kind);
  const max = normalizeV2Value(maxRaw, filter.kind);
  if (min === null || max === null) return true;

  switch (filter.op) {
    case "eq": {
      const v = filter.value!;
      return v >= min && v <= max;
    }
    case "neq": {
      const v = filter.value!;
      // Only skip if every non-null value in the row group equals v.
      return !(min === v && max === v);
    }
    case "in": {
      const values = filter.values ?? [];
      for (const v of values) {
        if (v >= min && v <= max) return true;
      }
      return false;
    }
    case "notIn": {
      if (min === max && filter.valueSet?.has(min)) return false;
      return true;
    }
    case "gt":
      return max > filter.value!;
    case "gte":
      return max >= filter.value!;
    case "lt":
      return min < filter.value!;
    case "lte":
      return min <= filter.value!;
  }
}

export interface PruneResult {
  spans: V2ReadSpan[];
  rowGroupsTotal: number;
  rowGroupsScanned: number;
  totalRows: number;
}

/**
 * Row-group pruning using Parquet min/max/null_count statistics, optional
 * `when` interval overlap, optional `[minEventId, maxEventId]` bounding range
 * (for pruning `observations.parquet` on `event_id`), and Parquet Bloom filters
 * when present.
 */
export async function pruneRowGroupsV2(options: {
  metadata: FileMetaData;
  filters: CompiledV2Filter[];
  when?: V2WhenFilter | null;
  eventIdRange?: { min: number; max: number } | null;
  file?: AsyncBuffer;
}): Promise<PruneResult> {
  const { metadata, filters, when, eventIdRange, file } = options;
  const schemaByName = new Map<string, SchemaElement>();
  for (const el of metadata.schema) {
    schemaByName.set(el.name, el);
  }

  const spans: V2ReadSpan[] = [];
  let rowStart = 0;
  let rowGroupsScanned = 0;

  for (const rg of metadata.row_groups) {
    const numRows = Number(rg.num_rows);
    const rgStart = rowStart;
    const rgEnd = rowStart + numRows;
    rowStart = rgEnd;
    if (numRows <= 0) continue;

    const colChunkByName = new Map<string, (typeof rg.columns)[number]>();
    for (const col of rg.columns) {
      const name = col.meta_data?.path_in_schema.join(".");
      if (name) colChunkByName.set(name, col);
    }

    let keep = true;

    // 1. Optional event_id bounding range check (observations.parquet pruning)
    if (keep && eventIdRange) {
      const evChunk = colChunkByName.get("event_id");
      const stats = evChunk?.meta_data?.statistics;
      if (stats) {
        const minEv = normalizeV2Value(
          stats.min_value ?? stats.min,
          "number",
        );
        const maxEv = normalizeV2Value(
          stats.max_value ?? stats.max,
          "number",
        );
        if (
          typeof minEv === "number" &&
          typeof maxEv === "number" &&
          (maxEv < eventIdRange.min || minEv > eventIdRange.max)
        ) {
          keep = false;
        }
      }
    }

    // 2. Optional temporal window overlap check
    let whenSaturated = false;
    if (keep && when) {
      const startStats =
        colChunkByName.get(V2_WHEN_START_COLUMN)?.meta_data?.statistics;
      const endStats =
        colChunkByName.get(V2_WHEN_END_COLUMN)?.meta_data?.statistics;
      if (startStats && endStats) {
        const minStart = normalizeV2Value(
          startStats.min_value ?? startStats.min,
          "number",
        );
        const maxStart = normalizeV2Value(
          startStats.max_value ?? startStats.max,
          "number",
        );
        const minEnd = normalizeV2Value(
          endStats.min_value ?? endStats.min,
          "number",
        );
        const maxEnd = normalizeV2Value(
          endStats.max_value ?? endStats.max,
          "number",
        );
        const startNulls =
          startStats.null_count !== undefined
            ? Number(startStats.null_count)
            : undefined;
        const endNulls =
          endStats.null_count !== undefined
            ? Number(endStats.null_count)
            : undefined;
        if (
          (startNulls !== undefined && startNulls >= numRows) ||
          (endNulls !== undefined && endNulls >= numRows)
        ) {
          keep = false;
        } else if (
          typeof minStart === "number" &&
          typeof maxEnd === "number" &&
          (minStart >= when.endSec || maxEnd < when.startSec)
        ) {
          keep = false;
        } else if (
          startNulls === 0 &&
          endNulls === 0 &&
          typeof maxStart === "number" &&
          typeof minEnd === "number" &&
          maxStart < when.endSec &&
          minEnd > when.startSec &&
          typeof minStart === "number" &&
          minStart >= when.startSec
        ) {
          whenSaturated = true;
        }
      }
    }

    // 3. Column min/max/null_count statistics
    if (keep && filters.length > 0) {
      for (const filter of filters) {
        const chunk = colChunkByName.get(filter.column);
        const stats = chunk?.meta_data?.statistics;
        if (!stats) continue;
        const minRaw = stats.min_value ?? stats.min;
        const maxRaw = stats.max_value ?? stats.max;
        const nullCount =
          stats.null_count !== undefined
            ? Number(stats.null_count)
            : undefined;
        if (
          !rowGroupMatchesFilterStats(minRaw, maxRaw, nullCount, numRows, filter)
        ) {
          keep = false;
          break;
        }
      }
    }

    // 4. Optional Parquet Bloom filter check for eq / small in filters
    if (keep && file && filters.length > 0) {
      for (const filter of filters) {
        if (filter.op !== "eq" && filter.op !== "in") continue;
        const targets =
          filter.op === "eq"
            ? filter.value !== undefined
              ? [filter.value]
              : []
            : filter.values ?? [];
        if (targets.length === 0 || targets.length > 32) continue;

        const chunk = colChunkByName.get(filter.column);
        const bloomOffset = chunk?.meta_data?.bloom_filter_offset;
        const bloomLength = chunk?.meta_data?.bloom_filter_length;
        if (
          bloomOffset === undefined ||
          bloomOffset === null ||
          bloomLength === undefined ||
          bloomLength === null
        ) {
          continue;
        }
        const schemaEl = schemaByName.get(filter.column);
        if (!schemaEl) continue;

        try {
          const hashes = targets.map((t) => hashParquetValue(t, schemaEl));
          if (hashes.some((h) => h === undefined)) continue;

          const start = Number(bloomOffset);
          const buffer = await file.slice(start, start + Number(bloomLength));
          const bf = readBloomFilter({
            view: new DataView(buffer),
            offset: 0,
          });
          if (!bf) continue;
          const anyHit = hashes.some((h) => sbbfContains(bf.blocks, h!));
          if (!anyHit) {
            keep = false;
            break;
          }
        } catch {
          // Never fail a query due to an unsupported bloom filter encoding.
        }
      }
    }

    if (keep) {
      rowGroupsScanned += 1;
      spans.push({
        rowStart: rgStart,
        rowEnd: rgEnd,
        ...(whenSaturated ? { whenSaturated: true } : {}),
      });
    }
  }

  return {
    spans,
    rowGroupsTotal: metadata.row_groups.length,
    rowGroupsScanned,
    totalRows: rowStart,
  };
}

export function* decodeV2Spans(spans: V2ReadSpan[]): Generator<V2ReadSpan> {
  for (const span of spans) {
    for (
      let start = span.rowStart;
      start < span.rowEnd;
      start += V2_MAX_DECODE_ROWS
    ) {
      yield {
        rowStart: start,
        rowEnd: Math.min(start + V2_MAX_DECODE_ROWS, span.rowEnd),
        whenSaturated: span.whenSaturated,
      };
    }
  }
}

function internColumn(data: unknown[]): {
  data: unknown[];
  distinctChars: number;
} {
  let distinctChars = 0;
  let sawString = false;
  const seen = new Map<string, string>();
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    if (typeof value === "string") {
      sawString = true;
      const shared = seen.get(value);
      if (shared === undefined) {
        seen.set(value, value);
        distinctChars += value.length;
      } else {
        data[i] = shared;
      }
    } else if (value instanceof Uint8Array) {
      const text = textDecoder.decode(value);
      sawString = true;
      const shared = seen.get(text);
      if (shared === undefined) {
        seen.set(text, text);
        distinctChars += text.length;
        data[i] = text;
      } else {
        data[i] = shared;
      }
    } else if (typeof value === "bigint") {
      data[i] = Number(value);
    }
  }
  return { data, distinctChars: sawString ? distinctChars : 0 };
}

function estimateDecodedBytes(data: unknown[], distinctChars: number): number {
  return (
    8 * data.length +
    16 * Math.max(1, distinctChars / 16) +
    2 * distinctChars
  );
}

export type ReadV2Column = (
  columnName: string,
  span: V2ReadSpan,
) => Promise<unknown[]>;

export function createV2ColumnReader(options: {
  file: AsyncBuffer;
  metadata: FileMetaData;
  cacheKey?: string;
}): ReadV2Column {
  const { file, metadata, cacheKey } = options;
  const requestLocal = new Map<string, Promise<unknown[]>>();

  return (columnName: string, span: V2ReadSpan): Promise<unknown[]> => {
    const spanKey = `${columnName}@${span.rowStart}:${span.rowEnd}`;
    const existing = requestLocal.get(spanKey);
    if (existing) return existing;

    const fullCacheKey = cacheKey ? `${cacheKey}#${spanKey}` : null;
    if (fullCacheKey) {
      const cached = v2DecodedColumns.get(fullCacheKey);
      if (cached) {
        const resolved = Promise.resolve(cached);
        requestLocal.set(spanKey, resolved);
        return resolved;
      }
    }

    const promise = (async () => {
      const raw = await parquetReadColumn({
        file,
        metadata,
        columns: [columnName],
        rowStart: span.rowStart,
        rowEnd: span.rowEnd,
      });
      const arr = Array.from(raw as ArrayLike<unknown>);
      const { data, distinctChars } = internColumn(arr);
      if (fullCacheKey) {
        v2DecodedColumns.set(
          fullCacheKey,
          data,
          estimateDecodedBytes(data, distinctChars),
        );
      }
      return data;
    })();

    requestLocal.set(spanKey, promise);
    return promise;
  };
}
