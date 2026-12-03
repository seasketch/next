import { existsSync, renameSync, unlinkSync } from "fs";
import { all, DuckDBConnection, run, withDuckDb } from "./duckDb";

/**
 * Row-group clustering and survey-events sidecar generation for overlay
 * data-table parquet.
 *
 * Equality filters (`q.{column}=value`, `v.{column}=value`) can only prune row
 * groups when a value's min/max (or bloom) excludes other groups. Tables
 * written in arrival order often put every filter value in every group, so the
 * Worker decodes the whole file. Sorting by columns we already know will be
 * filtered — non-zero observation partition, taxonomic hierarchy (when an
 * organism catalog is present), subject/organism identity, required filters,
 * survey time, replicate columns, and join — packs positive observations and
 * species groupings into a handful of row groups and leaves pure-zero row
 * groups prunable via Parquet min/max/null_count statistics.
 */

const WHEN_START = "_when_start";
const WHEN_END = "_when_end";

export const SURVEY_EVENTS_SIDECAR_FILE = "survey-events.parquet";
export const SURVEY_ROW_COUNT_COLUMN = "_survey_row_count";
export const SURVEY_OBS_PREFIX = "_survey_obs_";
export const DEFAULT_ROW_GROUP_SIZE = 122880;

export function surveyObservedColumn(name: string): string {
  return `${SURVEY_OBS_PREFIX}${name}`;
}

export type ClusterColumnHints = {
  columns: string[];
  joinColumn?: string | null;
  organismColumn?: string | null;
  /** Subject column. Falls back to organismColumn. Bloom-filtered with the join column. */
  subjectColumn?: string | null;
  requiredFilterColumns?: string[] | null;
  temporalColumns?: string[] | null;
  /** Replicate columns, clustered immediately after `_when_start`. */
  replicateColumns?: string[] | null;
  /** Configured value columns (`visualization_columns`). */
  visualizationColumns?: string[] | null;
  /** Observation detail columns (`observation_detail_columns`). */
  detailColumns?: string[] | null;
  /** Optional local path to `organism-catalog.parquet` for family/genus clustering. */
  organismCatalogPath?: string | null;
};

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function escapePath(path: string): string {
  return path.replace(/'/g, "''");
}

function isTimeLikeColumnName(column: string): boolean {
  return /(?:^|_)(year|month|day|date|hour|minute|second)s?(?:$|_)/i.test(
    column
  );
}

function isNumericDuckDbType(dataType: string): boolean {
  return /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|DOUBLE|REAL|DECIMAL)/i.test(
    dataType.trim()
  );
}

function isTemporalDuckDbType(dataType: string): boolean {
  return /^(DATE|TIMESTAMP)/i.test(dataType.trim());
}

export function clusterColumns(hints: ClusterColumnHints): string[] {
  const have = new Set(hints.columns);
  const out: string[] = [];
  const add = (name?: string | null) => {
    if (!name || !have.has(name) || out.includes(name)) return;
    if (name === WHEN_END) return;
    out.push(name);
  };

  add(hints.subjectColumn || hints.organismColumn);
  for (const name of hints.requiredFilterColumns || []) {
    add(name);
  }
  if (have.has(WHEN_START)) {
    add(WHEN_START);
    for (const name of hints.replicateColumns || []) {
      add(name);
    }
  }
  for (const name of hints.temporalColumns || []) {
    add(name);
  }
  add(hints.joinColumn);
  const replicateCount = (hints.replicateColumns || []).filter(
    (name) => name && have.has(name) && name !== WHEN_END
  ).length;
  return out.slice(0, 4 + replicateCount);
}

/**
 * COPY observations, optionally clustered so filters can prune row groups.
 * DuckDB writes bloom filters for dictionary-encoded columns on its own, so
 * low-cardinality join and subject columns get them without an option.
 */
export function copyObservationsParquetSql(
  parquetPath: string,
  cluster: string[],
  options?: {
    nonZeroColumns?: string[];
    rareNullZeroColumns?: string[];
    rowGroupSize?: number;
  }
): string {
  const rowGroupSize = options?.rowGroupSize ?? DEFAULT_ROW_GROUP_SIZE;
  const orderParts: string[] = [];
  const rareNullSet = new Set(options?.rareNullZeroColumns || []);
  const nonZeroCols = options?.nonZeroColumns || [];
  if (nonZeroCols.length > 0) {
    const predicates = nonZeroCols.map((col) =>
      rareNullSet.has(col)
        ? `(${quoteIdent(col)} IS NULL OR ${quoteIdent(col)} <> 0)`
        : `(${quoteIdent(col)} IS NOT NULL AND ${quoteIdent(col)} <> 0)`
    );
    orderParts.push(
      `CASE WHEN ${predicates.join(" OR ")} THEN 0 ELSE 1 END`
    );
  }
  for (const col of cluster) {
    orderParts.push(quoteIdent(col));
  }
  const select =
    orderParts.length > 0
      ? `SELECT * FROM observations ORDER BY ${orderParts.join(", ")}`
      : `SELECT * FROM observations`;
  return `COPY (${select}) TO '${escapePath(parquetPath)}' (FORMAT PARQUET, ROW_GROUP_SIZE ${rowGroupSize})`;
}

