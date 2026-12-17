import { renameSync, unlinkSync } from "fs";
import * as path from "path";
import {
  DataTablesColumnStats,
  GeostatsAttribute,
} from "@seasketch/geostats-types";
import { SOURCE_ROW_COLUMN } from "@seasketch/data-tables";
import { inferGeostatsType } from "./validateJoinColumn";
import type { DataTableUploadProcessingOptions } from "./types";
import { normalizeCsvEncodingIfNeeded } from "./normalizeCsvEncoding";
import {
  buildTypedSelectSql,
  CSV_NULL_STRINGS_BASE,
  inferCsvColumnPlans,
  nullstrOption,
} from "./inferCsvColumnPlans";
import { all, run, withDuckDb } from "./duckDb";
import {
  clusterColumns,
  copyObservationsParquetSql,
  quoteIdent,
} from "./clusterParquet";

function escapePath(path: string): string {
  return path.replace(/'/g, "''");
}

function delimiterOption(delimiter: string): string {
  switch (delimiter) {
    case "\t":
      return "delim='\\t'";
    case ";":
      return "delim=';'";
    case "|":
      return "delim='|'";
    default:
      return "";
  }
}

export async function processCsvWithDuckDb(
  csvPath: string,
  parquetPath: string,
  options: DataTableUploadProcessingOptions,
): Promise<{ rowCount: number; headers: string[] }> {
  const { path: duckDbCsvPath, normalized } = await normalizeCsvEncodingIfNeeded(
    csvPath,
    path.join(path.dirname(csvPath), "input.utf8.csv"),
  );
  if (normalized) {
    console.log(
      `[data-tables-handler] normalized csv encoding to utf-8: ${duckDbCsvPath}`,
    );
    try {
      unlinkSync(csvPath);
    } catch {
      // original may already have been replaced; DuckDB only needs the utf-8 copy
    }
  }
  const delimiter = options.delimiter || ",";
  const hasHeader = options.hasHeaderRow !== false;
  const forceNotNull = options.forceNotNull || [];
  const forceNotNullSql =
    forceNotNull.length > 0
      ? `, force_not_null=[${forceNotNull.map((c) => `'${c.replace(/'/g, "''")}'`).join(", ")}]`
      : "";

  const readCsvOptionsSuffix = [
    "header=" + (hasHeader ? "true" : "false"),
    "sample_size=-1",
    delimiterOption(delimiter),
  ]
    .filter(Boolean)
    .join(", ");

  return withDuckDb(async (conn) => {
    const columnPlans = await inferCsvColumnPlans(
      conn,
      duckDbCsvPath,
      readCsvOptionsSuffix,
    );
    const baseNullstr = nullstrOption(CSV_NULL_STRINGS_BASE);
    const hasExistingSourceRow = columnPlans.some(
      (p) => p.name === SOURCE_ROW_COLUMN,
    );
    const rowOffset = hasHeader ? 1 : 0;
    const sourceRowSelect = hasExistingSourceRow
      ? ""
      : `, (row_number() OVER () + ${rowOffset})::BIGINT AS ${quoteIdent(SOURCE_ROW_COLUMN)}`;

    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _csv_raw AS SELECT *${sourceRowSelect} FROM read_csv('${escapePath(duckDbCsvPath)}', ${readCsvOptionsSuffix}, ${baseNullstr}, all_varchar=true${forceNotNullSql})`,
    );
    const sourceRowPassThrough = hasExistingSourceRow
      ? ""
      : `, ${quoteIdent(SOURCE_ROW_COLUMN)}`;
    await run(
      conn,
      `CREATE OR REPLACE TABLE observations AS SELECT ${buildTypedSelectSql(columnPlans)}${sourceRowPassThrough} FROM _csv_raw`,
    );
    await run(conn, "DROP TABLE IF EXISTS _csv_raw");

    const countRows = await all<{ count: number }>(
      conn,
      "SELECT COUNT(*)::INTEGER as count FROM observations",
    );
    const rowCount = countRows[0]?.count ?? 0;

    const columns = await all<{ column_name: string }>(
      conn,
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'observations' ORDER BY ordinal_position`,
    );
    const headers = columns
      .map((c) => c.column_name)
      .filter((name) => name !== SOURCE_ROW_COLUMN);

    const clusterHints = {
      columns: headers,
      joinColumn: options.joinColumn,
    };
    await run(
      conn,
      copyObservationsParquetSql(parquetPath, clusterColumns(clusterHints)),
    );

    return { rowCount, headers };
  });
}

