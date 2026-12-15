import {
  type AuthoringCoordinateSpan,
  type AuthoringCoverageFunnel,
  type AuthoringCoverageSanity,
  type AuthoringCoverageSummary,
  type AuthoringDiagnosticWarning,
  type AuthoringFractionQuantiles,
  type AuthoringReplicateDiagnostics,
  type AuthoringSentinelDiagnostics,
  type AuthoringSiteEntry,
  type AuthoringSiteMatrix,
  type AuthoringSubjectCoverageEntry,
  type AuthoringTimelinePeriod,
  type DataTableV2Config,
  type ExclusionCondition,
  type ExclusionRule,
  type FunnelExclusionRuleImpact,
  type FunnelNodataColumnImpact,
  type FunnelUnmatchedKeySample,
  type ReplicateSpotCheck,
  type SentinelCandidate,
  type SentinelRule,
  type SentinelRuleHit,
  type SiteMatrixCell,
  type TimelineResolution,
  TIMELINE_RESOLUTIONS,
  chooseTimelineResolution,
  computeSiteOrientation,
  createSurveyedBitset,
  encodeSurveyedBin,
  generateCalendarPeriods,
  setEventSurveyed,
} from "@seasketch/data-tables";
import {
  type DataTableNodataValue,
  type DataTablesColumnStats,
  type GeostatsAttribute,
  type TemporalInfo,
  type TemporalPrecision,
  WHEN_END_COLUMN,
  WHEN_START_COLUMN,
  coverageFromDerivedIntervals,
  formatTemporalIsoFromMs,
  nativePrecisionFromSourceColumns,
  normalizeNodataValues,
  sourceColumnNames,
} from "@seasketch/geostats-types";
import { all, run, type DuckDBConnection } from "../duckDb";
import { configFromStoredTemporal, whenSelectSql } from "../deriveWhenColumns";
import { nodataMatchSql } from "../applyNodataValues";
import { finiteColumnStat } from "../processWithDuckDb";
import { inferGeostatsType } from "../validateJoinColumn";
import type { OverlayFeatureIndex } from "./overlayFeatureIndex";

const SENTINEL_NAME_REGEX =
  /^(no[_\s-]?org|nosp|none|no[_\s-]?data|not[_\s-]?(recorded|done|surveyed|sampled)|aborted|empty|blank|null|n\/a|na|unknown|unidentified)$/i;

const NOTES_COLUMN_REGEX =
  /(?:^|_)(?:notes?|comments?|remarks?)$|notes$/i;

const ROW_INDEX_COLUMN_REGEX =
  /^(?:column\d+|unnamed:\s*\d+|row_?id|rowid|index|x1|\.\.\.\d+)$/i;

const SUBJECT_SUMMARIES_CAP = 500;
const VALUES_HISTOGRAM_LIMIT = 500;

