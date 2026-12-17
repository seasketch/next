import { AsyncBuffer, FileMetaData } from "hyparquet";
import {
  SOURCE_ROW_COLUMN,
  decodeRowOrdinals,
} from "@seasketch/data-tables";
import { openR2File } from "../dataTables/engine/asyncBuffer";
import { toV2JsonValue } from "./executeV2";
import {
  V2ReadSpan,
  compileV2Filters,
  createV2ColumnReader,
  decodeV2Spans,
  extractV2Columns,
  getV2ParquetMetadata,
  normalizeV2Value,
  pruneRowGroupsV2,
} from "./parquetReader";
import {
  V2QueryError,
  V2_WHEN_END_COLUMN,
  V2_WHEN_START_COLUMN,
  v2NocacheRequested,
  v2NocacheResponseHeaders,
} from "./params";

export const SOURCE_ROWS_MAX_LIMIT = 500;

export interface SourceRowRecord {
  /** 0-based physical row ordinal in `source.parquet`. */
  parquetRow: number;
  /** 1-based original CSV line number (`_source_row`), or `null` if unavailable. */
  sourceRow: number | null;
  /** Raw column values as stored in `source.parquet`. */
  values: Record<string, unknown>;
}

export interface SourceRowsResult {
  totalRows: number;
  hasSourceRow: boolean;
  /**
   * Inclusive 1-based original CSV line bounds (`[min, max]` of `_source_row`)
   * computed from Parquet footer statistics when `_source_row` is present.
   */
  sourceRowRange: { min: number; max: number } | null;
  columns: string[];
  rows: SourceRowRecord[];
  rowGroups: {
    total: number;
    scanned: number;
  };
}

function extractSourceRowRange(
  metadata: FileMetaData,
  hasSourceRow: boolean,
): { min: number; max: number } | null {
  if (!hasSourceRow) return null;
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (const rg of metadata.row_groups) {
    if (Number(rg.num_rows) <= 0) continue;
    for (const col of rg.columns) {
      if (col.meta_data?.path_in_schema.join(".") !== SOURCE_ROW_COLUMN) {
        continue;
      }
      const stats = col.meta_data.statistics;
      if (!stats) break;
      const rgMin = normalizeV2Value(stats.min_value ?? stats.min, "number");
      const rgMax = normalizeV2Value(stats.max_value ?? stats.max, "number");
      if (
        typeof rgMin === "number" &&
        Number.isSafeInteger(rgMin) &&
        rgMin >= 1 &&
        rgMin < minVal
      ) {
        minVal = rgMin;
      }
      if (
        typeof rgMax === "number" &&
        Number.isSafeInteger(rgMax) &&
        rgMax >= 1 &&
        rgMax > maxVal
      ) {
        maxVal = rgMax;
      }
      break;
    }
  }
  if (
    !Number.isFinite(minVal) ||
    !Number.isFinite(maxVal) ||
    minVal > maxVal
  ) {
    return null;
  }
  return { min: minVal, max: maxVal };
}

function isInternalHiddenColumn(name: string): boolean {
  return (
    name === SOURCE_ROW_COLUMN ||
    name === V2_WHEN_START_COLUMN ||
    name === V2_WHEN_END_COLUMN
  );
}

/**
 * Pure `hyparquet` reader for raw rows from `source.parquet`.
 *
 * - `parquetRows`: O(1) row-group seek by 0-based physical Parquet row ordinal.
 * - `sourceRows`: min/max row-group pruned lookup by 1-based `_source_row` CSV line number.
 */