export async function readJoinValues(
  parquetPath: string,
  joinColumn: string,
): Promise<Set<string>> {
  const col = joinColumn.replace(/"/g, '""');
  return withDuckDb(async (conn) => {
    const rows = await all<{ v: string }>(
      conn,
      `SELECT DISTINCT CAST("${col}" AS VARCHAR) as v FROM read_parquet('${escapePath(parquetPath)}') WHERE "${col}" IS NOT NULL`,
    );
    return new Set(rows.map((r) => r.v));
  });
}

function escapeSqlString(value: string): string {
  return value.replace(/'/g, "''");
}

function joinValuesInList(values: string[]): string {
  return values.map((value) => `'${escapeSqlString(value)}'`).join(", ");
}

/**
 * Counts rows whose join column is (or is not) in `keepValues`. NULL join
 * values count as unmatched.
 */
export async function countParquetJoinMatches(
  parquetPath: string,
  joinColumn: string,
  keepValues: string[],
): Promise<{
  totalRowCount: number;
  matchedRowCount: number;
  unmatchedRowCount: number;
}> {
  if (keepValues.length === 0) {
    throw new Error(
      "No values in the join column match overlay feature identifiers",
    );
  }
  const col = joinColumn.replace(/"/g, '""');
  const inList = joinValuesInList(keepValues);
  return withDuckDb(async (conn) => {
    const rows = await all<{
      total: number;
      matched: number;
    }>(
      conn,
      `SELECT
        COUNT(*)::INTEGER as total,
        COUNT(*) FILTER (WHERE CAST("${col}" AS VARCHAR) IN (${inList}))::INTEGER as matched
      FROM read_parquet('${escapePath(parquetPath)}')`,
    );
    const totalRowCount = rows[0]?.total ?? 0;
    const matchedRowCount = rows[0]?.matched ?? 0;
    return {
      totalRowCount,
      matchedRowCount,
      unmatchedRowCount: totalRowCount - matchedRowCount,
    };
  });
}

/**
 * Rewrites `parquetPath` so it only contains rows whose join column is in
 * `keepValues`. Used to drop CSV rows that do not match overlay features.
 */
export async function filterParquetByJoinValues(
  parquetPath: string,
  joinColumn: string,
  keepValues: string[],
): Promise<{ rowCount: number; droppedRowCount: number }> {
  if (keepValues.length === 0) {
    throw new Error(
      "No values in the join column match overlay feature identifiers",
    );
  }
  const col = joinColumn.replace(/"/g, '""');
  const inList = joinValuesInList(keepValues);
  const filteredPath = `${parquetPath}.filtered.parquet`;

  try {
    return await withDuckDb(async (conn) => {
      const beforeRows = await all<{ count: number }>(
        conn,
        `SELECT COUNT(*)::INTEGER as count FROM read_parquet('${escapePath(parquetPath)}')`,
      );
      const beforeCount = beforeRows[0]?.count ?? 0;

      const schema = await all<{ column_name: string }>(
        conn,
        `SELECT column_name FROM (DESCRIBE SELECT * FROM read_parquet('${escapePath(parquetPath)}'))`,
      );
      const cluster = clusterColumns({
        columns: schema.map((row) => row.column_name),
        joinColumn,
      });
      const order = cluster.map(quoteIdent).join(", ");
      const orderSql = order ? ` ORDER BY ${order}` : "";
      await run(
        conn,
        `COPY (
          SELECT * FROM read_parquet('${escapePath(parquetPath)}')
          WHERE CAST("${col}" AS VARCHAR) IN (${inList})${orderSql}
        ) TO '${escapePath(filteredPath)}' (FORMAT PARQUET, ROW_GROUP_SIZE 122880)`,
      );

      const afterRows = await all<{ count: number }>(
        conn,
        `SELECT COUNT(*)::INTEGER as count FROM read_parquet('${escapePath(filteredPath)}')`,
      );
      const afterCount = afterRows[0]?.count ?? 0;
      renameSync(filteredPath, parquetPath);
      return {
        rowCount: afterCount,
        droppedRowCount: beforeCount - afterCount,
      };
    });
  } catch (error) {
    try {
      unlinkSync(filteredPath);
    } catch {
      // filtered file may not exist if COPY failed before writing
    }
    throw error;
  }
}

/** Cap on histogram entries stored per column in column-stats.json. */
const VALUES_HISTOGRAM_LIMIT = 500;

/**
 * DuckDB MIN/MAX of a numeric column is SQL NULL when every value is null.
 * Persisting that null makes admin column menus call toLocaleString on it.
 * NaN and non-numbers are omitted for the same reason.
 */
export function finiteColumnStat(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

export async function computeColumnStatsFromParquet(
  parquetPath: string,
  tableName: string,
  joinInfo: DataTablesColumnStats["join"],
): Promise<DataTablesColumnStats> {
  return withDuckDb(async (conn) => {
    await run(
      conn,
      `CREATE OR REPLACE TABLE observations AS SELECT * FROM read_parquet('${escapePath(parquetPath)}')`,
    );

    const countRows = await all<{ count: number }>(
      conn,
      "SELECT COUNT(*)::INTEGER as count FROM observations",
    );
    const rowCount = countRows[0]?.count ?? 0;

    const schema = await all<{ column_name: string; data_type: string }>(
      conn,
      `SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'observations' ORDER BY ordinal_position`,
    );

    const columns: GeostatsAttribute[] = [];
    for (const col of schema) {
      if (
        col.column_name === "_when_start" ||
        col.column_name === "_when_end" ||
        col.column_name === SOURCE_ROW_COLUMN
      ) {
        continue;
      }
      const colName = col.column_name.replace(/"/g, '""');
      const type = inferGeostatsType(col.data_type);
      const counts = await all<{ count: number; count_distinct: number }>(
        conn,
        `SELECT COUNT("${colName}")::INTEGER as count, COUNT(DISTINCT "${colName}")::INTEGER as count_distinct FROM observations`,
      );
      const count = counts[0]?.count ?? 0;
      const countDistinct = counts[0]?.count_distinct ?? 0;
      const distinctRows = await all<{ v: string; c: number }>(
        conn,
        `SELECT CAST("${colName}" AS VARCHAR) as v, COUNT(*)::INTEGER as c FROM observations WHERE "${colName}" IS NOT NULL GROUP BY 1 ORDER BY c DESC LIMIT ${VALUES_HISTOGRAM_LIMIT}`,
      );
      const values: { [key: string]: number } = {};
      for (const row of distinctRows) {
        values[row.v] = row.c;
      }
      const attr: GeostatsAttribute = {
        attribute: col.column_name,
        count,
        countDistinct,
        type,
        values,
      };
      if (type === "number") {
        const stats = await all<{
          min: unknown;
          max: unknown;
        }>(
          conn,
          `SELECT MIN(CAST("${colName}" AS DOUBLE)) as min, MAX(CAST("${colName}" AS DOUBLE)) as max FROM observations WHERE "${colName}" IS NOT NULL`,
        );
        if (stats[0]) {
          const min = finiteColumnStat(stats[0].min);
          const max = finiteColumnStat(stats[0].max);
          if (min !== undefined) attr.min = min;
          if (max !== undefined) attr.max = max;
        }
      }
      columns.push(attr);
    }

    return {
      table: tableName,
      rowCount,
      columns,
      join: joinInfo,
    };
  });
}