type PartitionColumnsClassification = {
  nonZeroColumns: string[];
  rareNullZeroColumns: string[];
};

async function classifyPartitionColumns(
  conn: DuckDBConnection,
  hints: ClusterColumnHints
): Promise<PartitionColumnsClassification> {
  const schema = await all<{ column_name: string; column_type: string }>(
    conn,
    `DESCRIBE SELECT * FROM observations`
  );
  const excluded = new Set<string>([
    WHEN_START,
    WHEN_END,
    SURVEY_ROW_COUNT_COLUMN,
  ]);
  if (hints.joinColumn) excluded.add(hints.joinColumn);
  if (hints.subjectColumn) excluded.add(hints.subjectColumn);
  if (hints.organismColumn) excluded.add(hints.organismColumn);
  for (const name of hints.replicateColumns || []) {
    if (name) excluded.add(name);
  }
  for (const name of hints.temporalColumns || []) {
    if (name) excluded.add(name);
  }
  for (const name of hints.requiredFilterColumns || []) {
    if (name) excluded.add(name);
  }

  const configuredValues = new Set(
    (hints.visualizationColumns || []).filter((c): c is string => Boolean(c))
  );
  const configuredDetails = new Set(
    (hints.detailColumns || []).filter((c): c is string => Boolean(c))
  );

  const numericCandidates = schema
    .filter((col) => {
      if (!isNumericDuckDbType(col.column_type)) return false;
      if (excluded.has(col.column_name)) return false;
      if (col.column_name.startsWith(SURVEY_OBS_PREFIX)) return false;
      if (
        isTimeLikeColumnName(col.column_name) &&
        !configuredValues.has(col.column_name) &&
        !configuredDetails.has(col.column_name)
      ) {
        return false;
      }
      return true;
    })
    .map((col) => col.column_name);

  if (numericCandidates.length === 0) {
    return { nonZeroColumns: [], rareNullZeroColumns: [] };
  }

  const statExprs = numericCandidates.flatMap((name, idx) => {
    const q = quoteIdent(name);
    return [
      `COUNT(*) FILTER (WHERE ${q} = 0)::BIGINT AS z_${idx}`,
      `COUNT(*) FILTER (WHERE ${q} IS NULL OR ${q} = 0)::BIGINT AS zn_${idx}`,
    ];
  });
  const statsRows = await all<Record<string, number>>(
    conn,
    `SELECT COUNT(*)::BIGINT AS total_rows, ${statExprs.join(", ")} FROM observations`
  );
  const stats = statsRows[0];
  const totalRows = Number(stats?.total_rows ?? 0);
  if (totalRows <= 0) {
    return { nonZeroColumns: [], rareNullZeroColumns: [] };
  }

  const hasZeroPopulatedColumn = numericCandidates.some((_, idx) => {
    const exactZero = Number(stats[`z_${idx}`] ?? 0);
    return exactZero >= totalRows * 0.5;
  });

  const nonZeroColumns: string[] = [];
  const rareNullZeroColumns: string[] = [];
  numericCandidates.forEach((name, idx) => {
    const exactZero = Number(stats[`z_${idx}`] ?? 0);
    const zeroOrNull = Number(stats[`zn_${idx}`] ?? 0);
    const nullCount = zeroOrNull - exactZero;
    const isConfigured =
      configuredValues.has(name) || configuredDetails.has(name);
    if (exactZero >= totalRows * 0.5) {
      nonZeroColumns.push(name);
      // When a zero-populated column also carries rare NULLs ("not sampled"),
      // keep those NULL rows in partition 0 so trailing zero row groups stay
      // pure numeric zeros (min=0, max=0, null_count=0).
      if (nullCount > 0 && nullCount <= totalRows * 0.1) {
        rareNullZeroColumns.push(name);
      }
    } else if (isConfigured && zeroOrNull >= totalRows * 0.5) {
      nonZeroColumns.push(name);
    } else if (
      hasZeroPopulatedColumn &&
      configuredValues.size === 0 &&
      zeroOrNull >= totalRows * 0.85
    ) {
      nonZeroColumns.push(name);
    }
  });

  return { nonZeroColumns, rareNullZeroColumns };
}