function escapePath(p: string): string {
  return p.replace(/'/g, "''");
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function sqlNumber(value: number): string {
  return Number.isFinite(value) ? String(value) : "NULL";
}

function isNumericDuckDbType(duckType: string): boolean {
  const upper = duckType.toUpperCase();
  return (
    upper.includes("INT") ||
    upper.includes("DOUBLE") ||
    upper.includes("FLOAT") ||
    upper.includes("DECIMAL") ||
    upper.includes("NUMERIC") ||
    upper.includes("REAL")
  );
}

function toFiniteOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toInt(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function parseFiniteNumericValue(value: string | number): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export interface ExclusionTypeMismatchEntry {
  ruleId: string;
  label?: string;
  column: string;
  columnType: string;
  invalidValues: string[];
}

export interface MissingConfiguredColumnEntry {
  field: string;
  column: string;
}

/**
 * Compiles one `ExclusionCondition` into a DuckDB boolean SQL expression.
 * Returns `"FALSE"` if the referenced column does not exist in `source.parquet`.
 */
export function exclusionConditionToSql(
  cond: ExclusionCondition,
  columnTypes: Map<string, string>,
): string {
  const duckType = columnTypes.get(cond.column);
  if (!duckType) return "FALSE";
  const col = quoteIdent(cond.column);
  const ci = Boolean(cond.caseInsensitive);

  switch (cond.op) {
    case "isNull":
      return `(${col} IS NULL)`;
    case "notNull":
      return `(${col} IS NOT NULL)`;
    case "in":
    case "notIn": {
      const vals = cond.values || [];
      if (vals.length === 0) return "FALSE";
      if (isNumericDuckDbType(duckType)) {
        const numericVals: number[] = [];
        for (const v of vals) {
          const parsed = parseFiniteNumericValue(v);
          if (parsed !== null) numericVals.push(parsed);
        }
        if (numericVals.length === 0) {
          return cond.op === "in" ? "FALSE" : "TRUE";
        }
        const list = numericVals.map(sqlNumber).join(", ");
        return cond.op === "in"
          ? `(TRY_CAST(${col} AS DOUBLE) IN (${list}))`
          : `(${col} IS NULL OR TRY_CAST(${col} AS DOUBLE) NOT IN (${list}))`;
      }
      const strExpr = ci
        ? `LOWER(CAST(${col} AS VARCHAR))`
        : `CAST(${col} AS VARCHAR)`;
      const list = vals
        .map((v) => sqlString(ci ? String(v).toLowerCase() : String(v)))
        .join(", ");
      return cond.op === "in"
        ? `(${strExpr} IN (${list}))`
        : `(${col} IS NULL OR ${strExpr} NOT IN (${list}))`;
    }
    case "lt":
    case "lte":
    case "gt":
    case "gte": {
      const sqlOp =
        cond.op === "lt"
          ? "<"
          : cond.op === "lte"
            ? "<="
            : cond.op === "gt"
              ? ">"
              : ">=";
      if (isNumericDuckDbType(duckType) && cond.value !== undefined) {
        const parsed = parseFiniteNumericValue(cond.value);
        if (parsed !== null) {
          return `(TRY_CAST(${col} AS DOUBLE) ${sqlOp} ${sqlNumber(parsed)})`;
        }
        return "FALSE";
      }
      if (typeof cond.value === "number" && Number.isFinite(cond.value)) {
        return `(TRY_CAST(${col} AS DOUBLE) ${sqlOp} ${sqlNumber(cond.value)})`;
      }
      if (typeof cond.value === "string") {
        const strExpr = ci
          ? `LOWER(CAST(${col} AS VARCHAR))`
          : `CAST(${col} AS VARCHAR)`;
        const rhs = sqlString(ci ? cond.value.toLowerCase() : cond.value);
        return `(${strExpr} ${sqlOp} ${rhs})`;
      }
      return "FALSE";
    }
    case "between": {
      if (
        typeof cond.min === "number" &&
        Number.isFinite(cond.min) &&
        typeof cond.max === "number" &&
        Number.isFinite(cond.max)
      ) {
        return `(TRY_CAST(${col} AS DOUBLE) BETWEEN ${sqlNumber(cond.min)} AND ${sqlNumber(cond.max)})`;
      }
      return "FALSE";
    }
    default:
      return "FALSE";
  }
}

/** Compiles one `ExclusionRule` (AND of conditions). */
export function exclusionRuleToSql(
  rule: ExclusionRule,
  columnTypes: Map<string, string>,
): string {
  if (!rule.conditions || rule.conditions.length === 0) return "FALSE";
  const parts = rule.conditions.map((c) =>
    exclusionConditionToSql(c, columnTypes),
  );
  return `(${parts.join(" AND ")})`;
}

/** Compiles one `SentinelRule` into a DuckDB boolean SQL expression. */
export function sentinelRuleToSql(
  rule: SentinelRule,
  columnTypes: Map<string, string>,
): string {
  const duckType = columnTypes.get(rule.column);
  if (!duckType || rule.values.length === 0) {
    return "FALSE";
  }
  const col = quoteIdent(rule.column);
  if (isNumericDuckDbType(duckType)) {
    const numericVals: number[] = [];
    for (const v of rule.values) {
      const parsed = parseFiniteNumericValue(v);
      if (parsed !== null) numericVals.push(parsed);
    }
    if (numericVals.length === 0) return "FALSE";
    const list = numericVals.map(sqlNumber).join(", ");
    return `(TRY_CAST(${col} AS DOUBLE) IN (${list}))`;
  }
  const ci = Boolean(rule.caseInsensitive);
  const expr = ci
    ? `LOWER(CAST(${col} AS VARCHAR))`
    : `CAST(${col} AS VARCHAR)`;
  const list = rule.values
    .map((v) => sqlString(ci ? v.toLowerCase() : v))
    .join(", ");
  return `(${expr} IN (${list}))`;
}

export interface V2PipelineContext {
  sourceParquetPath: string;
  config: DataTableV2Config;
  allColumns: string[];
  columnTypes: Map<string, string>;
  joinColumn: string;
  subjectColumn: string | null;
  valueColumns: string[];
  detailColumns: string[];
  replicateColumns: string[];
  temporalSourceColumns: string[];
  hasTemporal: boolean;
  /** Columns materialized on `_v2_events` (excluding `event_id` and `replicate_id`). */
  eventColumns: string[];
  /** Columns materialized on `_v2_observations` (excluding `event_id`). */
  observationColumns: string[];
  /** Non-detail candidate survey columns that vary within a single replicate. */
  withinEventVaryingSurveyColumns: string[];
  /** Configured columns referenced in `config` that do not exist in `source.parquet`. */
  missingConfiguredColumns: MissingConfiguredColumnEntry[];
  /** Exclusion conditions whose values do not match a numeric column type. */
  exclusionTypeMismatches: ExclusionTypeMismatchEntry[];
  /** Row-accounting & rule statistics collected during pipeline execution. */
  stats: {
    sourceRows: number;
    retainedRows: number;
    totalExcludedRows: number;
    exclusionPerRule: FunnelExclusionRuleImpact[];
    nodataTotalCells: number;
    nodataPerColumn: FunnelNodataColumnImpact[];
    unparseableDates: { rowCount: number; samples: string[] };
    sentinelHits: SentinelRuleHit[];
    eventCount: number;
    replicateCount: number;
    observationCount: number;
    foldedZeroRows: number;
    nullUnsurveyedPairs: number;
    allNullExcludedEvents: number;
    explicitZeroRowCount: number;
    explicitNullRowCount: number;
    positiveRowCount: number;
    negativeRowCount: number;
    distinctSubjects: number;
    isRowPerEventSummary: boolean;
  };
}

/**
 * Executes the single shared DuckDB CTE / temp-table source pipeline used by
 * BOTH synchronous `action: "authoringCoverage"` and async `compileV2`:
 *
 *   1. `exclusionRules`
 *   2. `nodataValues`
 *   3. Non-throwing `TRY_CAST` / `try_strptime` `_when_start` / `_when_end`
 *   4. `sentinelRules` (`zero` vs `null`)
 *   5. Explicit column role partitioning (`_v2_events` vs `_v2_observations`)
 *   6. Survey eligibility (`_v2_surveyed_pairs` / `_v2_explicit_null_only_pairs` / `_v2_any_subject_events`)
 *
 * Leaves clean temp tables (`_v2_events`, `_v2_observations`, and when
 * `subjectColumn` is set: `_v2_subjects`, `_v2_surveyed_pairs` or
 * `_v2_explicit_null_only_pairs`, `_v2_any_subject_events`) ready for both
 * diagnostics queries and Parquet/`surveyed.bin` export.
 */
export async function buildV2SourcePipeline(
  conn: DuckDBConnection,
  options: {
    sourceParquetPath: string;
    config: DataTableV2Config;
  },
): Promise<V2PipelineContext> {
  const { sourceParquetPath, config } = options;
  const escapedSource = escapePath(sourceParquetPath);

  await run(
    conn,
    `CREATE OR REPLACE TEMP VIEW _v2_src_raw AS SELECT * FROM read_parquet('${escapedSource}')`,
  );

  const described = await all<{ column_name: string; column_type: string }>(
    conn,
    `DESCRIBE SELECT * FROM _v2_src_raw`,
  );
  const allColumns = described
    .map((r) => String(r.column_name))
    .filter((c) => c !== WHEN_START_COLUMN && c !== WHEN_END_COLUMN);
  const columnTypes = new Map<string, string>();
  for (const r of described) {
    const name = String(r.column_name);
    if (name !== WHEN_START_COLUMN && name !== WHEN_END_COLUMN) {
      columnTypes.set(name, String(r.column_type));
    }
  }

  if (!columnTypes.has(config.joinColumn)) {
    throw new Error(
      `joinColumn "${config.joinColumn}" does not exist in source.parquet`,
    );
  }

  const joinColumn = config.joinColumn;
  const subjectColumn =
    config.subjectColumn && columnTypes.has(config.subjectColumn)
      ? config.subjectColumn
      : null;

  const temporalConfig = configFromStoredTemporal(config.temporal);
  const temporalSourceColumns = temporalConfig
    ? sourceColumnNames(temporalConfig.sourceColumns).filter((c) =>
        columnTypes.has(c),
      )
    : [];
  const hasTemporal =
    temporalConfig !== null &&
    sourceColumnNames(temporalConfig.sourceColumns).every((c) =>
      columnTypes.has(c),
    );

  const replicateColumns = Array.from(
    new Set(
      config.additionalReplicateIdentifiers.filter(
        (c) =>
          columnTypes.has(c) && c !== joinColumn && c !== subjectColumn,
      ),
    ),
  );

  let valueColumns = Array.from(
    new Set(config.visualizationColumns.filter((c) => columnTypes.has(c))),
  );
  if (valueColumns.length === 0) {
    const excludedAuto = new Set<string>([
      joinColumn,
      ...(subjectColumn ? [subjectColumn] : []),
      ...replicateColumns,
      ...temporalSourceColumns,
    ]);
    valueColumns = allColumns.filter(
      (c) =>
        !excludedAuto.has(c) &&
        isNumericDuckDbType(columnTypes.get(c) || ""),
    );
  }
  const valueColSet = new Set(valueColumns);

  const detailColumns = Array.from(
    new Set(
      config.observationDetailColumns.filter(
        (c) =>
          columnTypes.has(c) &&
          c !== joinColumn &&
          c !== subjectColumn &&
          !valueColSet.has(c),
      ),
    ),
  );

  // Collect missing configured column references and numeric exclusion type mismatches
  // so diagnostics surface silent config typos rather than quietly dropping them.
  const missingConfiguredColumns: MissingConfiguredColumnEntry[] = [];
  const seenMissing = new Set<string>();
  const recordMissingColumn = (field: string, col: string) => {
    if (!col || columnTypes.has(col)) return;
    const key = `${field}:${col}`;
    if (seenMissing.has(key)) return;
    seenMissing.add(key);
    missingConfiguredColumns.push({ field, column: col });
  };
  if (config.subjectColumn) {
    recordMissingColumn("subjectColumn", config.subjectColumn);
  }
  for (const c of config.visualizationColumns) {
    recordMissingColumn("visualizationColumns", c);
  }
  for (const c of config.additionalReplicateIdentifiers) {
    recordMissingColumn("additionalReplicateIdentifiers", c);
  }
  for (const c of config.observationDetailColumns) {
    recordMissingColumn("observationDetailColumns", c);
  }
  for (const c of config.requiredFilterColumns ?? []) {
    recordMissingColumn("requiredFilterColumns", c);
  }
  for (const rule of config.exclusionRules) {
    for (const cond of rule.conditions || []) {
      recordMissingColumn("exclusionRules", cond.column);
    }
  }
  for (const rule of config.sentinelRules) {
    recordMissingColumn("sentinelRules", rule.column);
  }

  const exclusionTypeMismatches: ExclusionTypeMismatchEntry[] = [];
  for (const rule of config.exclusionRules) {
    for (const cond of rule.conditions || []) {
      const duckType = columnTypes.get(cond.column);
      if (!duckType || !isNumericDuckDbType(duckType)) continue;
      if (cond.op === "in" || cond.op === "notIn") {
        const invalidValues = (cond.values || [])
          .filter((v) => parseFiniteNumericValue(v) === null)
          .map((v) => String(v));
        if (invalidValues.length > 0) {
          exclusionTypeMismatches.push({
            ruleId: rule.id,
            ...(rule.label ? { label: rule.label } : {}),
            column: cond.column,
            columnType: duckType,
            invalidValues,
          });
        }
      } else if (
        (cond.op === "lt" ||
          cond.op === "lte" ||
          cond.op === "gt" ||
          cond.op === "gte") &&
        cond.value !== undefined &&
        parseFiniteNumericValue(cond.value) === null
      ) {
        exclusionTypeMismatches.push({
          ruleId: rule.id,
          ...(rule.label ? { label: rule.label } : {}),
          column: cond.column,
          columnType: duckType,
          invalidValues: [String(cond.value)],
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Stage 1: Exclusions
  // -------------------------------------------------------------------------
  const ruleSqls = config.exclusionRules.map((r) => ({
    rule: r,
    sql: exclusionRuleToSql(r, columnTypes),
  }));
  const anyExclusionSql =
    ruleSqls.length > 0
      ? `(${ruleSqls.map((r) => r.sql).join(" OR ")})`
      : "FALSE";

  const exclAggParts = [
    `COUNT(*)::BIGINT AS source_rows`,
    ruleSqls.length > 0
      ? `COUNT(*) FILTER (WHERE ${anyExclusionSql})::BIGINT AS total_dropped`
      : `0::BIGINT AS total_dropped`,
    ...ruleSqls.map(
      (r, idx) =>
        `COUNT(*) FILTER (WHERE ${r.sql})::BIGINT AS rule_${idx}`,
    ),
  ];
  const exclRows = await all<Record<string, unknown>>(
    conn,
    `SELECT ${exclAggParts.join(", ")} FROM _v2_src_raw`,
  );
  const exclRow = exclRows[0] || {};
  const sourceRows = toInt(exclRow.source_rows);
  const totalExcludedRows = toInt(exclRow.total_dropped);
  const exclusionPerRule: FunnelExclusionRuleImpact[] = ruleSqls.map(
    (entry, idx) => ({
      ruleId: entry.rule.id,
      ...(entry.rule.label ? { label: entry.rule.label } : {}),
      droppedRows: toInt(exclRow[`rule_${idx}`]),
    }),
  );

  if (ruleSqls.length > 0) {
    await run(
      conn,
      `CREATE OR REPLACE TEMP VIEW _v2_unexcluded AS
       SELECT * FROM _v2_src_raw WHERE NOT COALESCE(${anyExclusionSql}, FALSE)`,
    );
  } else {
    await run(
      conn,
      `CREATE OR REPLACE TEMP VIEW _v2_unexcluded AS SELECT * FROM _v2_src_raw`,
    );
  }

  // -------------------------------------------------------------------------
  // Stage 2: No-data values (stats + coercion)
  // -------------------------------------------------------------------------
  const normalizedNodata: DataTableNodataValue[] = normalizeNodataValues(
    config.nodataValues,
  );
  const keyColSet = new Set<string>([joinColumn, ...replicateColumns]);
  const nodataPerColumn: FunnelNodataColumnImpact[] = [];
  let nodataTotalCells = 0;

  if (normalizedNodata.length > 0) {
    const aggExprs: string[] = [];
    const colChecks: Array<{
      name: string;
      isNumeric: boolean;
      pred: string;
    }> = [];

    for (const colName of allColumns) {
      const qCol = quoteIdent(colName);
      const pred = nodataMatchSql(qCol, normalizedNodata);
      if (!pred) continue;
      const isNum = isNumericDuckDbType(columnTypes.get(colName) || "");
      const idx = colChecks.length;
      colChecks.push({ name: colName, isNumeric: isNum, pred });
      aggExprs.push(
        `COUNT(*) FILTER (WHERE ${qCol} IS NOT NULL AND (${pred}))::BIGINT AS nd_cnt_${idx}`,
      );
      if (isNum) {
        aggExprs.push(
          `MIN(CAST(${qCol} AS DOUBLE)) AS nd_bmin_${idx}`,
          `MIN(CASE WHEN (${pred}) THEN NULL ELSE CAST(${qCol} AS DOUBLE) END) AS nd_amin_${idx}`,
          `AVG(CAST(${qCol} AS DOUBLE)) AS nd_bmean_${idx}`,
          `AVG(CASE WHEN (${pred}) THEN NULL ELSE CAST(${qCol} AS DOUBLE) END) AS nd_amean_${idx}`,
        );
      }
    }

    if (aggExprs.length > 0) {
      const ndRows = await all<Record<string, unknown>>(
        conn,
        `SELECT ${aggExprs.join(", ")} FROM _v2_unexcluded`,
      );
      const ndRow = ndRows[0] || {};
      for (let i = 0; i < colChecks.length; i++) {
        const matched = toInt(ndRow[`nd_cnt_${i}`]);
        if (matched <= 0) continue;
        const c = colChecks[i];
        const isKeyCol = keyColSet.has(c.name);
        // Only count cells actually converted (joinColumn is reported as a warning, not nullified).
        if (c.name !== joinColumn) {
          nodataTotalCells += matched;
        }
        nodataPerColumn.push({
          column: c.name,
          matchedCells: matched,
          ...(c.isNumeric
            ? {
                beforeMin: toFiniteOrNull(ndRow[`nd_bmin_${i}`]),
                afterMin: toFiniteOrNull(ndRow[`nd_amin_${i}`]),
                beforeMean: toFiniteOrNull(ndRow[`nd_bmean_${i}`]),
                afterMean: toFiniteOrNull(ndRow[`nd_amean_${i}`]),
              }
            : {}),
          ...(isKeyCol ? { isJoinOrReplicateColumn: true } : {}),
        });
      }
      nodataPerColumn.sort((a, b) => b.matchedCells - a.matchedCells);
    }
  }

  // -------------------------------------------------------------------------
  // Stage 3 & 4: Build `_v2_cleaned` view with nodata coercion, non-throwing
  // `_when_start`/`_when_end`, and sentinel classification flags
  // -------------------------------------------------------------------------
  const nullSentinelRules = config.sentinelRules.filter(
    (r) => r.effect === "null",
  );
  const zeroSentinelRules = config.sentinelRules.filter(
    (r) => r.effect === "zero",
  );
  const nullSentinelSql =
    nullSentinelRules.length > 0
      ? `(${nullSentinelRules.map((r) => sentinelRuleToSql(r, columnTypes)).join(" OR ")})`
      : "FALSE";
  const zeroSentinelSql =
    zeroSentinelRules.length > 0
      ? `(${zeroSentinelRules.map((r) => sentinelRuleToSql(r, columnTypes)).join(" OR ")})`
      : "FALSE";

  const nodataMatchedColSet = new Set(
    nodataPerColumn
      .filter((c) => c.column !== joinColumn && c.matchedCells > 0)
      .map((c) => c.column),
  );

  const cleanedSelectCols = allColumns.map((colName) => {
    const qCol = quoteIdent(colName);
    if (!nodataMatchedColSet.has(colName)) {
      return qCol;
    }
    const pred = nodataMatchSql(qCol, normalizedNodata);
    if (!pred) return qCol;
    return `CASE WHEN ${qCol} IS NULL THEN NULL WHEN (${pred}) THEN NULL ELSE ${qCol} END AS ${qCol}`;
  });

  await run(
    conn,
    `CREATE OR REPLACE TEMP VIEW _v2_nodata_applied AS
     SELECT ${cleanedSelectCols.join(", ")} FROM _v2_unexcluded`,
  );

  let whenStartExpr = "NULL::BIGINT";
  let whenEndExpr = "NULL::BIGINT";
  if (hasTemporal && temporalConfig) {
    const exprs = whenSelectSql(temporalConfig.sourceColumns);
    whenStartExpr = `CAST(${exprs.start} AS BIGINT)`;
    whenEndExpr = `CAST(${exprs.end} AS BIGINT)`;
  }

  // Value-state expressions computed from the nodata-applied columns.
  const valDoubleExprs = valueColumns.map(
    (c) => `TRY_CAST(${quoteIdent(c)} AS DOUBLE)`,
  );
  const rowHasNonNullExpr =
    valDoubleExprs.length > 0
      ? `(${valDoubleExprs.map((e) => `(${e} IS NOT NULL)`).join(" OR ")})`
      : "FALSE";
  const rowHasNonZeroExpr =
    valDoubleExprs.length > 0
      ? `(${valDoubleExprs.map((e) => `(${e} IS NOT NULL AND ${e} <> 0)`).join(" OR ")})`
      : "FALSE";
  const rowHasAnyNullValExpr =
    valDoubleExprs.length > 0
      ? `(${valDoubleExprs.map((e) => `(${e} IS NULL)`).join(" OR ")})`
      : "TRUE";
  const rowHasPositiveExpr =
    valDoubleExprs.length > 0
      ? `(${valDoubleExprs.map((e) => `(${e} > 0)`).join(" OR ")})`
      : "FALSE";
  const rowHasNegativeExpr =
    valDoubleExprs.length > 0
      ? `(${valDoubleExprs.map((e) => `(${e} < 0)`).join(" OR ")})`
      : "FALSE";

  await run(
    conn,
    `CREATE OR REPLACE TEMP VIEW _v2_cleaned AS
     SELECT
       *,
       ${whenStartExpr} AS ${quoteIdent(WHEN_START_COLUMN)},
       ${whenEndExpr} AS ${quoteIdent(WHEN_END_COLUMN)},
       COALESCE(${nullSentinelSql}, FALSE) AS __is_null_sentinel,
       (NOT COALESCE(${nullSentinelSql}, FALSE) AND COALESCE(${zeroSentinelSql}, FALSE)) AS __is_zero_sentinel,
       (${rowHasNonNullExpr}) AS __has_non_null_val,
       (${rowHasNonZeroExpr}) AS __has_non_zero_val,
       (${rowHasNonNullExpr} AND NOT (${rowHasNonZeroExpr})) AS __is_explicit_zero,
       (${valDoubleExprs.length > 1 ? `(${rowHasNonNullExpr} AND NOT (${rowHasNonZeroExpr}) AND (${rowHasAnyNullValExpr}))` : "FALSE"}) AS __is_mixed_zero_null,
       (${rowHasPositiveExpr}) AS __has_positive,
       (${rowHasNegativeExpr}) AS __has_negative
     FROM _v2_nodata_applied`,
  );

  // Count unparseable dates (only when temporal mapping is configured).
  let unparseableDates: { rowCount: number; samples: string[] } = {
    rowCount: 0,
    samples: [],
  };
  if (hasTemporal && temporalSourceColumns.length > 0) {
    const cntRows = await all<{ cnt: number }>(
      conn,
      `SELECT COUNT(*)::BIGINT AS cnt FROM _v2_cleaned WHERE ${quoteIdent(WHEN_START_COLUMN)} IS NULL`,
    );
    const badCount = toInt(cntRows[0]?.cnt);
    if (badCount > 0) {
      const concatExpr =
        temporalSourceColumns.length === 1
          ? `COALESCE(CAST(${quoteIdent(temporalSourceColumns[0])} AS VARCHAR), '(null)')`
          : `concat_ws('-', ${temporalSourceColumns
              .map((c) => `COALESCE(CAST(${quoteIdent(c)} AS VARCHAR), '')`)
              .join(", ")})`;
      const sampleRows = await all<{ sample: string }>(
        conn,
        `SELECT DISTINCT ${concatExpr} AS sample
         FROM _v2_cleaned
         WHERE ${quoteIdent(WHEN_START_COLUMN)} IS NULL
         LIMIT 10`,
      );
      unparseableDates = {
        rowCount: badCount,
        samples: sampleRows.map((r) => String(r.sample)),
      };
    }
  }

  // -------------------------------------------------------------------------
  // Stage 5: Explicit Column Role Partitioning (`events` vs `observations`)
  // -------------------------------------------------------------------------
  const explicitObsSet = new Set<string>([
    ...(subjectColumn ? [subjectColumn] : []),
    ...valueColumns,
    ...detailColumns,
  ]);
  const coreEventCols: string[] = Array.from(
    new Set<string>([
      joinColumn,
      ...replicateColumns,
      ...temporalSourceColumns,
    ]),
  );
  const coreEventSet = new Set(coreEventCols);

  const candidateSurveyCols = allColumns.filter(
    (c) => !explicitObsSet.has(c) && !coreEventSet.has(c),
  );

  const isRowPerEventSummary =
    subjectColumn === null && replicateColumns.length === 0;

  let withinEventVaryingSurveyColumns: string[] = [];
  const promotedObsCols: string[] = [];
  const surveyContextCols: string[] = [];

  if (isRowPerEventSummary) {
    // Summary table without subjects or replicates: every row is 1 event;
    // all non-value columns stay on events.parquet, value + detail stay on observations.parquet.
    surveyContextCols.push(...candidateSurveyCols);
  } else if (candidateSurveyCols.length > 0) {
    const repKeyCols = [
      joinColumn,
      WHEN_START_COLUMN,
      WHEN_END_COLUMN,
      ...replicateColumns,
    ];
    const repKeySql = repKeyCols.map(quoteIdent).join(", ");

    // Single pass: determine which candidate survey columns vary within a replicate.
    // Using `MIN(x) IS DISTINCT FROM MAX(x) OR (COUNT(x) > 0 AND COUNT(x) < COUNT(*))`
    // is mathematically identical to checking >1 distinct value (including NULL) with
    // zero per-group hash tables (~15–20× faster than COUNT(DISTINCT) on 15M rows).
    const varSelects = candidateSurveyCols.map((col, idx) => {
      const q = quoteIdent(col);
      return `(MIN(${q}) IS DISTINCT FROM MAX(${q}) OR (COUNT(${q}) > 0 AND COUNT(${q}) < COUNT(*))) AS v_${idx}`;
    });
    const varOuter = candidateSurveyCols.map(
      (_, idx) => `COALESCE(BOOL_OR(v_${idx}), FALSE) AS v_${idx}`,
    );

    const varRows = await all<Record<string, unknown>>(
      conn,
      `SELECT ${varOuter.join(", ")}
       FROM (
         SELECT ${varSelects.join(", ")}
         FROM _v2_cleaned
         WHERE NOT __is_null_sentinel
         GROUP BY ${repKeySql}
       )`,
    );
    const varRow = varRows[0] || {};

    const varyingCandidates: string[] = [];
    for (let i = 0; i < candidateSurveyCols.length; i++) {
      const col = candidateSurveyCols[i];
      if (Boolean(varRow[`v_${i}`])) {
        varyingCandidates.push(col);
      } else {
        surveyContextCols.push(col);
      }
    }

    if (varyingCandidates.length > 0) {
      // Inspect zero-vs-nonzero activity + approximate distinct cardinality for
      // varying columns. For numeric columns, count non-zero non-null values
      // ("active") so secondary observation metrics populated with 0 on zero rows
      // (e.g. `row_biomass_kgt`) are cleanly distinguished from survey-context
      // columns (e.g. `depth`, `temp`).
      // Group by (__is_explicit_zero, __has_non_zero_val) rather than 20+
      // ungrouped COUNT(*) FILTER expressions so DuckDB runs fully vectorized.
      const inspectParts: string[] = [`COUNT(*)::BIGINT AS grp_rows`];
      for (let i = 0; i < varyingCandidates.length; i++) {
        const col = varyingCandidates[i];
        const q = quoteIdent(col);
        const colType = columnTypes.get(col) || "";
        const isNum = isNumericDuckDbType(colType);
        const isStr = /CHAR|TEXT|STRING/i.test(colType);
        const activeExpr = isNum
          ? `${q} IS NOT NULL AND ${q} <> 0`
          : isStr
            ? `${q} IS NOT NULL AND ${q} <> ''`
            : `${q} IS NOT NULL`;
        inspectParts.push(
          `SUM(CASE WHEN ${activeExpr} THEN 1 ELSE 0 END)::BIGINT AS act_${i}`,
        );
      }
      const inspGroupRows = await all<Record<string, unknown>>(
        conn,
        `SELECT __is_explicit_zero, __has_non_zero_val, ${inspectParts.join(", ")}
         FROM _v2_cleaned
         WHERE NOT __is_null_sentinel AND NOT __is_zero_sentinel
         GROUP BY 1, 2`,
      );
      let zeroRows = 0;
      let nonZeroRows = 0;
      const znnCounts = new Array<number>(varyingCandidates.length).fill(0);
      const nznnCounts = new Array<number>(varyingCandidates.length).fill(0);
      for (const r of inspGroupRows) {
        const grpRows = toInt(r.grp_rows);
        const isZ = Boolean(r.__is_explicit_zero);
        const isNz = Boolean(r.__has_non_zero_val);
        if (isZ) {
          zeroRows += grpRows;
          for (let i = 0; i < varyingCandidates.length; i++) {
            znnCounts[i] += toInt(r[`act_${i}`]);
          }
        }
        if (isNz) {
          nonZeroRows += grpRows;
          for (let i = 0; i < varyingCandidates.length; i++) {
            nznnCounts[i] += toInt(r[`act_${i}`]);
          }
        }
      }

      // Classify columns already resolved by zero-vs-nonzero activity, notes regex,
      // or row-index name regex before running any subject-level checks.
      const remainingForSubjCheck: Array<{ col: string; idx: number }> = [];
      const alreadyPromotedIdx = new Set<number>();
      let nonSentinelRows = 0;
      for (const r of inspGroupRows) {
        nonSentinelRows += toInt(r.grp_rows);
      }
      for (let i = 0; i < varyingCandidates.length; i++) {
        const col = varyingCandidates[i];
        const znn = znnCounts[i];
        const nznn = nznnCounts[i];
        const zeroShare = zeroRows > 0 ? znn / zeroRows : 0;
        const nonZeroShare = nonZeroRows > 0 ? nznn / nonZeroRows : 0;
        const isObservationOnlyOnZeroPopulated =
          zeroRows > 0 &&
          zeroShare < 0.05 &&
          (nonZeroShare > 0.01 || nonZeroShare > zeroShare * 2);
        const isNotesLike = NOTES_COLUMN_REGEX.test(col);
        const isRowIndexName = ROW_INDEX_COLUMN_REGEX.test(col);
        if (isObservationOnlyOnZeroPopulated || isNotesLike || isRowIndexName) {
          alreadyPromotedIdx.add(i);
        } else {
          remainingForSubjCheck.push({ col, idx: i });
        }
      }

      // Compute distinct cardinality for remaining varying columns once so we can
      // detect unique row-ID columns (card / rows >= 0.9), reverse subject synonyms,
      // and high-cardinality within-subject observation attributes.
      let cardRow: Record<string, unknown> = {};
      if (remainingForSubjCheck.length > 0) {
        const cardSelects = remainingForSubjCheck.map(
          ({ col, idx }) =>
            `COUNT(DISTINCT ${quoteIdent(col)})::BIGINT AS card_${idx}`,
        );
        const cardRes = await all<Record<string, unknown>>(
          conn,
          `SELECT ${cardSelects.join(", ")} FROM _v2_cleaned WHERE NOT __is_null_sentinel AND NOT __is_zero_sentinel`,
        );
        cardRow = cardRes[0] || {};
      }

      // Promote unique-per-row ID columns (e.g. arbitrary CSV index columns whose
      // values are >= 90% unique across rows) before subject FD checks.
      const remainingAfterRowId: Array<{ col: string; idx: number }> = [];
      for (const entry of remainingForSubjCheck) {
        const card = toInt(cardRow[`card_${entry.idx}`]);
        const isUniqueRowId =
          nonSentinelRows >= 20 && card >= nonSentinelRows * 0.9;
        if (isUniqueRowId) {
          alreadyPromotedIdx.add(entry.idx);
        } else {
          remainingAfterRowId.push(entry);
        }
      }

      // When a subject column is configured, check whether any remaining varying
      // column is functionally determined by `subjectColumn` (forward FD, case- and
      // whitespace-normalized, e.g. `species_code`, `common_name`, `class`, `family`)
      // OR uniquely determines `subjectColumn` (reverse FD, e.g. a scientific-name
      // synonym column with spelling variants like `Species Name` -> `Common_Name`).
      let subjectFdRow: Record<string, unknown> = {};
      const reverseSubjectSynonymIdx = new Set<number>();
      if (subjectColumn && remainingAfterRowId.length > 0) {
        const qSubj = quoteIdent(subjectColumn);
        const fdInner = remainingAfterRowId.map(({ col, idx }) => {
          const q = quoteIdent(col);
          const colType = columnTypes.get(col) || "";
          const normExpr = /CHAR|TEXT|STRING/i.test(colType)
            ? `NULLIF(LOWER(TRIM(CAST(${q} AS VARCHAR))), '')`
            : q;
          return `(MIN(${normExpr}) IS DISTINCT FROM MAX(${normExpr})) AS sfd_multi_${idx}`;
        });
        const fdOuter = remainingAfterRowId.map(
          ({ idx }) =>
            `AVG(CASE WHEN sfd_multi_${idx} THEN 1.0 ELSE 0.0 END)::DOUBLE AS sfd_vary_frac_${idx}`,
        );
        const fdRes = await all<Record<string, unknown>>(
          conn,
          `SELECT COUNT(*)::BIGINT AS total_subjects, ${fdOuter.join(", ")}
           FROM (
             SELECT ${fdInner.join(", ")}
             FROM _v2_cleaned
             WHERE NOT __is_null_sentinel AND NOT __is_zero_sentinel AND ${qSubj} IS NOT NULL
             GROUP BY ${qSubj}
           )`,
        );
        subjectFdRow = fdRes[0] || {};
        const totalSubjectsForRev = toInt(subjectFdRow.total_subjects);

        if (totalSubjectsForRev >= 3) {
          for (const { col, idx } of remainingAfterRowId) {
            const varyFrac = Number(subjectFdRow[`sfd_vary_frac_${idx}`] ?? 1);
            if (varyFrac <= 0.05) continue;
            const card = toInt(cardRow[`card_${idx}`]);
            // A taxonomic/subject synonym column has at least half as many distinct
            // values as subjects (and at least 3), ruling out low-cardinality survey
            // strata like `level` (`BOT`/`MID`/`CAN`) or `method_code`.
            if (card < 3 || card < totalSubjectsForRev * 0.5 || card > 50_000) {
              continue;
            }
            const q = quoteIdent(col);
            const revRes = await all<{ total_vals: number; multi_vals: number }>(
              conn,
              `SELECT
                 COUNT(*)::BIGINT AS total_vals,
                 COUNT(*) FILTER (WHERE is_multi)::BIGINT AS multi_vals
               FROM (
                 SELECT (MIN(${qSubj}) IS DISTINCT FROM MAX(${qSubj})) AS is_multi
                 FROM _v2_cleaned
                 WHERE NOT __is_null_sentinel AND NOT __is_zero_sentinel
                   AND ${q} IS NOT NULL AND ${qSubj} IS NOT NULL
                 GROUP BY ${q}
               )`,
            );
            const totalVals = toInt(revRes[0]?.total_vals);
            const multiVals = toInt(revRes[0]?.multi_vals);
            if (totalVals >= 3 && multiVals / totalVals <= 0.05) {
              reverseSubjectSynonymIdx.add(idx);
            }
          }
        }
      }
      const totalSubjectsForFd = toInt(subjectFdRow.total_subjects);

      // For sparse tables (zeroRows === 0) with a subject column, also check
      // if a remaining varying column varies within the same (rep_key, subject)
      // and has high distinct cardinality (> 50).
      let subjectVarRow: Record<string, unknown> = {};
      if (zeroRows === 0 && subjectColumn && remainingAfterRowId.length > 0) {
        const svInner = remainingAfterRowId.map(({ col, idx }) => {
          const q = quoteIdent(col);
          return `(MIN(${q}) IS DISTINCT FROM MAX(${q}) OR (COUNT(${q}) > 0 AND COUNT(${q}) < COUNT(*))) AS sv_${idx}`;
        });
        const svOuter = remainingAfterRowId.map(
          ({ idx }) =>
            `COUNT(*) FILTER (WHERE sv_${idx})::BIGINT AS sv_cnt_${idx}`,
        );
        const svRes = await all<Record<string, unknown>>(
          conn,
          `SELECT COUNT(*)::BIGINT AS total_groups, ${svOuter.join(", ")}
           FROM (
             SELECT ${svInner.join(", ")}
             FROM _v2_cleaned
             WHERE NOT __is_null_sentinel AND NOT __is_zero_sentinel
             GROUP BY ${repKeySql}, ${quoteIdent(subjectColumn)}
           )`,
        );
        subjectVarRow = svRes[0] || {};
      }

      for (let i = 0; i < varyingCandidates.length; i++) {
        const col = varyingCandidates[i];
        const card = toInt(cardRow[`card_${i}`]);

        const varyFracPerSubject = Number(
          subjectFdRow[`sfd_vary_frac_${i}`] ?? 1,
        );
        const isSubjectAttribute =
          subjectColumn !== null &&
          totalSubjectsForFd >= 3 &&
          (varyFracPerSubject <= 0.05 || reverseSubjectSynonymIdx.has(i));

        const variesWithinSubject =
          zeroRows === 0 &&
          toInt(subjectVarRow[`sv_cnt_${i}`]) > 0 &&
          card > 50;

        if (
          alreadyPromotedIdx.has(i) ||
          isSubjectAttribute ||
          variesWithinSubject
        ) {
          promotedObsCols.push(col);
        } else {
          surveyContextCols.push(col);
          withinEventVaryingSurveyColumns.push(col);
        }
      }
    }
  }

  // Final partitioned column lists.
  const eventColumns: string[] = Array.from(
    new Set<string>([
      WHEN_START_COLUMN,
      WHEN_END_COLUMN,
      joinColumn,
      ...replicateColumns,
      ...temporalSourceColumns,
      ...surveyContextCols,
    ]),
  );

  const observationColumns: string[] = Array.from(
    new Set<string>([
      ...(subjectColumn ? [subjectColumn] : []),
      ...valueColumns,
      ...detailColumns,
      ...promotedObsCols,
    ]),
  );

  // -------------------------------------------------------------------------
  // Stage 6: Build `_v2_events` (dense `event_id`, `replicate_id`) & attach
  // `event_id` to rows, excluding aborted (`null`-sentinel) & all-NULL events
  // -------------------------------------------------------------------------
  // Pick a survey-group lead column (e.g. `campus` or `method`) for optimal
  // event ordering & bitmap compression locality.
  const preferredGroupOrder = ["campus", "program", "region", "method", "group"];
  const leadGroupCol =
    preferredGroupOrder.find(
      (name) =>
        eventColumns.some((c) => c.toLowerCase() === name) &&
        name !== joinColumn.toLowerCase(),
    ) ?? null;
  const actualLeadGroupCol = leadGroupCol
    ? eventColumns.find((c) => c.toLowerCase() === leadGroupCol) ?? null
    : null;

  const eventOrderCols = Array.from(
    new Set<string>([
      ...(actualLeadGroupCol ? [actualLeadGroupCol] : []),
      WHEN_START_COLUMN,
      joinColumn,
      ...replicateColumns,
      ...eventColumns,
    ]),
  );
  const eventOrderSql = eventOrderCols
    .map((c) => `${quoteIdent(c)} ASC NULLS LAST`)
    .join(", ");

  const repOrderCols = [
    joinColumn,
    WHEN_START_COLUMN,
    WHEN_END_COLUMN,
    ...replicateColumns,
  ];
  const repOrderSql = repOrderCols
    .map((c) => `${quoteIdent(c)} ASC NULLS LAST`)
    .join(", ");

  const eventKeyColsSql = eventColumns.map(quoteIdent).join(", ");

  let allNullExcludedEvents = 0;

  if (isRowPerEventSummary) {
    // 1:1 row-per-event summary table (e.g. Human Use, Bull Kelp Algal Habitat).
    // Assign a deterministic row index first, drop null-sentinels and all-NULL rows.
    const countCheck = await all<{ all_null_cnt: number }>(
      conn,
      `SELECT COUNT(*) FILTER (
         WHERE NOT __is_null_sentinel
           AND NOT __is_zero_sentinel
           AND NOT __has_non_null_val
       )::BIGINT AS all_null_cnt
       FROM _v2_cleaned`,
    );
    allNullExcludedEvents = toInt(countCheck[0]?.all_null_cnt);

    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _v2_joined_rows AS
       SELECT
         (ROW_NUMBER() OVER (ORDER BY ${eventOrderSql}) - 1)::INTEGER AS event_id,
         *
       FROM _v2_cleaned
       WHERE NOT __is_null_sentinel
         AND (__has_non_null_val OR __is_zero_sentinel)`,
    );

    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _v2_events AS
       SELECT
         event_id,
         event_id AS replicate_id,
         ${eventKeyColsSql}
       FROM _v2_joined_rows
       ORDER BY event_id`,
    );
  } else {
    // Group rows into distinct survey events on `eventColumns`.
    // Exclude any event containing a `null`-sentinel row OR having only NULL values
    // and no `zero`-sentinel row.
    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _v2_event_groups AS
       SELECT
         ${eventKeyColsSql},
         BOOL_OR(__is_null_sentinel) AS __event_has_null_sentinel,
         BOOL_OR(__is_zero_sentinel) AS __event_has_zero_sentinel,
         BOOL_OR(__has_non_null_val) AS __event_has_non_null_val
       FROM _v2_cleaned
       GROUP BY ${eventKeyColsSql}`,
    );

    const excludedEventsRes = await all<{ all_null_cnt: number }>(
      conn,
      `SELECT COUNT(*) FILTER (
         WHERE NOT __event_has_null_sentinel
           AND NOT __event_has_zero_sentinel
           AND NOT __event_has_non_null_val
       )::BIGINT AS all_null_cnt
       FROM _v2_event_groups`,
    );
    allNullExcludedEvents = toInt(excludedEventsRes[0]?.all_null_cnt);

    const replicateIdExpr = `(DENSE_RANK() OVER (ORDER BY ${repOrderSql}) - 1)::INTEGER`;

    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _v2_events AS
       SELECT
         (ROW_NUMBER() OVER (ORDER BY ${eventOrderSql}) - 1)::INTEGER AS event_id,
         ${replicateIdExpr} AS replicate_id,
         ${eventKeyColsSql}
       FROM _v2_event_groups
       WHERE NOT __event_has_null_sentinel
         AND (__event_has_non_null_val OR __event_has_zero_sentinel)
       ORDER BY event_id`,
    );

    // Join cleaned rows onto `_v2_events` to attach dense `event_id`.
    const joinPred = eventColumns
      .map((c) => `c.${quoteIdent(c)} IS NOT DISTINCT FROM e.${quoteIdent(c)}`)
      .join(" AND ");

    const obsSelectFromJoin = observationColumns
      .map((c) => `c.${quoteIdent(c)}`)
      .join(", ");

    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _v2_joined_rows AS
       SELECT
         e.event_id,
         e.replicate_id,
         ${obsSelectFromJoin ? `${obsSelectFromJoin},` : ""}
         c.__is_zero_sentinel,
         c.__has_non_null_val,
         c.__has_non_zero_val,
         c.__is_explicit_zero,
         c.__is_mixed_zero_null,
         c.__has_positive,
         c.__has_negative
       FROM _v2_cleaned c
       INNER JOIN _v2_events e
         ON ${joinPred}
       WHERE NOT c.__is_null_sentinel`,
    );
  }

  // Compute sentinel hits per rule (against `_v2_cleaned` so `null`-sentinel rules
  // also report exact matchedRows and affectedEvents!).
  const sentinelHits: SentinelRuleHit[] = [];
  if (config.sentinelRules.length > 0) {
    for (const rule of config.sentinelRules) {
      const pred = sentinelRuleToSql(rule, columnTypes);
      const hitRows = await all<{
        matched_rows: number;
        affected_events: number;
      }>(
        conn,
        `SELECT
           COUNT(*)::BIGINT AS matched_rows,
           COUNT(DISTINCT (${eventKeyColsSql}))::BIGINT AS affected_events
         FROM _v2_cleaned
         WHERE ${pred}`,
      );
      sentinelHits.push({
        ruleId: rule.id,
        ...(rule.label ? { label: rule.label } : {}),
        effect: rule.effect,
        matchedRows: toInt(hitRows[0]?.matched_rows),
        affectedEvents: toInt(hitRows[0]?.affected_events),
      });
    }
  }

  // -------------------------------------------------------------------------
  // Stage 7: Build `_v2_observations` (omitting `replicate_id`!)
  // -------------------------------------------------------------------------
  const obsColsSql = observationColumns.map(quoteIdent).join(", ");
  // Explicit zero rows can be folded into `surveyed.bin` when within-replicate
  // aggregation is `sum` (adding 0 does not change the replicate sum). When
  // `withinReplicateOp === "mean"`, dropping explicit 0 rows in a replicate
  // that also has positive rows would bias the within-replicate average upward.
  const canFoldExplicitZeros =
    subjectColumn !== null && config.withinReplicateOp !== "mean";
  const obsKeepWhere = canFoldExplicitZeros
    ? `NOT __is_zero_sentinel AND (__has_non_zero_val OR __is_mixed_zero_null)`
    : `NOT __is_zero_sentinel AND __has_non_null_val`;

  const obsOrderSql = subjectColumn
    ? `${quoteIdent(subjectColumn)} ASC NULLS LAST, event_id ASC`
    : `event_id ASC`;

  await run(
    conn,
    `CREATE OR REPLACE TEMP TABLE _v2_observations AS
     SELECT
       event_id,
       ${obsColsSql}
     FROM _v2_joined_rows
     WHERE ${obsKeepWhere}
     ORDER BY ${obsOrderSql}`,
  );

  // Compute row-accounting stats over `_v2_events`, `_v2_joined_rows`, and `_v2_observations`.
  const evStats = await all<{
    event_count: number;
    replicate_count: number;
  }>(
    conn,
    `SELECT
       COUNT(*)::BIGINT AS event_count,
       COUNT(DISTINCT replicate_id)::BIGINT AS replicate_count
     FROM _v2_events`,
  );
  const eventCount = toInt(evStats[0]?.event_count);
  const replicateCount = toInt(evStats[0]?.replicate_count);

  const rowStats = await all<{
    retained_rows: number;
    obs_count: number;
    folded_zero_rows: number;
    explicit_zero_rows: number;
    explicit_null_rows: number;
    positive_rows: number;
    negative_rows: number;
  }>(
    conn,
    `SELECT
       COUNT(*)::BIGINT AS retained_rows,
       COUNT(*) FILTER (WHERE ${obsKeepWhere})::BIGINT AS obs_count,
       ${
         canFoldExplicitZeros
           ? `COUNT(*) FILTER (WHERE NOT __is_zero_sentinel AND __is_explicit_zero AND NOT __is_mixed_zero_null)::BIGINT`
           : `0::BIGINT`
       } AS folded_zero_rows,
       COUNT(*) FILTER (WHERE NOT __is_zero_sentinel AND __is_explicit_zero)::BIGINT AS explicit_zero_rows,
       COUNT(*) FILTER (WHERE NOT __is_zero_sentinel AND NOT __has_non_null_val)::BIGINT AS explicit_null_rows,
       COUNT(*) FILTER (WHERE NOT __is_zero_sentinel AND __has_positive)::BIGINT AS positive_rows,
       COUNT(*) FILTER (WHERE NOT __is_zero_sentinel AND __has_negative)::BIGINT AS negative_rows
     FROM _v2_joined_rows`,
  );
  const rs = rowStats[0] || {};
  const retainedRows = toInt(rs.retained_rows);
  const observationCount = toInt(rs.obs_count);
  const foldedZeroRows = toInt(rs.folded_zero_rows);
  const explicitZeroRowCount = toInt(rs.explicit_zero_rows);
  const explicitNullRowCount = toInt(rs.explicit_null_rows);
  const positiveRowCount = toInt(rs.positive_rows);
  const negativeRowCount = toInt(rs.negative_rows);

  // -------------------------------------------------------------------------
  // Stage 8: Surveyed matrix tables (when `subjectColumn` is set)
  // -------------------------------------------------------------------------
  let distinctSubjects = 0;
  let nullUnsurveyedPairs = 0;

  if (subjectColumn !== null) {
    const qSubj = quoteIdent(subjectColumn);
    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _v2_subjects AS
       SELECT DISTINCT CAST(${qSubj} AS VARCHAR) AS subject
       FROM _v2_joined_rows
       WHERE NOT __is_zero_sentinel
         AND ${qSubj} IS NOT NULL
         AND TRIM(CAST(${qSubj} AS VARCHAR)) <> ''
       ORDER BY subject`,
    );
    const subjCntRes = await all<{ cnt: number }>(
      conn,
      `SELECT COUNT(*)::BIGINT AS cnt FROM _v2_subjects`,
    );
    distinctSubjects = toInt(subjCntRes[0]?.cnt);

    // Explicit NULL-only (event_id, subject) pairs (rows where subject appeared
    // with NULL values and NO non-null value on that same event).
    if (explicitNullRowCount === 0) {
      await run(
        conn,
        `CREATE OR REPLACE TEMP TABLE _v2_explicit_null_only_pairs AS
         SELECT ''::VARCHAR AS subject, 0::INTEGER AS event_id WHERE FALSE`,
      );
      nullUnsurveyedPairs = 0;
    } else {
      await run(
        conn,
        `CREATE OR REPLACE TEMP TABLE _v2_explicit_null_only_pairs AS
         SELECT
           CAST(${qSubj} AS VARCHAR) AS subject,
           event_id
         FROM _v2_joined_rows
         WHERE NOT __is_zero_sentinel
           AND ${qSubj} IS NOT NULL
           AND TRIM(CAST(${qSubj} AS VARCHAR)) <> ''
         GROUP BY 1, 2
         HAVING NOT BOOL_OR(__has_non_null_val)`,
      );
      const nullPairsRes = await all<{ cnt: number }>(
        conn,
        `SELECT COUNT(*)::BIGINT AS cnt FROM _v2_explicit_null_only_pairs`,
      );
      nullUnsurveyedPairs = toInt(nullPairsRes[0]?.cnt);
    }

    if (config.zeroPopulationMode === "filtered_subjects_only") {
      await run(
        conn,
        `CREATE OR REPLACE TEMP TABLE _v2_surveyed_pairs AS
         SELECT DISTINCT
           CAST(${qSubj} AS VARCHAR) AS subject,
           event_id
         FROM _v2_joined_rows
         WHERE NOT __is_zero_sentinel
           AND __has_non_null_val
           AND ${qSubj} IS NOT NULL
           AND TRIM(CAST(${qSubj} AS VARCHAR)) <> ''`,
      );
      await run(
        conn,
        `CREATE OR REPLACE TEMP TABLE _v2_any_subject_events AS
         SELECT DISTINCT event_id FROM _v2_surveyed_pairs
         UNION
         SELECT DISTINCT event_id FROM _v2_joined_rows WHERE __is_zero_sentinel`,
      );
    } else {
      // `any_missing_subjects`: every valid event in `_v2_events` is in `_any_subject`.
      await run(
        conn,
        `CREATE OR REPLACE TEMP TABLE _v2_any_subject_events AS
         SELECT event_id FROM _v2_events`,
      );
    }
  }

  return {
    sourceParquetPath,
    config,
    allColumns,
    columnTypes,
    joinColumn,
    subjectColumn,
    valueColumns,
    detailColumns,
    replicateColumns,
    temporalSourceColumns,
    hasTemporal,
    eventColumns,
    observationColumns,
    withinEventVaryingSurveyColumns,
    missingConfiguredColumns,
    exclusionTypeMismatches,
    stats: {
      sourceRows,
      retainedRows,
      totalExcludedRows,
      exclusionPerRule,
      nodataTotalCells,
      nodataPerColumn,
      unparseableDates,
      sentinelHits,
      eventCount,
      replicateCount,
      observationCount,
      foldedZeroRows,
      nullUnsurveyedPairs,
      allNullExcludedEvents,
      explicitZeroRowCount,
      explicitNullRowCount,
      positiveRowCount,
      negativeRowCount,
      distinctSubjects,
      isRowPerEventSummary,
    },
  };
}

/**
 * Encodes `v2/{rev}/surveyed.bin` (`SSSV`) directly from the pipeline's DuckDB
 * temp tables using vectorized DuckDB bit-packing and zero-copy `ALL_ONES`
 * fast paths (so 155 universal subjects on Fish Transects v2 transfer 0 rows
 * across DuckDB -> JS!).
 */
export async function buildSurveyedBinFromPipeline(
  conn: DuckDBConnection,
  ctx: V2PipelineContext,
): Promise<Uint8Array | null> {
  if (ctx.subjectColumn === null) return null;

  const eventCount = ctx.stats.eventCount;
  const subjectRows = await all<{ subject: string }>(
    conn,
    `SELECT subject FROM _v2_subjects ORDER BY subject`,
  );
  const subjects = new Map<string, Uint8Array>();

  const makeAllOnesBitset = (): Uint8Array => {
    const buf = createSurveyedBitset(eventCount);
    buf.fill(0xff);
    const trailingBits = eventCount & 7;
    if (trailingBits !== 0 && buf.length > 0) {
      buf[buf.length - 1] = (1 << trailingBits) - 1;
    }
    return buf;
  };

  if (ctx.config.zeroPopulationMode === "any_missing_subjects") {
    // Start every subject as ALL_ONES, then clear any explicit-NULL-only pairs.
    const nullCounts = await all<{ subject: string; cnt: number }>(
      conn,
      `SELECT subject, COUNT(*)::INTEGER AS cnt
       FROM _v2_explicit_null_only_pairs
       GROUP BY 1`,
    );
    const hasNulls = new Set(nullCounts.map((r) => String(r.subject)));

    for (const r of subjectRows) {
      subjects.set(String(r.subject), makeAllOnesBitset());
    }

    if (hasNulls.size > 0) {
      const nullPairs = await all<{ subject: string; event_id: number }>(
        conn,
        `SELECT subject, event_id FROM _v2_explicit_null_only_pairs`,
      );
      for (const row of nullPairs) {
        const bitset = subjects.get(String(row.subject));
        if (!bitset) continue;
        const eid = toInt(row.event_id);
        const byteIdx = eid >>> 3;
        if (byteIdx >= 0 && byteIdx < bitset.length) {
          bitset[byteIdx] &= ~(1 << (eid & 7));
        }
      }
    }

    const anySubject = makeAllOnesBitset();
    return encodeSurveyedBin({ eventCount, subjects, anySubject });
  }

  // `filtered_subjects_only` mode:
  // 1. Fetch per-subject surveyed event counts (1 row per subject).
  const countRows = await all<{ subject: string; cnt: number }>(
    conn,
    `SELECT subject, COUNT(*)::INTEGER AS cnt
     FROM _v2_surveyed_pairs
     GROUP BY 1`,
  );
  const countBySubject = new Map<string, number>();
  for (const r of countRows) {
    countBySubject.set(String(r.subject), toInt(r.cnt));
  }

  const partialSubjects: string[] = [];
  for (const r of subjectRows) {
    const s = String(r.subject);
    const cnt = countBySubject.get(s) ?? 0;
    if (cnt === 0) {
      subjects.set(s, createSurveyedBitset(eventCount));
    } else if (cnt >= eventCount && eventCount > 0) {
      // Fast path: 0 rows transferred from DuckDB -> JS!
      subjects.set(s, makeAllOnesBitset());
    } else {
      subjects.set(s, createSurveyedBitset(eventCount));
      partialSubjects.push(s);
    }
  }

  // 2. For partial subjects, bit-pack 8 events per byte directly inside DuckDB.
  if (partialSubjects.length > 0 && eventCount > 0) {
    const chunkSize = 200;
    for (let i = 0; i < partialSubjects.length; i += chunkSize) {
      const chunk = partialSubjects.slice(i, i + chunkSize);
      const inList = chunk.map(sqlString).join(", ");
      const packed = await all<{
        subject: string;
        byte_idx: number;
        mask: number;
      }>(
        conn,
        `SELECT
           subject,
           (event_id >> 3)::INTEGER AS byte_idx,
           BIT_OR(1 << (event_id & 7))::INTEGER AS mask
         FROM _v2_surveyed_pairs
         WHERE subject IN (${inList})
         GROUP BY 1, 2`,
      );
      for (const row of packed) {
        const bitset = subjects.get(String(row.subject));
        if (!bitset) continue;
        const bIdx = toInt(row.byte_idx);
        if (bIdx >= 0 && bIdx < bitset.length) {
          bitset[bIdx] = toInt(row.mask) & 0xff;
        }
      }
    }
  }

  // 3. Build `_any_subject` bitset (including zero-sentinel events!).
  const anyCntRes = await all<{ cnt: number }>(
    conn,
    `SELECT COUNT(*)::INTEGER AS cnt FROM _v2_any_subject_events`,
  );
  const anyCnt = toInt(anyCntRes[0]?.cnt);
  let anySubject: Uint8Array;
  if (anyCnt >= eventCount && eventCount > 0) {
    anySubject = makeAllOnesBitset();
  } else {
    anySubject = createSurveyedBitset(eventCount);
    if (anyCnt > 0) {
      const anyPacked = await all<{ byte_idx: number; mask: number }>(
        conn,
        `SELECT
           (event_id >> 3)::INTEGER AS byte_idx,
           BIT_OR(1 << (event_id & 7))::INTEGER AS mask
         FROM _v2_any_subject_events
         GROUP BY 1`,
      );
      for (const row of anyPacked) {
        const bIdx = toInt(row.byte_idx);
        if (bIdx >= 0 && bIdx < anySubject.length) {
          anySubject[bIdx] = toInt(row.mask) & 0xff;
        }
      }
    }
  }

  return encodeSurveyedBin({ eventCount, subjects, anySubject });
}

function resolveDefaultTimelineResolution(
  config: DataTableV2Config,
  preferred?: TimelineResolution,
): TimelineResolution | undefined {
  if (preferred) return preferred;
  const def = config.temporal?.defaultViewResolution;
  if (
    def &&
    (TIMELINE_RESOLUTIONS as readonly string[]).includes(def)
  ) {
    return def as TimelineResolution;
  }
  return undefined;
}

function computeFractionQuantiles(
  sortedFractions: number[],
): AuthoringFractionQuantiles | null {
  const n = sortedFractions.length;
  if (n === 0) return null;
  const at = (p: number) => {
    const idx = Math.min(n - 1, Math.max(0, Math.floor((n - 1) * p)));
    return Number(sortedFractions[idx].toFixed(4));
  };
  return {
    min: at(0),
    p25: at(0.25),
    p50: at(0.5),
    p75: at(0.75),
    max: at(1),
  };
}

/**
 * Computes the complete `AuthoringCoverageSummary` from an executed
 * `V2PipelineContext`. Shared 1:1 between synchronous `action: "authoringCoverage"`
 * and persisted `v2/{rev}/diagnostics.json` written by `compileV2`.
 */
export async function computeAuthoringCoverageSummary(
  conn: DuckDBConnection,
  ctx: V2PipelineContext,
  options: {
    startTimeMs: number;
    overlayIndex?: OverlayFeatureIndex | null;
    taxonSourcePath?: string | null;
    preferredResolution?: TimelineResolution;
    maxTimelineColumns?: number;
    siteMatrixDimensionColumn?: string | null;
  },
): Promise<AuthoringCoverageSummary> {
  const {
    startTimeMs,
    overlayIndex,
    taxonSourcePath,
    preferredResolution,
    maxTimelineColumns = 120,
    siteMatrixDimensionColumn,
  } = options;
  const qJoin = quoteIdent(ctx.joinColumn);

  // -------------------------------------------------------------------------
  // 1. Unknown join features (exact against overlayIndex when present)
  // -------------------------------------------------------------------------
  let unknownJoinFeatures: AuthoringCoverageFunnel["unknownJoinFeatures"] = {
    distinctCount: 0,
    rowCount: 0,
    samples: [],
  };

  if (overlayIndex && overlayIndex.byKey.size > 0) {
    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _v2_overlay_sites (
         join_key VARCHAR,
         lon DOUBLE,
         lat DOUBLE
       )`,
    );
    const allEntries = Array.from(overlayIndex.byKey.values());
    const batchSize = 500;
    for (let i = 0; i < allEntries.length; i += batchSize) {
      const batch = allEntries.slice(i, i + batchSize);
      const valuesSql = batch
        .map(
          (s) =>
            `(${sqlString(s.joinKey)}, ${Number.isFinite(s.lon) ? s.lon : "NULL"}, ${Number.isFinite(s.lat) ? s.lat : "NULL"})`,
        )
        .join(", ");
      await run(conn, `INSERT INTO _v2_overlay_sites VALUES ${valuesSql}`);
    }

    const unmatchedSummary = await all<{
      distinct_cnt: number;
      row_cnt: number;
    }>(
      conn,
      `SELECT
         COUNT(DISTINCT CAST(c.${qJoin} AS VARCHAR))::BIGINT AS distinct_cnt,
         COUNT(*)::BIGINT AS row_cnt
       FROM _v2_unexcluded c
       LEFT JOIN _v2_overlay_sites o
         ON CAST(c.${qJoin} AS VARCHAR) = o.join_key
       WHERE c.${qJoin} IS NULL OR o.join_key IS NULL`,
    );
    const uDistinct = toInt(unmatchedSummary[0]?.distinct_cnt);
    const uRows = toInt(unmatchedSummary[0]?.row_cnt);
    let samples: FunnelUnmatchedKeySample[] = [];
    if (uRows > 0) {
      const sampleRows = await all<{ key: string; row_cnt: number }>(
        conn,
        `SELECT
           COALESCE(CAST(c.${qJoin} AS VARCHAR), '(null)') AS key,
           COUNT(*)::BIGINT AS row_cnt
         FROM _v2_unexcluded c
         LEFT JOIN _v2_overlay_sites o
           ON CAST(c.${qJoin} AS VARCHAR) = o.join_key
         WHERE c.${qJoin} IS NULL OR o.join_key IS NULL
         GROUP BY 1
         ORDER BY row_cnt DESC, key ASC
         LIMIT 50`,
      );
      samples = sampleRows.map((r) => ({
        key: String(r.key),
        rowCount: toInt(r.row_cnt),
      }));
    }
    unknownJoinFeatures = {
      distinctCount: uDistinct,
      rowCount: uRows,
      samples,
    };
  }

  // -------------------------------------------------------------------------
  // 2. Unknown subjects (exact against taxon-source.parquet when present)
  // -------------------------------------------------------------------------
  let unknownSubjects: AuthoringCoverageFunnel["unknownSubjects"] = {
    taxonSourcePresent: Boolean(taxonSourcePath),
    distinctCount: 0,
    rowCount: 0,
    samples: [],
  };

  if (taxonSourcePath && ctx.subjectColumn) {
    const qSubj = quoteIdent(ctx.subjectColumn);
    const escapedTaxon = escapePath(taxonSourcePath);
    const unkSummary = await all<{
      distinct_cnt: number;
      row_cnt: number;
    }>(
      conn,
      `WITH taxon_codes AS (
         SELECT DISTINCT CAST(code AS VARCHAR) AS code
         FROM read_parquet('${escapedTaxon}')
         WHERE code IS NOT NULL
       )
       SELECT
         COUNT(DISTINCT CAST(r.${qSubj} AS VARCHAR))::BIGINT AS distinct_cnt,
         COUNT(*)::BIGINT AS row_cnt
       FROM _v2_joined_rows r
       LEFT JOIN taxon_codes t
         ON CAST(r.${qSubj} AS VARCHAR) = t.code
       WHERE NOT r.__is_zero_sentinel
         AND r.${qSubj} IS NOT NULL
         AND TRIM(CAST(r.${qSubj} AS VARCHAR)) <> ''
         AND t.code IS NULL`,
    );
    const uSubjDistinct = toInt(unkSummary[0]?.distinct_cnt);
    const uSubjRows = toInt(unkSummary[0]?.row_cnt);
    let samples: FunnelUnmatchedKeySample[] = [];
    if (uSubjRows > 0) {
      const sampleRows = await all<{ key: string; row_cnt: number }>(
        conn,
        `WITH taxon_codes AS (
           SELECT DISTINCT CAST(code AS VARCHAR) AS code
           FROM read_parquet('${escapedTaxon}')
           WHERE code IS NOT NULL
         )
         SELECT
           CAST(r.${qSubj} AS VARCHAR) AS key,
           COUNT(*)::BIGINT AS row_cnt
         FROM _v2_joined_rows r
         LEFT JOIN taxon_codes t
           ON CAST(r.${qSubj} AS VARCHAR) = t.code
         WHERE NOT r.__is_zero_sentinel
           AND r.${qSubj} IS NOT NULL
           AND TRIM(CAST(r.${qSubj} AS VARCHAR)) <> ''
           AND t.code IS NULL
         GROUP BY 1
         ORDER BY row_cnt DESC, key ASC
         LIMIT 50`,
      );
      samples = sampleRows.map((r) => ({
        key: String(r.key),
        rowCount: toInt(r.row_cnt),
      }));
    }
    unknownSubjects = {
      taxonSourcePresent: true,
      distinctCount: uSubjDistinct,
      rowCount: uSubjRows,
      samples,
    };
  }

  // -------------------------------------------------------------------------
  // 3. Dense, gap-preserving calendar timeline
  // -------------------------------------------------------------------------
  const timeBounds = await all<{
    min_start: number | null;
    max_start: number | null;
  }>(
    conn,
    `SELECT
       MIN(${quoteIdent(WHEN_START_COLUMN)}) AS min_start,
       MAX(${quoteIdent(WHEN_START_COLUMN)}) AS max_start
     FROM _v2_events
     WHERE ${quoteIdent(WHEN_START_COLUMN)} IS NOT NULL`,
  );
  const minStart = toFiniteOrNull(timeBounds[0]?.min_start);
  const maxStart = toFiniteOrNull(timeBounds[0]?.max_start);

  let resolution: TimelineResolution = preferredResolution || "year";
  let periods: AuthoringTimelinePeriod[] = [];

  // Map every event to its period_idx in `_v2_event_periods`.
  if (minStart !== null && maxStart !== null) {
    const minIso = new Date(minStart * 1000).toISOString();
    const maxIso = new Date(maxStart * 1000).toISOString();
    resolution = chooseTimelineResolution(
      minIso,
      maxIso,
      resolveDefaultTimelineResolution(ctx.config, preferredResolution),
      maxTimelineColumns,
    );
    const calendarPeriods = generateCalendarPeriods(minIso, maxIso, resolution);

    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _v2_periods (
         period_idx INTEGER,
         start_sec BIGINT,
         end_sec BIGINT
       )`,
    );
    if (calendarPeriods.length > 0) {
      const pBatch = 500;
      for (let i = 0; i < calendarPeriods.length; i += pBatch) {
        const chunk = calendarPeriods.slice(i, i + pBatch);
        const vals = chunk
          .map((p, idx) => `(${i + idx}, ${p.startSec}, ${p.endSec})`)
          .join(", ");
        await run(conn, `INSERT INTO _v2_periods VALUES ${vals}`);
      }
    }

    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _v2_event_periods AS
       SELECT
         e.event_id,
         e.replicate_id,
         CAST(e.${qJoin} AS VARCHAR) AS join_key,
         p.period_idx
       FROM _v2_events e
       INNER JOIN _v2_periods p
         ON e.${quoteIdent(WHEN_START_COLUMN)} >= p.start_sec
        AND e.${quoteIdent(WHEN_START_COLUMN)} < p.end_sec`,
    );

    const periodAggRows = await all<{
      period_idx: number;
      event_cnt: number;
      rep_cnt: number;
      site_cnt: number;
      obs_cnt: number;
    }>(
      conn,
      `WITH obs_per_ev AS (
         SELECT event_id, COUNT(*)::BIGINT AS obs_cnt
         FROM _v2_observations
         GROUP BY 1
       )
       SELECT
         ep.period_idx,
         COUNT(*)::BIGINT AS event_cnt,
         COUNT(DISTINCT ep.replicate_id)::BIGINT AS rep_cnt,
         COUNT(DISTINCT ep.join_key)::BIGINT AS site_cnt,
         COALESCE(SUM(o.obs_cnt), 0)::BIGINT AS obs_cnt
       FROM _v2_event_periods ep
       LEFT JOIN obs_per_ev o ON ep.event_id = o.event_id
       GROUP BY 1`,
    );
    const aggByPeriod = new Map<
      number,
      { eventCount: number; replicateCount: number; siteCount: number; observationCount: number }
    >();
    for (const r of periodAggRows) {
      aggByPeriod.set(toInt(r.period_idx), {
        eventCount: toInt(r.event_cnt),
        replicateCount: toInt(r.rep_cnt),
        siteCount: toInt(r.site_cnt),
        observationCount: toInt(r.obs_cnt),
      });
    }

    periods = calendarPeriods.map((p, idx) => {
      const a = aggByPeriod.get(idx);
      return {
        key: p.key,
        startIso: p.startIso,
        endIso: p.endIso,
        startSec: p.startSec,
        endSec: p.endSec,
        eventCount: a?.eventCount ?? 0,
        replicateCount: a?.replicateCount ?? 0,
        observationCount: a?.observationCount ?? 0,
        siteCount: a?.siteCount ?? 0,
      };
    });
  } else {
    // Non-temporal table: single synthetic period covering all events.
    await run(
      conn,
      `CREATE OR REPLACE TEMP TABLE _v2_event_periods AS
       SELECT
         e.event_id,
         e.replicate_id,
         CAST(e.${qJoin} AS VARCHAR) AS join_key,
         0::INTEGER AS period_idx
       FROM _v2_events e`,
    );
    const siteCntRes = await all<{ cnt: number }>(
      conn,
      `SELECT COUNT(DISTINCT join_key)::BIGINT AS cnt FROM _v2_event_periods`,
    );
    periods = [
      {
        key: "all",
        startIso: "",
        endIso: "",
        startSec: 0,
        endSec: 0,
        eventCount: ctx.stats.eventCount,
        replicateCount: ctx.stats.replicateCount,
        observationCount: ctx.stats.observationCount,
        siteCount: toInt(siteCntRes[0]?.cnt),
      },
    ];
  }

  // -------------------------------------------------------------------------
  // 4. Geographically ordered Site x Time Matrix (+ optional dimension)
  // -------------------------------------------------------------------------
  const siteTotalsRows = await all<{
    join_key: string;
    total_reps: number;
    total_events: number;
    total_obs: number;
  }>(
    conn,
    `WITH obs_per_ev AS (
       SELECT event_id, COUNT(*)::BIGINT AS obs_cnt
       FROM _v2_observations
       GROUP BY 1
     )
     SELECT
       CAST(e.${qJoin} AS VARCHAR) AS join_key,
       COUNT(DISTINCT e.replicate_id)::BIGINT AS total_reps,
       COUNT(*)::BIGINT AS total_events,
       COALESCE(SUM(o.obs_cnt), 0)::BIGINT AS total_obs
     FROM _v2_events e
     LEFT JOIN obs_per_ev o ON e.event_id = o.event_id
     WHERE e.${qJoin} IS NOT NULL
     GROUP BY 1`,
  );
  const siteTotals = new Map<
    string,
    { totalReplicates: number; totalEvents: number; totalObservations: number }
  >();
  for (const r of siteTotalsRows) {
    siteTotals.set(String(r.join_key), {
      totalReplicates: toInt(r.total_reps),
      totalEvents: toInt(r.total_events),
      totalObservations: toInt(r.total_obs),
    });
  }

  let orientation: AuthoringSiteMatrix["orientation"] = "north-south";
  let latSpanKm = 0;
  let lonSpanKm = 0;
  const sites: AuthoringSiteEntry[] = [];
  const siteIndexByKey = new Map<string, number>();

  if (overlayIndex && overlayIndex.sites.length > 0) {
    const orient = computeSiteOrientation(overlayIndex.sites);
    orientation = orient.orientation;
    latSpanKm = Number(orient.latSpanKm.toFixed(2));
    lonSpanKm = Number(orient.lonSpanKm.toFixed(2));

    // Include ALL matched overlay sites (including zero-data sites so coverage
    // gaps are visible in the Site x Time matrix).
    for (const s of orient.orderedSites) {
      const totals = siteTotals.get(s.joinKey);
      siteIndexByKey.set(s.joinKey, sites.length);
      sites.push({
        joinKey: s.joinKey,
        ...(s.label ? { label: s.label } : {}),
        lon: Number.isFinite(s.lon) ? s.lon : null,
        lat: Number.isFinite(s.lat) ? s.lat : null,
        matchedInOverlay: true,
        totalReplicates: totals?.totalReplicates ?? 0,
        totalEvents: totals?.totalEvents ?? 0,
        totalObservations: totals?.totalObservations ?? 0,
      });
    }

    // Append unmatched table sites at the bottom.
    const unmatchedTableSites: AuthoringSiteEntry[] = [];
    for (const [joinKey, totals] of siteTotals.entries()) {
      if (siteIndexByKey.has(joinKey)) continue;
      const inOverlayNoCoords = overlayIndex.byKey.has(joinKey);
      unmatchedTableSites.push({
        joinKey,
        lon: null,
        lat: null,
        matchedInOverlay: inOverlayNoCoords,
        totalReplicates: totals.totalReplicates,
        totalEvents: totals.totalEvents,
        totalObservations: totals.totalObservations,
      });
    }
    unmatchedTableSites.sort(
      (a, b) =>
        b.totalEvents - a.totalEvents ||
        (a.joinKey < b.joinKey ? -1 : a.joinKey > b.joinKey ? 1 : 0),
    );
    for (const s of unmatchedTableSites) {
      siteIndexByKey.set(s.joinKey, sites.length);
      sites.push(s);
    }
  } else {
    const sortedKeys = Array.from(siteTotals.keys()).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const joinKey of sortedKeys) {
      const totals = siteTotals.get(joinKey)!;
      siteIndexByKey.set(joinKey, sites.length);
      sites.push({
        joinKey,
        lon: null,
        lat: null,
        matchedInOverlay: true,
        totalReplicates: totals.totalReplicates,
        totalEvents: totals.totalEvents,
        totalObservations: totals.totalObservations,
      });
    }
  }

  const validDimCol =
    siteMatrixDimensionColumn &&
    ctx.eventColumns.includes(siteMatrixDimensionColumn)
      ? siteMatrixDimensionColumn
      : null;

  const dimensionValues: string[] = [];
  const dimensionIndexByVal = new Map<string, number>();
  const cells: SiteMatrixCell[] = [];

  if (validDimCol) {
    const qDim = quoteIdent(validDimCol);
    const cellRows = await all<{
      join_key: string;
      period_idx: number;
      dim_val: string;
      rep_cnt: number;
      event_cnt: number;
      obs_cnt: number;
      subj_cnt: number;
    }>(
      conn,
      `WITH obs_per_ev AS (
         SELECT event_id, COUNT(*)::BIGINT AS obs_cnt
         FROM _v2_observations
         GROUP BY 1
       ),
       ep_dim AS (
         SELECT
           ep.event_id,
           ep.replicate_id,
           ep.join_key,
           ep.period_idx,
           COALESCE(CAST(e.${qDim} AS VARCHAR), '(null)') AS dim_val
         FROM _v2_event_periods ep
         INNER JOIN _v2_events e ON ep.event_id = e.event_id
         WHERE ep.join_key IS NOT NULL
       )${
         ctx.subjectColumn && ctx.config.zeroPopulationMode === "filtered_subjects_only"
           ? `,
       subj_per_cell AS (
         SELECT
           d.join_key,
           d.period_idx,
           d.dim_val,
           COUNT(DISTINCT sp.subject)::BIGINT AS subj_cnt
         FROM ep_dim d
         INNER JOIN _v2_surveyed_pairs sp ON d.event_id = sp.event_id
         GROUP BY 1, 2, 3
       )`
           : ""
       }
       SELECT
         d.join_key,
         d.period_idx,
         d.dim_val,
         COUNT(DISTINCT d.replicate_id)::BIGINT AS rep_cnt,
         COUNT(*)::BIGINT AS event_cnt,
         COALESCE(SUM(o.obs_cnt), 0)::BIGINT AS obs_cnt,
         ${
           ctx.subjectColumn && ctx.config.zeroPopulationMode === "filtered_subjects_only"
             ? `COALESCE(MAX(sc.subj_cnt), 0)::BIGINT AS subj_cnt`
             : `${ctx.stats.distinctSubjects}::BIGINT AS subj_cnt`
         }
       FROM ep_dim d
       LEFT JOIN obs_per_ev o ON d.event_id = o.event_id
       ${
         ctx.subjectColumn && ctx.config.zeroPopulationMode === "filtered_subjects_only"
           ? `LEFT JOIN subj_per_cell sc
                ON d.join_key = sc.join_key
               AND d.period_idx = sc.period_idx
               AND d.dim_val = sc.dim_val`
           : ""
       }
       GROUP BY 1, 2, 3`,
    );

    for (const r of cellRows) {
      const sIdx = siteIndexByKey.get(String(r.join_key));
      if (sIdx === undefined) continue;
      const dimVal = String(r.dim_val);
      let dIdx = dimensionIndexByVal.get(dimVal);
      if (dIdx === undefined) {
        dIdx = dimensionValues.length;
        dimensionValues.push(dimVal);
        dimensionIndexByVal.set(dimVal, dIdx);
      }
      cells.push([
        sIdx,
        toInt(r.period_idx),
        toInt(r.rep_cnt),
        toInt(r.event_cnt),
        toInt(r.obs_cnt),
        toInt(r.subj_cnt),
        dIdx,
      ]);
    }
  } else {
    const cellRows = await all<{
      join_key: string;
      period_idx: number;
      rep_cnt: number;
      event_cnt: number;
      obs_cnt: number;
      subj_cnt: number;
    }>(
      conn,
      `WITH obs_per_ev AS (
         SELECT event_id, COUNT(*)::BIGINT AS obs_cnt
         FROM _v2_observations
         GROUP BY 1
       )${
         ctx.subjectColumn && ctx.config.zeroPopulationMode === "filtered_subjects_only"
           ? `,
       subj_per_cell AS (
         SELECT
           ep.join_key,
           ep.period_idx,
           COUNT(DISTINCT sp.subject)::BIGINT AS subj_cnt
         FROM _v2_event_periods ep
         INNER JOIN _v2_surveyed_pairs sp ON ep.event_id = sp.event_id
         WHERE ep.join_key IS NOT NULL
         GROUP BY 1, 2
       )`
           : ""
       }
       SELECT
         ep.join_key,
         ep.period_idx,
         COUNT(DISTINCT ep.replicate_id)::BIGINT AS rep_cnt,
         COUNT(*)::BIGINT AS event_cnt,
         COALESCE(SUM(o.obs_cnt), 0)::BIGINT AS obs_cnt,
         ${
           ctx.subjectColumn && ctx.config.zeroPopulationMode === "filtered_subjects_only"
             ? `COALESCE(MAX(sc.subj_cnt), 0)::BIGINT AS subj_cnt`
             : `${ctx.stats.distinctSubjects}::BIGINT AS subj_cnt`
         }
       FROM _v2_event_periods ep
       LEFT JOIN obs_per_ev o ON ep.event_id = o.event_id
       ${
         ctx.subjectColumn && ctx.config.zeroPopulationMode === "filtered_subjects_only"
           ? `LEFT JOIN subj_per_cell sc
                ON ep.join_key = sc.join_key
               AND ep.period_idx = sc.period_idx`
           : ""
       }
       WHERE ep.join_key IS NOT NULL
       GROUP BY 1, 2`,
    );

    for (const r of cellRows) {
      const sIdx = siteIndexByKey.get(String(r.join_key));
      if (sIdx === undefined) continue;
      cells.push([
        sIdx,
        toInt(r.period_idx),
        toInt(r.rep_cnt),
        toInt(r.event_cnt),
        toInt(r.obs_cnt),
        toInt(r.subj_cnt),
      ]);
    }
  }

  cells.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[6] ?? 0) - (b[6] ?? 0));

  const siteMatrix: AuthoringSiteMatrix = {
    orientation,
    latSpanKm,
    lonSpanKm,
    sites,
    cells,
    dimensionColumn: validDimCol,
    ...(validDimCol ? { dimensionValues } : {}),
  };

  // -------------------------------------------------------------------------
  // 5. Replicate diagnostics (quantiles + spot-checks)
  // -------------------------------------------------------------------------
  const repQRows = await all<{
    ev_min: number;
    ev_p50: number;
    ev_p95: number;
    ev_max: number;
    obs_min: number;
    obs_p50: number;
    obs_p95: number;
    obs_max: number;
  }>(
    conn,
    `WITH obs_per_ev AS (
       SELECT event_id, COUNT(*)::BIGINT AS obs_cnt
       FROM _v2_observations
       GROUP BY 1
     ),
     per_rep AS (
       SELECT
         e.replicate_id,
         COUNT(*)::BIGINT AS ev_cnt,
         COALESCE(SUM(o.obs_cnt), 0)::BIGINT AS obs_cnt
       FROM _v2_events e
       LEFT JOIN obs_per_ev o ON e.event_id = o.event_id
       GROUP BY 1
     )
     SELECT
       COALESCE(MIN(ev_cnt), 0)::DOUBLE AS ev_min,
       COALESCE(QUANTILE_CONT(ev_cnt, 0.5), 0)::DOUBLE AS ev_p50,
       COALESCE(QUANTILE_CONT(ev_cnt, 0.95), 0)::DOUBLE AS ev_p95,
       COALESCE(MAX(ev_cnt), 0)::DOUBLE AS ev_max,
       COALESCE(MIN(obs_cnt), 0)::DOUBLE AS obs_min,
       COALESCE(QUANTILE_CONT(obs_cnt, 0.5), 0)::DOUBLE AS obs_p50,
       COALESCE(QUANTILE_CONT(obs_cnt, 0.95), 0)::DOUBLE AS obs_p95,
       COALESCE(MAX(obs_cnt), 0)::DOUBLE AS obs_max
     FROM per_rep`,
  );
  const rq = repQRows[0] || {};

  const spotChecks: ReplicateSpotCheck[] = [];
  const primaryValueCol = ctx.valueColumns[0] ?? null;
  if (primaryValueCol && ctx.stats.replicateCount > 0) {
    const qVal = quoteIdent(primaryValueCol);
    const idSelects = ctx.replicateColumns
      .map((c, i) => `ANY_VALUE(CAST(e.${quoteIdent(c)} AS VARCHAR)) AS rid_${i}`)
      .join(", ");
    const spotRows = await all<Record<string, unknown>>(
      conn,
      `WITH rep_obs AS (
         SELECT
           e.replicate_id,
           COUNT(DISTINCT e.event_id)::BIGINT AS event_cnt,
           COUNT(o.event_id)::BIGINT AS obs_cnt,
           SUM(TRY_CAST(o.${qVal} AS DOUBLE)) AS within_sum,
           AVG(TRY_CAST(o.${qVal} AS DOUBLE)) AS within_mean,
           ANY_VALUE(CAST(e.${qJoin} AS VARCHAR)) AS join_key,
           ANY_VALUE(ep.period_idx) AS period_idx
           ${idSelects ? `, ${idSelects}` : ""}
         FROM _v2_events e
         LEFT JOIN _v2_event_periods ep ON e.event_id = ep.event_id
         LEFT JOIN _v2_observations o ON e.event_id = o.event_id
         GROUP BY e.replicate_id
         HAVING COUNT(o.event_id) > 0
       )
       SELECT *
       FROM rep_obs
       ORDER BY (obs_cnt > 1) DESC, obs_cnt DESC, replicate_id ASC
       LIMIT 5`,
    );
    for (const r of spotRows) {
      const repIds: Record<string, string | null> = {};
      for (let i = 0; i < ctx.replicateColumns.length; i++) {
        const raw = r[`rid_${i}`];
        repIds[ctx.replicateColumns[i]] =
          raw === null || raw === undefined ? null : String(raw);
      }
      const pIdx = toInt(r.period_idx);
      const periodKey = periods[pIdx]?.key ?? "all";
      spotChecks.push({
        joinKey: String(r.join_key ?? ""),
        periodKey,
        replicateIdentifiers: repIds,
        eventCount: toInt(r.event_cnt),
        observationCount: toInt(r.obs_cnt),
        valueColumn: primaryValueCol,
        withinSum: toFiniteOrNull(r.within_sum),
        withinMean: toFiniteOrNull(r.within_mean),
      });
    }
  }

  const replicates: AuthoringReplicateDiagnostics = {
    totalReplicates: ctx.stats.replicateCount,
    totalEvents: ctx.stats.eventCount,
    eventsPerReplicateQuantiles: {
      min: Number(rq.ev_min ?? 0),
      p50: Number(rq.ev_p50 ?? 0),
      p95: Number(rq.ev_p95 ?? 0),
      max: Number(rq.ev_max ?? 0),
    },
    observationsPerReplicateQuantiles: {
      min: Number(rq.obs_min ?? 0),
      p50: Number(rq.obs_p50 ?? 0),
      p95: Number(rq.obs_p95 ?? 0),
      max: Number(rq.obs_max ?? 0),
    },
    withinEventVaryingSurveyColumns: ctx.withinEventVaryingSurveyColumns,
    spotChecks,
  };

  // -------------------------------------------------------------------------
  // 6. Coverage sanity + per-subject checklist & geographic-range diagnostics
  // -------------------------------------------------------------------------
  const totalNonNullSubjectRows =
    ctx.stats.explicitZeroRowCount +
    ctx.stats.positiveRowCount +
    ctx.stats.negativeRowCount;

  let modeMismatchSuggested: AuthoringCoverageSanity["modeMismatchSuggested"] =
    null;
  if (ctx.subjectColumn && totalNonNullSubjectRows > 0) {
    if (
      ctx.config.zeroPopulationMode === "any_missing_subjects" &&
      ctx.stats.explicitZeroRowCount > 0 &&
      ctx.stats.explicitZeroRowCount / totalNonNullSubjectRows >= 0.25
    ) {
      modeMismatchSuggested = "filtered_subjects_only";
    } else if (
      ctx.config.zeroPopulationMode === "filtered_subjects_only" &&
      ctx.stats.explicitZeroRowCount === 0 &&
      ctx.stats.positiveRowCount + ctx.stats.negativeRowCount > 0
    ) {
      modeMismatchSuggested = "any_missing_subjects";
    }
  }

  let universalSubjectCount: number | undefined;
  let subjectCoverageQuantiles: AuthoringFractionQuantiles | null | undefined;
  let neverObservedSubjectCount: number | undefined;
  let subjectSummaries: AuthoringSubjectCoverageEntry[] | undefined;
  let subjectSummariesTruncated: boolean | undefined;

  if (
    ctx.subjectColumn &&
    ctx.stats.distinctSubjects > 0 &&
    ctx.stats.eventCount > 0
  ) {
    const qSubj = quoteIdent(ctx.subjectColumn);
    const hasCoords = Boolean(overlayIndex && overlayIndex.sites.length > 0);
    const coordExpr =
      orientation === "north-south" ? "os.lat" : "os.lon";

    // Build per-subject observed stats (from compact `_v2_observations`).
    const obsSubjRows = await all<{
      subject: string;
      obs_events: number;
      obs_sites: number;
      obs_min_coord: number | null;
      obs_max_coord: number | null;
    }>(
      conn,
      `SELECT
         CAST(o.${qSubj} AS VARCHAR) AS subject,
         COUNT(DISTINCT o.event_id)::BIGINT AS obs_events,
         COUNT(DISTINCT CAST(e.${qJoin} AS VARCHAR))::BIGINT AS obs_sites,
         ${hasCoords ? `MIN(${coordExpr})::DOUBLE` : `NULL::DOUBLE`} AS obs_min_coord,
         ${hasCoords ? `MAX(${coordExpr})::DOUBLE` : `NULL::DOUBLE`} AS obs_max_coord
       FROM _v2_observations o
       INNER JOIN _v2_events e ON o.event_id = e.event_id
       ${hasCoords ? `LEFT JOIN _v2_overlay_sites os ON CAST(e.${qJoin} AS VARCHAR) = os.join_key` : ""}
       WHERE o.${qSubj} IS NOT NULL
       GROUP BY 1`,
    );
    const obsBySubj = new Map<
      string,
      {
        observedEvents: number;
        observedSites: number;
        observedSpan: AuthoringCoordinateSpan | null;
      }
    >();
    for (const r of obsSubjRows) {
      const minC = toFiniteOrNull(r.obs_min_coord);
      const maxC = toFiniteOrNull(r.obs_max_coord);
      obsBySubj.set(String(r.subject), {
        observedEvents: toInt(r.obs_events),
        observedSites: toInt(r.obs_sites),
        observedSpan:
          minC !== null && maxC !== null ? { min: minC, max: maxC } : null,
      });
    }

    // Build per-subject surveyed stats.
    const allEventStats = await all<{
      total_sites: number;
      min_coord: number | null;
      max_coord: number | null;
    }>(
      conn,
      `SELECT
         COUNT(DISTINCT CAST(e.${qJoin} AS VARCHAR))::BIGINT AS total_sites,
         ${hasCoords ? `MIN(${coordExpr})::DOUBLE` : `NULL::DOUBLE`} AS min_coord,
         ${hasCoords ? `MAX(${coordExpr})::DOUBLE` : `NULL::DOUBLE`} AS max_coord
       FROM _v2_events e
       ${hasCoords ? `LEFT JOIN _v2_overlay_sites os ON CAST(e.${qJoin} AS VARCHAR) = os.join_key` : ""}`,
    );
    const totalEventSites = toInt(allEventStats[0]?.total_sites);
    const globalMinC = toFiniteOrNull(allEventStats[0]?.min_coord);
    const globalMaxC = toFiniteOrNull(allEventStats[0]?.max_coord);
    const globalSpan: AuthoringCoordinateSpan | null =
      globalMinC !== null && globalMaxC !== null
        ? { min: globalMinC, max: globalMaxC }
        : null;

    const allEntries: AuthoringSubjectCoverageEntry[] = [];

    if (ctx.config.zeroPopulationMode === "filtered_subjects_only") {
      const survRows = await all<{
        subject: string;
        surv_events: number;
        surv_sites: number;
        surv_min_coord: number | null;
        surv_max_coord: number | null;
      }>(
        conn,
        `SELECT
           s.subject,
           COALESCE(sp.surv_events, 0)::BIGINT AS surv_events,
           COALESCE(sp.surv_sites, 0)::BIGINT AS surv_sites,
           sp.surv_min_coord,
           sp.surv_max_coord
         FROM _v2_subjects s
         LEFT JOIN (
           SELECT
             p.subject,
             COUNT(*)::BIGINT AS surv_events,
             COUNT(DISTINCT CAST(e.${qJoin} AS VARCHAR))::BIGINT AS surv_sites,
             ${hasCoords ? `MIN(${coordExpr})::DOUBLE` : `NULL::DOUBLE`} AS surv_min_coord,
             ${hasCoords ? `MAX(${coordExpr})::DOUBLE` : `NULL::DOUBLE`} AS surv_max_coord
           FROM _v2_surveyed_pairs p
           INNER JOIN _v2_events e ON p.event_id = e.event_id
           ${hasCoords ? `LEFT JOIN _v2_overlay_sites os ON CAST(e.${qJoin} AS VARCHAR) = os.join_key` : ""}
           GROUP BY 1
         ) sp ON s.subject = sp.subject`,
      );

      for (const r of survRows) {
        const subject = String(r.subject);
        const surveyedEvents = toInt(r.surv_events);
        const surveyedSites = toInt(r.surv_sites);
        const minC = toFiniteOrNull(r.surv_min_coord);
        const maxC = toFiniteOrNull(r.surv_max_coord);
        const obs = obsBySubj.get(subject);
        allEntries.push({
          subject,
          surveyedEvents,
          surveyedEventShare: Number(
            (surveyedEvents / ctx.stats.eventCount).toFixed(4),
          ),
          observedEvents: obs?.observedEvents ?? 0,
          surveyedSites,
          observedSites: obs?.observedSites ?? 0,
          surveyedSpan:
            minC !== null && maxC !== null ? { min: minC, max: maxC } : null,
          observedSpan: obs?.observedSpan ?? null,
        });
      }
    } else {
      // `any_missing_subjects`: surveyed = all events minus explicit-NULL-only pairs.
      const nullSubjRows = await all<{
        subject: string;
        null_events: number;
      }>(
        conn,
        `SELECT subject, COUNT(*)::BIGINT AS null_events
         FROM _v2_explicit_null_only_pairs
         GROUP BY 1`,
      );
      const nullBySubj = new Map<string, number>();
      for (const r of nullSubjRows) {
        nullBySubj.set(String(r.subject), toInt(r.null_events));
      }
      const subjList = await all<{ subject: string }>(
        conn,
        `SELECT subject FROM _v2_subjects ORDER BY subject`,
      );
      for (const r of subjList) {
        const subject = String(r.subject);
        const nullEvs = nullBySubj.get(subject) ?? 0;
        const surveyedEvents = Math.max(0, ctx.stats.eventCount - nullEvs);
        const obs = obsBySubj.get(subject);
        allEntries.push({
          subject,
          surveyedEvents,
          surveyedEventShare: Number(
            (surveyedEvents / ctx.stats.eventCount).toFixed(4),
          ),
          observedEvents: obs?.observedEvents ?? 0,
          surveyedSites: surveyedEvents > 0 ? totalEventSites : 0,
          observedSites: obs?.observedSites ?? 0,
          surveyedSpan: surveyedEvents > 0 ? globalSpan : null,
          observedSpan: obs?.observedSpan ?? null,
        });
      }
    }

    universalSubjectCount = allEntries.filter(
      (e) => e.surveyedEvents === ctx.stats.eventCount,
    ).length;
    neverObservedSubjectCount = allEntries.filter(
      (e) => e.surveyedEvents > 0 && e.observedEvents === 0,
    ).length;

    const sortedShares = allEntries
      .map((e) => e.surveyedEventShare)
      .sort((a, b) => a - b);
    subjectCoverageQuantiles = computeFractionQuantiles(sortedShares);

    // Sort to surface anomalies first:
    //   1. Never-observed surveyed codes (sorted by surveyedEvents DESC)
    //   2. Widest surveyed-vs-observed geographic range mismatch
    //   3. Observed events DESC
    const spanGap = (entry: AuthoringSubjectCoverageEntry): number => {
      if (!entry.surveyedSpan) return 0;
      const survWidth = Math.max(0, entry.surveyedSpan.max - entry.surveyedSpan.min);
      const obsWidth = entry.observedSpan
        ? Math.max(0, entry.observedSpan.max - entry.observedSpan.min)
        : 0;
      return survWidth - obsWidth;
    };

    allEntries.sort((a, b) => {
      const aNever = a.surveyedEvents > 0 && a.observedEvents === 0 ? 1 : 0;
      const bNever = b.surveyedEvents > 0 && b.observedEvents === 0 ? 1 : 0;
      if (bNever !== aNever) return bNever - aNever;
      if (aNever && bNever && b.surveyedEvents !== a.surveyedEvents) {
        return b.surveyedEvents - a.surveyedEvents;
      }
      const gapDiff = spanGap(b) - spanGap(a);
      if (Math.abs(gapDiff) > 0.01) return gapDiff;
      if (b.observedEvents !== a.observedEvents) {
        return b.observedEvents - a.observedEvents;
      }
      return a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0;
    });

    subjectSummariesTruncated = allEntries.length > SUBJECT_SUMMARIES_CAP;
    subjectSummaries = allEntries.slice(0, SUBJECT_SUMMARIES_CAP);
  }

  const coverage: AuthoringCoverageSanity = {
    zeroPopulationMode: ctx.config.zeroPopulationMode,
    withinReplicateOp: ctx.config.withinReplicateOp,
    distinctSubjects: ctx.stats.distinctSubjects,
    explicitZeroRowCount: ctx.stats.explicitZeroRowCount,
    explicitNullRowCount: ctx.stats.explicitNullRowCount,
    positiveRowCount: ctx.stats.positiveRowCount,
    negativeRowCount: ctx.stats.negativeRowCount,
    modeMismatchSuggested,
    ...(universalSubjectCount !== undefined ? { universalSubjectCount } : {}),
    ...(subjectCoverageQuantiles !== undefined
      ? { subjectCoverageQuantiles }
      : {}),
    ...(neverObservedSubjectCount !== undefined
      ? { neverObservedSubjectCount }
      : {}),
    ...(subjectSummaries !== undefined ? { subjectSummaries } : {}),
    ...(subjectSummariesTruncated !== undefined
      ? { subjectSummariesTruncated }
      : {}),
  };

  // -------------------------------------------------------------------------
  // 7. Auto-detected Sentinel Candidates
  // -------------------------------------------------------------------------
  const candidates: SentinelCandidate[] = [];
  if (ctx.subjectColumn) {
    const qSubj = quoteIdent(ctx.subjectColumn);
    const notesCol = ctx.allColumns.find((c) => NOTES_COLUMN_REGEX.test(c));
    const configuredSubjectValues = new Set<string>();
    const configuredSubjectValuesLower = new Set<string>();
    for (const rule of ctx.config.sentinelRules) {
      if (rule.column === ctx.subjectColumn) {
        for (const v of rule.values) {
          configuredSubjectValues.add(v);
          if (rule.caseInsensitive) {
            configuredSubjectValuesLower.add(v.toLowerCase());
          }
        }
      }
    }

    const candRows = await all<{
      val: string;
      row_cnt: number;
      zero_or_null_cnt: number;
    }>(
      conn,
      `SELECT
         CAST(${qSubj} AS VARCHAR) AS val,
         COUNT(*)::BIGINT AS row_cnt,
         COUNT(*) FILTER (WHERE NOT __has_non_zero_val)::BIGINT AS zero_or_null_cnt
       FROM _v2_joined_rows
       WHERE NOT __is_zero_sentinel
         AND ${qSubj} IS NOT NULL
         AND TRIM(CAST(${qSubj} AS VARCHAR)) <> ''
       GROUP BY 1
       HAVING (COUNT(*) FILTER (WHERE NOT __has_non_zero_val)::DOUBLE / COUNT(*)::DOUBLE) >= 0.5
       ORDER BY row_cnt DESC`,
    );

    const matchedCandidates: Array<{
      value: string;
      rowCount: number;
      zeroOrNullShare: number;
      matchesName: boolean;
    }> = [];
    for (const r of candRows) {
      const value = String(r.val);
      if (
        configuredSubjectValues.has(value) ||
        configuredSubjectValuesLower.has(value.toLowerCase())
      ) {
        continue;
      }
      const rowCount = toInt(r.row_cnt);
      const zeroOrNullCount = toInt(r.zero_or_null_cnt);
      const share = rowCount > 0 ? zeroOrNullCount / rowCount : 0;
      const matchesName = SENTINEL_NAME_REGEX.test(value.trim());
      const isAllZeroOrNull = rowCount > 0 && zeroOrNullCount === rowCount;
      if (isAllZeroOrNull || (matchesName && share >= 0.5)) {
        matchedCandidates.push({
          value,
          rowCount,
          zeroOrNullShare: Number(share.toFixed(4)),
          matchesName,
        });
      }
    }
    // Sort name-matched sentinels (NO_ORG, DELETE, Not recorded, etc.) first,
    // then by row count descending, capped at 25.
    matchedCandidates.sort((a, b) => {
      if (a.matchesName !== b.matchesName) return a.matchesName ? -1 : 1;
      return b.rowCount - a.rowCount;
    });
    if (matchedCandidates.length > 25) {
      matchedCandidates.length = 25;
    }

    // Fetch sample notes for matched candidates in one batched query.
    const notesByVal = new Map<string, string[]>();
    if (matchedCandidates.length > 0 && notesCol) {
      const qNotes = quoteIdent(notesCol);
      const inList = matchedCandidates.map((c) => sqlString(c.value)).join(", ");
      const noteRows = await all<{ val: string; note: string }>(
        conn,
        `SELECT val, note
         FROM (
           SELECT
             CAST(${qSubj} AS VARCHAR) AS val,
             TRIM(CAST(${qNotes} AS VARCHAR)) AS note,
             ROW_NUMBER() OVER (PARTITION BY CAST(${qSubj} AS VARCHAR) ORDER BY COUNT(*) DESC) AS rn
           FROM _v2_cleaned
           WHERE NOT __is_null_sentinel
             AND CAST(${qSubj} AS VARCHAR) IN (${inList})
             AND ${qNotes} IS NOT NULL
             AND TRIM(CAST(${qNotes} AS VARCHAR)) <> ''
           GROUP BY 1, 2
         )
         WHERE rn <= 5`,
      );
      for (const r of noteRows) {
        const key = String(r.val);
        const list = notesByVal.get(key) || [];
        list.push(String(r.note));
        notesByVal.set(key, list);
      }
    }

    for (const c of matchedCandidates) {
      candidates.push({
        column: ctx.subjectColumn,
        value: c.value,
        rowCount: c.rowCount,
        zeroOrNullShare: c.zeroOrNullShare,
        sampleNotes: notesByVal.get(c.value) || [],
      });
    }
  }

  const sentinels: AuthoringSentinelDiagnostics = {
    applied: ctx.stats.sentinelHits,
    candidates,
  };

  // -------------------------------------------------------------------------
  // 8. Plain-language monitoring warnings (NO internal storage jargon)
  // -------------------------------------------------------------------------
  const warnings: AuthoringDiagnosticWarning[] = [];

  if (unknownJoinFeatures.rowCount > 0) {
    const share =
      ctx.stats.sourceRows > 0
        ? unknownJoinFeatures.rowCount / ctx.stats.sourceRows
        : 0;
    warnings.push({
      code: "UNMATCHED_JOIN_KEYS",
      severity: share > 0.5 ? "error" : "warning",
      message: `${unknownJoinFeatures.distinctCount.toLocaleString()} site identifier(s) (${unknownJoinFeatures.rowCount.toLocaleString()} rows) do not match any feature on the map layer and will not be displayed.`,
      details: {
        distinctCount: unknownJoinFeatures.distinctCount,
        rowCount: unknownJoinFeatures.rowCount,
      },
    });
  }

  if (unknownSubjects.taxonSourcePresent && unknownSubjects.distinctCount > 0) {
    warnings.push({
      code: "UNKNOWN_SUBJECTS",
      severity: "warning",
      message: `${unknownSubjects.distinctCount.toLocaleString()} species or subject code(s) (${unknownSubjects.rowCount.toLocaleString()} rows) were not found in the uploaded taxonomy table.`,
      details: {
        distinctCount: unknownSubjects.distinctCount,
        rowCount: unknownSubjects.rowCount,
      },
    });
  }

  if (ctx.stats.unparseableDates.rowCount > 0) {
    const allBad =
      ctx.stats.retainedRows > 0 &&
      ctx.stats.unparseableDates.rowCount >= ctx.stats.retainedRows;
    warnings.push({
      code: "UNPARSEABLE_DATES",
      severity: allBad ? "error" : "warning",
      message: `${ctx.stats.unparseableDates.rowCount.toLocaleString()} row(s) have unreadable dates and will be excluded from time-based views.`,
      details: {
        rowCount: ctx.stats.unparseableDates.rowCount,
        samples: ctx.stats.unparseableDates.samples,
      },
    });
  }

  const nodataKeyHits = ctx.stats.nodataPerColumn.filter(
    (c) => c.isJoinOrReplicateColumn,
  );
  if (nodataKeyHits.length > 0) {
    warnings.push({
      code: "NODATA_MATCHED_KEY_COLUMN",
      severity: "warning",
      message: `No-data codes matched values inside site or sampling-unit identifier column(s): ${nodataKeyHits.map((c) => c.column).join(", ")}. Double-check your no-data values so valid identifiers are not cleared.`,
      details: {
        columns: nodataKeyHits.map((c) => c.column),
      },
    });
  }

  if (modeMismatchSuggested === "filtered_subjects_only") {
    warnings.push({
      code: "ZERO_POPULATION_MODE_MISMATCH",
      severity: "warning",
      message: `This file already contains ${ctx.stats.explicitZeroRowCount.toLocaleString()} explicit zero rows. Consider switching to "Explicit zeros in file" so omitted or blank species are not assumed to be zero.`,
      details: { suggestedMode: modeMismatchSuggested },
    });
  } else if (modeMismatchSuggested === "any_missing_subjects") {
    warnings.push({
      code: "ZERO_POPULATION_MODE_MISMATCH",
      severity: "warning",
      message: `No explicit zero rows were found in this file. Consider switching to "Absence means zero" if every species was looked for on every survey.`,
      details: { suggestedMode: modeMismatchSuggested },
    });
  }

  if (
    ctx.subjectColumn &&
    ctx.config.zeroPopulationMode === "filtered_subjects_only" &&
    ctx.stats.distinctSubjects >= 5 &&
    ctx.stats.eventCount >= 10 &&
    universalSubjectCount === ctx.stats.distinctSubjects
  ) {
    warnings.push({
      code: "UNIFORM_SUBJECT_CHECKLIST",
      severity: "warning",
      message: `All ${ctx.stats.distinctSubjects.toLocaleString()} species/subjects are recorded as looked-for in 100% of surveys across every site and time period. If different monitoring groups, regions, or years use different species lists, check whether zeros were filled across the entire dataset instead of per group.`,
      details: {
        distinctSubjects: ctx.stats.distinctSubjects,
        universalSubjectCount,
        eventCount: ctx.stats.eventCount,
      },
    });
  }

  if (neverObservedSubjectCount && neverObservedSubjectCount > 0) {
    const sampleNever = (subjectSummaries || [])
      .filter((s) => s.surveyedEvents > 0 && s.observedEvents === 0)
      .slice(0, 5)
      .map((s) => s.subject);
    warnings.push({
      code: "SUBJECTS_NEVER_OBSERVED",
      severity: "warning",
      message: `${neverObservedSubjectCount.toLocaleString()} species/subject code(s) (${sampleNever.join(", ")}${neverObservedSubjectCount > sampleNever.length ? ", …" : ""}) appear only as zeros and are never observed with a non-zero value. Check whether any are "nothing seen" empty-survey codes or leftover codes from zero-filling.`,
      details: {
        neverObservedSubjectCount,
        samples: sampleNever,
      },
    });
  }

  if (ctx.missingConfiguredColumns.length > 0) {
    const uniqueMissing = Array.from(
      new Set(ctx.missingConfiguredColumns.map((m) => m.column)),
    );
    warnings.push({
      code: "MISSING_CONFIGURED_COLUMNS",
      severity: "warning",
      message: `${uniqueMissing.length} configured column(s) do not exist in this file (${uniqueMissing.slice(0, 5).join(", ")}${uniqueMissing.length > 5 ? ", …" : ""}) and were ignored. Check your column selections for typos or renamed headers.`,
      details: {
        columns: uniqueMissing,
        entries: ctx.missingConfiguredColumns,
      },
    });
  }

  if (ctx.exclusionTypeMismatches.length > 0) {
    const mismatchCols = Array.from(
      new Set(ctx.exclusionTypeMismatches.map((m) => m.column)),
    );
    const sample = ctx.exclusionTypeMismatches[0];
    warnings.push({
      code: "EXCLUSION_TYPE_MISMATCH",
      severity: "warning",
      message: `Exclusion rule on numeric column "${sample.column}" (${sample.columnType}) includes non-numeric value(s) (${sample.invalidValues.slice(0, 5).join(", ")}${sample.invalidValues.length > 5 ? ", …" : ""}) that cannot match any rows.`,
      details: {
        columns: mismatchCols,
        rules: ctx.exclusionTypeMismatches,
      },
    });
  }

  if (ctx.withinEventVaryingSurveyColumns.length > 0) {
    warnings.push({
      code: "WITHIN_EVENT_VARYING_COLUMNS",
      severity: "info",
      message: `${ctx.withinEventVaryingSurveyColumns.length} survey column(s) vary within a single sampling unit (${ctx.withinEventVaryingSurveyColumns.slice(0, 5).join(", ")}${ctx.withinEventVaryingSurveyColumns.length > 5 ? ", …" : ""}). Confirm whether any should be added as sampling-unit identifiers or per-observation detail columns.`,
      details: {
        columns: ctx.withinEventVaryingSurveyColumns,
      },
    });
  }

  if (candidates.length > 0) {
    const sampleCodes = candidates.slice(0, 5).map((c) => c.value);
    warnings.push({
      code: "UNCONFIGURED_SENTINEL_CANDIDATES",
      severity: "warning",
      message: `${candidates.length} code(s) look like empty-survey or invalid-survey markers (${sampleCodes.join(", ")}${candidates.length > sampleCodes.length ? ", …" : ""}). Classify them under Empty & invalid survey codes if they represent sampling effort rather than a species.`,
      details: {
        candidates: sampleCodes,
      },
    });
  }

  const funnel: AuthoringCoverageFunnel = {
    sourceRows: ctx.stats.sourceRows,
    retainedRows: ctx.stats.retainedRows,
    events: ctx.stats.eventCount,
    replicates: ctx.stats.replicateCount,
    observations: ctx.stats.observationCount,
    foldedZeroRows: ctx.stats.foldedZeroRows,
    nullUnsurveyedPairs: ctx.stats.nullUnsurveyedPairs,
    allNullExcludedEvents: ctx.stats.allNullExcludedEvents,
    exclusions: {
      totalDroppedRows: ctx.stats.totalExcludedRows,
      perRule: ctx.stats.exclusionPerRule,
    },
    nodata: {
      totalCellsConverted: ctx.stats.nodataTotalCells,
      perColumn: ctx.stats.nodataPerColumn,
    },
    unknownJoinFeatures,
    unknownSubjects,
    unparseableDates: ctx.stats.unparseableDates,
  };

  return {
    schemaVersion: 2,
    computedAt: new Date().toISOString(),
    durationMs: Math.max(0, Date.now() - startTimeMs),
    funnel,
    timeline: {
      resolution,
      periods,
    },
    siteMatrix,
    replicates,
    coverage,
    sentinels,
    warnings,
  };
}

/**
 * Exports `_v2_events` and `_v2_observations` to Snappy-compressed Parquet
 * files (32,768-row groups for fast Worker range pruning).
 */
export async function exportV2Parquets(
  conn: DuckDBConnection,
  eventsPath: string,
  observationsPath: string,
): Promise<void> {
  await run(
    conn,
    `COPY (SELECT * FROM _v2_events ORDER BY event_id)
     TO '${escapePath(eventsPath)}'
     (FORMAT PARQUET, COMPRESSION SNAPPY, ROW_GROUP_SIZE 32768)`,
  );
  await run(
    conn,
    `COPY (SELECT * FROM _v2_observations)
     TO '${escapePath(observationsPath)}'
     (FORMAT PARQUET, COMPRESSION SNAPPY, ROW_GROUP_SIZE 32768)`,
  );
}

/**
 * Computes `v2/{rev}/column-stats.json` from the compiled `_v2_events` and
 * `_v2_observations` tables, including all surveyed subjects in `subjectColumn`
 * values and additive `v2` metadata for the query Worker.
 */
export async function computeV2ColumnStats(
  conn: DuckDBConnection,
  ctx: V2PipelineContext,
  options: {
    tableName: string;
    overlayIndex?: OverlayFeatureIndex | null;
    summary: AuthoringCoverageSummary;
  },
): Promise<DataTablesColumnStats & { v2: Record<string, unknown> }> {
  const columns: GeostatsAttribute[] = [];

  const describeAndAdd = async (
    tableName: string,
    colNames: string[],
  ): Promise<void> => {
    for (const colName of colNames) {
      if (colName === WHEN_START_COLUMN || colName === WHEN_END_COLUMN) {
        continue;
      }
      const qCol = quoteIdent(colName);
      const duckType = ctx.columnTypes.get(colName) || "VARCHAR";
      const type = inferGeostatsType(duckType);

      const counts = await all<{ count: number; count_distinct: number }>(
        conn,
        `SELECT COUNT(${qCol})::BIGINT AS count, COUNT(DISTINCT ${qCol})::BIGINT AS count_distinct
         FROM ${tableName}`,
      );
      let count = toInt(counts[0]?.count);
      let countDistinct = toInt(counts[0]?.count_distinct);
      const distinctRows = await all<{ v: string; c: number }>(
        conn,
        `SELECT CAST(${qCol} AS VARCHAR) AS v, COUNT(*)::BIGINT AS c
         FROM ${tableName}
         WHERE ${qCol} IS NOT NULL
         GROUP BY 1
         ORDER BY c DESC, v ASC
         LIMIT ${VALUES_HISTOGRAM_LIMIT}`,
      );
      const values: Record<string, number> = {};
      for (const row of distinctRows) {
        values[String(row.v)] = toInt(row.c);
      }

      // For `subjectColumn`, ensure zero-only surveyed subjects are also listed
      // in `values` so end-user filters include every surveyed subject.
      if (colName === ctx.subjectColumn && ctx.stats.distinctSubjects > 0) {
        const allSubjs = await all<{ subject: string }>(
          conn,
          `SELECT subject FROM _v2_subjects ORDER BY subject LIMIT ${VALUES_HISTOGRAM_LIMIT}`,
        );
        for (const r of allSubjs) {
          const s = String(r.subject);
          if (!(s in values)) values[s] = 0;
        }
        countDistinct = Math.max(countDistinct, ctx.stats.distinctSubjects);
      }

      const attr: GeostatsAttribute = {
        attribute: colName,
        count,
        countDistinct,
        type,
        values,
      };
      if (type === "number") {
        const stats = await all<{ min: unknown; max: unknown }>(
          conn,
          `SELECT MIN(TRY_CAST(${qCol} AS DOUBLE)) AS min, MAX(TRY_CAST(${qCol} AS DOUBLE)) AS max
           FROM ${tableName}
           WHERE ${qCol} IS NOT NULL`,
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
  };

  await describeAndAdd("_v2_events", ctx.eventColumns);
  await describeAndAdd("_v2_observations", ctx.observationColumns);

  const totalSourceRows = ctx.stats.sourceRows;
  const unmatchedRows = options.summary.funnel.unknownJoinFeatures.rowCount;
  const matchedRows = Math.max(0, totalSourceRows - unmatchedRows);
  const matchedOverlayKeys = options.overlayIndex
    ? options.summary.siteMatrix.sites.filter(
        (s) => s.matchedInOverlay && s.totalEvents > 0,
      ).length
    : 0;
  const unmatchedOverlayValues = options.overlayIndex
    ? Math.max(0, options.overlayIndex.distinctCount - matchedOverlayKeys)
    : 0;

  return {
    table: options.tableName,
    rowCount: ctx.stats.retainedRows,
    columns,
    join: {
      column: ctx.joinColumn,
      overlayAttribute: ctx.config.overlayJoinColumn,
      matchRate: totalSourceRows > 0 ? matchedRows / totalSourceRows : 1,
      matchedRows,
      unmatchedRows,
      unmatchedOverlayValues,
    },
    v2: {
      eventColumns: ctx.eventColumns,
      observationColumns: ctx.observationColumns,
      subjectColumn: ctx.subjectColumn,
      hasSurveyedBin: ctx.subjectColumn !== null,
      eventCount: ctx.stats.eventCount,
      replicateCount: ctx.stats.replicateCount,
      observationCount: ctx.stats.observationCount,
      withinReplicateOp: ctx.config.withinReplicateOp,
      zeroPopulationMode: ctx.config.zeroPopulationMode,
    },
  };
}

function temporalHistogramUnit(resolution: TemporalPrecision): string {
  switch (resolution) {
    case "year":
      return "year";
    case "month":
      return "month";
    case "hour":
      return "hour";
    case "minute":
      return "minute";
    case "second":
      return "second";
    default:
      return "day";
  }
}

/**
 * Computes fresh `TemporalInfo` (`coverage` + `availability` histogram over
 * `_v2_events`) for persisting on `overlay_data_tables.temporal` when `compileV2`
 * succeeds, keeping the client's TimeSlider in sync with exclusion/temporal edits.
 */
export async function computeDerivedTemporalInfo(
  conn: DuckDBConnection,
  ctx: V2PipelineContext,
): Promise<TemporalInfo | null> {
  const temporalConfig = configFromStoredTemporal(ctx.config.temporal);
  if (!ctx.hasTemporal || !temporalConfig) return null;

  const startCol = quoteIdent(WHEN_START_COLUMN);
  const endCol = quoteIdent(WHEN_END_COLUMN);
  const range = await all<{ min_start: number | null; max_end: number | null }>(
    conn,
    `SELECT MIN(${startCol}) AS min_start, MAX(${endCol}) AS max_end
     FROM _v2_events
     WHERE ${startCol} IS NOT NULL`,
  );
  const minStart = toFiniteOrNull(range[0]?.min_start);
  const maxEnd = toFiniteOrNull(range[0]?.max_end);
  if (minStart === null || maxEnd === null) return null;

  const nativeResolution = nativePrecisionFromSourceColumns(
    temporalConfig.sourceColumns,
  );
  const histogramResolution: TemporalPrecision =
    nativeResolution === "hour" ||
    nativeResolution === "minute" ||
    nativeResolution === "second"
      ? "day"
      : nativeResolution;
  const unit = temporalHistogramUnit(histogramResolution);

  const binRows = await all<{ bin_sec: number; count: number }>(
    conn,
    `WITH bounds AS (
       SELECT
         date_trunc('${unit}', timezone('UTC', to_timestamp(MIN(${startCol})))) AS first_ts,
         timezone('UTC', to_timestamp(MAX(${endCol}))) AS end_ts
       FROM _v2_events
       WHERE ${startCol} IS NOT NULL
     ),
     bin_starts AS (
       SELECT first_ts + (INTERVAL 1 ${unit}) * i AS bin_ts
       FROM bounds, generate_series(0, 40000) AS g(i)
       WHERE first_ts + (INTERVAL 1 ${unit}) * i < end_ts
     )
     SELECT
       epoch(bin_ts)::BIGINT AS bin_sec,
       COUNT(e.${startCol})::INTEGER AS count
     FROM bin_starts
     INNER JOIN _v2_events e
       ON e.${startCol} IS NOT NULL
      AND e.${startCol} < epoch(bin_ts + INTERVAL 1 ${unit})
      AND e.${endCol} > epoch(bin_ts)
     GROUP BY 1
     ORDER BY 1`,
  );

  const coverage = coverageFromDerivedIntervals([
    {
      startSec: minStart,
      endSec: maxEnd,
      startIso: formatTemporalIsoFromMs(minStart * 1000, nativeResolution),
      endIso: formatTemporalIsoFromMs(maxEnd * 1000, nativeResolution),
      precision: nativeResolution,
    },
  ]);

  const defaultView =
    temporalConfig.defaultViewResolution || nativeResolution;

  return {
    version: 1,
    granularity: "row",
    coverage: coverage || {
      kind: "interval",
      start: formatTemporalIsoFromMs(minStart * 1000, nativeResolution),
      end: formatTemporalIsoFromMs(maxEnd * 1000, nativeResolution),
      precision: nativeResolution,
    },
    nativeResolution,
    defaultViewResolution: defaultView,
    ...(temporalConfig.supportedViewResolutions
      ? { supportedViewResolutions: temporalConfig.supportedViewResolutions }
      : {}),
    mapping: {
      type: "row",
      startColumn: WHEN_START_COLUMN,
      endColumn: WHEN_END_COLUMN,
      sourceColumns: temporalConfig.sourceColumns,
    },
    availability: {
      type: "histogram",
      resolution: histogramResolution,
      start:
        coverage?.start ??
        formatTemporalIsoFromMs(minStart * 1000, histogramResolution),
      end:
        coverage?.end ??
        formatTemporalIsoFromMs(maxEnd * 1000, histogramResolution),
      bins: binRows.map((row) => ({
        start: formatTemporalIsoFromMs(
          Number(row.bin_sec) * 1000,
          histogramResolution,
        ),
        count: toInt(row.count),
      })),
    },
    providesSliderStats: true,
    authoredBy: "admin",
  };
}
