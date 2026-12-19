import { createHash } from "crypto";
import { statSync } from "fs";
import {
  SOURCE_ROW_COLUMN,
  isExclusionRule,
  type ExcludedSourceRowRef,
  type ExcludedSourceRowsPage,
  type ExclusionRule,
} from "@seasketch/data-tables";
import { all, run, withDuckDb, type DuckDBConnection } from "../duckDb";
import type { ExcludedSourceRowsLambdaEvent } from "../types";
import { getCachedRemoteFile } from "./cache";
import { exclusionRuleToSql, quoteIdent } from "./sourcePipeline";

/**
 * Keep a page inside one `/source-rows` request (`SOURCE_ROWS_MAX_LIMIT`).
 * The row viewer fetches cell values separately from these ordinals.
 */
export const EXCLUDED_SOURCE_ROWS_MAX_LIMIT = 500;
const DEFAULT_LIMIT = 200;
/** Full match lists at or below this size are cached so later pages skip the scan. */
const MAX_CACHED_MATCHES = 100_000;
const MATCH_CACHE_MAX = 8;
const MAX_RULES = 40;

interface MatchList {
  total: number;
  highlightColumns: string[];
  /**
   * Every match, in file order, when `total` fits in memory.
   * `null` when the match set is too large to cache and each page must be scanned.
   */
  rows: ExcludedSourceRowRef[] | null;
}

const matchCache = new Map<string, MatchList>();
const inFlightMatches = new Map<string, Promise<MatchList>>();

function fileFingerprint(filePath: string): string {
  try {
    const st = statSync(filePath);
    return `${filePath}:${st.size}:${st.mtimeMs}`;
  } catch {
    return filePath;
  }
}

function escapePath(filePath: string): string {
  return filePath.replace(/'/g, "''");
}

function getCachedMatches(key: string): MatchList | null {
  const hit = matchCache.get(key);
  if (!hit) return null;
  matchCache.delete(key);
  matchCache.set(key, hit);
  return hit;
}

function setCachedMatches(key: string, value: MatchList): void {
  if (matchCache.has(key)) {
    matchCache.delete(key);
  } else if (matchCache.size >= MATCH_CACHE_MAX) {
    const oldest = matchCache.keys().next().value;
    if (oldest !== undefined) matchCache.delete(oldest);
  }
  matchCache.set(key, value);
}

function highlightColumnsFor(
  rules: ExclusionRule[],
  columnNames: Set<string>,
): string[] {
  const columns: string[] = [];
  const seen = new Set<string>();
  for (const rule of rules) {
    for (const condition of rule.conditions) {
      if (!columnNames.has(condition.column) || seen.has(condition.column)) {
        continue;
      }
      seen.add(condition.column);
      columns.push(condition.column);
    }
  }
  return columns;
}

function toRowRef(row: {
  parquet_row: unknown;
  source_row: unknown;
}): ExcludedSourceRowRef | null {
  const parquetRow = Number(row.parquet_row);
  if (!Number.isSafeInteger(parquetRow) || parquetRow < 0) return null;
  const ref: ExcludedSourceRowRef = { parquetRow };
  if (row.source_row !== null && row.source_row !== undefined) {
    const sourceRow = Number(row.source_row);
    if (Number.isSafeInteger(sourceRow) && sourceRow >= 1) {
      ref.sourceRow = sourceRow;
    }
  }
  return ref;
}

function emptyPage(
  offset: number,
  limit: number,
  started: number,
): ExcludedSourceRowsPage {
  return {
    rows: [],
    total: 0,
    offset,
    limit,
    hasMore: false,
    highlightColumns: [],
    durationMs: Date.now() - started,
  };
}

/**
 * Synchronous, read-only `action: "excludedSourceRows"` entrypoint.
 *
 * Finds source rows matched by the proposed exclusion rules without writing
 * those ordinals into `diagnostics.json` or the authoring coverage summary.
 */
export async function handleExcludedSourceRows(
  event: ExcludedSourceRowsLambdaEvent,
): Promise<ExcludedSourceRowsPage> {
  const started = Date.now();
  if (!event.sourceParquetRemote) {
    throw new Error("sourceParquetRemote is required for excludedSourceRows");
  }
  if (!Array.isArray(event.rules)) {
    throw new Error("rules must be an array of exclusion rules");
  }
  if (event.rules.length > MAX_RULES) {
    throw new Error(`At most ${MAX_RULES} exclusion rules can be inspected`);
  }
  for (const rule of event.rules) {
    if (!isExclusionRule(rule)) {
      throw new Error("rules must be finished exclusion rules");
    }
  }
  const rules = event.rules;

  const offset = Math.max(0, Math.floor(event.offset ?? 0));
  const limit = Math.max(
    1,
    Math.min(
      EXCLUDED_SOURCE_ROWS_MAX_LIMIT,
      Math.floor(event.limit ?? DEFAULT_LIMIT),
    ),
  );

  if (rules.length === 0) {
    return emptyPage(offset, limit, started);
  }

  const sourceParquetPath = await getCachedRemoteFile(event.sourceParquetRemote, {
    prefix: "source",
    ext: ".parquet",
  });
  if (!sourceParquetPath) {
    throw new Error(
      `Source parquet not found at ${event.sourceParquetRemote}`,
    );
  }

  const cacheKey = createHash("sha256")
    .update(
      JSON.stringify({
        src: fileFingerprint(sourceParquetPath),
        rules,
      }),
    )
    .digest("hex");

  const list = await loadMatchList(cacheKey, sourceParquetPath, rules);
  if (list.rows) {
    const rows = list.rows.slice(offset, offset + limit);
    return {
      rows,
      total: list.total,
      offset,
      limit,
      hasMore: offset + rows.length < list.total,
      highlightColumns: list.highlightColumns,
      durationMs: Date.now() - started,
    };
  }

  const page = await withDuckDb((conn) =>
    readMatchPage(conn, sourceParquetPath, rules, offset, limit),
  );
  return {
    ...page,
    highlightColumns: list.highlightColumns,
    durationMs: Date.now() - started,
  };
}

async function loadMatchList(
  cacheKey: string,
  sourceParquetPath: string,
  rules: ExclusionRule[],
): Promise<MatchList> {
  const cached = getCachedMatches(cacheKey);
  if (cached) return cached;

  const existing = inFlightMatches.get(cacheKey);
  if (existing) return existing;

  const work = withDuckDb((conn) =>
    scanMatches(conn, sourceParquetPath, rules),
  ).then((list) => {
    setCachedMatches(cacheKey, list);
    return list;
  });
  inFlightMatches.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlightMatches.delete(cacheKey);
  }
}