export async function executeSourceRows(options: {
  file: AsyncBuffer;
  metadata: FileMetaData;
  cacheKey?: string;
  parquetRows?: number[];
  sourceRows?: number[];
  columns?: string[];
}): Promise<SourceRowsResult> {
  const { file, metadata, cacheKey } = options;
  const colMap = extractV2Columns(metadata);
  const hasSourceRow = colMap.has(SOURCE_ROW_COLUMN);
  const sourceRowRange = extractSourceRowRange(metadata, hasSourceRow);

  const allUserColumns = [...colMap.keys()].filter(
    (name) => !isInternalHiddenColumn(name),
  );

  let selectedColumns = allUserColumns;
  if (options.columns && options.columns.length > 0) {
    const requested: string[] = [];
    const seen = new Set<string>();
    for (const col of options.columns) {
      if (seen.has(col)) continue;
      if (!colMap.has(col)) {
        throw new V2QueryError(
          `Unknown column "${col}" in source.parquet.`,
          400,
        );
      }
      if (!isInternalHiddenColumn(col)) {
        seen.add(col);
        requested.push(col);
      }
    }
    selectedColumns = requested;
  }

  // Build row-group boundaries.
  const rgBounds: Array<{ idx: number; start: number; end: number }> = [];
  let totalRows = 0;
  for (let i = 0; i < metadata.row_groups.length; i++) {
    const numRows = Number(metadata.row_groups[i].num_rows);
    const start = totalRows;
    const end = totalRows + numRows;
    totalRows = end;
    if (numRows > 0) {
      rgBounds.push({ idx: i, start, end });
    }
  }

  const readCol = createV2ColumnReader({ file, metadata, cacheKey });

  let targetParquetRows = options.parquetRows;
  let scannedRowGroups = new Set<number>();

  // Optional lookup by 1-based `_source_row` CSV line number using Parquet min/max pruning.
  if (
    (!targetParquetRows || targetParquetRows.length === 0) &&
    options.sourceRows &&
    options.sourceRows.length > 0
  ) {
    if (!hasSourceRow) {
      throw new V2QueryError(
        `This source.parquet does not include "${SOURCE_ROW_COLUMN}" CSV line numbers.`,
        400,
      );
    }
    const targetSet = new Set(options.sourceRows);
    const compiled = compileV2Filters(
      [
        {
          column: SOURCE_ROW_COLUMN,
          op: "in",
          values: options.sourceRows.map(String),
        },
      ],
      colMap,
      "source.parquet",
    );
    const prune = await pruneRowGroupsV2({
      metadata,
      filters: compiled,
      file,
    });
    const matchedBySourceRow = new Map<number, number>();
    for (const span of decodeV2Spans(prune.spans)) {
      const rg = rgBounds.find(
        (b) => span.rowStart >= b.start && span.rowStart < b.end,
      );
      if (rg) scannedRowGroups.add(rg.idx);
      const arr = await readCol(SOURCE_ROW_COLUMN, span);
      for (let i = 0; i < arr.length; i++) {
        const sr = Number(arr[i]);
        if (targetSet.has(sr) && !matchedBySourceRow.has(sr)) {
          matchedBySourceRow.set(sr, span.rowStart + i);
        }
      }
      if (matchedBySourceRow.size >= targetSet.size) break;
    }
    targetParquetRows = options.sourceRows
      .map((sr) => matchedBySourceRow.get(sr))
      .filter((pr): pr is number => pr !== undefined);
  }

  if (!targetParquetRows || targetParquetRows.length === 0) {
    return {
      totalRows,
      hasSourceRow,
      sourceRowRange,
      columns: selectedColumns,
      rows: [],
      rowGroups: {
        total: metadata.row_groups.length,
        scanned: scannedRowGroups.size,
      },
    };
  }

  // Validate bounds and bucket requested rows by their owning Parquet row group.
  const rowsByRg = new Map<number, number[]>();
  for (const r of targetParquetRows) {
    if (!Number.isSafeInteger(r) || r < 0 || r >= totalRows) {
      throw new V2QueryError(
        `Row ordinal ${r} is out of bounds (table has ${totalRows} rows).`,
        400,
      );
    }
    // Binary search rgBounds for owning row group.
    let lo = 0;
    let hi = rgBounds.length - 1;
    let foundIdx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const b = rgBounds[mid];
      if (r < b.start) hi = mid - 1;
      else if (r >= b.end) lo = mid + 1;
      else {
        foundIdx = mid;
        break;
      }
    }
    if (foundIdx === -1) continue;
    const list = rowsByRg.get(foundIdx);
    if (list) list.push(r);
    else rowsByRg.set(foundIdx, [r]);
  }

  const colsToRead = hasSourceRow
    ? [...selectedColumns, SOURCE_ROW_COLUMN]
    : selectedColumns;

  const recordByParquetRow = new Map<number, SourceRowRecord>();

  for (const [rgListIdx, rowOrdinals] of rowsByRg.entries()) {
    const rg = rgBounds[rgListIdx];
    scannedRowGroups.add(rg.idx);

    // `hyparquet`'s `parquetReadColumn` decodes full row groups starting at
    // `rg.start`, so read the owning row group once (leveraging the shared
    // decoded-column cache) and index directly by `r - rg.start`.
    const span: V2ReadSpan = { rowStart: rg.start, rowEnd: rg.end };
    const loaded = new Map<string, unknown[]>();
    await Promise.all(
      colsToRead.map(async (colName) => {
        loaded.set(colName, await readCol(colName, span));
      }),
    );
    const sourceRowArr = hasSourceRow ? loaded.get(SOURCE_ROW_COLUMN) : null;

    const uniqueOrdinals = Array.from(new Set(rowOrdinals));
    for (const r of uniqueOrdinals) {
      const offset = r - rg.start;
      const values: Record<string, unknown> = {};
      for (const colName of selectedColumns) {
        values[colName] = toV2JsonValue(loaded.get(colName)![offset]);
      }
      let sourceRow: number | null = null;
      if (sourceRowArr) {
        const rawSr = sourceRowArr[offset];
        if (rawSr !== null && rawSr !== undefined) {
          const num = Number(rawSr);
          if (Number.isSafeInteger(num) && num >= 1) {
            sourceRow = num;
          }
        }
      }
      recordByParquetRow.set(r, {
        parquetRow: r,
        sourceRow,
        values,
      });
    }
  }

  const orderedRows: SourceRowRecord[] = [];
  for (const r of targetParquetRows) {
    const rec = recordByParquetRow.get(r);
    if (rec) orderedRows.push(rec);
  }

  return {
    totalRows,
    hasSourceRow,
    sourceRowRange,
    columns: selectedColumns,
    rows: orderedRows,
    rowGroups: {
      total: metadata.row_groups.length,
      scanned: scannedRowGroups.size,
    },
  };
}