/**
 * Detects numeric observation value columns that are predominantly zero or null
 * (pre-zero-populated counts/biomass and sparse length/detail measurements),
 * excluding survey-key and date-like columns.
 */
export async function detectZeroPopulatedValueColumns(
  conn: DuckDBConnection,
  hints: ClusterColumnHints
): Promise<string[]> {
  const { nonZeroColumns } = await classifyPartitionColumns(conn, hints);
  return nonZeroColumns;
}

async function prepareTaxonomyClusterTable(
  conn: DuckDBConnection,
  catalogPath: string | null | undefined,
  subjectColumn: string | null | undefined
): Promise<boolean> {
  if (!catalogPath || !subjectColumn || !existsSync(catalogPath)) {
    return false;
  }
  try {
    const cols = await all<{ column_name: string }>(
      conn,
      `SELECT column_name FROM (DESCRIBE SELECT * FROM read_parquet('${escapePath(catalogPath)}'))`
    );
    const names = new Set(cols.map((c) => c.column_name));
    if (!names.has("value") || (!names.has("family") && !names.has("genus"))) {
      return false;
    }
    const familyExpr = names.has("family")
      ? `any_value(CAST("family" AS VARCHAR))`
      : `NULL::VARCHAR`;
    const genusExpr = names.has("genus")
      ? `any_value(CAST("genus" AS VARCHAR))`
      : `NULL::VARCHAR`;
    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _cluster_taxa AS
       SELECT
         CAST("value" AS VARCHAR) AS __taxon_val,
         ${familyExpr} AS __taxon_family,
         ${genusExpr} AS __taxon_genus
       FROM read_parquet('${escapePath(catalogPath)}')
       WHERE "value" IS NOT NULL
       GROUP BY 1`
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes the `observations` table already loaded in `conn` to `parquetPath`,
 * applying non-zero-first partitioning on zero-populated tables and optional
 * taxonomic (`family`, `genus`) ordering ahead of `subjectColumn`.
 */
export async function copyObservationsClustered(
  conn: DuckDBConnection,
  parquetPath: string,
  hints: ClusterColumnHints,
  options?: { rowGroupSize?: number }
): Promise<string[]> {
  const rowGroupSize = options?.rowGroupSize ?? DEFAULT_ROW_GROUP_SIZE;
  const cluster = clusterColumns(hints);
  const { nonZeroColumns, rareNullZeroColumns } =
    await classifyPartitionColumns(conn, hints);
  const rareNullSet = new Set(rareNullZeroColumns);
  const subjectCol = hints.subjectColumn || hints.organismColumn || null;
  const hasTaxa = await prepareTaxonomyClusterTable(
    conn,
    hints.organismCatalogPath,
    subjectCol
  );

  if (!hasTaxa) {
    await run(
      conn,
      copyObservationsParquetSql(parquetPath, cluster, {
        nonZeroColumns,
        rareNullZeroColumns,
        rowGroupSize,
      })
    );
    return cluster;
  }

  const orderParts: string[] = [];
  if (nonZeroColumns.length > 0) {
    const predicates = nonZeroColumns.map((col) =>
      rareNullSet.has(col)
        ? `(o.${quoteIdent(col)} IS NULL OR o.${quoteIdent(col)} <> 0)`
        : `(o.${quoteIdent(col)} IS NOT NULL AND o.${quoteIdent(col)} <> 0)`
    );
    orderParts.push(
      `CASE WHEN ${predicates.join(" OR ")} THEN 0 ELSE 1 END`
    );
  }
  for (const col of cluster) {
    if (col === subjectCol) {
      orderParts.push(
        `t.__taxon_family NULLS LAST`,
        `t.__taxon_genus NULLS LAST`
      );
    }
    orderParts.push(`o.${quoteIdent(col)}`);
  }
  const orderSql =
    orderParts.length > 0 ? ` ORDER BY ${orderParts.join(", ")}` : "";
  await run(
    conn,
    `COPY (
       SELECT o.*
       FROM observations o
       LEFT JOIN _cluster_taxa t
         ON CAST(o.${quoteIdent(subjectCol!)} AS VARCHAR) = t.__taxon_val${orderSql}
     ) TO '${escapePath(parquetPath)}' (FORMAT PARQUET, ROW_GROUP_SIZE ${rowGroupSize})`
  );
  await run(conn, "DROP TABLE IF EXISTS _cluster_taxa");
  return cluster;
}

/** Rewrite an existing observations parquet using configured cluster columns. */
export async function rewriteParquetClustered(
  parquetPath: string,
  hints: Omit<ClusterColumnHints, "columns">,
  options?: { rowGroupSize?: number }
): Promise<string[]> {
  const inputPath = `${parquetPath}.cluster-input.parquet`;
  renameSync(parquetPath, inputPath);
  try {
    return await withDuckDb(async (conn) => {
      await run(
        conn,
        `CREATE OR REPLACE TEMP VIEW observations AS SELECT * FROM read_parquet('${escapePath(inputPath)}')`
      );
      const schema = await all<{ column_name: string }>(
        conn,
        `DESCRIBE SELECT * FROM observations`
      );
      return await copyObservationsClustered(
        conn,
        parquetPath,
        {
          ...hints,
          columns: schema.map((row) => row.column_name),
        },
        options
      );
    });
  } catch (error) {
    if (!existsSync(parquetPath) && existsSync(inputPath)) {
      renameSync(inputPath, parquetPath);
    }
    throw error;
  } finally {
    try {
      unlinkSync(inputPath);
    } catch {
      // inputPath may already have been restored on failure
    }
  }
}

export type SurveyEventsSidecarResult = {
  rowCount: number;
  columns: string[];
};

/**
 * Builds `survey-events.parquet` beside `data.parquet` by collapsing
 * `observations` on survey-level columns with `_survey_row_count`.
 * Returns `null` (and writes nothing) when grouping does not compress the
 * table by at least `maxRatio` (default 0.5).
 */
export async function writeSurveyEventsParquet(
  parquetPath: string,
  surveyEventsPath: string,
  hints: Omit<ClusterColumnHints, "columns">,
  options?: { maxRatio?: number; rowGroupSize?: number }
): Promise<SurveyEventsSidecarResult | null> {
  const maxRatio = options?.maxRatio ?? 0.5;
  const rowGroupSize = options?.rowGroupSize ?? DEFAULT_ROW_GROUP_SIZE;

  return withDuckDb(async (conn) => {
    const schema = await all<{ column_name: string; column_type: string }>(
      conn,
      `DESCRIBE SELECT * FROM read_parquet('${escapePath(parquetPath)}')`
    );
    const allColumns = schema.map((row) => row.column_name);
    if (allColumns.length === 0) return null;

    const subjectCol = hints.subjectColumn || hints.organismColumn || null;
    const detailSet = new Set(
      (hints.detailColumns || []).filter((c): c is string => Boolean(c))
    );
    const valueSet = new Set(
      (hints.visualizationColumns || []).filter((c): c is string => Boolean(c))
    );

    const mustDrop = new Set<string>([SURVEY_ROW_COUNT_COLUMN]);
    if (subjectCol) mustDrop.add(subjectCol);
    for (const name of detailSet) mustDrop.add(name);
    for (const name of valueSet) mustDrop.add(name);

    const mustKeep = new Set<string>();
    const keepIfValid = (name?: string | null) => {
      if (name && !mustDrop.has(name) && allColumns.includes(name)) {
        mustKeep.add(name);
      }
    };
    keepIfValid(hints.joinColumn);
    for (const name of hints.replicateColumns || []) keepIfValid(name);
    keepIfValid(WHEN_START);
    keepIfValid(WHEN_END);
    for (const name of hints.temporalColumns || []) keepIfValid(name);
    for (const name of hints.requiredFilterColumns || []) keepIfValid(name);

    const unconfigured = schema.filter(
      (col) =>
        !mustDrop.has(col.column_name) && !mustKeep.has(col.column_name)
    );

    const countSelects = [`COUNT(*)::BIGINT AS total_rows`];
    unconfigured.forEach((col, idx) => {
      const q = quoteIdent(col.column_name);
      if (isNumericDuckDbType(col.column_type)) {
        countSelects.push(
          `COUNT(*) FILTER (WHERE ${q} IS NULL OR ${q} = 0)::BIGINT AS zn_${idx}`
        );
      } else {
        countSelects.push(
          `COUNT(*) FILTER (WHERE ${q} IS NULL)::BIGINT AS zn_${idx}`
        );
      }
    });

    const statsRows = await all<Record<string, number>>(
      conn,
      `SELECT ${countSelects.join(", ")} FROM read_parquet('${escapePath(parquetPath)}')`
    );
    const stats = statsRows[0];
    const totalRows = Number(stats?.total_rows ?? 0);
    if (totalRows < 2) return null;

    const highZeroOrNull: string[] = [];
    unconfigured.forEach((col, idx) => {
      const zeroOrNull = Number(stats[`zn_${idx}`] ?? 0);
      if (zeroOrNull >= totalRows * 0.85) {
        highZeroOrNull.push(col.column_name);
      }
    });

    const highSet = new Set(highZeroOrNull);
    const baseColumns = allColumns.filter(
      (name) => !mustDrop.has(name) && !highSet.has(name)
    );

    const dropUnconfigured = new Set<string>();
    if (highZeroOrNull.length > 0 && baseColumns.length > 0) {
      // Keep any sparse/zero-heavy column that is functionally determined by
      // baseColumns (survey-level columns like pctcnpy or site_name_old add
      // zero rows to GROUP BY), and drop columns that vary across observations
      // within a survey pass (count, lengths, sex, notes, biomass).
      const perPassChecks = highZeroOrNull.map((name, idx) => {
        const q = quoteIdent(name);
        return `(MIN(${q}) IS NOT DISTINCT FROM MAX(${q}) AND (COUNT(${q}) = 0 OR COUNT(${q}) = COUNT(*))) AS const_${idx}`;
      });
      const outerChecks = highZeroOrNull.map(
        (_, idx) => `BOOL_AND(const_${idx}) AS all_const_${idx}`
      );
      const baseProj = baseColumns.map(quoteIdent).join(", ");
      const fdRows = await all<Record<string, boolean>>(
        conn,
        `SELECT ${outerChecks.join(", ")}
         FROM (
           SELECT ${perPassChecks.join(", ")}
           FROM read_parquet('${escapePath(parquetPath)}')
           GROUP BY ${baseProj}
         )`
      );
      const fd = fdRows[0] || {};
      highZeroOrNull.forEach((name, idx) => {
        if (!fd[`all_const_${idx}`]) {
          dropUnconfigured.add(name);
        }
      });
    } else {
      for (const name of highZeroOrNull) {
        dropUnconfigured.add(name);
      }
    }

    const selectedColumns = allColumns.filter(
      (name) => !mustDrop.has(name) && !dropUnconfigured.has(name)
    );
    if (selectedColumns.length === 0) return null;

    const selectedSet = new Set(selectedColumns);
    const allColumnSet = new Set(allColumns);
    const obsExprs: string[] = [];
    for (const col of schema) {
      if (selectedSet.has(col.column_name)) continue;
      if (col.column_name === SURVEY_ROW_COUNT_COLUMN) continue;
      if (col.column_name.startsWith(SURVEY_OBS_PREFIX)) continue;
      if (
        !isNumericDuckDbType(col.column_type) &&
        !isTemporalDuckDbType(col.column_type)
      ) {
        continue;
      }
      const obsName = surveyObservedColumn(col.column_name);
      if (allColumnSet.has(obsName)) continue;
      obsExprs.push(
        `(COUNT(${quoteIdent(col.column_name)}) > 0) AS ${quoteIdent(obsName)}`
      );
    }

    const proj = selectedColumns.map(quoteIdent).join(", ");
    const extraAggs =
      obsExprs.length > 0 ? `, ${obsExprs.join(", ")}` : "";
    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _survey_events AS
       SELECT ${proj}, COUNT(*)::INTEGER AS ${quoteIdent(SURVEY_ROW_COUNT_COLUMN)}${extraAggs}
       FROM read_parquet('${escapePath(parquetPath)}')
       GROUP BY ${proj}`
    );
    const eventCounts = await all<{ count: number }>(
      conn,
      `SELECT COUNT(*)::INTEGER AS count FROM _survey_events`
    );
    const surveyRowCount = Number(eventCounts[0]?.count ?? 0);
    if (surveyRowCount <= 0 || surveyRowCount > totalRows * maxRatio) {
      await run(conn, "DROP TABLE IF EXISTS _survey_events");
      return null;
    }

    const surveyCluster = clusterColumns({
      ...hints,
      columns: selectedColumns,
      subjectColumn: null,
      organismColumn: null,
    });
    const orderSql =
      surveyCluster.length > 0
        ? ` ORDER BY ${surveyCluster.map(quoteIdent).join(", ")}`
        : "";
    await run(
      conn,
      `COPY (SELECT * FROM _survey_events${orderSql}) TO '${escapePath(surveyEventsPath)}' (FORMAT PARQUET, ROW_GROUP_SIZE ${rowGroupSize})`
    );
    await run(conn, "DROP TABLE IF EXISTS _survey_events");
    return {
      rowCount: surveyRowCount,
      columns: selectedColumns,
    };
  });
}