async function prepareScan(
  conn: DuckDBConnection,
  sourceParquetPath: string,
  rules: ExclusionRule[],
): Promise<{
  predicate: string;
  orderBy: string;
  highlightColumns: string[];
  selectSql: string;
}> {
  const escaped = escapePath(sourceParquetPath);
  await run(
    conn,
    `CREATE OR REPLACE TEMP VIEW _v2_src_raw AS SELECT * EXCLUDE (file_row_number), file_row_number::BIGINT AS __parquet_row FROM read_parquet('${escaped}', file_row_number=true)`,
  );
  const described = await all<{ column_name: string; column_type: string }>(
    conn,
    `DESCRIBE SELECT * FROM _v2_src_raw`,
  );
  const columnTypes = new Map<string, string>();
  const columnNames = new Set<string>();
  let hasSourceRow = false;
  for (const row of described) {
    const name = String(row.column_name);
    if (name === "__parquet_row") continue;
    if (name === SOURCE_ROW_COLUMN) {
      hasSourceRow = true;
      continue;
    }
    columnNames.add(name);
    columnTypes.set(name, String(row.column_type));
  }

  const predicate = `(${rules
    .map((rule) => exclusionRuleToSql(rule, columnTypes))
    .join(" OR ")})`;
  const sourceSelect = hasSourceRow
    ? `${quoteIdent(SOURCE_ROW_COLUMN)} AS source_row`
    : `NULL::BIGINT AS source_row`;
  const orderBy = hasSourceRow
    ? `${quoteIdent(SOURCE_ROW_COLUMN)} ASC NULLS LAST, __parquet_row ASC`
    : `__parquet_row ASC`;

  return {
    predicate,
    orderBy,
    highlightColumns: highlightColumnsFor(rules, columnNames),
    selectSql: `__parquet_row AS parquet_row, ${sourceSelect}`,
  };
}

async function scanMatches(
  conn: DuckDBConnection,
  sourceParquetPath: string,
  rules: ExclusionRule[],
): Promise<MatchList> {
  const scan = await prepareScan(conn, sourceParquetPath, rules);
  const counts = await all<{ total: unknown }>(
    conn,
    `SELECT COUNT(*)::BIGINT AS total FROM _v2_src_raw WHERE ${scan.predicate}`,
  );
  const total = Number(counts[0]?.total ?? 0);
  const safeTotal = Number.isSafeInteger(total) && total > 0 ? total : 0;
  if (safeTotal === 0 || safeTotal > MAX_CACHED_MATCHES) {
    return {
      total: safeTotal,
      highlightColumns: scan.highlightColumns,
      rows: safeTotal === 0 ? [] : null,
    };
  }

  const matched = await all<{ parquet_row: unknown; source_row: unknown }>(
    conn,
    `SELECT ${scan.selectSql}
     FROM _v2_src_raw
     WHERE ${scan.predicate}
     ORDER BY ${scan.orderBy}`,
  );
  const rows: ExcludedSourceRowRef[] = [];
  for (const row of matched) {
    const ref = toRowRef(row);
    if (ref) rows.push(ref);
  }
  return {
    total: rows.length,
    highlightColumns: scan.highlightColumns,
    rows,
  };
}

async function readMatchPage(
  conn: DuckDBConnection,
  sourceParquetPath: string,
  rules: ExclusionRule[],
  offset: number,
  limit: number,
): Promise<Omit<ExcludedSourceRowsPage, "highlightColumns" | "durationMs">> {
  const scan = await prepareScan(conn, sourceParquetPath, rules);
  const matched = await all<{
    parquet_row: unknown;
    source_row: unknown;
    total: unknown;
  }>(
    conn,
    `SELECT ${scan.selectSql}, (COUNT(*) OVER ())::BIGINT AS total
     FROM _v2_src_raw
     WHERE ${scan.predicate}
     ORDER BY ${scan.orderBy}
     LIMIT ${limit} OFFSET ${offset}`,
  );
  const rows: ExcludedSourceRowRef[] = [];
  for (const row of matched) {
    const ref = toRowRef(row);
    if (ref) rows.push(ref);
  }
  const total = Number(matched[0]?.total ?? 0);
  const safeTotal = Number.isSafeInteger(total) && total > 0 ? total : 0;
  return {
    rows,
    total: safeTotal,
    offset,
    limit,
    hasMore: offset + rows.length < safeTotal,
  };
}