export async function handleSourceRows(
  request: Request,
  env: Env,
  url: URL,
  sourceDirPath: string,
): Promise<Response> {
  const started = Date.now();
  const rowsParam = url.searchParams.get("rows");
  const sourceRowsParam = url.searchParams.get("sourceRows");
  const columnsParam = url.searchParams.get("columns");

  if (!rowsParam && !sourceRowsParam) {
    return Response.json(
      { error: 'Either "rows" or "sourceRows" query parameter is required.' },
      {
        status: 400,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
        },
      },
    );
  }

  let parquetRows: number[] | undefined;
  let sourceRows: number[] | undefined;
  try {
    if (rowsParam) {
      parquetRows = decodeRowOrdinals(rowsParam, {
        min: 0,
        maxCount: SOURCE_ROWS_MAX_LIMIT,
      });
    } else if (sourceRowsParam) {
      sourceRows = decodeRowOrdinals(sourceRowsParam, {
        min: 1,
        maxCount: SOURCE_ROWS_MAX_LIMIT,
      });
    }
  } catch (err) {
    return Response.json(
      { error: (err as Error).message || "Invalid row ordinals" },
      {
        status: 400,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
        },
      },
    );
  }

  const columns = columnsParam
    ? columnsParam
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
    : undefined;

  try {
    const key = `${sourceDirPath}/source.parquet`;
    const source = await openR2File({
      bucket: env.TILES_BUCKET,
      key,
    });
    if (!source) {
      throw new V2QueryError(`No source.parquet found at "${key}".`, 404);
    }

    const metadata = await getV2ParquetMetadata(source);
    const afterMeta = Date.now();

    const result = await executeSourceRows({
      file: source.buffer,
      metadata,
      cacheKey: `${key}@${source.etag}`,
      parquetRows,
      sourceRows,
      columns,
    });
    const finished = Date.now();

    const nocache = v2NocacheRequested(url.searchParams);
    const body = {
      source: sourceDirPath,
      ...result,
      timing: {
        metadataMs: afterMeta - started,
        readMs: finished - afterMeta,
        totalMs: finished - started,
      },
    };

    return new Response(JSON.stringify(body), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Timing-Allow-Origin": "*",
        ...(nocache
          ? v2NocacheResponseHeaders()
          : { "Cache-Control": "private, no-store" }),
      },
    });
  } catch (error) {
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
        message: "source-rows query failed",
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
}
